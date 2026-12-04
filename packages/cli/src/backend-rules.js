// @ts-check
/**
 * The backend rules of a model (ADR-0017): what follows from the model and the backend contract, in one place, over any store.
 * Validation, unique, references and `onDelete`, ids and timestamps, soft delete, singletons, lists (filters, `q`, `sort`, `counts`),
 * and the named writes of the model. No HTTP here (see backend-handler.js) and no business rules: those are the app's, in its hooks.
 *
 * Writes run one at a time, each in `store.transaction` when the store has one; otherwise what a failed write already changed is undone.
 */
import { randomUUID } from 'node:crypto';
import { snake, idKind, keyOf, targetField, PLACEHOLDER } from './model.js';
import { pathOf } from './model-generate.js';
import { fieldProblems, isPlainObject, UUID } from './model-values.js';

/**
 * @typedef {import('./model.js').Model} Model @typedef {import('./model.js').Field} Field
 * @typedef {import('./model.js').ActionDef} ActionDef @typedef {import('./model.js').BulkActionDef} BulkActionDef
 * @typedef {{ pointer: string, detail: string }} ProblemError
 * @typedef {Record<string, any>} Row
 *
 * @typedef {object} BackendStore  reads and writes rows; knows nothing of the rules
 * @property {(entity: string) => Row[] | Promise<Row[]>} list  every row of the entity
 * @property {(entity: string, id: any) => Row | null | undefined | Promise<Row | null | undefined>} get  `id` is the id, the key (parts joined with /), or "singleton"
 * @property {(entity: string, row: Row) => Row | Promise<Row>} insert  the written row; an integer id is the store's to give when the row has none
 * @property {(entity: string, id: any, row: Row) => Row | null | undefined | Promise<Row | null | undefined>} update  `row` is the whole record
 * @property {(entity: string, id: any) => boolean | Promise<boolean>} remove
 * @property {<T>(fn: () => Promise<T>) => Promise<T>} [transaction]  the writes of `fn` commit together, or none do
 *
 * @typedef {object} BackendDb  the rules without HTTP, for hooks: every write is validated and checked like a request (the hooks themselves do not run again)
 * @property {(entity: string) => Promise<Row[]>} list  the live records
 * @property {(entity: string, id: any) => Promise<Row | null>} get
 * @property {(entity: string, body: Row) => Promise<Row>} insert
 * @property {(entity: string, id: any, patch: Row) => Promise<Row>} update
 * @property {(entity: string, id: any) => Promise<void>} remove
 *
 * @typedef {object} BackendHooks
 * @property {(args: { entity: string, action: string, body: Row, current: Row | null, context: any }) => Row | void | Promise<Row | void>} [beforeWrite]
 *   before every write: create, update, delete, a named write (its name) and every record of a bulk write. Return a new body, or throw a field error.
 * @property {(args: { entity: string, action: string, record: Row | null, previous: Row | null, context: any, db: BackendDb }) => void | Promise<void>} [afterWrite]
 *   after the write, in the same transaction: a throw undoes it. Writes to other records go through `db`.
 * @property {(args: { entity: string, request: Request, context: any }) => Response | Row | Promise<Response | Row>} [upload]
 *   only for an entity with "upload": true; return the fields of the record to write, or a Response of your own.
 */

export const SINGLETON_ID = 'singleton';
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
/** Written by the backend, never taken from a request. */
const SYSTEM_FIELDS = new Set(['id', 'createdAt', 'updatedAt', 'deletedAt']);
const UNSORTABLE = new Set(['json', 'object', 'list']);
const same = (/** @type {any} */ a, /** @type {any} */ b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** An error with an HTTP status and field messages (RFC 9457 pointers). Hooks throw it, or any error with `status` and `errors` or `fields`. */
export class BackendError extends Error {
  /** @param {number} status @param {string} detail @param {ProblemError[] | Record<string, string>} [errors] */
  constructor(status, detail, errors) {
    super(detail);
    this.name = 'BackendError';
    this.status = status;
    this.detail = detail;
    /** @type {ProblemError[] | undefined} */
    this.errors = Array.isArray(errors) ? errors.map((e) => ({ pointer: toPointer(e.pointer), detail: String(e.detail) }))
      : isPlainObject(errors) ? Object.entries(/** @type {Record<string, string>} */ (errors)).map(([k, v]) => ({ pointer: toPointer(k), detail: String(v) })) : undefined;
  }
}
/** `slug`, `/slug`, `title.en` and `#/title/en` all name the same field. */
export const toPointer = (/** @type {any} */ key) => { const s = String(key ?? ''); return s.startsWith('#/') ? s : `#/${s.replace(/^\/+/, '').replaceAll('.', '/')}`; };
/** The store key of a composite record: each part encoded, so a part that holds a "/" cannot be taken for two. */
export const keyString = (/** @type {any[]} */ parts) => parts.map((p) => encodeURIComponent(String(p))).join('/');
export const keyParts = (/** @type {string} */ key) => String(key).split('/').map((p) => { try { return decodeURIComponent(p); } catch { return p; } });

/** The defaults of an object's fields, filled in wherever the object is given (recursively): what the model says is there when it is not sent. */
const withDefaults = (/** @type {Field} */ f, /** @type {any} */ v) => {
  if (f.type !== 'object' || !f.fields || !isPlainObject(v)) return v;
  const out = { ...v };
  for (const [k, sub] of Object.entries(f.fields)) {
    if (out[k] === undefined && sub.default !== undefined) out[k] = sub.default === 'now' ? undefined : structuredClone(sub.default);
    if (out[k] !== undefined) out[k] = withDefaults(sub, out[k]);
  }
  return out;
};
const invalid = (/** @type {ProblemError[]} */ errors) => new BackendError(422, errors.length === 1 ? `${errors[0].pointer.slice(2)} ${errors[0].detail}` : 'Some fields are not valid.', errors);

const readPath = (/** @type {any} */ obj, /** @type {string} */ path) => path.split('.').reduce((cur, part) => (cur !== null && typeof cur === 'object' && Object.hasOwn(cur, part) ? cur[part] : undefined), obj);

function matchesSearch(/** @type {any} */ value, /** @type {string} */ needle) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'object') return Object.values(value).some((v) => matchesSearch(v, needle));
  return String(value).toLowerCase().includes(needle);
}

/** Nulls first, like SQLite. */
function compare(/** @type {any} */ a, /** @type {any} */ b) {
  if (a === null || a === undefined) return b === null || b === undefined ? 0 : -1;
  if (b === null || b === undefined) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

/**
 * The rules of a model over a store. `createBackendHandler` puts HTTP around it.
 * @param {Model} model @param {BackendStore} store @param {{ hooks?: BackendHooks, onEvent?: (event: any) => void }} [options]
 */
export function createRules(model, store, { hooks = {}, onEvent = () => {} } = {}) {
  const entities = Object.entries(model.entities).map(([name, entity]) => {
    const keyed = keyOf(entity);
    const fields = Object.entries(entity.fields).map(([key, field]) => ({ key, field }));
    if (entity.softDelete && !entity.fields.deletedAt) fields.push({ key: 'deletedAt', field: { type: 'datetime' } });
    const ids = entity.singleton ? []
      : keyed ? keyed.map((k) => { const f = entity.fields[k]; return { name: k, field: /** @type {Field} */ (f.type === 'ref' && f.to ? targetField(model, f.to) : f) }; })
        : [{ name: 'id', field: /** @type {Field} */ ({ type: idKind(entity) === 'uuid' ? 'uuid' : 'integer' }) }];
    const slugs = (/** @type {Record<string, any> | undefined} */ defs) => new Map(Object.entries(defs ?? {}).map(([n, def]) => [snake(n).replaceAll('_', '-'), { name: n, def }]));
    return {
      name, entity, keyed, ids, fields, path: pathOf(name, model), uuid: !keyed && idKind(entity) === 'uuid',
      fieldMap: new Map(fields.map((f) => [f.key, f.field])),
      singleton: Boolean(entity.singleton), softDelete: Boolean(entity.softDelete), unique: entity.unique ?? [],
      actions: /** @type {Map<string, { name: string, def: ActionDef }>} */ (slugs(entity.actions)),
      bulk: /** @type {Map<string, { name: string, def: BulkActionDef }>} */ (slugs(entity.bulk)),
    };
  });
  /** @typedef {typeof entities[number]} Meta */
  const byName = new Map(entities.map((e) => [e.name, e]));
  const metaOf = (/** @type {string} */ name) => {
    const e = byName.get(name);
    if (!e) throw new BackendError(500, `${name} is not an entity of the model.`);
    return e;
  };
  const refTarget = (/** @type {Field} */ f) => /** @type {Field} */ (targetField(model, /** @type {string} */ (f.to)) ?? { type: 'integer' });
  const dependents = (/** @type {string} */ target) => entities.flatMap((child) => child.fields
    .filter(({ field }) => field.type === 'ref' && field.to === target)
    .map(({ key, field }) => ({ child, key, onDelete: field.onDelete ?? 'restrict' })));

  /** How the store names a row: its id, its key (parts joined with /) or "singleton". */
  const storeKey = (/** @type {Meta} */ e, /** @type {Row} */ row) => (e.singleton ? SINGLETON_ID : e.ids.length === 1 ? row[e.ids[0].name] : keyString(e.ids.map((c) => row[c.name])));
  const eventId = (/** @type {Meta} */ e, /** @type {Row} */ row) => String(storeKey(e, row));
  const live = (/** @type {Meta} */ e, /** @type {Row | null | undefined} */ row) => Boolean(row) && !(e.softDelete && row?.deletedAt != null);
  const pub = (/** @type {Meta} */ e, /** @type {Row} */ row) => {
    /** @type {Row} */ const out = e.singleton || e.keyed ? {} : { id: row.id };
    for (const { key } of e.fields) out[key] = row[key] === undefined ? null : structuredClone(row[key]);
    return out;
  };
  const strip = (/** @type {Row} */ body) => Object.fromEntries(Object.entries(body).filter(([k]) => !SYSTEM_FIELDS.has(k)));
  const defaultOf = (/** @type {Field} */ f, /** @type {string} */ now) => (f.default === undefined ? null : f.default === 'now' && (f.type === 'date' || f.type === 'datetime') ? (f.type === 'date' ? now.slice(0, 10) : now) : structuredClone(f.default));

  /** A value of a path or a query as a field of this type reads it; undefined when it does not fit. */
  const parse = (/** @type {Field} */ f, /** @type {string} */ raw) => (f.type === 'integer' ? (/^\d+$/.test(raw) ? Number(raw) : undefined) : f.type === 'uuid' ? (UUID.test(raw) ? raw : undefined) : raw);
  /** The store key named by the parts of a path or by one id value (composite keys: parts joined with /). */
  const keyFrom = (/** @type {Meta} */ e, /** @type {any} */ id) => {
    const parts = Array.isArray(id) ? id.map(String) : e.ids.length > 1 ? keyParts(id) : [String(id)];
    const values = parts.length === e.ids.length ? parts.map((p, i) => parse(e.ids[i].field, p)) : [undefined];
    if (values.includes(undefined)) throw new BackendError(404, `${e.name} ${parts.join('/')} does not exist.`);
    return values.length === 1 ? values[0] : keyString(values);
  };

  // ---- writes: one at a time, in a transaction (or undone by hand), events sent after the commit ----

  /** @type {{ undo: (() => Promise<any>)[], events: any[] } | null} */ let tx = null;
  let queue = Promise.resolve();
  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  const write = (fn) => {
    const job = queue.then(async () => {
      tx = { undo: [], events: [] };
      const mine = tx;
      /** @type {T} */ let result;
      try {
        result = store.transaction ? await store.transaction(fn) : await fn();
      } catch (err) {
        if (!store.transaction) for (const undo of mine.undo.reverse()) await undo().catch(() => {});
        throw err;
      } finally { tx = null; }
      // The write is committed: a listener that throws must not turn it into an error (nor undo it).
      const resync = mine.events.some((ev) => ev.type === 'resync');
      for (const ev of resync ? [{ type: 'resync' }] : mine.events) {
        try { onEvent(ev); } catch (err) { console.error('xoong backend: onEvent threw:', err); }
      }
      return result;
    });
    queue = job.then(() => {}, () => {});
    return job;
  };
  const emit = (/** @type {any} */ ev) => tx?.events.push(ev);
  const insertRow = async (/** @type {Meta} */ e, /** @type {Row} */ row) => {
    const saved = await store.insert(e.name, row);
    tx?.undo.push(() => Promise.resolve(store.remove(e.name, storeKey(e, saved))));
    return saved;
  };
  const updateRow = async (/** @type {Meta} */ e, /** @type {any} */ key, /** @type {Row} */ row, /** @type {Row} */ previous) => {
    const saved = await store.update(e.name, key, row);
    if (!saved) throw new BackendError(404, `${e.name} ${key} does not exist.`);
    tx?.undo.push(() => Promise.resolve(store.update(e.name, key, previous)));
    return saved;
  };
  const removeRow = async (/** @type {Meta} */ e, /** @type {any} */ key, /** @type {Row} */ previous) => {
    if (await store.remove(e.name, key)) tx?.undo.push(() => Promise.resolve(store.insert(e.name, previous)));
  };

  // ---- reading ----

  const find = async (/** @type {Meta} */ e, /** @type {any} */ id, deleted = false) => {
    const key = keyFrom(e, id);
    const row = await store.get(e.name, key);
    if (!row || (!deleted && !live(e, row))) throw new BackendError(404, `${e.name} ${Array.isArray(id) ? id.join('/') : id} does not exist.`);
    return { row, key };
  };
  const singletonRow = async (/** @type {Meta} */ e, /** @type {string} */ now) => {
    const row = await store.get(e.name, SINGLETON_ID);
    if (row) return { row, stored: true };
    return { row: Object.fromEntries(e.fields.map(({ key, field }) => [key, defaultOf(field, now)])), stored: false };
  };

  // ---- checking ----

  /** The fields of a request body that it may not have: unknown ones, written by the backend, or the key on a change. */
  const bodyProblems = (/** @type {Meta} */ e, /** @type {any} */ body, /** @type {boolean} */ change) => {
    if (!isPlainObject(body)) throw new BackendError(400, 'The body must be a JSON object.');
    /** @type {ProblemError[]} */ const errors = [];
    for (const k of Object.keys(body)) {
      if (!e.fieldMap.has(k) || SYSTEM_FIELDS.has(k)) errors.push({ pointer: `#/${k}`, detail: `is not a field of ${e.name}` });
      else if (change && e.keyed?.includes(k)) errors.push({ pointer: `#/${k}`, detail: 'is the key of the record and cannot be changed' });
    }
    return errors;
  };
  /** Every field that is new or changed (all of them for a new record): its type and constraints, and that a reference points at a live record. */
  const checkRow = async (/** @type {Meta} */ e, /** @type {Row} */ row, /** @type {Row | null} */ previous, /** @type {ProblemError[]} */ errors = []) => {
    for (const { key, field } of e.fields) {
      if (field.type === 'object' && row[key] !== undefined) row[key] = withDefaults(field, row[key]);
      if (key === 'createdAt' || key === 'updatedAt' || errors.some((x) => x.pointer === `#/${key}`) || (previous && same(row[key], previous[key]))) continue;
      const before = errors.length;
      if (e.keyed?.includes(key) && (row[key] === null || row[key] === undefined)) { errors.push({ pointer: `#/${key}`, detail: 'is required' }); continue; }
      if (e.keyed?.includes(key) && field.type === 'integer' && !(Number.isInteger(row[key]) && row[key] > 0)) { errors.push({ pointer: `#/${key}`, detail: 'must be a whole number above 0' }); continue; }
      if (e.keyed?.includes(key) && field.type === 'string' && row[key] === '') { errors.push({ pointer: `#/${key}`, detail: 'must not be empty' }); continue; }
      fieldProblems(field, row[key], `#/${key}`, errors, field.type === 'ref' ? refTarget(field) : undefined);
      if (errors.length === before && field.type === 'ref' && row[key] !== null && row[key] !== undefined) {
        const target = metaOf(/** @type {string} */ (field.to));
        if (!live(target, await store.get(target.name, row[key]))) errors.push({ pointer: `#/${key}`, detail: `does not exist in ${field.to}` });
      }
    }
    if (errors.length) throw invalid(errors);
  };
  /**
   * The key, `unique` fields and `unique` lists of a record against the other rows (soft-deleted ones too, like the unique index in SQL).
   * `planned` holds the other rows of the same bulk write as they will be.
   */
  const checkUnique = async (/** @type {Meta} */ e, /** @type {Row} */ row, /** @type {Row | null} */ previous, /** @type {Map<string, Row>} */ planned = new Map()) => {
    if (e.singleton) return;
    const touched = (/** @type {string[]} */ cols) => !previous || cols.some((k) => !same(row[k], previous[k]));
    const sets = [...(e.keyed && !previous ? [e.keyed] : []), ...e.fields.filter(({ field }) => field.unique).map(({ key }) => [key]), ...e.unique]
      .filter((cols) => touched(cols) && !cols.some((k) => row[k] === null || row[k] === undefined));
    if (!sets.length) return;
    const own = previous ? String(storeKey(e, previous)) : null;
    // The stored state of every other record, and the new state of the others in the batch. A value a batch record holds now counts too, so a
    // bulk write cannot move a value onto a record that still holds it (a swap), whatever order the rows are written in.
    const others = [...(await store.list(e.name)).filter((r) => String(storeKey(e, r)) !== own), ...[...planned].filter(([k]) => k !== own).map(([, r]) => r)];
    /** @type {Set<string>} */ const used = new Set();
    for (const cols of sets) {
      if (others.some((r) => cols.every((k) => same(r[k], row[k])))) cols.forEach((k) => used.add(k));
    }
    if (used.size) throw invalid([...used].map((k) => ({ pointer: `#/${k}`, detail: 'is already used' })));
  };

  // ---- named writes ----

  /** The value of a named write: "now", a field of the record ("{slug}", "{slug}-copy") or of the body ("{body.status}"). */
  const resolve = (/** @type {any} */ value, /** @type {Field | undefined} */ field, /** @type {{ current: Row, body: Row, now: string }} */ vars, /** @type {ProblemError[]} */ missing) => {
    if (value === 'now' && (field?.type === 'date' || field?.type === 'datetime')) return field.type === 'date' ? vars.now.slice(0, 10) : vars.now;
    if (typeof value === 'string') {
      const lookup = (/** @type {string} */ path) => {
        const v = path.startsWith('body.') ? readPath(vars.body, path.slice(5)) : readPath(vars.current, path);
        if (v === undefined && path.startsWith('body.') && !missing.some((m) => m.pointer === toPointer(path.slice(5)))) missing.push({ pointer: toPointer(path.slice(5)), detail: 'is required' });
        return v;
      };
      const exact = /^\{([^{}]+)\}$/.exec(value);
      if (exact) return structuredClone(lookup(exact[1]) ?? null);
      return value.replace(PLACEHOLDER, (_, path) => String(lookup(path) ?? ''));
    }
    if (Array.isArray(value)) return value.map((v) => resolve(v, field?.items, vars, missing));
    if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, field?.fields?.[k], vars, missing)]));
    return value;
  };
  const resolveAll = (/** @type {Meta} */ e, /** @type {Row} */ values, /** @type {{ current: Row, body: Row, now: string }} */ vars) => {
    /** @type {ProblemError[]} */ const missing = [];
    const out = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, resolve(v, e.fieldMap.get(k), vars, missing)]));
    if (missing.length) throw invalid(missing);
    return out;
  };

  // ---- hooks ----

  const before = async (/** @type {Meta} */ e, /** @type {string} */ action, /** @type {Row} */ body, /** @type {Row | null} */ current, /** @type {any} */ context, /** @type {boolean} */ hooked) => {
    if (!hooked || !hooks.beforeWrite) return body;
    const next = await hooks.beforeWrite({ entity: e.name, action, body: structuredClone(body), current: current && structuredClone(current), context });
    if (next === undefined) return body;
    if (!isPlainObject(next)) throw new BackendError(500, 'hooks.beforeWrite must return an object or nothing.');
    return /** @type {Row} */ (next);
  };
  const after = async (/** @type {Meta} */ e, /** @type {string} */ action, /** @type {Row | null} */ record, /** @type {Row | null} */ previous, /** @type {any} */ context, /** @type {boolean} */ hooked) => {
    if (hooked && hooks.afterWrite) await hooks.afterWrite({ entity: e.name, action, record: record && structuredClone(record), previous: previous && structuredClone(previous), context, db });
  };
  const changed = (/** @type {Meta} */ e, /** @type {Row} */ saved, /** @type {Row} */ previous) => {
    const record = pub(e, saved);
    if (e.softDelete && !same(saved.deletedAt, previous.deletedAt)) { emit({ type: 'resync' }); return record; }
    for (const { key } of e.fields) if (!same(saved[key], previous[key])) emit({ type: 'patch', entity: e.name, id: eventId(e, saved), path: `/${key}`, value: record[key] });
    return record;
  };

  // ---- the operations, without the write lock (a hook's `db` calls them inside the write it runs in) ----

  const newRow = (/** @type {Meta} */ e, /** @type {Row} */ values, /** @type {string} */ now) => {
    /** @type {Row} */ const row = e.uuid ? { id: randomUUID() } : {};
    for (const { key, field } of e.fields) {
      row[key] = key === 'createdAt' || key === 'updatedAt' ? now : key === 'deletedAt' && e.softDelete ? null : key in values ? structuredClone(values[key]) : defaultOf(field, now);
    }
    return row;
  };
  const insert = async (/** @type {Meta} */ e, /** @type {Row} */ values, /** @type {string} */ action, /** @type {any} */ context, /** @type {boolean} */ hooked, /** @type {ProblemError[]} */ errors = []) => {
    const now = new Date().toISOString();
    const row = newRow(e, Object.fromEntries(Object.entries(values).filter(([k]) => e.fieldMap.has(k))), now);
    await checkRow(e, row, null, errors);
    await checkUnique(e, row, null);
    const record = pub(e, await insertRow(e, row));
    emit({ type: 'resync' });
    await after(e, action, record, null, context, hooked);
    return record;
  };
  const create = async (/** @type {Meta} */ e, /** @type {any} */ raw, /** @type {any} */ context, hooked = true) => {
    bodyProblems(e, raw, false);
    const body = strip(await before(e, 'create', strip(raw), null, context, hooked));
    return insert(e, body, 'create', context, hooked, bodyProblems(e, body, false));
  };
  /** Writes `values` over the record (a PATCH, a PUT of a singleton, a "set"): the fields not named stay. */
  const change = async (/** @type {Meta} */ e, /** @type {{ row: Row, key: any, stored?: boolean }} */ found, /** @type {Row} */ values, /** @type {string} */ action, /** @type {any} */ context, /** @type {boolean} */ hooked, /** @type {ProblemError[]} */ errors = []) => {
    const now = new Date().toISOString();
    const next = { ...found.row, ...structuredClone(Object.fromEntries(Object.entries(values).filter(([k]) => e.fieldMap.has(k) && !e.keyed?.includes(k)))) };
    if (e.fieldMap.has('createdAt') && !next.createdAt) next.createdAt = now;
    if (e.fieldMap.has('updatedAt')) next.updatedAt = now;
    await checkRow(e, next, found.stored === false ? null : found.row, errors);
    await checkUnique(e, next, found.row);
    const saved = found.stored === false ? await insertRow(e, next) : await updateRow(e, found.key, next, found.row);
    const record = changed(e, saved, found.row);
    await after(e, action, record, pub(e, found.row), context, hooked);
    return record;
  };
  const update = async (/** @type {Meta} */ e, /** @type {any} */ id, /** @type {any} */ raw, /** @type {any} */ context, hooked = true) => {
    const found = e.singleton ? { ...(await singletonRow(e, new Date().toISOString())), key: SINGLETON_ID } : await find(e, id);
    bodyProblems(e, raw, true);
    const body = strip(await before(e, 'update', strip(raw), found.stored === false ? null : pub(e, found.row), context, hooked));
    return change(e, found, body, 'update', context, hooked, bodyProblems(e, body, true));
  };

  /**
   * Deletes a record and applies `onDelete` to the records that point at it. A soft delete only hides the record, so `restrict` (409) and `cascade`
   * apply to the live records that point at it and `set null` keeps the reference; a cascade onto an entity without softDelete is refused (409),
   * because it could not be restored. `seen` stops a cycle of cascades.
   */
  const destroy = async (/** @type {Meta} */ e, /** @type {Row} */ row, /** @type {any} */ key, /** @type {boolean} */ soft, /** @type {string} */ now, /** @type {Set<string>} */ seen) => {
    seen.add(`${e.name}#${key}`);
    const target = e.ids.length === 1 ? row[e.ids[0].name] : undefined;
    const children = [];
    for (const dep of target === undefined ? [] : dependents(e.name)) {
      for (const child of await store.list(dep.child.name)) {
        if (!same(child[dep.key], target) || seen.has(`${dep.child.name}#${storeKey(dep.child, child)}`) || (soft && !live(dep.child, child))) continue;
        if (dep.onDelete === 'restrict' || (soft && dep.onDelete === 'cascade' && !dep.child.softDelete)) {
          throw new BackendError(409, `${e.name} ${eventId(e, row)} is still used by ${dep.child.name} ${eventId(dep.child, child)}${dep.onDelete === 'cascade' ? `, which has no softDelete and cannot be hidden with it` : ''}.`);
        }
        children.push({ ...dep, row: child });
      }
    }
    for (const { child, key: ref, onDelete, row: listed } of children) {
      const childKey = storeKey(child, listed);
      if (seen.has(`${child.name}#${childKey}`)) continue;
      // An earlier step of this delete may have changed or removed the record: act on what is stored now.
      const childRow = await store.get(child.name, childKey);
      if (!childRow || (soft && !live(child, childRow)) || !same(childRow[ref], target)) continue;
      if (onDelete === 'cascade') await destroy(child, childRow, childKey, soft, now, seen);
      else if (!soft) await updateRow(child, childKey, { ...childRow, [ref]: null, ...(child.fieldMap.has('updatedAt') ? { updatedAt: now } : {}) }, childRow);
    }
    if (soft) await updateRow(e, key, { ...row, deletedAt: now, ...(e.fieldMap.has('updatedAt') ? { updatedAt: now } : {}) }, row);
    else await removeRow(e, key, row);
    emit({ type: 'resync' });
  };
  const removeFound = async (/** @type {Meta} */ e, /** @type {{ row: Row, key: any }} */ found, /** @type {any} */ context, hooked = true, action = 'delete', hard = false) => {
    const previous = pub(e, found.row);
    await before(e, action, {}, previous, context, hooked);
    await destroy(e, found.row, found.key, e.softDelete && !hard, new Date().toISOString(), new Set());
    await after(e, action, null, previous, context, hooked);
  };
  const remove = async (/** @type {Meta} */ e, /** @type {any} */ id, /** @type {any} */ context, hooked = true, action = 'delete', hard = false) => removeFound(e, await find(e, id, hard), context, hooked, action, hard);

  /** @type {BackendDb} */
  const db = {
    list: async (entity) => { const e = metaOf(entity); return (await store.list(e.name)).filter((r) => live(e, r)).map((r) => pub(e, r)); },
    get: async (entity, id) => { const e = metaOf(entity); try { return pub(e, e.singleton ? (await singletonRow(e, new Date().toISOString())).row : (await find(e, id)).row); } catch (err) { if (err instanceof BackendError && err.status === 404) return null; throw err; } },
    insert: (entity, body) => create(metaOf(entity), body, undefined, false),
    update: (entity, id, patch) => update(metaOf(entity), id, patch, undefined, false),
    remove: (entity, id) => remove(metaOf(entity), id, undefined, false),
  };

  // ---- what the handler calls ----

  return {
    entities,
    /** The records of a list, with filters (enum, boolean and ref fields), `q`, `counts`, `sort`, `limit` and `offset`. */
    async list(/** @type {Meta} */ e, /** @type {URLSearchParams} */ query) {
      const whole = (/** @type {string} */ name, /** @type {number} */ min, /** @type {number} */ max, /** @type {number} */ fallback) => {
        const raw = query.get(name);
        if (raw === null) return fallback;
        if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) throw new BackendError(400, `${name} must be a whole number from ${min} to ${max}.`);
        return Number(raw);
      };
      const limit = whole('limit', 1, MAX_LIMIT, DEFAULT_LIMIT);
      const offset = whole('offset', 0, Number.MAX_SAFE_INTEGER, 0);
      const sort = query.get('sort') || '';
      const sortKey = sort.replace(/^-/, '');
      if (sortKey && !((sortKey === 'id' && !e.keyed) || e.fields.some(({ key, field }) => key === sortKey && !UNSORTABLE.has(field.type)))) throw new BackendError(400, `sort: "${sortKey}" is not a field of ${e.name}.`);
      /** @type {{ key: string, value: any }[]} */ const filters = [];
      for (const { key, field } of e.fields) {
        const raw = query.get(key);
        if (raw === null || raw === '' || !(field.enum || field.type === 'boolean' || field.type === 'ref')) continue;
        const value = field.type === 'boolean' ? (raw === 'true' ? true : raw === 'false' ? false : undefined) : field.type === 'ref' ? parse(refTarget(field), raw) : field.type === 'integer' ? (/^-?\d+$/.test(raw) ? Number(raw) : undefined) : raw;
        if (value === undefined || (field.enum && !(/** @type {any[]} */ (field.enum)).includes(value))) throw new BackendError(400, `${key} must be ${field.enum ? `one of ${field.enum.join(', ')}` : field.type === 'boolean' ? 'true or false' : `the id of a ${field.to}`}.`);
        filters.push({ key, value });
      }
      const q = (query.get('q') ?? '').trim().toLowerCase();
      if (q && !e.entity.search?.length) throw new BackendError(400, `q is not supported on ${e.name}: the model gives it no "search".`);
      let rows = (await store.list(e.name)).filter((r) => live(e, r)).map((r) => pub(e, r));
      if (q) rows = rows.filter((r) => e.entity.search?.some((k) => matchesSearch(r[k], q)));
      const countsKey = e.entity.counts;
      rows = rows.filter((r) => filters.every((f) => f.key === countsKey || r[f.key] === f.value));
      /** @type {Record<string, number> | undefined} */ let counts;
      if (countsKey) {
        counts = { all: rows.length, ...Object.fromEntries((e.fieldMap.get(countsKey)?.enum ?? []).map((v) => [String(v), 0])) };
        for (const r of rows) if (String(r[countsKey]) in counts) counts[String(r[countsKey])] += 1;
        rows = rows.filter((r) => filters.every((f) => f.key !== countsKey || r[f.key] === f.value));
      }
      rows.sort((a, b) => (sortKey ? compare(a[sortKey], b[sortKey]) * (sort.startsWith('-') ? -1 : 1) : 0) || e.ids.reduce((c, { name }) => c || compare(a[name], b[name]), 0));
      return { items: rows.slice(offset, offset + limit), total: rows.length, ...(counts ? { counts } : {}) };
    },
    get: async (/** @type {Meta} */ e, /** @type {any} */ id) => pub(e, e.singleton ? (await singletonRow(e, new Date().toISOString())).row : (await find(e, id)).row),
    create: (/** @type {Meta} */ e, /** @type {any} */ body, /** @type {any} */ context) => write(() => create(e, body, context)),
    update: (/** @type {Meta} */ e, /** @type {any} */ id, /** @type {any} */ body, /** @type {any} */ context) => write(() => update(e, id, body, context)),
    remove: (/** @type {Meta} */ e, /** @type {any} */ id, /** @type {any} */ context) => write(() => remove(e, id, context)),

    /** A named write of one record. @returns {Promise<{ status: number, body?: Row }>} */
    action: (/** @type {Meta} */ e, /** @type {{ name: string, def: ActionDef }} */ { name, def }, /** @type {any} */ id, /** @type {any} */ raw, /** @type {any} */ context) => write(async () => {
      if (!isPlainObject(raw)) throw new BackendError(400, 'The body must be a JSON object.');
      if (def.delete) { await remove(e, id, context, true, name, true); return { status: 204 }; }
      const now = new Date().toISOString();
      const found = e.singleton ? { ...(await singletonRow(e, now)), key: SINGLETON_ID } : await find(e, id, Boolean(def.set && 'deletedAt' in def.set));
      const current = pub(e, found.row);
      const body = await before(e, name, raw, current, context, true);
      if (def.copy) {
        const values = { ...Object.fromEntries(Object.entries(current).filter(([k]) => !SYSTEM_FIELDS.has(k))), ...resolveAll(e, def.copy, { current, body, now }) };
        return { status: 201, body: await insert(e, values, name, context, true) };
      }
      return { status: 200, body: await change(e, found, resolveAll(e, /** @type {Row} */ (def.set), { current, body, now }), name, context, true) };
    }),

    /** The same named write on every record of `ids`: all of them, or none. @returns {Promise<{ status: number, body?: Row }>} */
    bulk: (/** @type {Meta} */ e, /** @type {{ name: string, def: BulkActionDef }} */ { name, def }, /** @type {any} */ raw, /** @type {any} */ context) => write(async () => {
      if (!isPlainObject(raw)) throw new BackendError(400, 'The body must be a JSON object.');
      const { ids, ...rest } = raw;
      if (!Array.isArray(ids) || !ids.length) throw invalid([{ pointer: '#/ids', detail: 'must be a list of one or more ids' }]);
      const now = new Date().toISOString();
      const hard = Boolean(def.delete || (def.set && 'deletedAt' in def.set));
      // Every id must name a record (404 otherwise), and the same record named twice (1 and "1") is one record.
      const targets = [];
      const seenKeys = new Set();
      for (const id of ids) {
        const found = await find(e, id, hard);
        const k = String(storeKey(e, found.row));
        if (!seenKeys.has(k)) { seenKeys.add(k); targets.push(found); }
      }
      if (def.delete) {
        for (const found of targets) {
          // A record an earlier removal in this batch already took (a cascade) is gone, not an error.
          const row = await store.get(e.name, found.key);
          if (row) await removeFound(e, { row, key: found.key }, context, true, name, true);
        }
        return { status: 204 };
      }
      const plans = [];
      for (const found of targets) {
        const current = pub(e, found.row);
        const body = await before(e, name, rest, current, context, true);
        const next = { ...found.row, ...resolveAll(e, /** @type {Row} */ (def.set), { current, body, now }), ...(e.fieldMap.has('updatedAt') ? { updatedAt: now } : {}) };
        await checkRow(e, next, found.row);
        plans.push({ found, next });
      }
      const planned = new Map(plans.map((p) => [String(p.found.key), p.next]));
      for (const { found, next } of plans) await checkUnique(e, next, found.row, planned);
      const items = [];
      for (const { found, next } of plans) {
        const record = changed(e, await updateRow(e, found.key, next, found.row), found.row);
        await after(e, name, record, pub(e, found.row), context, true);
        items.push(record);
      }
      return { status: 200, body: { items, total: items.length } };
    }),

    /** A record from the fields an upload hook returned. */
    upload: (/** @type {Meta} */ e, /** @type {Row} */ body, /** @type {any} */ context) => write(() => (e.singleton ? update(e, SINGLETON_ID, body, context) : create(e, body, context))),
  };
}
