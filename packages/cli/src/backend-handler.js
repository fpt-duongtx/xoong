// @ts-check
/**
 * Model-driven backend handler library: pure Web Fetch API `(request: Request) => Promise<Response | null>`
 * over a pluggable 5-method record store (`list`, `get`, `insert`, `update`, `remove`).
 *
 * Keeps all data rules in one place: validation (RFC 9457 `application/problem+json`), single & composite
 * unique checks, ref existence & delete constraints, filtering, search (`q`), sorting, pagination, enum counts,
 * soft delete, singletons, declarative actions (`set`, `copy`, `delete`, `also`, `bulk`), and extension hooks
 * (`context`, `beforeWrite`, `upload`). Does not open a port, set CORS headers, or handle auth/CSRF/audit.
 */
import { randomUUID } from 'node:crypto';
import { snake, validateModel, idKind, keyOf, targetField, resolveEntityName, ModelError } from './model.js';
import { pathOf } from './model-generate.js';

/**
 * @typedef {import('./model.js').Model} Model
 * @typedef {import('./model.js').Entity} Entity
 * @typedef {import('./model.js').Field} Field
 * @typedef {import('./model.js').ActionDef} ActionDef
 * @typedef {import('./model.js').BulkActionDef} BulkActionDef
 *
 * @typedef {object} BackendStore
 * @property {(entity: string) => Promise<Record<string, any>[]> | Record<string, any>[]} list
 * @property {(entity: string, id: any) => Promise<Record<string, any> | null | undefined> | Record<string, any> | null | undefined} get
 * @property {(entity: string, row: Record<string, any>) => Promise<Record<string, any>> | Record<string, any>} insert
 * @property {(entity: string, id: any, row: Record<string, any>) => Promise<Record<string, any> | null | undefined> | Record<string, any> | null | undefined} update
 * @property {(entity: string, id: any) => Promise<boolean> | boolean} remove
 *
 * @typedef {{ pointer: string, detail: string }} ProblemError
 *
 * @typedef {object} BackendHooks
 * @property {(args: { entity: string, action: string, body: Record<string, any>, current: Record<string, any> | null, context: any }) => Promise<Record<string, any> | void> | Record<string, any> | void} [beforeWrite]
 * @property {(args: { entity: string, request: Request, context: any, store: BackendStore }) => Promise<Response | Record<string, any>> | Response | Record<string, any>} [upload]
 *
 * @typedef {object} BackendHandlerOptions
 * @property {(request: Request) => Promise<any> | any} [context]
 * @property {BackendHooks} [hooks]
 * @property {(event: any) => void} [onEvent]
 * @property {string} [basePath]
 */

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MAX_BODY = 1024 * 1024;
const SINGLETON_ID = 'singleton';
const IGNORED_INPUT_FIELDS = new Set(['id', 'createdAt', 'updatedAt', 'deletedAt']);
const NON_SORTABLE_TYPES = new Set(['json', 'object', 'list']);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @type {Record<number, string>} */
const STATUS_TITLES = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  409: 'Conflict',
  413: 'Content Too Large',
  422: 'Unprocessable Content',
  500: 'Internal Server Error',
};

const isPlainObject = (/** @type {any} */ v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const kebab = (/** @type {string} */ s) => snake(s).replace(/_/g, '-');
const toPointer = (/** @type {string} */ key) => (key.startsWith('#/') ? key : `#/${key.replace(/^\/+/, '').replace(/\./g, '/')}`);

/** Error type that hooks (`beforeWrite`, `upload`) or the handler can throw to return an RFC 9457 response. */
export class BackendError extends Error {
  /**
   * @param {number} status
   * @param {string} detail
   * @param {ProblemError[] | Record<string, string>} [errors]
   */
  constructor(status, detail, errors) {
    super(detail);
    this.name = 'BackendError';
    this.status = status;
    this.detail = detail;
    /** @type {ProblemError[] | undefined} */
    this.errors = Array.isArray(errors)
      ? errors.map((e) => ({ pointer: toPointer(e.pointer), detail: e.detail }))
      : errors && isPlainObject(errors)
        ? Object.entries(errors).map(([k, v]) => ({ pointer: toPointer(k), detail: String(v) }))
        : undefined;
  }
}

/** Builds an RFC 9457 `application/problem+json` Response. */
function problemResponse(/** @type {number} */ status, /** @type {string} */ detail, /** @type {ProblemError[]} */ [first, ...rest] = []) {
  const errors = first ? [first, ...rest] : undefined;
  const body = {
    type: 'about:blank',
    title: STATUS_TITLES[status] ?? 'Error',
    status,
    detail,
    ...(errors ? { errors } : {}),
  };
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/problem+json; charset=utf-8' },
  });
}

/** Builds a JSON Response. */
function jsonResponse(/** @type {number} */ status, /** @type {any} */ body) {
  if (status === 204 || body === undefined) return new Response(null, { status });
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/** Converts an error thrown by the handler or a hook into a `BackendError`, or returns null for unexpected errors. */
function normalizeThrownError(/** @type {any} */ err) {
  if (err instanceof BackendError) return err;
  if (!err || typeof err !== 'object') return null;
  if (Array.isArray(err.errors) && err.errors.length) {
    return new BackendError(Number.isInteger(err.status) ? err.status : 422, err.detail ?? err.message ?? 'Some fields are not valid.', err.errors);
  }
  if (isPlainObject(err.fields) && Object.keys(err.fields).length) {
    return new BackendError(Number.isInteger(err.status) ? err.status : 422, err.detail ?? err.message ?? 'Some fields are not valid.', err.fields);
  }
  if (typeof err.pointer === 'string' || typeof err.field === 'string') {
    const ptr = toPointer(err.pointer ?? err.field);
    return new BackendError(Number.isInteger(err.status) ? err.status : 422, 'Some fields are not valid.', [{ pointer: ptr, detail: String(err.detail ?? err.message ?? 'is not valid') }]);
  }
  if (Number.isInteger(err.status) && err.status >= 400 && err.status < 600) {
    return new BackendError(err.status, String(err.detail ?? err.message ?? STATUS_TITLES[err.status] ?? 'Error'));
  }
  return null;
}

/** Validates one scalar value against its field definition, returning '' when valid. */
function scalarProblem(/** @type {Field} */ f, /** @type {any} */ v, /** @type {Field} */ target = { type: 'integer' }) {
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
    case 'ref':
      return target.type === 'uuid'
        ? (typeof v === 'string' && UUID.test(v) ? '' : 'must be the uuid of a record')
        : target.type === 'integer'
          ? (Number.isInteger(v) && v > 0 ? '' : 'must be the id of a record (a whole number)')
          : scalarProblem(target, v);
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

/** Recursively validates a field value (including `object` and `list`), pushing pointer errors into `errors`. */
function validateFieldValue(/** @type {Field} */ f, /** @type {any} */ v, /** @type {string} */ pointer, /** @type {Field} */ target, /** @type {ProblemError[]} */ errors) {
  if (v === null) {
    if (f.required) errors.push({ pointer, detail: 'is required' });
    return;
  }
  if (f.type === 'object') {
    if (!isPlainObject(v)) { errors.push({ pointer, detail: 'must be an object' }); return; }
    if (f.fields) {
      for (const k of Object.keys(v)) {
        if (!(k in f.fields)) errors.push({ pointer: `${pointer}/${k}`, detail: 'is not a known field' });
      }
      for (const [subKey, subField] of Object.entries(f.fields)) {
        if (!(subKey in v)) {
          if (subField.required && subField.default === undefined) errors.push({ pointer: `${pointer}/${subKey}`, detail: 'is required' });
          continue;
        }
        validateFieldValue(subField, v[subKey], `${pointer}/${subKey}`, { type: 'integer' }, errors);
      }
    }
    return;
  }
  if (f.type === 'list') {
    if (!Array.isArray(v)) { errors.push({ pointer, detail: 'must be a list' }); return; }
    if (f.items) {
      for (let i = 0; i < v.length; i += 1) {
        validateFieldValue(f.items, v[i], `${pointer}/${i}`, { type: 'integer' }, errors);
      }
    }
    return;
  }
  const msg = scalarProblem(f, v, target);
  if (msg) errors.push({ pointer, detail: msg });
}

/** Reads a dot-separated path from an object. */
function getByPath(/** @type {any} */ obj, /** @type {string} */ path) {
  let cur = obj;
  for (const part of path.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

/** Resolves one placeholder expression (`body.x`, `context.x`, `pathSlug`, or a field on `current`). */
function resolveExpr(/** @type {string} */ expr, /** @type {{ current: Record<string, any> | null, body: Record<string, any>, context: any }} */ vars) {
  if (expr.startsWith('body.')) return getByPath(vars.body, expr.slice(5));
  if (expr.startsWith('context.')) return getByPath(vars.context, expr.slice(8));
  if (expr === 'pathSlug') {
    if (vars.current && 'pathSlug' in vars.current && vars.current.pathSlug !== undefined) return vars.current.pathSlug;
    if (typeof vars.current?.path === 'string') {
      const segs = vars.current.path.replace(/\/+$/, '').split('/').filter(Boolean);
      return segs.length ? segs[segs.length - 1] : '';
    }
    return '';
  }
  return getByPath(vars.current, expr);
}

/** Resolves a template value inside an action (`"now"`, `"{body.x}"`, `"{slug}-copy"`, nested objects/arrays). */
function resolveTemplate(/** @type {any} */ value, /** @type {Field | undefined} */ field, /** @type {{ current: Record<string, any> | null, body: Record<string, any>, context: any, now: string }} */ vars) {
  if (typeof value === 'string') {
    if (value === 'now' && (!field || field.type === 'date' || field.type === 'datetime')) {
      return field?.type === 'date' ? vars.now.slice(0, 10) : vars.now;
    }
    const exact = /^\{([a-zA-Z0-9_.]+)\}$/.exec(value);
    if (exact) return resolveExpr(exact[1], vars);
    if (value.includes('{')) {
      return value.replace(/\{([a-zA-Z0-9_.]+)\}/g, (_, expr) => {
        const resolved = resolveExpr(expr, vars);
        return resolved === null || resolved === undefined ? '' : String(resolved);
      });
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => resolveTemplate(item, field?.items, vars));
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveTemplate(v, field?.fields?.[k], vars)]));
  }
  return value;
}

/** Returns true when a value (string, number, object, or list) contains the lower-cased search term `needle`. */
function matchesSearch(/** @type {any} */ value, /** @type {string} */ needle) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.toLowerCase().includes(needle);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).toLowerCase().includes(needle);
  if (Array.isArray(value)) return value.some((item) => matchesSearch(item, needle));
  if (typeof value === 'object') return Object.values(value).some((v) => matchesSearch(v, needle));
  return false;
}

/** Compares two field values for sorting (null first in ASC, matching SQLite). */
function compareValues(/** @type {any} */ a, /** @type {any} */ b) {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull && bNull) return 0;
  if (aNull) return -1;
  if (bNull) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** Reads and parses a JSON request body (enforcing the 1 MB limit). */
async function readJsonBody(/** @type {Request} */ request, /** @type {boolean} */ allowEmpty = false) {
  const raw = await request.text();
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY) throw new BackendError(413, 'The body is larger than 1 MB.');
  if (!raw.trim()) {
    if (allowEmpty) return {};
    throw new BackendError(400, 'The body is not valid JSON.');
  }
  try { return JSON.parse(raw); } catch { throw new BackendError(400, 'The body is not valid JSON.'); }
}

/**
 * In-memory implementation of the 5-method `BackendStore` port.
 * Useful for tests, prototypes, or servers with document stores.
 * @returns {BackendStore}
 */
/**
 * In-memory implementation of the 5-method `BackendStore` port.
 * Useful for tests, prototypes, or servers with document stores.
 * Pass `model` if you have entities with natural keys (`key: "slug"` or composite keys) so `get`/`update`/`remove`
 * index by those keys; entities with `id` or `singleton: true` work without passing `model`.
 * @param {Model} [model]
 * @returns {BackendStore}
 */
export function createMemoryStore(model) {
  /** @type {Map<string, Map<string, Record<string, any>>>} */
  const tables = new Map();
  const tableOf = (/** @type {string} */ entity) => {
    let t = tables.get(entity);
    if (!t) { t = new Map(); tables.set(entity, t); }
    return t;
  };
  const keyOfRow = (/** @type {string} */ entity, /** @type {Record<string, any>} */ row) => {
    const def = model?.entities?.[entity];
    if (def?.singleton) return SINGLETON_ID;
    const keys = keyOf(def);
    if (keys?.length) return keys.map((k) => String(row[k])).join('/');
    if ('id' in row && row.id !== undefined) return String(row.id);
    return SINGLETON_ID;
  };
  return {
    list(entity) {
      return [...tableOf(entity).values()].map((r) => structuredClone(r));
    },
    get(entity, id) {
      const row = tableOf(entity).get(String(id));
      return row ? structuredClone(row) : null;
    },
    insert(entity, row) {
      const t = tableOf(entity);
      const copy = structuredClone(row);
      t.set(keyOfRow(entity, copy), copy);
      return structuredClone(copy);
    },
    update(entity, id, row) {
      const t = tableOf(entity);
      const key = String(id);
      if (!t.has(key)) return null;
      const copy = structuredClone(row);
      t.set(key, copy);
      return structuredClone(copy);
    },
    remove(entity, id) {
      return tableOf(entity).delete(String(id));
    },
  };
}

/**
 * Creates a Web-standard request handler `(request: Request) => Promise<Response | null>` for a Xoong data model
 * backed by a minimal 5-method record store.
 *
 * Returns `null` when `request.url`'s pathname does not belong to any operation of the model, so the host server
 * can handle `/health`, `/session`, custom routes, or file uploads separately.
 *
 * @param {Model} model
 * @param {BackendStore} store
 * @param {BackendHandlerOptions} [options]
 * @returns {(request: Request) => Promise<Response | null>}
 */
export function createBackendHandler(model, store, options = {}) {
  const problems = validateModel(model);
  if (problems.length) throw new ModelError(`${problems[0].where}: ${problems[0].message}`, problems[0].fix);
  if (!store || typeof store.list !== 'function' || typeof store.get !== 'function' || typeof store.insert !== 'function' || typeof store.update !== 'function' || typeof store.remove !== 'function') {
    throw new ModelError('createBackendHandler needs a store with list, get, insert, update and remove', 'Pass a store implementing { list, get, insert, update, remove } (for example createMemoryStore() or createSqliteStore(model, db)).');
  }

  const hooks = options.hooks ?? {};
  const emit = options.onEvent ?? (() => {});
  const basePrefix = options.basePath ? options.basePath.replace(/\/+$/, '') : '';

  const entities = Object.entries(model.entities).map(([name, entity]) => {
    const fields = Object.entries(entity.fields).map(([key, field]) => ({ key, column: snake(key), field }));
    const keyed = keyOf(entity);
    const kind = idKind(entity);
    const ids = entity.singleton
      ? []
      : keyed
        ? keyed.map((k) => {
            const f = fields.find((x) => x.key === k)?.field;
            const resolved = f?.type === 'ref' && f.to ? targetField(model, f.to) : f;
            return { name: k, column: snake(k), field: /** @type {Field} */ (resolved ?? { type: 'string' }) };
          })
        : [{ name: 'id', column: 'id', field: /** @type {Field} */ ({ type: kind === 'uuid' ? 'uuid' : 'integer' }) }];

    const actionBySlug = new Map(Object.entries(entity.actions ?? {}).map(([aname, def]) => [kebab(aname), { name: aname, def }]));
    const bulkBySlug = new Map(Object.entries(entity.bulk ?? {}).map(([bname, def]) => [kebab(bname), { name: bname, def }]));

    return {
      name,
      entity,
      path: pathOf(name, model),
      kind,
      keyed,
      singleton: Boolean(entity.singleton),
      softDelete: Boolean(entity.softDelete),
      upload: Boolean(entity.upload),
      search: entity.search ?? [],
      counts: entity.counts,
      unique: entity.unique ?? [],
      fields,
      fieldMap: new Map(fields.map((f) => [f.key, f.field])),
      ids,
      actionBySlug,
      bulkBySlug,
    };
  });

  const byPath = new Map(entities.map((e) => [e.path, e]));
  const byName = new Map(entities.map((e) => [e.name, e]));
  /** Tracks the highest integer id seen per entity so ids stay monotonic even after deletes on memory stores. */
  const nextIntId = new Map();

  const refTarget = (/** @type {Field} */ f) => targetField(model, /** @type {string} */ (f.to)) ?? /** @type {Field} */ ({ type: 'integer' });

  /** Parses one path or query value according to a field type; returns undefined when invalid. */
  const parseValue = (/** @type {Field} */ field, /** @type {string} */ raw) => (
    field.type === 'integer'
      ? (/^\d+$/.test(raw) ? Number(raw) : undefined)
      : field.type === 'uuid'
        ? (UUID.test(raw) ? raw : undefined)
        : raw
  );

  const parseIds = (/** @type {typeof entities[number]} */ e, /** @type {string[]} */ parts) => {
    if (parts.length !== e.ids.length) return undefined;
    const values = parts.map((part, i) => parseValue(e.ids[i].field, part));
    return values.includes(undefined) ? undefined : values;
  };

  /** Computes the store id key for a record of `e` (single value for single id/key, `a/b` for composite key, `'singleton'` for singleton). */
  const storeKeyOf = (/** @type {typeof entities[number]} */ e, /** @type {Record<string, any>} */ row) => {
    if (e.singleton) return SINGLETON_ID;
    if (e.ids.length === 1) return row[e.ids[0].name];
    return e.ids.map((c) => String(row[c.name])).join('/');
  };

  const storeKeyFromValues = (/** @type {typeof entities[number]} */ e, /** @type {any[]} */ values) => (
    values.length === 1 ? values[0] : values.map(String).join('/')
  );

  const eventId = (/** @type {typeof entities[number]} */ e, /** @type {Record<string, any>} */ row) => (
    e.singleton ? SINGLETON_ID : e.ids.map((c) => String(row[c.name])).join('/')
  );

  /** Shapes a stored row into the public entity record (ensures every declared field exists, hides internal keys on singletons). */
  const toPublicRecord = (/** @type {typeof entities[number]} */ e, /** @type {Record<string, any>} */ row) => {
    /** @type {Record<string, any>} */ const out = {};
    if (!e.singleton && !e.keyed) out.id = row.id;
    for (const { key } of e.fields) out[key] = row[key] === undefined ? null : structuredClone(row[key]);
    if (e.softDelete && !e.fieldMap.has('deletedAt')) out.deletedAt = row.deletedAt === undefined ? null : row.deletedAt;
    return out;
  };

  /** Removes server-managed fields (`id`, `createdAt`, `updatedAt`, `deletedAt`) from client input bodies. */
  const stripSystemFields = (/** @type {Record<string, any>} */ body) => {
    /** @type {Record<string, any>} */ const clean = {};
    for (const [k, v] of Object.entries(body)) {
      if (!IGNORED_INPUT_FIELDS.has(k)) clean[k] = v;
    }
    return clean;
  };

  /** Computes default value for a field on create/copy/singleton init. */
  const defaultValueOf = (/** @type {Field} */ field, /** @type {string} */ now) => {
    if (field.default === undefined) return null;
    if (field.default === 'now' && (field.type === 'date' || field.type === 'datetime')) {
      return field.type === 'date' ? now.slice(0, 10) : now;
    }
    return structuredClone(field.default);
  };

  /** Finds a record by id parts; honors softDelete unless `includeDeleted` is true. */
  const findRecord = async (/** @type {typeof entities[number]} */ e, /** @type {string[]} */ parts, includeDeleted = false) => {
    const values = parseIds(e, parts);
    if (!values) throw new BackendError(404, `${e.name} ${parts.join('/')} does not exist.`);
    const key = storeKeyFromValues(e, values);
    let row = await store.get(e.name, key);
    if (!row && e.ids.length === 1) {
      // Fallback for custom stores that store natural keys without indexing by them in get()
      const all = await store.list(e.name);
      row = all.find((r) => e.ids.every((c, i) => r[c.name] === values[i])) ?? null;
    }
    if (!row || (e.softDelete && !includeDeleted && row.deletedAt != null)) {
      throw new BackendError(404, `${e.name} ${parts.join('/')} does not exist.`);
    }
    return { row, key: storeKeyOf(e, row) };
  };

  /** Finds the single record of a singleton entity, or null if not yet written. */
  const findSingleton = async (/** @type {typeof entities[number]} */ e) => {
    const direct = await store.get(e.name, SINGLETON_ID);
    if (direct) return { row: direct, key: SINGLETON_ID };
    const all = await store.list(e.name);
    if (all.length) return { row: all[0], key: all[0].id ?? SINGLETON_ID };
    return null;
  };

  /** Builds a default singleton record when none has been written yet. */
  const defaultSingleton = (/** @type {typeof entities[number]} */ e, /** @type {string} */ now) => {
    /** @type {Record<string, any>} */ const out = {};
    for (const { key, field } of e.fields) out[key] = defaultValueOf(field, now);
    return out;
  };

  /** Checks whether a referenced record exists in its target entity. */
  const refExists = async (/** @type {Field} */ field, /** @type {any} */ value) => {
    const target = byName.get(/** @type {string} */ (field.to));
    if (!target) return false;
    const direct = await store.get(target.name, value);
    if (direct) return !(target.softDelete && direct.deletedAt != null);
    const all = await store.list(target.name);
    const targetKey = target.ids[0].name;
    const found = all.find((r) => r[targetKey] === value);
    return Boolean(found && !(target.softDelete && found.deletedAt != null));
  };

  /**
   * Validates input fields (from client POST/PATCH/PUT) against the entity definition,
   * checking unknown fields, required fields, nested object/list schemas, and ref targets.
   */
  const validateInput = async (/** @type {typeof entities[number]} */ e, /** @type {any} */ body, /** @type {boolean} */ partial) => {
    if (!isPlainObject(body)) throw new BackendError(400, 'The body must be a JSON object.');
    /** @type {ProblemError[]} */ const errors = [];
    for (const k of Object.keys(body)) {
      if (!e.fieldMap.has(k)) errors.push({ pointer: `#/${k}`, detail: `is not a field of ${e.name}` });
    }
    for (const { key, field } of e.fields) {
      if (IGNORED_INPUT_FIELDS.has(key)) continue;
      if (e.keyed?.includes(key) && partial && key in body) {
        errors.push({ pointer: `#/${key}`, detail: 'is the key of the record and cannot be changed' });
        continue;
      }
      if (!(key in body)) {
        if (!partial && (field.required || e.keyed?.includes(key)) && field.default === undefined) {
          errors.push({ pointer: `#/${key}`, detail: 'is required' });
        }
        continue;
      }
      const before = errors.length;
      validateFieldValue(field, body[key], `#/${key}`, refTarget(field), errors);
      if (errors.length === before && field.type === 'ref' && body[key] !== null) {
        if (!(await refExists(field, body[key]))) {
          errors.push({ pointer: `#/${key}`, detail: `does not exist in ${field.to}` });
        }
      }
    }
    if (errors.length) throw new BackendError(422, 'Some fields are not valid.', errors);
  };

  /** Validates a complete candidate row (used for actions and copy after template resolution). */
  const validateFullRow = async (/** @type {typeof entities[number]} */ e, /** @type {Record<string, any>} */ row) => {
    /** @type {ProblemError[]} */ const errors = [];
    for (const { key, field } of e.fields) {
      if (IGNORED_INPUT_FIELDS.has(key)) continue;
      const val = row[key] === undefined ? null : row[key];
      const before = errors.length;
      validateFieldValue(field, val, `#/${key}`, refTarget(field), errors);
      if (errors.length === before && field.type === 'ref' && val !== null) {
        if (!(await refExists(field, val))) {
          errors.push({ pointer: `#/${key}`, detail: `does not exist in ${field.to}` });
        }
      }
    }
    if (e.softDelete && row.deletedAt !== null && row.deletedAt !== undefined) {
      validateFieldValue({ type: 'datetime' }, row.deletedAt, '#/deletedAt', { type: 'integer' }, errors);
    }
    if (errors.length) throw new BackendError(422, 'Some fields are not valid.', errors);
  };

  /** Checks natural key uniqueness (on insert) and single & composite `unique` constraints before write. */
  const checkUnique = async (/** @type {typeof entities[number]} */ e, /** @type {Record<string, any>} */ candidate, /** @type {any} */ excludeKey, /** @type {boolean} */ isInsert) => {
    if (e.singleton) return [];
    const existing = await store.list(e.name);
    const others = excludeKey === undefined ? existing : existing.filter((r) => String(storeKeyOf(e, r)) !== String(excludeKey));
    /** @type {ProblemError[]} */ const errors = [];
    /** @type {Set<string>} */ const seen = new Set();
    const pushUsed = (/** @type {string} */ k) => {
      if (!seen.has(k)) { seen.add(k); errors.push({ pointer: `#/${k}`, detail: 'is already used' }); }
    };
    if (isInsert && e.keyed) {
      if (others.some((r) => e.ids.every((c) => r[c.name] === candidate[c.name]))) {
        for (const c of e.ids) pushUsed(c.name);
      }
    }
    for (const { key, field } of e.fields) {
      if (!field.unique) continue;
      const val = candidate[key];
      if (val === null || val === undefined) continue;
      if (others.some((r) => r[key] === val)) pushUsed(key);
    }
    for (const cols of e.unique) {
      if (cols.some((k) => candidate[k] === null || candidate[k] === undefined)) continue;
      if (others.some((r) => cols.every((k) => r[k] === candidate[k]))) {
        for (const k of cols) pushUsed(k);
      }
    }
    if (errors.length) throw new BackendError(422, 'Some fields are not valid.', errors);
    return existing;
  };

  /** Computes the next monotonic integer id for an integer-id entity. */
  const allocateIntId = (/** @type {typeof entities[number]} */ e, /** @type {Record<string, any>[]} */ existing) => {
    let max = nextIntId.get(e.name) ?? 0;
    for (const r of existing) if (typeof r.id === 'number' && Number.isInteger(r.id) && r.id > max) max = r.id;
    const next = max + 1;
    nextIntId.set(e.name, next);
    return next;
  };

  /** Finds all referencing fields in the model that point at `targetName`. */
  const dependentsOf = (/** @type {string} */ targetName) => entities.flatMap((child) =>
    child.fields
      .filter(({ field }) => field.type === 'ref' && field.to === targetName)
      .map(({ key, field }) => ({ child, key, onDelete: field.onDelete ?? 'restrict' })),
  );

  /** Performs a hard delete of a record, enforcing `restrict` (409), `set null`, and `cascade` across any store. */
  const hardDeleteRecord = async (/** @type {typeof entities[number]} */ e, /** @type {Record<string, any>} */ row, /** @type {any} */ key, /** @type {string} */ now) => {
    const targetVal = e.ids.length === 1 ? row[e.ids[0].name] : undefined;
    const deps = targetVal !== undefined ? dependentsOf(e.name) : [];

    // First pass: check all `restrict` dependents before mutating anything.
    for (const { child, key: refKey, onDelete } of deps) {
      if (onDelete !== 'restrict') continue;
      const childRows = await store.list(child.name);
      const blocking = childRows.some((r) => r[refKey] === targetVal && !(child.name === e.name && String(storeKeyOf(child, r)) === String(key)));
      if (blocking) {
        throw new BackendError(409, `${e.name} ${eventId(e, row)} is still used by another record, so it cannot be deleted.`);
      }
    }

    // Second pass: apply `set null` and `cascade` before removing the target row.
    for (const { child, key: refKey, onDelete } of deps) {
      if (onDelete === 'restrict') continue;
      const childRows = await store.list(child.name);
      const matches = childRows.filter((r) => r[refKey] === targetVal && !(child.name === e.name && String(storeKeyOf(child, r)) === String(key)));
      for (const childRow of matches) {
        const childKey = storeKeyOf(child, childRow);
        if (onDelete === 'set null') {
          const updated = { ...childRow, [refKey]: null, ...(child.fieldMap.has('updatedAt') ? { updatedAt: now } : {}) };
          await store.update(child.name, childKey, updated);
        } else if (onDelete === 'cascade') {
          await hardDeleteRecord(child, childRow, childKey, now);
        }
      }
    }

    const removed = await store.remove(e.name, key);
    if (!removed) throw new BackendError(404, `${e.name} ${eventId(e, row)} does not exist.`);
  };

  /** Runs `options.hooks.beforeWrite` when configured. */
  const runBeforeWrite = async (/** @type {string} */ entityName, /** @type {string} */ action, /** @type {Record<string, any>} */ body, /** @type {Record<string, any> | null} */ current, /** @type {any} */ context) => {
    if (!hooks.beforeWrite) return body;
    const next = await hooks.beforeWrite({
      entity: entityName,
      action,
      body: structuredClone(body),
      current: current ? structuredClone(current) : null,
      context,
    });
    if (next === undefined) return body;
    if (!isPlainObject(next)) throw new BackendError(500, 'beforeWrite hook must return an object or undefined.');
    return next;
  };

  /** Builds a new record ready for `store.insert` (attaching id, defaults, timestamps, deletedAt). */
  const buildNewRow = (/** @type {typeof entities[number]} */ e, /** @type {Record<string, any>} */ values, /** @type {Record<string, any>[]} */ existing, /** @type {string} */ now) => {
    /** @type {Record<string, any>} */ const row = {};
    if (!e.singleton && !e.keyed) {
      row.id = e.kind === 'uuid' ? randomUUID() : allocateIntId(e, existing);
    }
    for (const { key, field } of e.fields) {
      if (key === 'createdAt') { row.createdAt = now; continue; }
      if (key === 'updatedAt') { row.updatedAt = now; continue; }
      if (key === 'deletedAt' && e.softDelete) { row.deletedAt = null; continue; }
      row[key] = key in values ? structuredClone(values[key]) : defaultValueOf(field, now);
    }
    if (e.softDelete && !e.fieldMap.has('deletedAt')) row.deletedAt = null;
    return row;
  };

  /** Lists records of `e` with filtering, `q` search, `counts`, `sort`, `limit`, and `offset`. */
  const handleList = async (/** @type {typeof entities[number]} */ e, /** @type {URLSearchParams} */ query) => {
    const intParam = (/** @type {string} */ name, /** @type {number} */ min, /** @type {number} */ max, /** @type {number} */ fallback) => {
      const raw = query.get(name);
      if (raw === null) return fallback;
      const n = Number(raw);
      if (!/^\d+$/.test(raw) || n < min || n > max) throw new BackendError(400, `${name} must be a whole number from ${min} to ${max}.`);
      return n;
    };
    const limit = intParam('limit', 1, MAX_LIMIT, DEFAULT_LIMIT);
    const offset = intParam('offset', 0, Number.MAX_SAFE_INTEGER, 0);

    let sortField = null;
    let sortDesc = false;
    const sortRaw = query.get('sort');
    if (sortRaw !== null && sortRaw !== '') {
      sortDesc = sortRaw.startsWith('-');
      const name = sortDesc ? sortRaw.slice(1) : sortRaw;
      const valid = (name === 'id' && !e.keyed) || e.fields.some((f) => f.key === name && !NON_SORTABLE_TYPES.has(f.field.type));
      if (!valid) throw new BackendError(400, `sort: "${name}" is not a field of ${e.name}.`);
      sortField = name;
    }

    /** @type {{ key: string, value: any }[]} */ const filters = [];
    for (const { key, field } of e.fields) {
      if (!(field.enum || field.type === 'boolean' || field.type === 'ref') || !query.has(key)) continue;
      const raw = /** @type {string} */ (query.get(key));
      if (field.type === 'boolean') {
        if (raw !== 'true' && raw !== 'false') throw new BackendError(400, `${key} must be true or false.`);
        filters.push({ key, value: raw === 'true' });
      } else if (field.type === 'ref') {
        const value = parseValue(refTarget(field), raw);
        if (value === undefined) throw new BackendError(400, `${key} must be the id of a ${field.to}.`);
        filters.push({ key, value });
      } else {
        const value = field.type === 'integer' ? (/^-?\d+$/.test(raw) ? Number(raw) : Number.NaN) : raw;
        if (!field.enum?.includes(/** @type {never} */ (value))) throw new BackendError(400, `${key} must be one of ${field.enum?.join(', ')}.`);
        filters.push({ key, value });
      }
    }

    let searchNeedle = '';
    if (query.has('q')) {
      const rawQ = (query.get('q') ?? '').trim();
      if (rawQ) {
        if (!e.search.length) throw new BackendError(400, `q is not supported on ${e.name}.`);
        searchNeedle = rawQ.toLowerCase();
      }
    }

    let rows = (await store.list(e.name)).map((r) => toPublicRecord(e, r));
    if (e.softDelete) rows = rows.filter((r) => r.deletedAt === null || r.deletedAt === undefined);
    if (searchNeedle) rows = rows.filter((r) => e.search.some((fieldName) => matchesSearch(r[fieldName], searchNeedle)));

    // Apply all filters except the `counts` field first so `counts` reflects every enum bucket.
    const countsField = e.counts;
    const preCountFilters = countsField ? filters.filter((f) => f.key !== countsField) : filters;
    for (const f of preCountFilters) rows = rows.filter((r) => r[f.key] === f.value);

    /** @type {Record<string, number> | undefined} */ let counts;
    if (countsField) {
      const enumVals = e.fieldMap.get(countsField)?.enum ?? [];
      counts = { all: rows.length };
      for (const v of enumVals) counts[String(v)] = 0;
      for (const r of rows) {
        const k = String(r[countsField]);
        if (k in counts) counts[k] += 1;
      }
      const countsFilter = filters.find((f) => f.key === countsField);
      if (countsFilter) rows = rows.filter((r) => r[countsFilter.key] === countsFilter.value);
    }

    rows.sort((a, b) => {
      if (sortField) {
        const cmp = compareValues(a[sortField], b[sortField]);
        if (cmp !== 0) return sortDesc ? -cmp : cmp;
      }
      for (const c of e.ids) {
        const cmp = compareValues(a[c.name], b[c.name]);
        if (cmp !== 0) return cmp;
      }
      return 0;
    });

    const total = rows.length;
    const items = rows.slice(offset, offset + limit);
    return counts ? { items, total, counts } : { items, total };
  };

  /** Creates a record via POST /<base>. */
  const handleCreate = async (/** @type {typeof entities[number]} */ e, /** @type {any} */ rawBody, /** @type {any} */ context) => {
    if (!isPlainObject(rawBody)) throw new BackendError(400, 'The body must be a JSON object.');
    const hooked = await runBeforeWrite(e.name, 'create', stripSystemFields(rawBody), null, context);
    const body = stripSystemFields(hooked);
    await validateInput(e, body, false);
    const now = new Date().toISOString();
    const candidate = buildNewRow(e, body, [], now);
    const existing = await checkUnique(e, candidate, undefined, true);
    if (!e.keyed && e.kind === 'integer') candidate.id = allocateIntId(e, existing);
    const saved = await store.insert(e.name, candidate);
    emit({ type: 'resync' });
    return toPublicRecord(e, saved);
  };

  /** Updates a record via PATCH /<base>/:id. */
  const handleUpdate = async (/** @type {typeof entities[number]} */ e, /** @type {string[]} */ parts, /** @type {any} */ rawBody, /** @type {any} */ context) => {
    const { row: currentRow, key } = await findRecord(e, parts, false);
    const current = toPublicRecord(e, currentRow);
    if (!isPlainObject(rawBody)) throw new BackendError(400, 'The body must be a JSON object.');
    const hooked = await runBeforeWrite(e.name, 'update', stripSystemFields(rawBody), current, context);
    const body = stripSystemFields(hooked);
    await validateInput(e, body, true);

    const now = new Date().toISOString();
    const nextRow = { ...currentRow };
    for (const [k, v] of Object.entries(body)) nextRow[k] = structuredClone(v);
    if (e.fieldMap.has('updatedAt')) nextRow.updatedAt = now;
    await checkUnique(e, nextRow, key, false);

    const saved = await store.update(e.name, key, nextRow);
    if (!saved) throw new BackendError(404, `${e.name} ${parts.join('/')} does not exist.`);
    const after = toPublicRecord(e, saved);
    for (const k of Object.keys(body)) {
      if (JSON.stringify(after[k]) !== JSON.stringify(current[k])) {
        emit({ type: 'patch', entity: e.name, id: eventId(e, after), path: `/${k}`, value: after[k] });
      }
    }
    return after;
  };

  /** Deletes (or soft-deletes) a record via DELETE /<base>/:id. */
  const handleDelete = async (/** @type {typeof entities[number]} */ e, /** @type {string[]} */ parts) => {
    const { row, key } = await findRecord(e, parts, false);
    const now = new Date().toISOString();
    if (e.softDelete) {
      const nextRow = { ...row, deletedAt: now, ...(e.fieldMap.has('updatedAt') ? { updatedAt: now } : {}) };
      await store.update(e.name, key, nextRow);
      emit({ type: 'resync' });
      return;
    }
    await hardDeleteRecord(e, row, key, now);
    emit({ type: 'resync' });
  };

  /** Gets a singleton record (returning defaults if not yet persisted). */
  const handleSingletonGet = async (/** @type {typeof entities[number]} */ e) => {
    const found = await findSingleton(e);
    if (found) return toPublicRecord(e, found.row);
    return toPublicRecord(e, defaultSingleton(e, new Date().toISOString()));
  };

  /** Replaces/updates a singleton record via PUT /<base>. */
  const handleSingletonPut = async (/** @type {typeof entities[number]} */ e, /** @type {any} */ rawBody, /** @type {any} */ context) => {
    if (!isPlainObject(rawBody)) throw new BackendError(400, 'The body must be a JSON object.');
    const now = new Date().toISOString();
    const existing = await findSingleton(e);
    const current = existing ? toPublicRecord(e, existing.row) : defaultSingleton(e, now);
    const hooked = await runBeforeWrite(e.name, 'update', stripSystemFields(rawBody), existing ? current : null, context);
    const body = stripSystemFields(hooked);
    await validateInput(e, body, true);

    const nextRow = { id: existing ? (existing.row.id ?? SINGLETON_ID) : SINGLETON_ID, ...(existing ? existing.row : defaultSingleton(e, now)) };
    for (const [k, v] of Object.entries(body)) nextRow[k] = structuredClone(v);
    if (e.fieldMap.has('createdAt') && !nextRow.createdAt) nextRow.createdAt = now;
    if (e.fieldMap.has('updatedAt')) nextRow.updatedAt = now;
    await validateFullRow(e, nextRow);

    let saved;
    if (existing) {
      saved = (await store.update(e.name, existing.key, nextRow)) ?? (await store.insert(e.name, nextRow));
    } else {
      saved = await store.insert(e.name, nextRow);
    }
    emit({ type: 'resync' });
    return toPublicRecord(e, saved);
  };

  /** Executes a model-defined action (`set`, `copy`, `delete`, optional `also`). */
  const handleAction = async (/** @type {typeof entities[number]} */ e, /** @type {string} */ actionName, /** @type {ActionDef} */ action, /** @type {string[] | null} */ parts, /** @type {any} */ rawBody, /** @type {any} */ context) => {
    if (!isPlainObject(rawBody)) throw new BackendError(400, 'The body must be a JSON object.');
    const now = new Date().toISOString();

    // Collection-level or cross-entity filtered delete (e.g. account.revokeOthers)
    if (action.delete === true && action.match) {
      const targetName = action.entity ? resolveEntityName(model, action.entity) : e.name;
      const target = targetName ? byName.get(targetName) : undefined;
      if (!target) throw new BackendError(422, `Unknown entity "${action.entity}" in action ${actionName}.`);
      const current = e.singleton ? (await findSingleton(e))?.row ?? null : null;
      const body = await runBeforeWrite(e.name, actionName, rawBody, current ? toPublicRecord(e, current) : null, context);
      const vars = { current, body, context, now };

      /** @type {[string, any][]} */ const matchEntries = [];
      for (const [k, expr] of Object.entries(action.match)) {
        const resolved = resolveTemplate(expr, target.fieldMap.get(k), vars);
        if (resolved === undefined) throw new BackendError(400, `Missing value for "${k}" in action ${actionName}.`);
        matchEntries.push([k, resolved]);
      }
      /** @type {[string, any][]} */ const exceptEntries = [];
      for (const [k, expr] of Object.entries(action.except ?? {})) {
        const resolved = resolveTemplate(expr, target.fieldMap.get(k), vars);
        if (resolved !== undefined) exceptEntries.push([k, resolved]);
      }

      const rows = await store.list(target.name);
      const toDelete = rows.filter((r) => {
        if (!matchEntries.every(([k, v]) => r[k] === v)) return false;
        if (exceptEntries.length && exceptEntries.every(([k, v]) => r[k] === v)) return false;
        return true;
      });
      for (const row of toDelete) {
        await hardDeleteRecord(target, row, storeKeyOf(target, row), now);
      }
      if (toDelete.length) emit({ type: 'resync' });
      return jsonResponse(200, { deleted: toDelete.length });
    }

    // Locate the current record (singleton or id-addressed)
    const allowDeleted = action.delete === true || Boolean(action.set && 'deletedAt' in action.set);
    /** @type {Record<string, any>} */ let currentRow;
    /** @type {any} */ let currentKey;
    let singletonExisted = true;
    if (e.singleton) {
      const found = await findSingleton(e);
      if (found) { currentRow = found.row; currentKey = found.key; }
      else { currentRow = defaultSingleton(e, now); currentKey = SINGLETON_ID; singletonExisted = false; }
    } else {
      const found = await findRecord(e, /** @type {string[]} */ (parts), allowDeleted);
      currentRow = found.row;
      currentKey = found.key;
    }
    const current = toPublicRecord(e, currentRow);
    const body = await runBeforeWrite(e.name, actionName, rawBody, current, context);
    const vars = { current, body, context, now };

    if (action.delete === true) {
      await hardDeleteRecord(e, currentRow, currentKey, now);
      emit({ type: 'resync' });
      return jsonResponse(204, undefined);
    }

    if (action.copy !== undefined) {
      /** @type {Record<string, any>} */ const copied = {};
      for (const { key } of e.fields) {
        if (!IGNORED_INPUT_FIELDS.has(key)) copied[key] = structuredClone(current[key]);
      }
      for (const [k, expr] of Object.entries(action.copy)) {
        copied[k] = resolveTemplate(expr, e.fieldMap.get(k), vars);
      }
      const candidate = buildNewRow(e, copied, [], now);
      await validateFullRow(e, candidate);
      const existing = await checkUnique(e, candidate, undefined, true);
      if (!e.keyed && e.kind === 'integer') candidate.id = allocateIntId(e, existing);
      const saved = await store.insert(e.name, candidate);
      emit({ type: 'resync' });
      return jsonResponse(201, toPublicRecord(e, saved));
    }

    // `set` action (with optional `also`)
    const nextRow = { ...currentRow };
    for (const [k, expr] of Object.entries(action.set ?? {})) {
      const field = k === 'deletedAt' && e.softDelete ? /** @type {Field} */ ({ type: 'datetime' }) : e.fieldMap.get(k);
      const resolved = resolveTemplate(expr, field, vars);
      if (resolved === undefined) continue;
      nextRow[k] = structuredClone(resolved);
    }
    if (e.fieldMap.has('createdAt') && !nextRow.createdAt) nextRow.createdAt = now;
    if (e.fieldMap.has('updatedAt')) nextRow.updatedAt = now;
    await validateFullRow(e, nextRow);
    await checkUnique(e, nextRow, currentKey, false);

    // Prepare optional `also` cross-entity write and validate it BEFORE mutating either entity.
    /** @type {{ target: typeof entities[number], key: any, nextRow: Record<string, any> } | null} */
    let alsoWrite = null;
    if (action.also) {
      const resolvedEntityRaw = String(resolveTemplate(action.also.entity, undefined, vars) ?? '');
      const targetName = resolveEntityName(model, resolvedEntityRaw);
      const target = targetName ? byName.get(targetName) : undefined;
      if (!target) throw new BackendError(422, `Unknown entity "${resolvedEntityRaw}" in action ${actionName}.`);
      const targetAllowDeleted = 'deletedAt' in action.also.set;
      /** @type {[string, any][]} */ const matchEntries = [];
      for (const [k, expr] of Object.entries(action.also.match)) {
        matchEntries.push([k, resolveTemplate(expr, target.fieldMap.get(k), vars)]);
      }
      const targetRows = await store.list(target.name);
      const targetRow = targetRows.find((r) => {
        if (target.softDelete && !targetAllowDeleted && r.deletedAt != null) return false;
        return matchEntries.every(([k, v]) => r[k] === v);
      });
      if (!targetRow) throw new BackendError(404, `No matching ${target.name} found for action ${actionName}.`);
      const targetNext = { ...targetRow };
      for (const [k, expr] of Object.entries(action.also.set)) {
        const field = k === 'deletedAt' && target.softDelete ? /** @type {Field} */ ({ type: 'datetime' }) : target.fieldMap.get(k);
        const resolved = resolveTemplate(expr, field, vars);
        if (resolved === undefined) continue;
        targetNext[k] = structuredClone(resolved);
      }
      if (target.fieldMap.has('updatedAt')) targetNext.updatedAt = now;
      const targetKey = storeKeyOf(target, targetRow);
      await validateFullRow(target, targetNext);
      await checkUnique(target, targetNext, targetKey, false);
      alsoWrite = { target, key: targetKey, nextRow: targetNext };
    }

    let saved;
    if (e.singleton && !singletonExisted) {
      saved = await store.insert(e.name, { id: SINGLETON_ID, ...nextRow });
    } else {
      saved = await store.update(e.name, currentKey, nextRow);
      if (!saved && e.singleton) saved = await store.insert(e.name, { id: SINGLETON_ID, ...nextRow });
      if (!saved) throw new BackendError(404, `${e.name} ${eventId(e, currentRow)} does not exist.`);
    }
    if (alsoWrite) {
      await store.update(alsoWrite.target.name, alsoWrite.key, alsoWrite.nextRow);
    }
    emit({ type: 'resync' });
    return jsonResponse(200, toPublicRecord(e, saved));
  };

  /** Executes a model-defined bulk action (`POST /<base>/bulk/<name>`). */
  const handleBulk = async (/** @type {typeof entities[number]} */ e, /** @type {string} */ bulkName, /** @type {BulkActionDef} */ bulkAction, /** @type {any} */ rawBody, /** @type {any} */ context) => {
    if (!isPlainObject(rawBody)) throw new BackendError(400, 'The body must be a JSON object.');
    if (!Array.isArray(rawBody.ids) || !rawBody.ids.length) {
      throw new BackendError(422, 'Some fields are not valid.', [{ pointer: '#/ids', detail: 'must be a non-empty list of ids' }]);
    }
    const now = new Date().toISOString();
    const allowDeleted = bulkAction.delete === true || Boolean(bulkAction.set && 'deletedAt' in bulkAction.set);

    // Resolve all target records first so a missing id fails cleanly before partial writes.
    /** @type {{ row: Record<string, any>, key: any }[]} */ const targets = [];
    for (const rawId of rawBody.ids) {
      const idParts = e.ids.length > 1 ? String(rawId).split('/') : [String(rawId)];
      targets.push(await findRecord(e, idParts, allowDeleted));
    }

    if (bulkAction.delete === true) {
      for (const { row, key } of targets) {
        await runBeforeWrite(e.name, bulkName, rawBody, toPublicRecord(e, row), context);
        await hardDeleteRecord(e, row, key, now);
      }
      emit({ type: 'resync' });
      return jsonResponse(200, { deleted: targets.length });
    }

    /** @type {{ key: any, nextRow: Record<string, any> }[]} */ const planned = [];
    for (const { row, key } of targets) {
      const current = toPublicRecord(e, row);
      const body = await runBeforeWrite(e.name, bulkName, rawBody, current, context);
      const vars = { current, body, context, now };
      const nextRow = { ...row };
      for (const [k, expr] of Object.entries(bulkAction.set ?? {})) {
        const field = k === 'deletedAt' && e.softDelete ? /** @type {Field} */ ({ type: 'datetime' }) : e.fieldMap.get(k);
        const resolved = resolveTemplate(expr, field, vars);
        if (resolved === undefined) continue;
        nextRow[k] = structuredClone(resolved);
      }
      if (e.fieldMap.has('updatedAt')) nextRow.updatedAt = now;
      await validateFullRow(e, nextRow);
      await checkUnique(e, nextRow, key, false);
      planned.push({ key, nextRow });
    }

    const items = [];
    for (const { key, nextRow } of planned) {
      const saved = await store.update(e.name, key, nextRow);
      if (saved) items.push(toPublicRecord(e, saved));
    }
    emit({ type: 'resync' });
    return jsonResponse(200, { items, count: items.length });
  };

  /** Executes `options.hooks.upload` for an entity with `upload: true`. */
  const handleUpload = async (/** @type {typeof entities[number]} */ e, /** @type {Request} */ request, /** @type {any} */ context) => {
    const result = await /** @type {NonNullable<BackendHooks['upload']>} */ (hooks.upload)({ entity: e.name, request, context, store });
    if (result instanceof Response) return result;
    if (isPlainObject(result)) {
      if (e.singleton) return jsonResponse(200, await handleSingletonPut(e, result, context));
      return jsonResponse(201, await handleCreate(e, result, context));
    }
    throw new BackendError(500, 'upload hook must return a Response or a record object.');
  };

  /**
   * Matches a request pathname against the model's routes.
   * Returns `null` when the pathname does not belong to any entity, action, bulk action, or enabled upload route.
   */
  const matchRoute = (/** @type {string} */ pathname) => {
    let rel = pathname;
    if (basePrefix) {
      if (rel === basePrefix) rel = '/';
      else if (rel.startsWith(`${basePrefix}/`)) rel = rel.slice(basePrefix.length);
      else return null;
    }
    const clean = rel.replace(/\/+$/, '') || '/';
    const segments = clean.split('/');
    if (segments[0] !== '' || segments.length < 2) return null;
    const e = byPath.get(`/${segments[1]}`);
    if (!e) return null;
    let rest;
    try { rest = segments.slice(2).map(decodeURIComponent); } catch { return null; }

    if (e.singleton) {
      if (rest.length === 0) return { kind: 'singleton', e };
      if (rest.length === 1 && rest[0] === 'upload' && e.upload) return typeof hooks.upload === 'function' ? { kind: 'upload', e } : null;
      if (rest.length === 1) {
        const action = e.actionBySlug.get(rest[0]);
        if (action) return { kind: 'action', e, action, parts: null };
      }
      return null;
    }

    if (rest.length === 0) return { kind: 'collection', e };
    if (rest.length === 1 && rest[0] === 'upload' && e.upload) return typeof hooks.upload === 'function' ? { kind: 'upload', e } : null;
    if (rest.length === 2 && rest[0] === 'bulk') {
      const bulk = e.bulkBySlug.get(rest[1]);
      if (bulk) return { kind: 'bulk', e, bulk };
      return null;
    }
    if (rest.length === 1) {
      const colAction = e.actionBySlug.get(rest[0]);
      if (colAction && colAction.def.delete === true && colAction.def.match) {
        return { kind: 'action', e, action: colAction, parts: null };
      }
    }
    if (rest.length === e.ids.length) return { kind: 'item', e, parts: rest };
    if (rest.length === e.ids.length + 1) {
      const action = e.actionBySlug.get(rest[e.ids.length]);
      if (action && !(action.def.delete === true && action.def.match)) {
        return { kind: 'action', e, action, parts: rest.slice(0, e.ids.length) };
      }
    }
    return null;
  };

  /** @param {Request} request @returns {Promise<Response | null>} */
  return async function handleRequest(request) {
    const url = new URL(request.url, 'http://localhost');
    const route = matchRoute(url.pathname);
    if (!route) return null;

    const method = (request.method || 'GET').toUpperCase();
    try {
      const context = options.context ? await options.context(request) : undefined;
      switch (route.kind) {
        case 'collection':
          if (method === 'GET') return jsonResponse(200, await handleList(route.e, url.searchParams));
          if (method === 'POST') return jsonResponse(201, await handleCreate(route.e, await readJsonBody(request, false), context));
          throw new BackendError(405, `${method} is not allowed on ${url.pathname}.`);
        case 'item': {
          const parts = /** @type {string[]} */ (route.parts);
          if (method === 'GET') {
            const { row } = await findRecord(route.e, parts, false);
            return jsonResponse(200, toPublicRecord(route.e, row));
          }
          if (method === 'PATCH') return jsonResponse(200, await handleUpdate(route.e, parts, await readJsonBody(request, false), context));
          if (method === 'DELETE') { await handleDelete(route.e, parts); return jsonResponse(204, undefined); }
          throw new BackendError(405, `${method} is not allowed on ${url.pathname}.`);
        }
        case 'singleton':
          if (method === 'GET') return jsonResponse(200, await handleSingletonGet(route.e));
          if (method === 'PUT') return jsonResponse(200, await handleSingletonPut(route.e, await readJsonBody(request, false), context));
          throw new BackendError(405, `${method} is not allowed on ${url.pathname}.`);
        case 'action': {
          if (method !== 'POST') throw new BackendError(405, `${method} is not allowed on ${url.pathname}.`);
          const action = /** @type {{ name: string, def: ActionDef }} */ (route.action);
          return await handleAction(route.e, action.name, action.def, route.parts ?? null, await readJsonBody(request, true), context);
        }
        case 'bulk': {
          if (method !== 'POST') throw new BackendError(405, `${method} is not allowed on ${url.pathname}.`);
          const bulk = /** @type {{ name: string, def: BulkActionDef }} */ (route.bulk);
          return await handleBulk(route.e, bulk.name, bulk.def, await readJsonBody(request, false), context);
        }
        case 'upload':
          if (method !== 'POST') throw new BackendError(405, `${method} is not allowed on ${url.pathname}.`);
          return await handleUpload(route.e, request, context);
        default:
          return null;
      }
    } catch (err) {
      const normalized = normalizeThrownError(err);
      if (normalized) return problemResponse(normalized.status, normalized.detail, normalized.errors ?? []);
      console.error('xoong backend:', err);
      return problemResponse(500, 'Something went wrong in the backend handler.');
    }
  };
}
