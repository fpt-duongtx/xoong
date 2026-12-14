// @ts-check
/**
 * `xoong mock <document>` (ADR-0026): a development backend with a real database, made from any API document.
 * The document becomes a model (`modelFromOpenApi`), the model runs on the backend of ADR-0015 over SQLite (`startBackend`), and what the document
 * shows (examples, then the recorded responses of a HAR or Postman source, then generated rows) is the first content of the database. The data lives in
 * `.xoong/mock.db`: edit it, delete it, or start with `--reset`. Operations that are not a table's are answered from the document's examples.
 */
import { existsSync } from 'node:fs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadSource } from './commands.js';
import { modelFromOpenApi, documentFromJsonSchema } from './model-from-openapi.js';
import { startBackend } from './backend.js';
import { entityOrder, formatModel, tableOf, ModelError } from './model.js';
import { fieldValue } from './mock-sample.js';

/** @typedef {import('./model-from-openapi.js').Inference} Inference */
/** @typedef {{ examples: number, generated: number, skipped: number, error?: string }} SeedCount */

export const DEFAULT_ROWS = 10;

/** The text of a hints file as an object, or undefined. */
export async function readHintsFile(/** @type {string | undefined} */ file) {
  if (!file) return undefined;
  try { return JSON.parse(await readFile(file, 'utf8')); } catch (e) { throw new Error(`xoong: could not read the hints file ${file}: ${e instanceof Error ? e.message : e}`); }
}

/**
 * Reads a document (any format `xoong sync` reads, a folder of files, or a plain JSON Schema) and infers its model.
 * @param {string} source
 * @param {{ hints?: any, format?: string, origin?: string, protoPath?: string[] }} [options]
 * @returns {Promise<{ inference: Inference, findings: any[], files: string[], format: string }>}
 */
export async function inferMock(source, { hints, format, origin, protoPath } = {}) {
  const loaded = await loadSource(source, { format, origin, protoPath, hints, keepExamples: true });
  /** @type {any} */ let document = loaded.document;
  if (!document && !/^https?:\/\//.test(source) && loaded.problems.some((p) => p.code === 'XO180')) {
    // Not OpenAPI and not one of the converted formats: a plain JSON Schema (`$defs`, `definitions` or one root schema) is a source as well.
    const text = await readFile(source, 'utf8');
    let value; try { value = JSON.parse(text); } catch { try { value = parseYaml(text); } catch { /* not a schema either */ } }
    if (value && typeof value === 'object' && (value.$defs || value.definitions || value.properties)) document = documentFromJsonSchema(value);
  }
  if (!document) {
    const p = loaded.problems.find((x) => x.level === 'error') ?? loaded.problems[0];
    throw new Error(`xoong: ${p?.message ?? `could not read ${source}`}. ${p?.fix ?? ''}`.trim());
  }
  const inference = modelFromOpenApi(document, hints);
  return { inference, findings: [...loaded.problems, ...inference.findings], files: loaded.files ?? [], format: loaded.format };
}

/** What `mock_status` shows: the entities, the operations answered from examples and the findings, without starting anything. */
export function describeMock(/** @type {Inference} */ inference, /** @type {any[]} */ findings, { db = '.xoong/mock.db' } = {}) {
  return {
    basePath: inference.basePath,
    entities: inference.entities.map((e) => ({ name: e.name, path: `${inference.basePath}/${e.table.replace(/_/g, '-')}`, writes: e.writes, fields: Object.keys(inference.model.entities[e.name].fields).length, examples: e.examples.length })),
    staticOperations: inference.statics.map((s) => ({ call: `${s.method} ${s.path}`, operationId: s.operationId, status: s.status, answers: s.from })),
    findings,
    database: { file: db, exists: db === ':memory:' ? false : existsSync(db) },
  };
}

// --- the operations that are not a table's

const escape = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** @returns {(request: Request) => Promise<Response | null>} */
function wrapFor(/** @type {Inference} */ inference) {
  const statics = inference.statics.map((s) => ({ ...s, pattern: new RegExp(`^${s.path.split(/(\{[^/{}]+\})/).map((part) => (/^\{.*\}$/.test(part) ? '[^/]+' : escape(part))).join('')}/?$`), literal: s.path.replace(/\{[^}]*\}/g, '').length }))
    .sort((a, b) => b.literal - a.literal);
  const items = inference.entities.map((e) => new RegExp(`^${escape(inference.basePath)}/${escape(e.table.replace(/_/g, '-'))}/[^/]+/?$`));
  return /** @type {any} */ ((/** @type {(request: Request) => Promise<Response | null>} */ inner) => async (request) => {
    const { pathname } = new URL(request.url, 'http://mock.local');
    const method = request.method.toUpperCase();
    const hit = statics.find((s) => s.method === method && s.pattern.test(pathname));
    if (hit) return hit.status === 204 ? new Response(null, { status: 204 }) : new Response(JSON.stringify(hit.body ?? {}), { status: hit.status, headers: { 'content-type': 'application/json; charset=utf-8' } });
    // The backend changes a record with PATCH; a document that says PUT is served by the same write.
    if (method === 'PUT' && items.some((re) => re.test(pathname))) return inner(new Request(request.url, { method: 'PATCH', headers: request.headers, body: await request.arrayBuffer() }));
    return inner(request);
  });
}

// --- the first content of the database

/**
 * Puts rows in the tables of `only`: the document's examples (the recorded responses of a HAR or Postman source are examples too), then generated rows.
 * Rows go through the backend's own rules, so every row is valid, and a reference points at a row that exists. Deterministic for a `seed`.
 * @param {{ inference: Inference, handle: (request: Request) => Promise<Response | null>, only: Set<string>, rows?: number, seed?: number }} options
 * @returns {Promise<Record<string, SeedCount>>}
 */
export async function seedMock({ inference, handle, only, rows, seed = 1 }) {
  const { model } = inference;
  /** @type {Record<string, SeedCount>} */ const summary = {};
  /** @type {Map<string, { byRaw: Map<string, any>, ids: any[] }>} */ const made = new Map();
  for (const name of entityOrder(model).filter((n) => only.has(n))) {
    const entity = model.entities[name];
    const meta = /** @type {import('./model-from-openapi.js').MockEntity} */ (inference.entities.find((e) => e.name === name));
    const path = `${inference.basePath}/${tableOf(model, name).replace(/_/g, '-')}`;
    const count = (summary[name] = { examples: 0, generated: 0, skipped: 0 });
    const table = { byRaw: new Map(), ids: /** @type {any[]} */ ([]) };
    made.set(name, table);
    const refFor = (/** @type {any} */ f, /** @type {any} */ raw, /** @type {number} */ index) => {
      const target = made.get(f.to);
      if (!target?.ids.length) return undefined;
      return target.byRaw.get(String(raw)) ?? target.ids[index % target.ids.length];
    };
    /** @param {Record<string, any> | undefined} raw  a row of the document, or undefined for a generated one */
    const create = async (raw, index) => {
      /** @type {Record<string, any>} */ const body = {};
      for (const [fname, f] of Object.entries(entity.fields)) {
        let value = raw?.[fname];
        if (f.type === 'ref') value = refFor(f, value, index);
        else if (value === undefined && (!raw || (f.required && f.default === undefined) || fname === entity.key)) {
          value = f.unique && f.type === 'integer' ? index + 1 : f.default === undefined || f.type === 'json' ? fieldValue(f, { entity: name, name: fname, index, seed, shape: meta.shapes[fname] }) : undefined;
        }
        if (value !== undefined && value !== null) body[fname] = value;
        else if (value === null && raw && fname in raw) body[fname] = null;
      }
      const response = await handle(new Request(`http://mock.local${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
      if (response?.status !== 201) {
        count.skipped++;
        count.error ??= await response?.json().then((j) => `${j.detail ?? j.title}${j.errors?.length ? ` (${j.errors[0].pointer} ${j.errors[0].detail})` : ''}`).catch(() => `status ${response?.status}`);
        return;
      }
      const created = await response.json();
      const id = entity.key ? created[/** @type {string} */ (/** @type {any} */ (entity.key))] : created.id;
      table.ids.push(id);
      if (raw?.[meta.idField] !== undefined) table.byRaw.set(String(raw[meta.idField]), id);
      if (raw) count.examples++; else count.generated++;
    };
    let index = 0;
    for (const raw of meta.examples) await create(raw, index++);
    const have = table.ids.length;
    const want = have === 0 ? (rows ?? DEFAULT_ROWS) : rows !== undefined ? rows : have;
    for (let i = have; i < want; i++) await create(undefined, index++);
  }
  return summary;
}

// --- the running mock

/**
 * @param {string} source
 * @param {{ port?: number, db?: string, reset?: boolean, rows?: number, seed?: number, hints?: any, format?: string, origin?: string, protoPath?: string[], quiet?: boolean }} [options]
 * @returns {Promise<{ url: string, port: number, db: string, modelFile: string | undefined, inference: Inference, findings: any[], files: string[], seeded: Record<string, SeedCount>, reload: (hints?: any) => Promise<string | null>, close: () => Promise<void> }>}
 *   `reload(hints)` reads the document again (and the hints, when given) and restarts the backend on the new model (the data stays); it resolves to a message when it could not, and the last good model keeps running.
 */
export async function startMock(source, options = {}) {
  const { port = 8787, db = '.xoong/mock.db', reset = false, rows, seed = 1, hints, quiet = false } = options;
  const modelFile = db === ':memory:' ? undefined : join(dirname(db), 'mock.model.json');
  let hintsNow = hints;
  const read = () => inferMock(source, { hints: hintsNow, format: options.format, origin: options.origin, protoPath: options.protoPath });
  let current = await read();
  /** @type {Record<string, SeedCount>} */ let seeded = {};
  /** @type {Awaited<ReturnType<typeof startBackend>> | undefined} */ let backend;

  /** Writes the model next to the database and starts the backend on it. `fresh`: seed every table; otherwise the tables the earlier model did not have. */
  const run = async (/** @type {Awaited<ReturnType<typeof read>>} */ made, /** @type {number} */ onPort, /** @type {boolean} */ fresh, /** @type {boolean} */ wipe) => {
    const { model } = made.inference;
    if (!Object.keys(model.entities).length) throw new ModelError(`no table could be inferred from ${source}: there is nothing to store`, 'Every operation would answer an example, which a file of fixtures does as well. The findings say why no path pair became a table (xoong doctor); an entity needs a list, a record by id and an id.');
    let previous = new Set();
    if (modelFile) {
      // No earlier model next to an existing database: it is somebody's data, nothing is seeded into it.
      if (!fresh) previous = new Set(Object.keys(JSON.parse(await readFile(modelFile, 'utf8').catch(() => JSON.stringify(model))).entities ?? {}));
      await mkdir(dirname(modelFile), { recursive: true });
      await writeFile(modelFile, formatModel(model));
    }
    const only = new Set(Object.keys(model.entities).filter((n) => fresh || !previous.has(n)));
    return startBackend(model, {
      port: onPort, db, reset: wipe,
      handler: { basePath: made.inference.basePath, wrap: wrapFor(made.inference) },
      beforeListen: async ({ handle }) => { if (only.size) seeded = { ...seeded, ...await seedMock({ inference: made.inference, handle, only, rows, seed }) }; },
    });
  };
  const isFresh = reset || db === ':memory:' || !existsSync(db);
  try { backend = await run(current, port, isFresh, reset); } catch (e) {
    if (e instanceof ModelError) throw new Error(`xoong mock: ${e.message}\n  ${e.fix}`);
    throw e;
  }
  const boundPort = backend.port;
  return {
    get url() { return /** @type {string} */ (backend?.url); },
    port: boundPort, db, modelFile,
    get inference() { return current.inference; },
    get findings() { return current.findings; },
    get files() { return current.files; },
    get seeded() { return seeded; },
    async reload(/** @type {any} */ newHints) {
      if (newHints !== undefined) hintsNow = newHints;
      let next;
      try { next = await read(); } catch (e) { return e instanceof Error ? e.message : String(e); }
      await backend?.close();
      backend = undefined;
      try { backend = await run(next, boundPort, false, false); current = next; if (!quiet) console.log(`xoong mock: the document changed: ${Object.keys(next.inference.model.entities).length} tables, backend restarted`); return null; } catch (e) {
        if (!(e instanceof ModelError)) throw e;
        backend = await run(current, boundPort, false, false); // the change could not be applied to the database: the last good model keeps running
        return `${e.message}\n${e.fix}`;
      }
    },
    async close() { const running = backend; backend = undefined; await running?.close(); }, // closing twice is fine
  };
}
