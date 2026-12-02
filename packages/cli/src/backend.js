// @ts-check
/**
 * `xoong backend <model.json>`: a development backend made from the data model (ADR-0015).
 *
 * It serves exactly the operations of the OpenAPI document that `xoong model` writes, over SQLite, and follows
 * docs/backend-contract.md, so `xoong check-backend` passes on it and every screen works against it. It is for development:
 * it listens on 127.0.0.1, answers any origin, has no authentication, and keeps its data in a local file. The way out to a real
 * backend is the same OpenAPI document and SQL, checked with `xoong check-backend`.
 *
 * SQLite is `node:sqlite` (Node 22.13 or later), so the command adds no dependency. It is imported when the backend starts.
 */
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { snake, tableOf, validateModel, idKind, keyOf, targetField, targetColumn, ModelError } from './model.js';
import { generateSql, pathOf } from './model-generate.js';

/** @typedef {import('./model.js').Model} Model @typedef {import('./model.js').Field} Field */

export const MIN_NODE = [22, 13];
const MAX_BODY = 1024 * 1024;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
/** The live endpoint. Not `/events`, which would be the path of an entity named Event. */
export const STREAM_PATH = '/_events';

/** Throws a message that says what to do when `node:sqlite` is not there. */
export function assertNodeSqlite(version = process.versions.node) {
  const [major, minor] = version.split('.').map(Number);
  if (major < MIN_NODE[0] || (major === MIN_NODE[0] && minor < MIN_NODE[1])) {
    throw new ModelError(`xoong backend needs Node ${MIN_NODE.join('.')} or later for node:sqlite (this is Node ${version})`, 'Install a newer Node, or take generated/schema.sqlite.sql and openapi.json to a backend of your own.');
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The message for one value that does not fit its field, or '' when it does. */
function problemWith(/** @type {Field} */ f, /** @type {any} */ v, /** @type {Field} */ target = { type: 'integer' }) {
  if (v === null) return f.required ? 'is required' : '';
  switch (f.type) {
    case 'string':
      if (typeof v !== 'string') return 'must be a string';
      if (f.maxLength !== undefined && v.length > f.maxLength) return `must be at most ${f.maxLength} characters`;
      if (f.enum && !f.enum.includes(v)) return `must be one of ${f.enum.join(', ')}`;
      if (f.format === 'email' && !EMAIL.test(v)) return 'must be an email address';
      if (f.format === 'uri') { try { new URL(v); } catch { return 'must be a URL'; } }
      return '';
    case 'json': return '';
    case 'uuid': return typeof v === 'string' && UUID.test(v) ? '' : 'must be a uuid';
    case 'ref': return target.type === 'uuid' ? (typeof v === 'string' && UUID.test(v) ? '' : 'must be the uuid of a record') : target.type === 'integer' ? (Number.isInteger(v) && v > 0 ? '' : 'must be the id of a record (a whole number)') : problemWith(target, v);
    case 'integer':
      if (!Number.isInteger(v)) return 'must be a whole number';
      return f.enum && !f.enum.includes(v) ? `must be one of ${f.enum.join(', ')}` : '';
    case 'number': return typeof v === 'number' && Number.isFinite(v) ? '' : 'must be a number';
    case 'boolean': return typeof v === 'boolean' ? '' : 'must be true or false';
    case 'date': return typeof v === 'string' && DATE.test(v) && !Number.isNaN(Date.parse(v)) ? '' : 'must be a date as YYYY-MM-DD';
    case 'datetime': return typeof v === 'string' && v.includes('T') && !Number.isNaN(Date.parse(v)) ? '' : 'must be a date and time as ISO 8601';
    default: return '';
  }
}

class HttpError extends Error {
  /** @param {number} status @param {string} code @param {string} message @param {Record<string, string>} [fields] */
  constructor(status, code, message, fields) { super(message); this.status = status; this.code = code; this.fields = fields; }
}

/**
 * The request handler of a model over an open `node:sqlite` database, and the way to close what it holds.
 * Separate from the server so a test or a library can mount it anywhere.
 * @param {Model} model
 * @param {any} db  a `DatabaseSync`
 */
export function createBackendHandler(model, db) {
  const problems = validateModel(model);
  if (problems.length) throw new ModelError(`${problems[0].where}: ${problems[0].message}`, problems[0].fix);
  const entities = Object.entries(model.entities).map(([name, entity]) => ({
    name, path: pathOf(name, model), table: tableOf(model, name), kind: idKind(entity), keyed: keyOf(entity),
    fields: Object.entries(entity.fields).map(([key, field]) => ({ key, column: snake(key), field })),
  })).map((e) => ({
    ...e,
    // What names one record: `id`, or the key fields (a composite key has several). `field` says how a part of the path is read.
    ids: /** @type {{ name: string, column: string, field: Field }[]} */ (e.keyed
      ? e.keyed.map((k) => ({ name: k, column: snake(k), field: /** @type {Field} */ (e.fields.find((f) => f.key === k)?.field.type === 'ref' ? targetField(model, /** @type {string} */ (e.fields.find((f) => f.key === k)?.field.to)) : e.fields.find((f) => f.key === k)?.field) }))
      : [{ name: 'id', column: 'id', field: /** @type {Field} */ ({ type: e.kind === 'uuid' ? 'uuid' : 'integer' }) }]),
  }));
  const byPath = new Map(entities.map((e) => [e.path, e]));
  const byName = new Map(entities.map((e) => [e.name, e]));
  const refTarget = (/** @type {Field} */ f) => targetField(model, /** @type {string} */ (f.to)) ?? /** @type {Field} */ ({ type: 'integer' });
  /** A value as a field of this type reads it from a path or a query: undefined when it does not fit. */
  const parseValue = (/** @type {Field} */ field, /** @type {string} */ raw) => (field.type === 'integer' ? (/^\d+$/.test(raw) ? Number(raw) : undefined) : field.type === 'uuid' ? (UUID.test(raw) ? raw : undefined) : raw);
  /** The values that name a record, from the parts of the path; undefined when there are not as many, or one does not fit. */
  const parseIds = (/** @type {typeof entities[number]} */ e, /** @type {string[]} */ parts) => {
    if (parts.length !== e.ids.length) return undefined;
    const values = parts.map((part, i) => parseValue(e.ids[i].field, part));
    return values.includes(undefined) ? undefined : values;
  };
  const whereIds = (/** @type {typeof entities[number]} */ e) => e.ids.map((c) => `${q(c.column)} = ?`).join(' AND ');
  /** The id of a record in an event: the parts joined with a slash (the contract). */
  const eventId = (/** @type {typeof entities[number]} */ e, /** @type {Record<string, any>} */ record) => e.ids.map((c) => String(record[c.name])).join('/');
  const q = (/** @type {string} */ s) => `"${s}"`;
  /** @type {Set<import('node:http').ServerResponse>} */ const listeners = new Set();
  const emit = (/** @type {any} */ event) => { for (const res of listeners) res.write(`data: ${JSON.stringify(event)}\n\n`); };

  /** @param {typeof entities[number]} e @param {any} row */
  const toRecord = (e, row) => {
    /** @type {Record<string, any>} */ const out = e.keyed ? {} : { id: row.id };
    for (const { key, column, field } of e.fields) out[key] = row[column] === null || row[column] === undefined ? null : field.type === 'boolean' ? row[column] === 1 : field.type === 'json' ? JSON.parse(row[column]) : row[column];
    return out;
  };
  const toColumn = (/** @type {Field} */ field, /** @type {any} */ v) => (v === null ? null : field.type === 'boolean' ? (v ? 1 : 0) : field.type === 'json' ? JSON.stringify(v) : v);

  /** Checks a body against an entity. `partial` is an update: fields not sent stay as they are. */
  const checkBody = (/** @type {typeof entities[number]} */ e, /** @type {any} */ body, /** @type {boolean} */ partial) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'bad_request', 'The body must be a JSON object.');
    /** @type {Record<string, string>} */ const fields = {};
    const known = new Set(e.fields.map((f) => f.key));
    for (const k of Object.keys(body)) if (!known.has(k)) fields[k] = 'is not a field of ' + e.name;
    for (const { key, field } of e.fields) {
      if (e.keyed?.includes(key) && partial && key in body) { fields[key] = 'is the key of the record and cannot be changed'; continue; }
      if (!(key in body)) { if (!partial && (field.required || e.keyed?.includes(key)) && field.default === undefined) fields[key] = 'is required'; continue; }
      const msg = problemWith(field, body[key], refTarget(field));
      if (msg) fields[key] = msg;
      else if (field.type === 'ref' && body[key] !== null) {
        const target = byName.get(/** @type {string} */ (field.to));
        if (target && !db.prepare(`SELECT 1 FROM ${q(target.table)} WHERE ${q(targetColumn(model, target.name))} = ?`).get(refTarget(field).type === 'integer' ? Number(body[key]) : body[key])) fields[key] = `does not exist in ${target.name}`;
      }
    }
    if (Object.keys(fields).length) throw new HttpError(422, 'validation_failed', 'Some fields are not valid.', fields);
  };

  /** Runs a write; a unique constraint becomes a field message, as the contract asks for a 422. */
  const write = (/** @type {typeof entities[number]} */ e, /** @type {() => any} */ run) => {
    try { return run(); } catch (err) {
      const msg = String(/** @type {Error} */ (err).message);
      const m = /UNIQUE constraint failed: (.*)$/.exec(msg);
      if (m) {
        /** @type {Record<string, string>} */ const used = {};
        for (const part of m[1].split(',')) { const column = part.trim().split('.').pop(); const hit = e.fields.find((f) => f.column === column); used[hit ? hit.key : String(column)] = 'is already used'; }
        throw new HttpError(422, 'validation_failed', 'Some fields are not valid.', used);
      }
      throw err;
    }
  };

  const list = (/** @type {typeof entities[number]} */ e, /** @type {URLSearchParams} */ query) => {
    const intParam = (/** @type {string} */ name, /** @type {number} */ min, /** @type {number} */ max, /** @type {number} */ fallback) => {
      const raw = query.get(name);
      if (raw === null) return fallback;
      const n = Number(raw);
      if (!/^\d+$/.test(raw) || n < min || n > max) throw new HttpError(400, 'bad_request', `${name} must be a whole number from ${min} to ${max}.`);
      return n;
    };
    const limit = intParam('limit', 1, MAX_LIMIT, DEFAULT_LIMIT);
    const offset = intParam('offset', 0, Number.MAX_SAFE_INTEGER, 0);
    let order = e.ids.map((c) => q(c.column)).join(', ');
    const sort = query.get('sort');
    if (sort) {
      const desc = sort.startsWith('-');
      const name = desc ? sort.slice(1) : sort;
      const target = name === 'id' && !e.keyed ? { column: 'id' } : e.fields.find((f) => f.key === name && f.field.type !== 'json');
      if (!target) throw new HttpError(400, 'bad_request', `sort: "${name}" is not a field of ${e.name}.`);
      order = `${q(target.column)} ${desc ? 'DESC' : 'ASC'}, ${e.ids.map((c) => q(c.column)).join(', ')}`;
    }
    const where = [];
    /** @type {any[]} */ const args = [];
    for (const { key, column, field } of e.fields) {
      if (!(field.enum || field.type === 'boolean' || field.type === 'ref') || !query.has(key)) continue;
      const raw = /** @type {string} */ (query.get(key));
      if (field.type === 'boolean') {
        if (raw !== 'true' && raw !== 'false') throw new HttpError(400, 'bad_request', `${key} must be true or false.`);
        args.push(raw === 'true' ? 1 : 0);
      } else if (field.type === 'ref') {
        const value = parseValue(refTarget(field), raw);
        if (value === undefined) throw new HttpError(400, 'bad_request', `${key} must be the id of a ${field.to}.`);
        args.push(value);
      } else {
        const value = field.type === 'integer' ? Number(raw) : raw;
        if (!field.enum?.includes(/** @type {never} */ (value))) throw new HttpError(400, 'bad_request', `${key} must be one of ${field.enum?.join(', ')}.`);
        args.push(value);
      }
      where.push(`${q(column)} = ?`);
    }
    const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS n FROM ${q(e.table)}${clause}`).get(...args).n;
    const rows = db.prepare(`SELECT * FROM ${q(e.table)}${clause} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, limit, offset);
    return { items: rows.map((/** @type {any} */ r) => toRecord(e, r)), total };
  };

  const find = (/** @type {typeof entities[number]} */ e, /** @type {string[]} */ parts) => {
    const values = parseIds(e, parts);
    const row = values ? db.prepare(`SELECT * FROM ${q(e.table)} WHERE ${whereIds(e)}`).get(...values) : undefined;
    if (!row) throw new HttpError(404, 'not_found', `${e.name} ${parts.join('/')} does not exist.`);
    return row;
  };

  const create = (/** @type {typeof entities[number]} */ e, /** @type {any} */ body) => {
    checkBody(e, body, false);
    const given = e.fields.filter((f) => f.key in body);
    const newId = !e.keyed && e.kind === 'uuid' ? randomUUID() : undefined;
    const columns = [...(newId ? ['id'] : []), ...given.map((f) => f.column)];
    const sql = columns.length
      ? `INSERT INTO ${q(e.table)} (${columns.map(q).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
      : `INSERT INTO ${q(e.table)} DEFAULT VALUES`;
    const info = write(e, () => db.prepare(sql).run(...(newId ? [newId] : []), ...given.map((f) => toColumn(f.field, body[f.key]))));
    const where = e.keyed ? whereIds(e) : '"id" = ?';
    const values = e.keyed ? e.ids.map((c) => body[c.name]) : [newId ?? Number(info.lastInsertRowid)];
    const record = toRecord(e, db.prepare(`SELECT * FROM ${q(e.table)} WHERE ${where}`).get(...values.map((v, i) => (e.ids[i].field.type === 'integer' ? Number(v) : v))));
    emit({ type: 'resync' });
    return record;
  };

  const update = (/** @type {typeof entities[number]} */ e, /** @type {string[]} */ parts, /** @type {any} */ body) => {
    const before = toRecord(e, find(e, parts));
    checkBody(e, body, true);
    const given = e.fields.filter((f) => f.key in body);
    const values = /** @type {any[]} */ (parseIds(e, parts));
    if (given.length) write(e, () => db.prepare(`UPDATE ${q(e.table)} SET ${given.map((f) => `${q(f.column)} = ?`).join(', ')} WHERE ${whereIds(e)}`).run(...given.map((f) => toColumn(f.field, body[f.key])), ...values));
    const after = toRecord(e, find(e, parts));
    for (const { key } of given) if (JSON.stringify(after[key]) !== JSON.stringify(before[key])) emit({ type: 'patch', entity: e.name, id: eventId(e, after), path: `/${key}`, value: after[key] });
    return after;
  };

  const remove = (/** @type {typeof entities[number]} */ e, /** @type {string[]} */ parts) => {
    find(e, parts);
    try { db.prepare(`DELETE FROM ${q(e.table)} WHERE ${whereIds(e)}`).run(.../** @type {any[]} */ (parseIds(e, parts))); } catch (err) {
      if (/FOREIGN KEY constraint failed/.test(String(/** @type {Error} */ (err).message))) throw new HttpError(409, 'conflict', `${e.name} ${parts.join('/')} is still used by another record, so it cannot be deleted.`);
      throw err;
    }
    emit({ type: 'resync' });
  };

  const readJson = (/** @type {import('node:http').IncomingMessage} */ req) => new Promise((resolve, reject) => {
    let size = 0;
    /** @type {Buffer[]} */ const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new HttpError(413, 'too_large', 'The body is larger than 1 MB.')); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new HttpError(400, 'bad_request', 'The body is not valid JSON.')); }
    });
    req.on('error', reject);
  });

  /** @type {http.RequestListener} */
  const handler = async (req, res) => {
    /** @param {number} status @param {any} [body] */
    const send = (status, body) => {
      const text = body === undefined ? '' : JSON.stringify(body);
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS', 'access-control-allow-headers': 'content-type, authorization', 'cache-control': 'no-store' });
      res.end(text);
    };
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const method = req.method ?? 'GET';
      if (method === 'OPTIONS') return send(204);
      if (url.pathname === STREAM_PATH && method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'access-control-allow-origin': '*' });
        res.write(': connected\n\n');
        listeners.add(res);
        const beat = setInterval(() => res.write(': keep-alive\n\n'), 25000);
        beat.unref();
        res.on('close', () => { clearInterval(beat); listeners.delete(res); });
        return;
      }
      const segments = url.pathname.replace(/\/+$/, '').split('/');
      const e = byPath.get(segments.slice(0, 2).join('/'));
      if (!e || segments[0] !== '' || (segments.length > 2 && segments.length !== 2 + e.ids.length)) throw new HttpError(404, 'not_found', `No operation for ${method} ${url.pathname}.`);
      const id = segments.length > 2 ? segments.slice(2).map(decodeURIComponent) : undefined;
      if (id === undefined) {
        if (method === 'GET') return send(200, list(e, url.searchParams));
        if (method === 'POST') return send(201, create(e, await readJson(req)));
      } else {
        if (method === 'GET') return send(200, toRecord(e, find(e, id)));
        if (method === 'PATCH') return send(200, update(e, id, await readJson(req)));
        if (method === 'DELETE') { remove(e, id); return send(204); }
      }
      throw new HttpError(405, 'method_not_allowed', `${method} is not allowed on ${url.pathname}.`);
    } catch (err) {
      if (err instanceof HttpError) return send(err.status, { error: { code: err.code, message: err.message, ...(err.fields ? { fields: err.fields } : {}) } });
      console.error('xoong backend:', err);
      send(500, { error: { code: 'internal', message: 'Something went wrong in the development backend; see its console.' } });
    }
  };

  return { handler, close() { for (const res of listeners) res.end(); listeners.clear(); } };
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
    // A column the model no longer has is left alone, unless it would now refuse every insert.
    const known = new Set(['id', ...Object.keys(entity.fields).map(snake)]);
    const blocking = columns.filter((/** @type {any} */ c) => !known.has(c.name) && c.notnull && c.dflt_value === null).map((/** @type {any} */ c) => c.name);
    if (stuck.length || blocking.length) {
      db.close();
      const what = stuck.length ? `has no column ${stuck.join(', ')} and SQLite cannot add it to a table (it is unique, defaults to "now", or is required with no default)` : `still has the required column ${blocking.join(', ')} that the model no longer has`;
      throw new ModelError(`${file}: table ${table} ${what}`, 'The development backend adds simple new columns by itself and does not migrate the rest. Start with --reset to make the database again (its data is lost).');
    }
  }
  return db;
}

/**
 * Starts the development backend of a model.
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
  const { handler, close } = createBackendHandler(model, database);
  const server = http.createServer(handler);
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
    async close() { close(); server.closeAllConnections?.(); await new Promise((r) => server.close(() => r(undefined))); database.close(); },
  };
}
