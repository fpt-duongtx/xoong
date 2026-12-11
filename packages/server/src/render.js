// @ts-check
/**
 * Request-time rendering and the page cache of @xoong/server (ADR-0019, ADR-0020). Portable: no Node import. The renderer is injected
 * (`createRenderer` from @xoong/ssr, or `nodeRender()` from @xoong/server/node), so this file works wherever a Fetch-API handler runs.
 */
import { pathsOverlap } from '@xoong/data/invalidate';

/** Match a path against `/products/:id` (a trailing `*` takes the rest): the `:name` values, or null. */
export function matchPath(pattern, pathname) {
  const want = pattern.split('/').filter(Boolean), have = pathname.split('/').filter(Boolean);
  /** @type {Record<string, string>} */ const out = {};
  for (let i = 0; i < want.length; i++) {
    if (want[i] === '*') return out;
    if (i >= have.length) return null;
    if (want[i].startsWith(':')) { try { out[want[i].slice(1)] = decodeURIComponent(have[i]); } catch { return null; } } else if (want[i] !== have[i]) return null;
  }
  return want.length === have.length ? out : null;
}

/**
 * The store of cached pages, in memory: a least-recently-used map with a size limit. A project with several server processes passes its own
 * with the same four methods (`get`, `set`, `delete`, `entries`), which may be asynchronous.
 * @param {{ max?: number }} [options]
 */
export function memoryStore({ max = 200 } = {}) {
  const map = new Map();
  return {
    get(key) { const e = map.get(key); if (e) { map.delete(key); map.set(key, e); } return e; },
    set(key, entry) { map.delete(key); map.set(key, entry); while (map.size > max) map.delete(map.keys().next().value); },
    delete(key) { map.delete(key); },
    entries() { return [...map.entries()]; },
    get size() { return map.size; },
  };
}

/** The operations as matchers, so a method and path can be named by operationId (the invalidate overrides are written with operationIds). */
export function operationMatchers(operations) {
  return Object.values(operations?.operations ?? {}).map((o) => ({ id: o.id, method: String(o.method).toUpperCase(), regex: new RegExp(`^${String(o.path).split(/\{[^}]+\}/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+')}/?$`) }));
}

/** Compare without stopping at the first difference. */
const sameSecret = (a, b) => { let d = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0); return d === 0; };

const etagOf = (text) => { let h = 2166136261; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); } return `"${(h >>> 0).toString(36)}-${text.length.toString(36)}"`; };

/**
 * @param {any} config the `render` option of createHandler
 */
export function createPages(config) {
  const { renderer, pages = [], forward = [], cache, operations, invalidate = {}, secret, store = memoryStore(), now = () => Date.now() } = config;
  if (!renderer || typeof renderer.render !== 'function') throw new Error('xoong server: render needs a renderer (createRenderer from @xoong/ssr, or nodeRender() from @xoong/server/node)');
  const forwarded = forward.map((h) => String(h).toLowerCase());
  const matchers = operationMatchers(operations);
  const refreshing = new Map();

  /** The page entry for a request, or null: a path pattern, `{ path, file, cache, stream }`, or a function. */
  function pageFor(request, pathname) {
    const list = typeof pages === 'function' ? [pages] : pages;
    for (const entry of list) {
      if (typeof entry === 'function') { const r = entry(request); if (r) return typeof r === 'object' ? { pattern: undefined, ...r } : { pattern: undefined }; continue; }
      const e = typeof entry === 'string' ? { path: entry } : entry;
      if (matchPath(e.path, pathname)) return { ...e, pattern: e.path };
    }
    return null;
  }

  const policyOf = (entry) => {
    const c = entry.cache ?? cache;
    return c && Number(c.maxAge) >= 0 ? { maxAge: Number(c.maxAge), swr: Number(c.staleWhileRevalidate ?? 0) } : null;
  };
  /** A page that forwards the visitor's credentials is the visitor's own: never in the shared store, whatever its policy says. */
  const isPrivate = () => forwarded.length > 0;

  function headersFor(request) {
    /** @type {Record<string, string>} */ const out = {};
    for (const name of forwarded) { const v = request.headers.get(name); if (v != null) out[name] = v; }
    return out;
  }

  function respond(request, { html, status, etag }, { policy, state, extra = {} }) {
    const h = new Headers({ 'content-type': 'text/html; charset=utf-8', etag, ...extra });
    if (isPrivate()) {
      h.set('cache-control', policy ? `private, max-age=${policy.maxAge}` : 'private, no-cache');
      if (forwarded.length) h.set('vary', forwarded.join(', '));
    } else if (policy) h.set('cache-control', `public, max-age=${policy.maxAge}${policy.swr ? `, stale-while-revalidate=${policy.swr}` : ''}`);
    else h.set('cache-control', 'no-cache');
    if (state) h.set('x-xoong-cache', state);
    const match = request.headers.get('if-none-match');
    if (status === 200 && match && match.split(',').some((t) => t.trim().replace(/^W\//, '') === etag)) { h.delete('content-type'); return new Response(null, { status: 304, headers: h }); }
    return new Response(request.method === 'HEAD' ? null : html, { status, headers: h });
  }

  /** Render, and keep the result when it may be kept. Concurrent renders of one URL share one run. */
  function renderStored(key, source, entry, request, url, cacheable) {
    const running = cacheable && refreshing.get(key);
    if (running) return running;
    const run = (async () => {
      const out = await renderer.render(source, { url: url.href, headers: headersFor(request), pattern: entry.pattern });
      const rec = { html: out.html, status: out.status, etag: etagOf(out.html), tags: out.tags, storedAt: now(), stale: false };
      if (cacheable && out.status < 500) await store.set(key, rec);
      return rec;
    })();
    if (cacheable) { refreshing.set(key, run); run.then(() => refreshing.delete(key), () => refreshing.delete(key)); }
    return run;
  }

  /**
   * Answer a request for a rendered page.
   * @param {Request} request @param {URL} url @param {string} pathname
   * @param {() => Promise<string | null>} loadSource the page's own HTML (client-rendered), for rendering and as the fallback
   * @returns {Promise<Response | null>} null when the path is not a rendered page
   */
  async function handle(request, url, pathname, loadSource) {
    const entry = pageFor(request, pathname);
    if (!entry) return null;
    const source = await loadSource(entry);
    if (source == null) return null;
    const policy = policyOf(entry);
    const cacheable = !!policy && !isPrivate();
    const key = url.pathname + url.search;
    if (cacheable) {
      const hit = await store.get(key);
      if (hit) {
        const age = (now() - hit.storedAt) / 1000;
        if (!hit.stale && age < policy.maxAge) return respond(request, hit, { policy, state: 'HIT' });
        if (age < policy.maxAge + policy.swr || hit.stale) { // stale: answer now, render once in the background
          renderStored(key, source, entry, request, url, true).catch(() => { /* the stale page stays; the next request tries again */ });
          return respond(request, hit, { policy, state: 'STALE' });
        }
      }
    }
    const fallback = (reason, error) => {
      config.onError?.(error, request);
      return new Response(request.method === 'HEAD' ? null : source, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'server-timing': `xo-render;desc="${reason}"` } });
    };
    if (entry.stream && !cacheable && request.method === 'GET') return stream(request, source, entry, url, fallback);
    try {
      const rec = await renderStored(key, source, entry, request, url, cacheable);
      return respond(request, rec, { policy: cacheable || isPrivate() ? policy : null, state: cacheable ? 'MISS' : undefined });
    } catch (error) {
      return fallback(/** @type {any} */ (error)?.code === 'XO_RENDER_TIMEOUT' ? 'timeout' : 'error', error);
    }
  }

  /** `stream: true` on a page: the head goes out as soon as it is known, the body when the data is in. The status is 200 whatever the views answer. */
  function stream(request, source, entry, url, fallback) {
    const enc = new TextEncoder();
    let sent = false;
    return new Promise((resolve) => {
      let controller;
      const body = new ReadableStream({ start(c) { controller = c; } });
      const start = (first) => { sent = true; resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': isPrivate() ? 'private, no-cache' : 'no-cache', ...(forwarded.length ? { vary: forwarded.join(', ') } : {}) } })); controller.enqueue(enc.encode(first)); };
      renderer.render(source, { url: url.href, headers: headersFor(request), pattern: entry.pattern, onShell: (shell) => { if (!sent) start(shell); } }).then((out) => {
        if (!sent) { start(out.html); controller.close(); return; }
        controller.enqueue(enc.encode(out.tail ?? out.html)); controller.close();
      }, (error) => {
        if (!sent) { resolve(fallback(error?.code === 'XO_RENDER_TIMEOUT' ? 'timeout' : 'error', error)); return; }
        config.onError?.(error, request);
        controller.enqueue(enc.encode(/<body[\s\S]*$/i.exec(source)?.[0] ?? '')); // the client-rendered body: the page works, only later
        controller.close();
      });
    });
  }

  /**
   * A write went through the proxy and the API answered 2xx: the stored pages that read what it changed are stale now.
   * The rule is the client cache's: `pathsOverlap`, and the `invalidate` overrides (mutation operationId -> operationIds).
   * @param {string} method @param {string} path the path as the API sees it (no proxy prefix)
   */
  async function mutated(method, path) {
    const op = matchers.find((m) => m.method === method.toUpperCase() && m.regex.test(path));
    const extra = new Set(op ? invalidate[op.id] ?? [] : []);
    return markStale((tag) => extra.has(tag.operationId) || pathsOverlap(tag.path, path));
  }

  async function markStale(test) {
    let n = 0;
    for (const [key, entry] of await store.entries()) {
      if (entry.stale || !entry.tags?.some(test)) continue;
      await store.set(key, { ...entry, stale: true });
      n++;
    }
    return n;
  }

  /** `POST /_xoong/revalidate` with `Authorization: Bearer <secret>` and `{ tags: ['/products'] }` or `{ operation, params }`, or `{ all: true }`. */
  async function revalidate(request) {
    if (!secret) return new Response('Not found', { status: 404 });
    const given = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
    if (!sameSecret(given, secret)) return json(401, { error: 'unauthorized' });
    /** @type {any} */ let body;
    try { body = await request.json(); } catch { return json(400, { error: 'send JSON: { "tags": ["/products"] } or { "operation": "updateProduct", "params": { "id": 7 } }' }); }
    let count;
    if (body?.all === true) count = await markStale(() => true);
    else if (Array.isArray(body?.tags)) { const paths = body.tags.map(String); count = await markStale((tag) => paths.some((p) => pathsOverlap(tag.path, p))); }
    else if (typeof body?.operation === 'string') {
      const op = operations?.operations?.[body.operation];
      if (!op) return json(400, { error: `unknown operation "${body.operation}"` });
      const path = String(op.path).replace(/\{([^}]+)\}/g, (_, n) => encodeURIComponent(String(body.params?.[n] ?? '')));
      if (/\/\/|\/$/.test(path) && /\{/.test(op.path)) return json(400, { error: 'params are missing for the operation path' });
      const extra = new Set(invalidate[body.operation] ?? []);
      count = await markStale((tag) => extra.has(tag.operationId) || pathsOverlap(tag.path, path));
    } else return json(400, { error: 'send "tags", "operation" or "all"' });
    return json(200, { invalidated: count });
  }
  const json = (status, value) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

  return { handle, mutated, revalidate, store, isRevalidate: (/** @type {string} */ p) => p === '/_xoong/revalidate' };
}
