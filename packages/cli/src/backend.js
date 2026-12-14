// @ts-check
/**
 * `xoong backend <model.json>`: the development backend of a data model (ADR-0015), which is `createBackendHandler` (ADR-0017) over
 * `createSqliteStore`, in a local `node:http` server with what only development wants: CORS `*`, the live stream at `/_events`, and a
 * database that follows the model (`openDatabase`). Not for production: an app mounts `@xoong/cli/backend` in a server of its own.
 */
import http from 'node:http';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { snake, tableOf, targetColumn, ModelError } from './model.js';
import { generateSql } from './model-generate.js';
import { createBackendHandler as createHandler, createMemoryStore, createSqliteStore, BackendError, problemTitle } from './backend-handler.js';

export { createMemoryStore, createSqliteStore, BackendError };

/** @typedef {import('./model.js').Model} Model @typedef {import('./backend-handler.js').BackendStore} BackendStore @typedef {import('./backend-handler.js').BackendHandlerOptions} BackendHandlerOptions */

export const MIN_NODE = [22, 13];
const MAX_BODY = 1024 * 1024;
/** The live endpoint. Not `/events`, which would be the path of an entity named Event. */
export const STREAM_PATH = '/_events';

/** Throws a message that says what to do when `node:sqlite` is not there. */
export function assertNodeSqlite(version = process.versions.node) {
  const [major, minor] = version.split('.').map(Number);
  if (major < MIN_NODE[0] || (major === MIN_NODE[0] && minor < MIN_NODE[1])) {
    throw new ModelError(`xoong backend needs Node ${MIN_NODE.join('.')} or later for node:sqlite (this is Node ${version})`, 'Install a newer Node, or take generated/schema.sqlite.sql and openapi.json to a backend of your own.');
  }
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
      const target = f.type === 'ref' && f.to ? ` REFERENCES "${tableOf(model, f.to)}" ("${targetColumn(model, f.to)}") ON DELETE ${(f.onDelete ?? 'restrict').toUpperCase()}` : '';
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

const DEV_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization',
  'cache-control': 'no-store',
};

/** A body past this is read to the end (so the client gets its 413, not a reset); past this many bytes the connection is cut. */
const MAX_DRAIN = 16 * MAX_BODY;
const readNodeBody = (/** @type {import('node:http').IncomingMessage} */ req) => new Promise((resolve, reject) => {
  let size = 0;
  let tooLarge = false;
  /** @type {Buffer[]} */ const chunks = [];
  req.on('data', (c) => {
    size += c.length;
    if (size > MAX_DRAIN) { req.destroy(); return; }
    if (size > MAX_BODY) {
      if (!tooLarge) { tooLarge = true; chunks.length = 0; reject(new BackendError(413, 'The body is larger than 1 MB.')); }
      return;
    }
    chunks.push(c);
  });
  req.on('end', () => { if (!tooLarge) resolve(Buffer.concat(chunks)); });
  req.on('error', (e) => { if (!tooLarge) reject(e); });
});

/** The handler of a model as a `node:http` listener, with the development CORS headers and the live stream. */
function devListener(/** @type {Model} */ model, /** @type {BackendStore} */ store, /** @type {BackendHandlerOptions & { wrap?: (handle: (request: Request) => Promise<Response | null>) => (request: Request) => Promise<Response | null> }} */ options = {}) {
  /** @type {Set<import('node:http').ServerResponse>} */ const listeners = new Set();
  const inner = createHandler(model, store, { ...options, onEvent: (event) => { options.onEvent?.(event); for (const res of listeners) res.write(`data: ${JSON.stringify(event)}\n\n`); } });
  const handle = options.wrap ? options.wrap(inner) : inner; // `xoong mock` answers the operations that are not a table's before the rules do
  /** @type {http.RequestListener} */
  const handler = async (req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    /** @type {(response: Response) => Promise<void>} */
    const reply = async (response) => {
      res.writeHead(response.status, { ...DEV_HEADERS, ...Object.fromEntries(response.headers), ...(response.status === 413 ? { connection: 'close' } : {}) });
      res.end(response.status === 204 ? undefined : Buffer.from(await response.arrayBuffer()));
    };
    const problem = (/** @type {number} */ status, /** @type {string} */ title, /** @type {string} */ detail) => new Response(JSON.stringify({ type: 'about:blank', title, status, detail }), { status, headers: { 'content-type': 'application/problem+json; charset=utf-8' } });
    let url;
    try { url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`); } catch { await reply(problem(400, problemTitle(400), 'The Host header or the request target is not a valid URL.')); return; }
    if (method === 'OPTIONS') { res.writeHead(204, DEV_HEADERS); res.end(); return; }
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
      const body = method === 'GET' || method === 'HEAD' ? undefined : /** @type {Buffer} */ (await readNodeBody(req));
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      const response = await handle(new Request(url.href, { method, headers, ...(body?.length ? { body: new Uint8Array(body) } : {}) }));
      await reply(response ?? problem(404, 'Not Found', `No operation for ${method} ${url.pathname}.`));
    } catch (err) {
      if (!(err instanceof BackendError)) console.error('xoong backend:', err);
      await reply(err instanceof BackendError ? problem(err.status, problemTitle(err.status), err.detail) : problem(500, problemTitle(500), 'Something went wrong in the development backend; see its console.'));
    }
  };
  return { handler, handle, close() { for (const res of listeners) res.end(); listeners.clear(); } };
}

let warnedOldSignature = false;
/**
 * `createBackendHandler(model, store, options)` of `@xoong/cli/backend`, a `Request -> Response | null` function (ADR-0017).
 *
 * Deprecated form, kept until 0.1: `createBackendHandler(model, db)` with a `node:sqlite` `DatabaseSync` still returns
 * `{ handler, close }` (a `node:http` listener with CORS `*` and `/_events`), and says once how to move.
 * @param {Model} model
 * @param {BackendStore | any} store
 * @param {BackendHandlerOptions} [options]
 */
export function createBackendHandler(model, store, options) {
  if (store && typeof store.prepare === 'function' && typeof store.list !== 'function') {
    if (!warnedOldSignature) {
      warnedOldSignature = true;
      process.emitWarning('createBackendHandler(model, db) is deprecated: use createBackendHandler(model, createSqliteStore(model, db)) from @xoong/cli/backend, which returns (request) => Response | null.', { type: 'DeprecationWarning', code: 'XOONG_BACKEND_HANDLER' });
    }
    return devListener(model, createSqliteStore(model, store), options);
  }
  return createHandler(model, store, options);
}

/**
 * Starts the development backend of a model over SQLite.
 * @param {Model} model
 * @param {{ port?: number, host?: string, db?: string, reset?: boolean, handler?: BackendHandlerOptions & { wrap?: (handle: (request: Request) => Promise<Response | null>) => (request: Request) => Promise<Response | null> }, beforeListen?: (info: { handle: (request: Request) => Promise<Response | null> }) => Promise<void> }} [options]
 *   `handler`: options of the backend rules (`basePath`, `hooks`) and `wrap`, a function that takes the handler and returns the one to use.
 *   `beforeListen`: called with the handler once the database is open and before the port is, to put data in (`xoong mock` seeds there).
 * @returns {Promise<{ url: string, port: number, db: string, close: () => Promise<void> }>}
 */
export async function startBackend(model, { port = 8787, host = '127.0.0.1', db: file = '.xoong/dev.db', reset = false, handler: handlerOptions, beforeListen } = {}) {
  if (reset && file !== ':memory:') {
    const { rm } = await import('node:fs/promises');
    await Promise.all([file, `${file}-wal`, `${file}-shm`].map((f) => rm(f, { force: true })));
  }
  const database = await openDatabase(model, file);
  /** @type {ReturnType<typeof devListener>} */ let listener;
  try {
    listener = devListener(model, createSqliteStore(model, database), handlerOptions);
    await beforeListen?.({ handle: listener.handle });
  } catch (e) { database.close(); throw e; }
  const server = http.createServer(listener.handler);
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
    async close() { listener.close(); server.closeAllConnections?.(); await new Promise((r) => server.close(() => r(undefined))); database.close(); },
  };
}
