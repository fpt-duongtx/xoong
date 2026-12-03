// @ts-check
/**
 * `xoong backend <model.json>`: a development backend made from the data model (ADR-0015),
 * built on top of `createBackendHandler` and `createSqliteStore`.
 *
 * The pure Web-standard handler library (`createBackendHandler`, `createMemoryStore`, `BackendError`)
 * lives in `./backend-handler.js` and has no dependency on `node:http` or `node:sqlite`.
 * `createSqliteStore` adapts `node:sqlite` (`DatabaseSync`) to the 5-method store port, and
 * `startBackend` wraps `createBackendHandler` with a local `node:http` server (CORS `*`, SSE `/_events`).
 */
import http from 'node:http';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { snake, tableOf, validateModel, idKind, keyOf, targetField, ModelError } from './model.js';
import { generateSql } from './model-generate.js';
import { createBackendHandler, createMemoryStore, BackendError } from './backend-handler.js';

export { createBackendHandler, createMemoryStore, BackendError };

/** @typedef {import('./model.js').Model} Model @typedef {import('./model.js').Field} Field @typedef {import('./backend-handler.js').BackendStore} BackendStore */

export const MIN_NODE = [22, 13];
const MAX_BODY = 1024 * 1024;
/** The live endpoint. Not `/events`, which would be the path of an entity named Event. */
export const STREAM_PATH = '/_events';

const isJsonField = (/** @type {Field} */ f) => f.type === 'json' || f.type === 'object' || f.type === 'list';

/** Throws a message that says what to do when `node:sqlite` is not there. */
export function assertNodeSqlite(version = process.versions.node) {
  const [major, minor] = version.split('.').map(Number);
  if (major < MIN_NODE[0] || (major === MIN_NODE[0] && minor < MIN_NODE[1])) {
    throw new ModelError(`xoong backend needs Node ${MIN_NODE.join('.')} or later for node:sqlite (this is Node ${version})`, 'Install a newer Node, or take generated/schema.sqlite.sql and openapi.json to a backend of your own.');
  }
}

/**
 * SQLite adapter implementing the 5-method `BackendStore` port over a `node:sqlite` `DatabaseSync`.
 * Only reads and writes rows — validation, pagination, sorting, filtering, and actions live in `createBackendHandler`.
 * @param {Model} model
 * @param {any} db  a `DatabaseSync`
 * @returns {BackendStore}
 */
export function createSqliteStore(model, db) {
  const problems = validateModel(model);
  if (problems.length) throw new ModelError(`${problems[0].where}: ${problems[0].message}`, problems[0].fix);

  const q = (/** @type {string} */ s) => `"${s}"`;
  const entities = new Map(Object.entries(model.entities).map(([name, entity]) => {
    const keyed = keyOf(entity);
    const kind = idKind(entity);
    const fields = Object.entries(entity.fields).map(([key, field]) => ({ key, column: snake(key), field }));
    if (entity.softDelete && !entity.fields.deletedAt) {
      fields.push({ key: 'deletedAt', column: 'deleted_at', field: { type: 'datetime' } });
    }
    const ids = entity.singleton
      ? [{ name: 'id', column: 'id', field: /** @type {Field} */ ({ type: 'integer' }) }]
      : keyed
        ? keyed.map((k) => {
            const f = fields.find((x) => x.key === k)?.field;
            const resolved = f?.type === 'ref' && f.to ? targetField(model, f.to) : f;
            return { name: k, column: snake(k), field: /** @type {Field} */ (resolved ?? { type: 'string' }) };
          })
        : [{ name: 'id', column: 'id', field: /** @type {Field} */ ({ type: kind === 'uuid' ? 'uuid' : 'integer' }) }];
    return [name, { name, table: tableOf(model, name), kind, keyed, singleton: Boolean(entity.singleton), fields, ids }];
  }));

  const metaOf = (/** @type {string} */ entity) => {
    const meta = entities.get(entity);
    if (!meta) throw new Error(`Unknown entity "${entity}".`);
    return meta;
  };

  /** @param {any} meta @param {any} id */
  const idValues = (meta, id) => {
    if (meta.singleton) return [1];
    if (meta.ids.length === 1) return [meta.ids[0].field.type === 'integer' ? Number(id) : id];
    const parts = Array.isArray(id) ? id : String(id).split('/');
    return meta.ids.map((/** @type {any} */ c, /** @type {number} */ i) => (c.field.type === 'integer' ? Number(parts[i]) : parts[i]));
  };

  const whereIds = (/** @type {any} */ meta) => meta.ids.map((/** @type {any} */ c) => `${q(c.column)} = ?`).join(' AND ');

  /** @param {any} meta @param {any} raw */
  const toRecord = (meta, raw) => {
    if (!raw) return null;
    /** @type {Record<string, any>} */ const out = meta.keyed || meta.singleton ? {} : { id: raw.id };
    for (const { key, column, field } of meta.fields) {
      const v = raw[column];
      out[key] = v === null || v === undefined ? null : field.type === 'boolean' ? v === 1 : isJsonField(field) ? JSON.parse(v) : v;
    }
    return out;
  };

  const toColumn = (/** @type {Field} */ field, /** @type {any} */ v) => (
    v === null || v === undefined ? null : field.type === 'boolean' ? (v ? 1 : 0) : isJsonField(field) ? JSON.stringify(v) : v
  );

  return {
    list(entity) {
      const meta = metaOf(entity);
      const rows = db.prepare(`SELECT * FROM ${q(meta.table)}`).all();
      return rows.map((/** @type {any} */ r) => /** @type {Record<string, any>} */ (toRecord(meta, r)));
    },
    get(entity, id) {
      const meta = metaOf(entity);
      const row = db.prepare(`SELECT * FROM ${q(meta.table)} WHERE ${whereIds(meta)}`).get(...idValues(meta, id));
      return toRecord(meta, row);
    },
    insert(entity, row) {
      const meta = metaOf(entity);
      /** @type {string[]} */ const cols = [];
      /** @type {any[]} */ const vals = [];
      if (meta.singleton) {
        cols.push('id');
        vals.push(1);
      } else if (!meta.keyed && meta.kind === 'uuid' && row.id !== undefined) {
        cols.push('id');
        vals.push(row.id);
      }
      for (const { key, column, field } of meta.fields) {
        if (!(key in row) || row[key] === undefined) continue;
        cols.push(column);
        vals.push(toColumn(field, row[key]));
      }
      const sql = cols.length
        ? `INSERT INTO ${q(meta.table)} (${cols.map(q).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
        : `INSERT INTO ${q(meta.table)} DEFAULT VALUES`;
      const info = db.prepare(sql).run(...vals);
      const lookup = meta.singleton
        ? [1]
        : meta.keyed
          ? meta.ids.map((/** @type {any} */ c) => (c.field.type === 'integer' ? Number(row[c.name]) : row[c.name]))
          : [meta.kind === 'uuid' ? row.id : Number(info.lastInsertRowid)];
      return /** @type {Record<string, any>} */ (toRecord(meta, db.prepare(`SELECT * FROM ${q(meta.table)} WHERE ${whereIds(meta)}`).get(...lookup)));
    },
    update(entity, id, row) {
      const meta = metaOf(entity);
      const lookup = idValues(meta, id);
      const existing = db.prepare(`SELECT 1 FROM ${q(meta.table)} WHERE ${whereIds(meta)}`).get(...lookup);
      if (!existing) return null;
      const updatable = meta.fields.filter((/** @type {any} */ f) => f.key in row && !meta.keyed?.includes(f.key));
      if (updatable.length) {
        db.prepare(`UPDATE ${q(meta.table)} SET ${updatable.map((/** @type {any} */ f) => `${q(f.column)} = ?`).join(', ')} WHERE ${whereIds(meta)}`)
          .run(...updatable.map((/** @type {any} */ f) => toColumn(f.field, row[f.key])), ...lookup);
      }
      return toRecord(meta, db.prepare(`SELECT * FROM ${q(meta.table)} WHERE ${whereIds(meta)}`).get(...lookup));
    },
    remove(entity, id) {
      const meta = metaOf(entity);
      const info = db.prepare(`DELETE FROM ${q(meta.table)} WHERE ${whereIds(meta)}`).run(...idValues(meta, id));
      return info.changes > 0;
    },
  };
}

/**
 * Opens (and when needed creates) the database of a model. A table that is missing is created from the SQL `xoong model` writes;
 * a column the model gained is added when SQLite can (not for a unique column, or a required one with no default). That is all the
 * migration there is: anything else is reported, with `--reset` as the way out.
 * @param {Model} model
 * @param {string} file  a path, or ':memory:'
 */
export async function openDatabase(model, file) {
  assertNodeSqlite();
  if (file !== ':memory:') await mkdir(dirname(file), { recursive: true });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(generateSql(model, { dialect: 'sqlite' }).replace(/CREATE TABLE /g, 'CREATE TABLE IF NOT EXISTS '));
  const sql = generateSql(model, { dialect: 'sqlite' });
  for (const [name, entity] of Object.entries(model.entities)) {
    const table = tableOf(model, name);
    const columns = db.prepare(`PRAGMA table_info("${table}")`).all();
    const have = new Set(columns.map((/** @type {any} */ c) => c.name));
    /** @type {string[]} */ const stuck = [];
    for (const key of Object.keys(entity.fields)) {
      const column = snake(key);
      if (have.has(column)) continue;
      // SQLite adds a column in place unless it is unique, or required with no default.
      const f = entity.fields[key];
      const definition = new RegExp(`^  ("${column}" .*?),?$`, 'm').exec(sql.slice(sql.indexOf(`CREATE TABLE "${table}"`)))?.[1];
      if (!definition || f.unique || f.default === 'now' || (f.required && f.default === undefined)) { stuck.push(column); continue; }
      const target = f.type === 'ref' && f.to ? ` REFERENCES "${tableOf(model, f.to)}" ("id") ON DELETE ${(f.onDelete ?? 'restrict').toUpperCase()}` : '';
      db.exec(`ALTER TABLE "${table}" ADD COLUMN ${definition}${target}`);
    }
    if (entity.softDelete && !have.has('deleted_at')) {
      db.exec(`ALTER TABLE "${table}" ADD COLUMN "deleted_at" TEXT`);
    }
    // A column the model no longer has is left alone, unless it would now refuse every insert.
    const known = new Set(['id', ...Object.keys(entity.fields).map(snake), ...(entity.softDelete ? ['deleted_at'] : [])]);
    const blocking = columns.filter((/** @type {any} */ c) => !known.has(c.name) && c.notnull && c.dflt_value === null).map((/** @type {any} */ c) => c.name);
    if (stuck.length || blocking.length) {
      db.close();
      const what = stuck.length ? `has no column ${stuck.join(', ')} and SQLite cannot add it to a table (it is unique, defaults to "now", or is required with no default)` : `still has the required column ${blocking.join(', ')} that the model no longer has`;
      throw new ModelError(`${file}: table ${table} ${what}`, 'The development backend adds simple new columns by itself and does not migrate the rest. Start with --reset to make the database again (its data is lost).');
    }
  }
  return db;
}

const DEV_CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization',
  'cache-control': 'no-store',
};

/** Reads the raw request body of a Node `IncomingMessage` up to `MAX_BODY`. */
function readNodeBody(/** @type {import('node:http').IncomingMessage} */ req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    /** @type {Buffer[]} */ const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new BackendError(413, 'The body is larger than 1 MB.')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * Starts the development backend of a model over SQLite (via `createSqliteStore` + `createBackendHandler`).
 * @param {Model} model
 * @param {{ port?: number, host?: string, db?: string, reset?: boolean }} [options]
 * @returns {Promise<{ url: string, port: number, db: string, close: () => Promise<void> }>}
 */
export async function startBackend(model, { port = 8787, host = '127.0.0.1', db: file = '.xoong/dev.db', reset = false } = {}) {
  if (reset && file !== ':memory:') {
    const { rm } = await import('node:fs/promises');
    await Promise.all([file, `${file}-wal`, `${file}-shm`].map((f) => rm(f, { force: true })));
  }
  const database = await openDatabase(model, file);
  /** @type {Set<import('node:http').ServerResponse>} */ const listeners = new Set();
  const emit = (/** @type {any} */ event) => { for (const res of listeners) res.write(`data: ${JSON.stringify(event)}\n\n`); };
  const store = createSqliteStore(model, database);
  const handle = createBackendHandler(model, store, { onEvent: emit });

  /** @type {http.RequestListener} */
  const serverListener = async (req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    if (method === 'OPTIONS') {
      res.writeHead(204, DEV_CORS_HEADERS);
      res.end();
      return;
    }
    if (url.pathname === STREAM_PATH && method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'access-control-allow-origin': '*' });
      res.write(': connected\n\n');
      listeners.add(res);
      const beat = setInterval(() => res.write(': keep-alive\n\n'), 25000);
      beat.unref();
      res.on('close', () => { clearInterval(beat); listeners.delete(res); });
      return;
    }
    try {
      const hasBody = method !== 'GET' && method !== 'HEAD';
      const bodyBuf = hasBody ? /** @type {Buffer} */ (await readNodeBody(req)) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      }
      const webReq = new Request(url.href, {
        method,
        headers,
        ...(bodyBuf && bodyBuf.length ? { body: new Uint8Array(bodyBuf) } : {}),
      });
      const response = (await handle(webReq)) ?? new Response(JSON.stringify({
        type: 'about:blank',
        title: 'Not Found',
        status: 404,
        detail: `No operation for ${method} ${url.pathname}.`,
      }), { status: 404, headers: { 'content-type': 'application/problem+json; charset=utf-8' } });
      /** @type {Record<string, string>} */ const outHeaders = { ...DEV_CORS_HEADERS };
      response.headers.forEach((v, k) => { outHeaders[k] = v; });
      res.writeHead(response.status, outHeaders);
      const buf = response.status === 204 ? Buffer.alloc(0) : Buffer.from(await response.arrayBuffer());
      res.end(buf);
    } catch (err) {
      const status = err instanceof BackendError ? err.status : 500;
      const detail = err instanceof BackendError ? err.detail : 'Something went wrong in the development backend; see its console.';
      if (!(err instanceof BackendError)) console.error('xoong backend:', err);
      res.writeHead(status, { ...DEV_CORS_HEADERS, 'content-type': 'application/problem+json; charset=utf-8' });
      res.end(JSON.stringify({ type: 'about:blank', title: status === 413 ? 'Content Too Large' : 'Internal Server Error', status, detail }));
    }
  };

  const server = http.createServer(serverListener);
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => resolve(undefined)); });
  } catch (e) {
    database.close();
    if (/** @type {any} */ (e).code === 'EADDRINUSE') throw new ModelError(`port ${port} is in use`, 'Pass another one with --port.');
    throw e;
  }
  const actual = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  return {
    url: `http://${host}:${actual}`, port: actual, db: file,
    async close() {
      for (const res of listeners) res.end();
      listeners.clear();
      server.closeAllConnections?.();
      await new Promise((r) => server.close(() => r(undefined)));
      database.close();
    },
  };
}
