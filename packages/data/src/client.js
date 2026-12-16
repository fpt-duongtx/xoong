// @ts-check
import { signal, computed, batch, disposeComputed } from '@xoong/core/signals';
import { nearest } from '@xoong/core/closest';
import { createStore, normalize } from './store.js';
import { fillPath, pathsOverlap } from './invalidate.js';
const segments = (/** @type {string} */ p) => p.split('/').filter(Boolean);

/** Normalized API error. Built from application/problem+json when available. */
export class XoongError extends Error {
  /** @param {{status?:number,title?:string,detail?:string,code?:string,retryAfterS?:number,problem?:any,operation?:string,cause?:any,fields?:Record<string,string>}} init */
  constructor({ status = 0, title, detail, code, retryAfterS, problem, operation, cause, fields }) {
    super(detail || title || (status ? `HTTP ${status}` : 'Network error'));
    this.name = 'XoongError';
    this.status = status;
    this.title = title;
    this.detail = detail;
    this.code = code;
    this.retryAfterS = retryAfterS;
    this.problem = problem;
    this.operation = operation;
    /** Per-field messages ({ email: 'is not valid' }) when the server reports them; empty otherwise. */
    this.fields = fields ?? {};
    if (cause) this.cause = cause;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Build an error from a failed response. Understands RFC 9457 problem+json, `{ error: { code, message, retry_after_s, fields } }`
 * envelopes, FastAPI `{ detail: [{ loc, msg }] }`, Laravel/Rails `{ errors: { field: [msgs] } }`, Django REST `{ field: [msgs] }`,
 * Spring `errors` / `fieldErrors` as `[{ field, defaultMessage }]`, Zod `{ fieldErrors }` and JSON:API `errors: [{ source: { pointer } }]`.
 * Field messages end up in `error.fields`.
 */
const NOT_FIELDS = ['detail', 'message', 'error', 'errors', 'fieldErrors', 'formErrors', 'non_field_errors'];
function fieldErrors(body, env) {
  const out = {};
  const add = (name, msg) => { if (name && msg && !(name in out)) out[String(name)] = String(msg); };
  /** { field: 'msg' | ['msg', ...] | { nested } | [{ nested }] } -> dotted names. `strings` false: only lists of messages count (a bare body also holds metadata). */
  const fromMap = (map, strings, prefix = '') => {
    for (const [k, v] of Object.entries(map)) {
      const name = prefix ? `${prefix}.${k}` : k;
      if (typeof v === 'string') { if (strings) add(name, v); }
      else if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string')) add(name, v.join(' '));
      else if (v && typeof v === 'object') fromMap(v, strings, name);
    }
  };
  const fromList = (list) => { for (const e of list) add(e?.field ?? String(e?.pointer ?? e?.source?.pointer ?? '').replace(/^#?\/(data\/attributes\/)?/, '').replace(/\//g, '.'), e?.detail ?? e?.defaultMessage ?? e?.message); };
  if (env?.fields && typeof env.fields === 'object') for (const [k, v] of Object.entries(env.fields)) add(k, v);
  if (Array.isArray(body?.detail)) for (const d of body.detail) if (Array.isArray(d?.loc)) add(d.loc.filter((x) => x !== 'body').join('.'), d.msg);
  for (const list of [body?.errors, body?.fieldErrors]) {
    if (Array.isArray(list)) fromList(list);
    else if (list && typeof list === 'object') fromMap(list, true);
  }
  if (!Object.keys(out).length && body && typeof body === 'object' && !Array.isArray(body) && !('title' in body || 'type' in body || 'status' in body)) fromMap(Object.fromEntries(Object.entries(body).filter(([k]) => !NOT_FIELDS.includes(k))), false); // Django REST: the body is the map (a problem+json body is not)
  return out;
}

function errorFromBody(status, statusText, body, operation) {
  const env = body?.error && typeof body.error === 'object' ? body.error : undefined;
  const detail = Array.isArray(body?.detail)
    ? body.detail.map((d) => d?.msg ?? String(d)).join('; ')
    : (typeof body?.detail === 'string' ? body.detail : env?.message ?? body?.message ?? (Array.isArray(body?.non_field_errors) ? body.non_field_errors.join(' ') : undefined));
  return new XoongError({
    status, operation, problem: body,
    title: body?.title ?? env?.code ?? statusText,
    detail,
    code: env?.code ?? (typeof body?.code === 'string' ? body.code : undefined),
    retryAfterS: env?.retry_after_s ?? undefined,
    fields: fieldErrors(body, env),
  });
}

/** Stable key part for params: sorted keys, undefined/null dropped. */
function canonical(params = {}) {
  const out = {};
  for (const k of Object.keys(params).sort()) if (params[k] != null) out[k] = Array.isArray(params[k]) ? params[k].map(String) : String(params[k]); // a param is its text in the URL: 1 and "1" are one query
  return JSON.stringify(out);
}

function buildQuery(names = [], params = {}) {
  const sp = new URLSearchParams();
  for (const name of names) {
    const v = params[name];
    if (v == null) continue;
    for (const item of Array.isArray(v) ? v : [v]) sp.append(name, String(item));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

/**
 * @typedef {object} Operation
 * @property {string} id
 * @property {string} method
 * @property {string} path
 * @property {string[]} [query]
 * @property {boolean} [body]
 * @property {any} [response] descriptor
 *
 * @typedef {object} ClientOptions
 * @property {{operations: Record<string, Operation>, entities?: Record<string, any>}} api  contents of .xoong/operations.json
 * @property {string} [baseUrl]
 * @property {typeof fetch} [fetch]
 * @property {() => Record<string,string> | Promise<Record<string,string>>} [headers]  per-request headers (auth)
 * @property {RequestCredentials} [credentials]
 * @property {number} [staleTime]  ms a GET result stays fresh (default 30000)
 * @property {number} [gcTime]     ms an unobserved query is kept (default 300000)
 * @property {boolean} [evictEntities] drop entities no cached query refers to when a query is collected (default true)
 * @property {number} [retry]      GET retries on network/502/503/504 (default 2)
 * @property {number} [retryDelay] base delay in ms, doubled per retry (default 300)
 * @property {Record<string,string[]>} [invalidate] extra rules: mutation operationId -> operationIds to invalidate
 * @property {(e: XoongError) => void} [onError]  global error handler
 * @property {(e: XoongError) => void} [onUnauthorized]
 * @property {string} [streamUrl]  SSE endpoint for `live` views
 * @property {OfflineAdapter} [offline]  `@xoong/offline`: a write that cannot reach the server is queued (when the operation has an idempotency key) and sent again later
 *
 * @typedef {object} OfflineAdapter
 * @property {(client: any, XoongError: any) => void} attach  called once, so the queue can send through `client.mutate(..., { replay: true })`
 * @property {() => boolean} isOffline  true when the browser knows it has no network (the call is queued without trying)
 * @property {(entry: { operation: Operation, params: any, body: any, optimistic: any[], origin?: Element }, rollback: () => void) => void | Promise<void>} queue  keeps the call; throws a XoongError when it cannot be queued
 */

/** @param {ClientOptions} options */
export function createClient(options) {
  const {
    api, baseUrl = '', headers, credentials, staleTime = 30_000, gcTime = 300_000, evictEntities = true,
    retry = 2, retryDelay = 300, invalidate: overrides = {}, onError, onUnauthorized, offline,
  } = options;
  const doFetch = options.fetch ?? globalThis.fetch?.bind(globalThis);
  const store = createStore(api.entities ?? {});
  /** @type {Map<string, Query>} */
  const queries = new Map();
  let mutating = 0;

  const byRoute = new Map();
  for (const operation of Object.values(api.operations)) byRoute.set(`${operation.method.toUpperCase()} ${operation.path}`, operation);

  /** Resolve "listUsers" or "GET /users". */
  function op(ref) {
    const found = (Object.hasOwn(api.operations, ref) ? api.operations[ref] : undefined) ?? byRoute.get(ref.replace(/\s+/g, ' ').trim());
    if (!found) {
      const hint = nearest(ref, [...Object.keys(api.operations), ...byRoute.keys()]);
      throw new Error(`xoong: unknown operation "${ref}"${hint ? `. Closest: "${hint}"` : ''}`);
    }
    return found;
  }

  /** JSON by default; FormData (multipart operations) is sent as it is so the browser sets the boundary. */
  function setBody(init, body) {
    if (body === undefined) return;
    if (typeof FormData !== 'undefined' && body instanceof FormData) init.body = body;
    else { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  }

  /** Fill the fields the hints declare as idempotency keys with a fresh UUID (one per call, kept by the caller on retry). */
  function withKeys(o, body) {
    if (!o.uuid?.length) return body;
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      for (const f of o.uuid) if (!body.has(f)) body.set(f, crypto.randomUUID());
      return body;
    }
    const out = { ...(body ?? {}) };
    for (const f of o.uuid) if (out[f] == null || out[f] === '') out[f] = crypto.randomUUID();
    return out;
  }

  /** `meta.stale` is set when the answer is the last one a service worker kept (the network did not answer). */
  async function request(o, params, body, abort, meta) {
    const t0 = Date.now();
    try { return await send(o, params, body, abort, meta); } catch (e) { if (e instanceof XoongError) e.ms ??= Date.now() - t0; throw e; } // `ms`: how long the call took, for @xoong/observe
  }

  async function send(o, params, body, abort, meta) {
    const url = baseUrl + fillPath(o.path, params, o.id) + buildQuery(o.query, params);
    const extra = headers ? await headers() : {};
    const init = { method: o.method.toUpperCase(), headers: { accept: 'application/json', ...extra }, signal: abort, credentials };
    setBody(init, body);
    const attempts = o.method.toUpperCase() === 'GET' ? retry : 0;
    for (let n = 0; ; n++) {
      let res;
      try {
        res = await doFetch(url, init);
      } catch (cause) {
        if (abort?.aborted) throw cause;
        if (n < attempts) { await sleep(retryDelay * 2 ** n); continue; }
        throw new XoongError({ operation: o.id, cause });
      }
      if (res.ok) {
        if (meta) meta.stale = res.headers?.get?.('x-xoong-stale') === '1';
        if (res.status === 204) return null;
        const text = await res.text();
        let json;
        try { json = text ? JSON.parse(text) : null; } catch (cause) { throw new XoongError({ status: res.status, operation: o.id, cause, detail: 'the response is not valid JSON' }); }
        if (o.unwrap && json && typeof json === 'object') { // { code, message, data } envelopes
          if (!(o.unwrap in json)) throw new XoongError({ status: res.status, operation: o.id, detail: `the response has no "${o.unwrap}" field (hint "unwrap" expects an envelope)` });
          return json[o.unwrap] ?? null;
        }
        return json;
      }
      if ([502, 503, 504].includes(res.status) && n < attempts) { await sleep(retryDelay * 2 ** n); continue; }
      let problem;
      try { problem = await res.json(); } catch { /* not JSON */ }
      throw errorFromBody(res.status, res.statusText, problem, o.id);
    }
  }

  function fail(err) {
    try { const o = op(err.operation); err.method ??= o.method.toUpperCase(); err.path ??= o.path; } catch { /* an error that names no operation of this API */ } // the template path (/users/{id}), for @xoong/observe
    if (err.status === 401) onUnauthorized?.(err);
    if (onError) onError(err);
    else if (!err.status || err.status >= 500) console.error(`xoong: ${err.operation ?? 'request'} failed (${err.status || 'no answer'}): ${err.message}`, err); // nobody asked to handle errors: a server or network failure is never silent
  }

  class Query {
    /** @param {Operation} o @param {any} params */
    constructor(o, params) {
      this.op = o;
      this.params = params;
      this.key = `${o.id}:${canonical(params)}`;
      this.path = fillPath(o.path, params, o.id);
      /** normalized root: entity refs inside */
      this.root = signal(undefined);
      this.status = signal(/** @type {'idle'|'loading'|'success'|'error'} */ ('idle'));
      this.error = signal(/** @type {XoongError|null} */ (null));
      this.data = computed(() => store.denormalize(this.root.value));
      this.updatedAt = 0;
      this.stale = true;
      /** The last answer came from the offline cache, not from the server (`$stale` in a view). */
      this.cached = signal(false);
      this.observers = 0;
      /** @type {Promise<any>|null} */ this.inflight = null;
      this.refetchAfter = false;
      this.waiters = 0;
      /** @type {AbortController|null} */ this.abort = null;
      this.gcTimer = undefined;
    }
    isFresh() { return !this.stale && Date.now() - this.updatedAt < staleTime; }

    /** Drop this query after gcTime unless something starts observing it. */
    armGc() {
      clearTimeout(this.gcTimer);
      if (!Number.isFinite(gcTime)) return;
      this.gcTimer = setTimeout(() => {
        if (this.observers === 0 && queries.get(this.key) === this) {
          queries.delete(this.key); disposeComputed(this.data);
          if (evictEntities) store.sweep([...queries.values()].map((q) => q.root.peek())); // entities nothing on screen or in cache refers to
        }
      }, gcTime);
      this.gcTimer.unref?.();
    }

    /** Fetch now (deduplicated). Resolves with denormalized data. */
    fetch() {
      if (this.inflight) return this.inflight;
      batch(() => { this.status.value = 'loading'; this.error.value = null; });
      const ctl = new AbortController();
      this.abort = ctl;
      /** @type {Promise<any>} */ let self;
      const meta = { stale: false };
      self = request(this.op, this.params, undefined, ctl.signal, meta)
        .then((json) => {
          if (ctl.signal.aborted) throw ctl.signal.reason; // cancelled (reset(), the view moved on) while a fetch that ignores the signal answered
          batch(() => {
            this.root.value = normalize(store, this.op.response, json);
            this.status.value = 'success';
            this.cached.value = meta.stale;
            this.updatedAt = Date.now();
            this.stale = !!meta.stale; // an answer from the offline cache is shown, but is asked for again as soon as something looks
          });
          return this.data.peek();
        })
        .catch((err) => {
          if (ctl.signal.aborted) { // nobody wants this result any more: back to "not loaded", no error
            if (!this.inflight || this.inflight === self) { // unless a newer fetch of this query already took over
              batch(() => { this.status.value = this.root.peek() === undefined ? 'idle' : 'success'; });
              this.stale = true;
            }
            throw err;
          }
          const e = err instanceof XoongError ? err : new XoongError({ operation: this.op.id, cause: err, detail: String(err?.message ?? err) });
          batch(() => { this.status.value = 'error'; this.error.value = e; });
          fail(e);
          throw e;
        })
        .finally(() => {
          if (this.inflight && this.inflight !== self) return; // a newer fetch owns the query now
          this.inflight = null;
          if (this.refetchAfter) { this.refetchAfter = false; this.fetch().catch(() => {}); }
        });
      this.inflight = self;
      return self;
    }

    /** Start observing (a view is showing this query). Fetches if stale. */
    retain() {
      this.observers++;
      clearTimeout(this.gcTimer);
      if (!this.isFresh()) this.fetch().catch(() => {});
    }
    release() {
      this.observers = Math.max(0, this.observers - 1);
      // The view moved on (params changed or it was removed) while the request runs: cancel it, unless `load()` waits for it.
      if (this.observers === 0 && this.waiters === 0 && this.inflight) {
        this.abort?.abort();
        this.inflight = null; // a retain() right after (same params selected again) must start a fresh request
        this.abort = null;
      }
      if (this.observers === 0) this.armGc();
    }
    /** Mark stale; refetch right away only if something is watching. */
    invalidate() {
      this.stale = true;
      if (this.observers > 0) {
        if (this.inflight) this.refetchAfter = true; else this.fetch().catch(() => {});
      }
    }
  }

  const client = {
    store, op, api,

    /**
     * Fetch an operation's answer as text, not as JSON (a CSV export): same url, headers and credentials, same errors; `accept` defaults to text/csv.
     * Resolves with `{ text, type }`. Not cached. Pass { signal } to cancel.
     */
    async download(ref, params = {}, { signal: abort, accept = 'text/csv' } = {}) {
      const o = op(ref);
      const extra = headers ? await headers() : {};
      let res;
      try { res = await doFetch(baseUrl + fillPath(o.path, params, o.id) + buildQuery(o.query, params), { method: o.method.toUpperCase(), headers: { accept, ...extra }, signal: abort, credentials }); } catch (cause) {
        if (abort?.aborted) throw cause;
        const e = new XoongError({ operation: o.id, cause }); fail(e); throw e;
      }
      if (!res.ok) {
        let problem; try { problem = await res.json(); } catch { /* not JSON */ }
        const e = errorFromBody(res.status, res.statusText, problem, o.id); fail(e); throw e;
      }
      return { text: await res.text(), type: res.headers?.get?.('content-type') ?? '' };
    },

    /** Get (or create) the shared Query for an operation + params. Does not fetch. */
    query(ref, params = {}) {
      const o = op(ref);
      if (o.method.toUpperCase() !== 'GET') throw new Error(`xoong: "${o.id}" is a ${o.method} operation; use mutate()`);
      const key = `${o.id}:${canonical(params)}`;
      let q = queries.get(key);
      if (!q) { queries.set(key, (q = new Query(o, params))); q.armGc(); }
      return q;
    },

    /**
     * Put data the server already has (rendered into the page, a bootstrap payload) into the cache as if the GET had run: entities are
     * shared like any response, and a view that asks for this operation and these params shows it at once, with no request until it is stale.
     */
    seed(ref, params = {}, json) {
      const q = client.query(ref, params);
      batch(() => {
        q.root.value = normalize(store, q.op.response, json);
        q.status.value = 'success';
        q.error.value = null;
        q.updatedAt = Date.now();
        q.stale = false;
      });
      return q.data.peek();
    },

    /** Fetch a GET operation once (respecting freshness) and resolve with plain data. */
    async load(ref, params = {}) {
      const q = client.query(ref, params);
      if (q.isFresh()) return q.data.peek();
      q.waiters++;
      try { return await q.fetch(); } finally { q.waiters--; }
    },

    /**
     * Call a mutating operation. Upserts returned entities, then invalidates
     * affected queries (path-prefix rule + overrides from `options.invalidate`).
     * `options.optimistic`: [{ $ref: 'User#1', patch: { status: 'disabled' } }] applies a provisional change to loaded entities
     * until the call finishes, and undoes it if the call fails.
     * With `options.offline` (see ClientOptions) a call that gets no answer is kept for later when the operation has an idempotency key, and
     * resolves with undefined; its optimistic change stays. `origin` is the element that made the call (an error of the replay is told there);
     * `replay` is the queue sending a kept call.
     */
    async mutate(ref, params = {}, body, { optimistic, origin, replay } = {}) {
      const o = op(ref);
      if (o.method.toUpperCase() === 'GET') throw new Error(`xoong: "${o.id}" is a GET operation; use query()/load()`);
      let json;
      mutating++;
      // Optimistic updates: show the expected result at once; take it back if the call fails.
      const undo = (optimistic ?? []).map((u) => store.optimistic(u.$ref, u.patch));
      const sent = withKeys(o, body);
      try {
        if (offline && !replay && offline.isOffline()) throw new XoongError({ operation: o.id, detail: 'no network' });
        json = await request(o, params, sent);
      } catch (err) {
        if (offline && !replay && err instanceof XoongError && !err.status) { // no answer: keep the call for later if the operation can be sent twice
          try { await offline.queue({ operation: o, params, body: sent, optimistic: optimistic ?? [], origin }, () => undo.reverse().forEach((u) => u())); return undefined; } catch (queueError) { err = queueError; }
        }
        undo.reverse().forEach((u) => u());
        // A failed request is already a XoongError (a fetch failure is "Network error", a bad status carries the server's answer). Anything
        // else is a mistake in the caller's code (a `headers()` callback that throws, a body that cannot be serialised): pass it on as it is.
        if (!(err instanceof XoongError)) throw err;
        if (!replay) fail(err); // a replayed call reports to the queue, which decides what the person sees
        throw err;
      } finally {
        mutating--;
      }
      /** @type {any} */ let root;
      batch(() => {
        const touched = new Set();
        root = json == null ? json : normalize(store, o.response, json, touched);
        const concrete = fillPath(o.path, params, o.id);
        const extra = new Set((overrides[o.id] ?? []).map((r) => op(r).id));
        const gone = o.method.toUpperCase() === 'DELETE' && /\}$/.test(o.path) ? segments(concrete).length : 0; // a record (/users/{id}), not a whole collection
        for (const q of queries.values()) {
          if (!(extra.has(q.op.id) || pathsOverlap(q.path, concrete))) continue;
          // A DELETE removed the record at its path: asking for it (or for what lies under it) again would only answer 404 while the screen moves on
          // (xo-then). Such a query is stale, so a view that shows it later asks again; it is not refetched now.
          if (gone && !extra.has(q.op.id) && segments(q.path).length >= gone) { q.stale = true; continue; }
          // The response just rewrote the very entity this detail query shows: it is already fresh.
          const shown = q.root.peek();
          if (!extra.has(q.op.id) && shown && typeof shown.$ref === 'string' && touched.has(shown.$ref)) {
            q.stale = false; q.updatedAt = Date.now();
            continue;
          }
          q.invalidate();
        }
      });
      return store.denormalize(root);
    },

    /**
     * Call an operation that answers with Server-Sent Events (for example a chat
     * reply streamed over POST) and iterate its events:
     *
     *   for await (const ev of client.stream('POST /v1/sessions/{sid}/messages/stream', { sid }, body)) ...
     *
     * Each event is { event, data, json, id }; `json` is `data` parsed when it is valid JSON.
     * Pass { signal } to cancel. Not cached; use a normal operation for data you want in the store.
     */
    async *stream(ref, params = {}, body, { signal: abort } = {}) {
      const o = op(ref);
      const url = baseUrl + fillPath(o.path, params, o.id) + buildQuery(o.query, params);
      const extra = headers ? await headers() : {};
      const init = { method: o.method.toUpperCase(), headers: { accept: 'text/event-stream', ...extra }, signal: abort, credentials };
      setBody(init, withKeys(o, body));
      let res;
      try { res = await doFetch(url, init); } catch (cause) {
        if (abort?.aborted) throw cause;
        const e = new XoongError({ operation: o.id, cause }); fail(e); throw e;
      }
      if (!res.ok) {
        let problem; try { problem = await res.json(); } catch { /* not JSON */ }
        const e = errorFromBody(res.status, res.statusText, problem, o.id); fail(e); throw e;
      }
      if (!res.body) return;
      const reader = res.body.getReader();
      abort?.addEventListener('abort', () => reader.cancel().catch(() => {}), { once: true }); // stop reading even if fetch ignores the signal
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          buffer += decoder.decode(value, { stream: !done });
          let m;
          while ((m = /\r?\n\r?\n/.exec(buffer))) {
            const ev = parseSse(buffer.slice(0, m.index));
            buffer = buffer.slice(m.index + m[0].length);
            if (ev) yield ev;
          }
          if (done) { const ev = parseSse(buffer); if (ev) yield ev; return; }
        }
      } finally {
        reader.cancel().catch(() => {});
      }
    },

    /** Invalidate every cached query (e.g. after a stream resync). */
    invalidateAll() {
      for (const q of queries.values()) q.invalidate();
    },

    /**
     * Forget everything this client loaded (a logout, another user): requests in flight are cancelled, cached queries and the entity store are
     * dropped, and what a mounted view shows is fetched again. Mutations already sent are not cancelled.
     */
    reset() {
      batch(() => {
        for (const q of [...queries.values()]) {
          q.abort?.abort(); q.inflight = null;
          batch(() => { q.root.value = undefined; q.status.value = 'idle'; q.error.value = null; });
          q.stale = true; q.updatedAt = 0;
          if (!q.observers) { clearTimeout(q.gcTimer); queries.delete(q.key); disposeComputed(q.data); }
        }
        store.clear();
      });
      for (const q of queries.values()) q.fetch().catch(() => {}); // the ones a view is showing
    },

    /** Number of requests in flight (used by test helpers to wait until idle). */
    get pending() { let n = mutating; for (const q of queries.values()) if (q.inflight) n++; return n; },

    /** Number of cached queries (diagnostics). */
    get size() { return queries.size; },
  };
  offline?.attach(client, XoongError);
  return client;
}

function parseSse(block) {
  let event = 'message', id, data = [];
  for (const line of block.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) continue;
    const i = line.indexOf(':');
    const field = i < 0 ? line : line.slice(0, i);
    const value = i < 0 ? '' : line.slice(i + 1).replace(/^ /, '');
    if (field === 'event') event = value; else if (field === 'data') data.push(value); else if (field === 'id') id = value;
  }
  if (!data.length) return null;
  const raw = data.join('\n');
  let json; try { json = JSON.parse(raw); } catch { /* plain text */ }
  return { event, data: raw, json, id };
}
