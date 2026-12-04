// @ts-check
/**
 * `createBackendHandler(model, store, options)`: the backend rules of a model (backend-rules.js) as a Web `Request -> Response | null` function,
 * for an app to mount in the server it already has (ADR-0017). It answers only the paths of the model and returns `null` for any other, opens
 * no port and sets no CORS header. Authentication, CSRF, permissions and audit stay in the app: it decides before it calls the handler, and
 * passes what the hooks need with `options.context`.
 *
 * Imports nothing outside node built-ins and the model, so `@xoong/cli/backend` loads none of the command line's dependencies.
 */
import { validateModel, ModelError } from './model.js';
import { createRules, BackendError, toPointer } from './backend-rules.js';
import { isPlainObject } from './model-values.js';

export { BackendError } from './backend-rules.js';
export { createMemoryStore, createSqliteStore } from './backend-store.js';

/**
 * @typedef {import('./model.js').Model} Model
 * @typedef {import('./backend-rules.js').BackendStore} BackendStore
 * @typedef {import('./backend-rules.js').BackendHooks} BackendHooks
 * @typedef {import('./backend-rules.js').BackendDb} BackendDb
 *
 * @typedef {object} BackendHandlerOptions
 * @property {(request: Request) => any} [context]  what the hooks get as `context` (the user, the session): read from the request by the app
 * @property {BackendHooks} [hooks]
 * @property {(event: any) => void} [onEvent]  the live events (`patch`, `resync`) of the backend contract, after each write commits
 * @property {string} [basePath]  a prefix the model's paths are under, such as "/api"
 */

const MAX_BODY = 1024 * 1024;
/** @type {Record<number, string>} */
const TITLES = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 409: 'Conflict', 413: 'Content Too Large', 422: 'Unprocessable Content', 500: 'Internal Server Error' };
/** The RFC 9457 `title` of a status. */
export const problemTitle = (/** @type {number} */ status) => TITLES[status] ?? 'Error';

/** An RFC 9457 problem: `errors` holds one `{ pointer, detail }` per field (`#/slug`). */
const problem = (/** @type {number} */ status, /** @type {string} */ detail, /** @type {{ pointer: string, detail: string }[]} */ errors = []) => new Response(
  JSON.stringify({ type: 'about:blank', title: problemTitle(status), status, detail, ...(errors.length ? { errors } : {}) }),
  { status, headers: { 'content-type': 'application/problem+json; charset=utf-8' } },
);
const send = (/** @type {number} */ status, /** @type {any} */ body) => (status === 204 || body === undefined
  ? new Response(null, { status })
  : new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } }));

/** An error a hook threw, as the error of the rules: a `BackendError`, or any error with `status` and `errors` (`[{ pointer, detail }]`) or `fields` (`{ name: message }`). */
function asBackendError(/** @type {any} */ err) {
  if (err instanceof BackendError) return err;
  if (!err || typeof err !== 'object') return null;
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : null;
  // A server error's own message may name hosts or secrets: it goes to the console, not to the client.
  const detail = status !== null && status >= 500 ? 'Something went wrong in the backend; see its console.' : String(err.detail ?? err.message ?? 'Some fields are not valid.');
  const listed = Array.isArray(err.errors) && err.errors.length && err.errors.every((e) => e && typeof e === 'object' && typeof e.pointer === 'string');
  if (listed) return new BackendError(status ?? 422, detail, err.errors);
  if (isPlainObject(err.fields) && Object.keys(err.fields).length) return new BackendError(status ?? 422, detail, err.fields);
  if (typeof err.pointer === 'string' || typeof err.field === 'string') return new BackendError(status ?? 422, 'Some fields are not valid.', [{ pointer: toPointer(err.pointer ?? err.field), detail }]);
  if (status !== null && status >= 500) console.error('xoong backend:', err);
  return status ? new BackendError(status, detail) : null;
}

/** The text of a request body, read up to 1 MB: a larger one is refused as it arrives, not after it is all in memory. */
async function readText(/** @type {Request} */ request) {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) throw new BackendError(413, 'The body is larger than 1 MB.');
  if (!request.body) return '';
  const reader = request.body.getReader();
  /** @type {Uint8Array[]} */ const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) { await reader.cancel(); throw new BackendError(413, 'The body is larger than 1 MB.'); }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { bytes.set(part, at); at += part.byteLength; }
  return new TextDecoder().decode(bytes);
}

async function readJson(/** @type {Request} */ request, /** @type {boolean} */ emptyIsObject) {
  const raw = await readText(request);
  if (!raw.trim() && emptyIsObject) return {};
  try { return JSON.parse(raw); } catch { throw new BackendError(400, 'The body is not valid JSON.'); }
}

/**
 * @param {Model} model
 * @param {BackendStore} store  `{ list, get, insert, update, remove }`, and `transaction` when the database has one
 * @param {BackendHandlerOptions} [options]
 * @returns {(request: Request) => Promise<Response | null>}
 */
export function createBackendHandler(model, store, options = {}) {
  const [first] = validateModel(model);
  if (first) throw new ModelError(`${first.where}: ${first.message}`, first.fix);
  if (!store || ['list', 'get', 'insert', 'update', 'remove'].some((m) => typeof (/** @type {any} */ (store))[m] !== 'function')) {
    throw new ModelError('createBackendHandler needs a store with list, get, insert, update and remove', 'Pass createMemoryStore(model), createSqliteStore(model, db), or an object with those five methods over your own database.');
  }
  const hooks = options.hooks ?? {};
  const rules = createRules(model, store, { hooks, onEvent: options.onEvent });
  const byPath = new Map(rules.entities.map((e) => [e.path, e]));
  const prefix = (options.basePath ?? '').replace(/\/+$/, '');

  /** What a path names in the model, or null: the handler does not answer paths it does not know. */
  const route = (/** @type {string} */ pathname) => {
    if (prefix && pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return null;
    const segments = pathname.slice(prefix.length).replace(/\/+$/, '').split('/');
    const e = byPath.get(`/${segments[1] ?? ''}`);
    if (segments[0] !== '' || !e) return null;
    /** @type {string[]} */ let rest;
    try { rest = segments.slice(2).map(decodeURIComponent); } catch { return { kind: /** @type {const} */ ('bad'), e }; }
    const n = e.ids.length;
    if (rest.length === 1 && rest[0] === 'upload' && e.entity.upload && hooks.upload) return { kind: /** @type {const} */ ('upload'), e };
    if (e.singleton) {
      if (!rest.length) return { kind: /** @type {const} */ ('item'), e, id: null };
      const action = rest.length === 1 ? e.actions.get(rest[0]) : undefined;
      return action ? { kind: /** @type {const} */ ('action'), e, id: null, action } : null;
    }
    if (!rest.length) return { kind: /** @type {const} */ ('collection'), e };
    if (rest.length === 2 && rest[0] === 'bulk' && e.bulk.has(rest[1])) return { kind: /** @type {const} */ ('bulk'), e, bulk: /** @type {NonNullable<ReturnType<typeof e.bulk.get>>} */ (e.bulk.get(rest[1])) };
    if (rest.length === n) return { kind: /** @type {const} */ ('item'), e, id: rest };
    const action = rest.length === n + 1 ? e.actions.get(rest[n]) : undefined;
    return action ? { kind: /** @type {const} */ ('action'), e, id: rest.slice(0, n), action } : null;
  };

  return async function handle(request) {
    const url = new URL(request.url, 'http://localhost');
    const r = route(url.pathname);
    if (!r) return null;
    const method = request.method.toUpperCase();
    const notAllowed = () => problem(405, `${method} is not allowed on ${url.pathname}.`);
    try {
      if (r.kind === 'bad') throw new BackendError(400, `${url.pathname} is not a valid path: a part of it is not URL-encoded correctly.`);
      const context = options.context ? await options.context(request) : undefined;
      switch (r.kind) {
        case 'collection':
          if (method === 'GET') return send(200, await rules.list(r.e, url.searchParams));
          if (method === 'POST') return send(201, await rules.create(r.e, await readJson(request, false), context));
          return notAllowed();
        case 'item':
          if (method === 'GET') return send(200, await rules.get(r.e, r.id));
          if (method === (r.e.singleton ? 'PUT' : 'PATCH')) return send(200, await rules.update(r.e, r.id, await readJson(request, false), context));
          if (method === 'DELETE' && !r.e.singleton) { await rules.remove(r.e, r.id, context); return send(204); }
          return notAllowed();
        case 'action': {
          if (method !== 'POST') return notAllowed();
          const done = await rules.action(r.e, r.action, r.id, await readJson(request, true), context);
          return send(done.status, done.body);
        }
        case 'bulk': {
          if (method !== 'POST') return notAllowed();
          const done = await rules.bulk(r.e, r.bulk, await readJson(request, false), context);
          return send(done.status, done.body);
        }
        case 'upload': {
          if (method !== 'POST') return notAllowed();
          const out = await /** @type {NonNullable<BackendHooks['upload']>} */ (hooks.upload)({ entity: r.e.name, request, context });
          if (out instanceof Response) return out;
          if (!isPlainObject(out)) throw new BackendError(500, 'hooks.upload must return the fields of the record, or a Response.');
          return send(r.e.singleton ? 200 : 201, await rules.upload(r.e, out, context));
        }
      }
      return null;
    } catch (err) {
      const known = asBackendError(err);
      if (known) return problem(known.status, known.detail, known.errors);
      console.error('xoong backend:', err);
      return problem(500, 'Something went wrong in the backend; see its console.');
    }
  };
}
