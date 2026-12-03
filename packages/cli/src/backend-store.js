// @ts-check
/**
 * Two stores for the backend rules (ADR-0017): one in memory, one over a `node:sqlite` database. A store only reads and writes rows;
 * an app with its own database writes the same five methods (and `transaction` when it can) over it.
 */
import { snake, tableOf, idKind, keyOf, targetField, ModelError } from './model.js';
import { BackendError, SINGLETON_ID, keyString, keyParts } from './backend-rules.js';

/** @typedef {import('./model.js').Model} Model @typedef {import('./model.js').Field} Field @typedef {import('./backend-rules.js').BackendStore} BackendStore */

const isJsonField = (/** @type {Field} */ f) => f.type === 'json' || f.type === 'object' || f.type === 'list';
const needModel = (/** @type {any} */ model, /** @type {string} */ name) => {
  if (!model?.entities) throw new ModelError(`${name} needs the model`, `Pass it: ${name}(model${name === 'createSqliteStore' ? ', db' : ''}). It says how each entity names its rows.`);
};

/**
 * Rows in memory, for tests, prototypes and small tools. Integer ids count up per entity; `transaction` puts every table back when its function throws.
 * @param {Model} model
 * @returns {BackendStore}
 */
export function createMemoryStore(model) {
  needModel(model, 'createMemoryStore');
  /** @type {Map<string, Map<string, Record<string, any>>>} */ let tables = new Map();
  /** @type {Map<string, number>} */ let counters = new Map();
  const table = (/** @type {string} */ entity) => {
    if (!model.entities[entity]) throw new Error(`${entity} is not an entity of the model.`);
    if (!tables.has(entity)) tables.set(entity, new Map());
    return /** @type {Map<string, Record<string, any>>} */ (tables.get(entity));
  };
  const keyOfRow = (/** @type {string} */ entity, /** @type {Record<string, any>} */ row) => {
    const e = model.entities[entity];
    if (e.singleton) return SINGLETON_ID;
    const key = keyOf(e);
    return key ? keyString(key.map((k) => row[k])) : String(row.id);
  };
  return {
    list: (entity) => [...table(entity).values()].map((r) => structuredClone(r)),
    get: (entity, id) => structuredClone(table(entity).get(String(id)) ?? null),
    insert(entity, row) {
      const copy = structuredClone(row);
      const e = model.entities[entity];
      if (!e.singleton && !keyOf(e) && idKind(e) === 'integer') {
        const last = Math.max(counters.get(entity) ?? 0, ...[...table(entity).values()].map((r) => Number(r.id) || 0));
        if (copy.id === undefined) copy.id = last + 1;
        counters.set(entity, Math.max(last, Number(copy.id)));
      }
      table(entity).set(keyOfRow(entity, copy), copy);
      return structuredClone(copy);
    },
    update(entity, id, row) {
      if (!table(entity).has(String(id))) return null;
      table(entity).set(String(id), structuredClone(row));
      return structuredClone(row);
    },
    remove: (entity, id) => table(entity).delete(String(id)),
    async transaction(fn) {
      const saved = { tables: structuredClone(tables), counters: new Map(counters) };
      try { return await fn(); } catch (err) { tables = saved.tables; counters = saved.counters; throw err; }
    },
  };
}

/**
 * The rows of a model in a `node:sqlite` database (`DatabaseSync`), with the tables `xoong model` writes (see `openDatabase`). An error of a
 * constraint of the database comes back as the error of the rules: a unique column is a 422 on that field, a foreign key a 409.
 * @param {Model} model
 * @param {any} db  a `DatabaseSync`
 * @returns {BackendStore}
 */
export function createSqliteStore(model, db) {
  needModel(model, 'createSqliteStore');
  const q = (/** @type {string} */ s) => `"${s}"`;
  const metas = new Map(Object.entries(model.entities).map(([name, entity]) => {
    const keyed = keyOf(entity);
    const fields = Object.entries(entity.fields).map(([key, field]) => ({ key, column: snake(key), field }));
    if (entity.softDelete && !entity.fields.deletedAt) fields.push({ key: 'deletedAt', column: 'deleted_at', field: { type: 'datetime' } });
    const ids = entity.singleton ? [{ name: 'id', column: 'id', field: /** @type {Field} */ ({ type: 'integer' }) }]
      : keyed ? keyed.map((k) => { const f = entity.fields[k]; return { name: k, column: snake(k), field: /** @type {Field} */ (f.type === 'ref' && f.to ? targetField(model, f.to) : f) }; })
        : [{ name: 'id', column: 'id', field: /** @type {Field} */ ({ type: idKind(entity) === 'uuid' ? 'uuid' : 'integer' }) }];
    return [name, { table: tableOf(model, name), keyed, singleton: Boolean(entity.singleton), fields, ids }];
  }));
  const metaOf = (/** @type {string} */ entity) => {
    const meta = metas.get(entity);
    if (!meta) throw new Error(`${entity} is not an entity of the model.`);
    return meta;
  };
  const idValues = (/** @type {any} */ meta, /** @type {any} */ id) => {
    if (meta.singleton) return [1];
    const parts = meta.ids.length === 1 ? [id] : keyParts(id);
    return meta.ids.map((/** @type {any} */ c, /** @type {number} */ i) => (c.field.type === 'integer' ? Number(parts[i]) : parts[i]));
  };
  const where = (/** @type {any} */ meta) => meta.ids.map((/** @type {any} */ c) => `${q(c.column)} = ?`).join(' AND ');
  const toRecord = (/** @type {any} */ meta, /** @type {any} */ raw) => {
    if (!raw) return null;
    /** @type {Record<string, any>} */ const out = meta.keyed || meta.singleton ? {} : { id: raw.id };
    for (const { key, column, field } of meta.fields) {
      const v = raw[column];
      out[key] = v === null || v === undefined ? null : field.type === 'boolean' ? v === 1 : isJsonField(field) ? JSON.parse(v) : v;
    }
    return out;
  };
  const toColumn = (/** @type {Field} */ f, /** @type {any} */ v) => (v === null || v === undefined ? null : f.type === 'boolean' ? (v ? 1 : 0) : isJsonField(f) ? JSON.stringify(v) : v);
  const select = (/** @type {any} */ meta, /** @type {any[]} */ ids) => toRecord(meta, db.prepare(`SELECT * FROM ${q(meta.table)} WHERE ${where(meta)}`).get(...ids));
  /** A constraint of the database, said the way the rules say it. */
  const run = (/** @type {any} */ meta, /** @type {'write' | 'remove'} */ kind, /** @type {() => any} */ fn) => {
    try { return fn(); } catch (err) {
      const message = String(/** @type {any} */ (err)?.message ?? '');
      const unique = /UNIQUE constraint failed: (.+)$/.exec(message);
      if (unique) {
        const columns = unique[1].split(',').map((c) => c.trim().split('.').pop());
        const keys = columns.map((c) => meta.fields.find((/** @type {any} */ f) => f.column === c)?.key ?? c);
        throw new BackendError(422, 'Some fields are not valid.', keys.map((k) => ({ pointer: k, detail: 'is already used' })));
      }
      if (/FOREIGN KEY constraint failed/.test(message)) throw new BackendError(kind === 'remove' ? 409 : 422, kind === 'remove' ? 'The record is still used by another record, so it cannot be deleted.' : 'A reference points at a record that does not exist.');
      if (/CHECK constraint failed/.test(message)) throw new BackendError(422, `A value does not fit a constraint of the table ${meta.table}.`);
      throw err;
    }
  };
  let depth = 0;
  return {
    list: (entity) => { const meta = metaOf(entity); return db.prepare(`SELECT * FROM ${q(meta.table)}`).all().map((/** @type {any} */ r) => toRecord(meta, r)); },
    get: (entity, id) => { const meta = metaOf(entity); return select(meta, idValues(meta, id)); },
    insert(entity, row) {
      const meta = metaOf(entity);
      const cols = meta.singleton || (!meta.keyed && row.id !== undefined) ? ['id'] : [];
      const vals = cols.length ? [meta.singleton ? 1 : row.id] : [];
      for (const { key, column, field } of meta.fields) if (row[key] !== undefined) { cols.push(column); vals.push(toColumn(field, row[key])); }
      const info = run(meta, 'write', () => db.prepare(cols.length ? `INSERT INTO ${q(meta.table)} (${cols.map(q).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})` : `INSERT INTO ${q(meta.table)} DEFAULT VALUES`).run(...vals));
      const ids = meta.singleton ? [1] : meta.keyed ? meta.ids.map((/** @type {any} */ c) => row[c.name]) : [row.id ?? Number(info.lastInsertRowid)];
      return /** @type {Record<string, any>} */ (select(meta, ids));
    },
    update(entity, id, row) {
      const meta = metaOf(entity);
      const ids = idValues(meta, id);
      if (!db.prepare(`SELECT 1 FROM ${q(meta.table)} WHERE ${where(meta)}`).get(...ids)) return null;
      const cols = meta.fields.filter((/** @type {any} */ f) => f.key in row && !meta.keyed?.includes(f.key));
      if (cols.length) run(meta, 'write', () => db.prepare(`UPDATE ${q(meta.table)} SET ${cols.map((/** @type {any} */ f) => `${q(f.column)} = ?`).join(', ')} WHERE ${where(meta)}`).run(...cols.map((/** @type {any} */ f) => toColumn(f.field, row[f.key])), ...ids));
      return select(meta, ids);
    },
    remove(entity, id) {
      const meta = metaOf(entity);
      return run(meta, 'remove', () => db.prepare(`DELETE FROM ${q(meta.table)} WHERE ${where(meta)}`).run(...idValues(meta, id))).changes > 0;
    },
    async transaction(fn) {
      if (depth) return fn();
      db.exec('BEGIN IMMEDIATE');
      depth = 1;
      try { const result = await fn(); db.exec('COMMIT'); return result; } catch (err) { try { db.exec('ROLLBACK'); } catch { /* no transaction left to undo */ } throw err; } finally { depth = 0; }
    },
  };
}
