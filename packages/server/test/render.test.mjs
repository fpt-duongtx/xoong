// ADR-0019 and ADR-0020 in the handler: request-time pages, credentials, the page cache and its invalidation.
import { describe, it, expect, afterAll } from 'vitest';
import http from 'node:http';
import { createHandler, memoryStore } from '../src/index.js';
import { nodeRender } from '../src/node.js';

const operations = { version: 1, entities: {}, operations: {
  listProducts: { id: 'listProducts', method: 'GET', path: '/products', response: null },
  getProduct: { id: 'getProduct', method: 'GET', path: '/products/{id}', response: null },
  updateProduct: { id: 'updateProduct', method: 'PATCH', path: '/products/{id}', response: null },
  runImport: { id: 'runImport', method: 'POST', path: '/actions/import', response: null },
  getPrices: { id: 'getPrices', method: 'GET', path: '/prices', response: null },
} };
const SHELL = '<!doctype html><html><head><title>Shop</title></head><body><xo-view get="/products">x</xo-view></body></html>';
const files = async (path) => (path === '/product.html' || path === '/index.html' ? { body: SHELL } : null);

/** A renderer that counts renders and records what each was given. */
function fakeRenderer({ tags = [{ method: 'GET', path: '/products/7', operationId: 'getProduct' }], status = 200, fail, delay = 0 } = {}) {
  const calls = [];
  return { calls, async render(html, o) {
    calls.push(o);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    if (fail) throw fail;
    return { html: `<html>rendered ${calls.length} for ${o.headers.cookie ?? 'nobody'} at ${o.url}</html>`, status, tags, tail: null };
  } };
}
const upstream = [];
const api = async (url, init) => { upstream.push(`${init.method} ${new URL(url).pathname}`); return new Response('{}', { status: 200 }); };
const make = (renderer, render = {}, extra = {}) => createHandler({ files, proxy: { '/api': 'http://backend.test' }, fetch: api, render: { renderer, operations, pages: ['/products/:id'], cache: { maxAge: 60, staleWhileRevalidate: 300 }, ...render }, ...extra });
const get = (h, path, headers = {}) => h(new Request('http://x' + path, { headers }));
const mutate = (h, method, path) => h(new Request('http://x' + path, { method, body: '{}' }));

describe('request-time pages', () => {
  it('renders a matching page with the URL and the pattern, and serves other pages as files', async () => {
    const r = fakeRenderer();
    const h = make(r);
    const res = await get(h, '/products/7?x=1');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('rendered 1 for nobody at http://x/products/7?x=1');
    expect(r.calls[0].pattern).toBe('/products/:id');
    expect((await get(h, '/index.html')).headers.get('cache-control')).toBe('no-cache'); // not a page of the list: a plain file
    expect(r.calls).toHaveLength(1);
  });
  it('the page status comes from the renderer (the primary view\'s 404)', async () => {
    const res = await get(make(fakeRenderer({ status: 404 })), '/products/9');
    expect(res.status).toBe(404);
  });
  it('a function selects pages too', async () => {
    const r = fakeRenderer();
    const h = make(r, { pages: (req) => new URL(req.url).pathname.startsWith('/p') ? { file: '/product.html' } : false });
    expect((await get(h, '/p')).status).toBe(200);
    expect(r.calls).toHaveLength(1);
  });
  it('a timeout or a failure serves the client-rendered page with Server-Timing, never stored', async () => {
    const h = make(fakeRenderer({ fail: Object.assign(new Error('slow'), { code: 'XO_RENDER_TIMEOUT' }) }));
    const res = await get(h, '/products/7');
    expect(res.status).toBe(200);
    expect(res.headers.get('server-timing')).toBe('xo-render;desc="timeout"');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toBe(SHELL);
    const bad = await get(make(fakeRenderer({ fail: new Error('boom') })), '/products/7');
    expect(bad.headers.get('server-timing')).toBe('xo-render;desc="error"');
  });
});

describe('credentials', () => {
  it('only the listed headers reach the renderer, and nothing when the list is empty', async () => {
    const r = fakeRenderer();
    await get(make(r, { forward: ['cookie'], cache: undefined }), '/products/7', { cookie: 'sid=1', authorization: 'Bearer z', 'x-other': 'y' });
    expect(r.calls[0].headers).toEqual({ cookie: 'sid=1' });
    const r2 = fakeRenderer();
    await get(make(r2), '/products/7', { cookie: 'sid=1' });
    expect(r2.calls[0].headers).toEqual({});
  });
  it('a page that forwards credentials is private and never stored, whatever its policy says', async () => {
    const r = fakeRenderer();
    const store = memoryStore();
    const h = make(r, { forward: ['cookie'], store });
    const a = await get(h, '/products/7', { cookie: 'sid=a' });
    const b = await get(h, '/products/7', { cookie: 'sid=b' });
    expect(await a.text()).toContain('for sid=a');
    expect(await b.text()).toContain('for sid=b'); // one visitor never gets the other's page
    expect(a.headers.get('cache-control')).toMatch(/^private/);
    expect(a.headers.get('vary')).toBe('cookie');
    expect(store.size).toBe(0);
    expect(r.calls).toHaveLength(2);
  });
});

describe('the page cache', () => {
  it('a second request is a hit with Cache-Control and an ETag; If-None-Match answers 304', async () => {
    const r = fakeRenderer();
    const h = make(r);
    const first = await get(h, '/products/7');
    expect(first.headers.get('cache-control')).toBe('public, max-age=60, stale-while-revalidate=300');
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();
    const second = await get(h, '/products/7');
    expect(second.headers.get('x-xoong-cache')).toBe('HIT');
    expect(r.calls).toHaveLength(1);
    const cond = await get(h, '/products/7', { 'if-none-match': etag });
    expect([cond.status, await cond.text()]).toEqual([304, '']);
    expect((await get(h, '/products/8')).headers.get('x-xoong-cache')).toBe('MISS'); // another URL, another entry
  });
  it('concurrent first requests share one render', async () => {
    const r = fakeRenderer({ delay: 30 });
    const h = make(r);
    await Promise.all([get(h, '/products/7'), get(h, '/products/7'), get(h, '/products/7')]);
    expect(r.calls).toHaveLength(1);
  });
  it('a mutation through the proxy makes the pages that read it stale: the next request gets the old page and one render starts', async () => {
    const r = fakeRenderer({ tags: [{ method: 'GET', path: '/products/7', operationId: 'getProduct' }, { method: 'GET', path: '/products', operationId: 'listProducts' }] });
    const h = make(r);
    await get(h, '/products/7');
    await get(h, '/products/8'); // same tags in this fake: both read /products/7 and /products
    expect((await mutate(h, 'PATCH', '/api/products/7')).status).toBe(200);
    expect(upstream.at(-1)).toBe('PATCH /products/7');
    const stale = await get(h, '/products/7');
    expect(stale.headers.get('x-xoong-cache')).toBe('STALE');
    expect(await stale.text()).toContain('rendered 1');
    await new Promise((r) => setTimeout(r, 20));
    expect(r.calls).toHaveLength(3); // /7 and /8 first, then one background render of /7
    const fresh = await get(h, '/products/7');
    expect(fresh.headers.get('x-xoong-cache')).toBe('HIT');
    expect(await fresh.text()).toContain('rendered 3');
  });
  it('a mutation that overlaps nothing the page read keeps it; a failed mutation drops nothing', async () => {
    const r = fakeRenderer({ tags: [{ method: 'GET', path: '/products/7', operationId: 'getProduct' }] });
    const h = make(r, {}, { fetch: async (url, init) => new Response('{}', { status: init.method === 'DELETE' ? 500 : 200 }) });
    await get(h, '/products/7');
    await mutate(h, 'PATCH', '/api/products/8');
    await mutate(h, 'DELETE', '/api/products/7'); // 500: not applied
    expect((await get(h, '/products/7')).headers.get('x-xoong-cache')).toBe('HIT');
  });
  it('the invalidate overrides name what the paths do not say', async () => {
    const r = fakeRenderer({ tags: [{ method: 'GET', path: '/prices', operationId: 'getPrices' }] });
    const h = make(r, { invalidate: { runImport: ['getPrices'] } });
    await get(h, '/products/7');
    await mutate(h, 'POST', '/api/actions/import');
    expect((await get(h, '/products/7')).headers.get('x-xoong-cache')).toBe('STALE');
    const r2 = fakeRenderer({ tags: [{ method: 'GET', path: '/prices', operationId: 'getPrices' }] });
    const plain = make(r2);
    await get(plain, '/products/7');
    await mutate(plain, 'POST', '/api/actions/import');
    expect((await get(plain, '/products/7')).headers.get('x-xoong-cache')).toBe('HIT'); // no override, no overlap
  });
  it('an expired entry past its stale window is rendered again before answering', async () => {
    let t = 0;
    const r = fakeRenderer();
    const h = make(r, { now: () => t, cache: { maxAge: 10, staleWhileRevalidate: 5 } });
    await get(h, '/products/7');
    t = 12_000;
    expect((await get(h, '/products/7')).headers.get('x-xoong-cache')).toBe('STALE');
    await new Promise((x) => setTimeout(x, 10));
    t = 40_000;
    const res = await get(h, '/products/7');
    expect(res.headers.get('x-xoong-cache')).toBe('MISS');
  });
  it('a page policy beats the default, and a page with no policy is not cached', async () => {
    const r = fakeRenderer();
    const h = make(r, { pages: [{ path: '/products/:id', cache: { maxAge: 5 } }, '/other/:id'], cache: undefined });
    expect((await get(h, '/products/7')).headers.get('cache-control')).toBe('public, max-age=5');
    await get(h, '/products/7');
    expect(r.calls).toHaveLength(1);
    await get(h, '/other/1'); await get(h, '/other/1');
    expect(r.calls).toHaveLength(3);
  });
});

describe('POST /_xoong/revalidate', () => {
  it('needs the secret, then drops by tags, by operation and params, or all', async () => {
    const r = fakeRenderer();
    const h = make(r, { secret: 's3cret' });
    const post = (body, auth = 'Bearer s3cret') => h(new Request('http://x/_xoong/revalidate', { method: 'POST', headers: { authorization: auth }, body: JSON.stringify(body) }));
    await get(h, '/products/7');
    expect((await post({ all: true }, 'Bearer nope')).status).toBe(401);
    expect((await get(h, '/products/7')).headers.get('x-xoong-cache')).toBe('HIT');
    expect(await (await post({ tags: ['/products/9'] })).json()).toEqual({ invalidated: 0 });
    expect(await (await post({ operation: 'updateProduct', params: { id: 7 } })).json()).toEqual({ invalidated: 1 });
    expect((await get(h, '/products/7')).headers.get('x-xoong-cache')).toBe('STALE');
    await new Promise((x) => setTimeout(x, 10));
    expect(await (await post({ tags: ['/products'] })).json()).toEqual({ invalidated: 1 });
    expect((await post({ nothing: 1 })).status).toBe(400);
  });
  it('is not there without a secret', async () => {
    const h = make(fakeRenderer());
    expect((await h(new Request('http://x/_xoong/revalidate', { method: 'POST', body: '{}' }))).status).toBe(404);
  });
});

describe('the store port', () => {
  it('the memory store is a least-recently-used map', () => {
    const s = memoryStore({ max: 2 });
    s.set('a', 1); s.set('b', 2); s.get('a'); s.set('c', 3);
    expect([...s.entries()].map(([k]) => k)).toEqual(['a', 'c']);
  });
  it('a store of the project\'s own is used', async () => {
    const seen = [];
    const mem = memoryStore();
    const store = { get: (k) => (seen.push('get'), mem.get(k)), set: (k, e) => (seen.push('set'), mem.set(k, e)), delete: (k) => mem.delete(k), entries: () => mem.entries() };
    const h = make(fakeRenderer(), { store });
    await get(h, '/products/7'); await get(h, '/products/7');
    expect(seen).toEqual(['get', 'set', 'get']);
  });
});

describe('streaming', () => {
  it('stream: true sends the head before the data is in', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const renderer = { async render(html, o) { o.onShell('<!doctype html><head></head>\n'); await gate; return { html: 'FULL', status: 200, tags: [], tail: '<body>done</body>' }; } };
    const h = make(renderer, { pages: [{ path: '/products/:id', stream: true }], cache: undefined });
    const res = await get(h, '/products/7');
    const reader = res.body.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toBe('<!doctype html><head></head>\n');
    release();
    const second = new TextDecoder().decode((await reader.read()).value);
    expect(second).toBe('<body>done</body>');
    expect((await reader.read()).done).toBe(true);
  });
  it('a failure after the head sends the client-rendered body', async () => {
    const renderer = { async render(html, o) { o.onShell('<head></head>'); throw new Error('boom'); } };
    const h = make(renderer, { pages: [{ path: '/products/:id', stream: true }], cache: undefined });
    const text = await (await get(h, '/products/7')).text();
    expect(text).toBe('<head></head><body><xo-view get="/products">x</xo-view></body></html>');
  });
});

describe('with the worker renderer (real DOM, real API)', () => {
  const sockets = [];
  let backend, closeRender;
  afterAll(async () => { backend?.close(); await closeRender?.(); });
  it('renders per visitor, keeps the DOM out of this process, and caches the public page', async () => {
    let hits = 0;
    backend = http.createServer((req, res) => {
      hits++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(req.url === '/me' ? { name: `hello ${req.headers.cookie}` } : { id: 7, name: 'Tea' }));
    });
    await new Promise((r) => backend.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${backend.address().port}`;
    const ops = { version: 1, entities: {}, operations: { me: { id: 'me', method: 'GET', path: '/me', response: { t: 'object', props: { name: { t: 'string' } } } }, getProduct: { id: 'getProduct', method: 'GET', path: '/products/{id}', response: { t: 'object', props: { name: { t: 'string' } } } } } };
    const tree = {
      '/account.html': '<!doctype html><html><head><title>Me</title></head><body><xo-view get="me"><h1>{name}</h1></xo-view></body></html>',
      '/product.html': '<!doctype html><html><head><title xo-from="p">{name} · Shop</title></head><body><xo-view id="p" get="getProduct" p-id=":id"><h1>{name}</h1></xo-view></body></html>',
    };
    const render = await nodeRender({ operations: ops, baseUrl, workers: 2, timeoutMs: 5000, pages: ['/account', { path: '/products/:id', file: '/product.html', cache: { maxAge: 60 } }], forward: [] });
    closeRender = () => render.renderer.close();
    // the account page forwards the cookie; the product page is public. One handler per policy, as a project would configure it.
    const personal = createHandler({ files: async (p) => (tree[p] ? { body: tree[p] } : null), render: { ...render, pages: ['/account'], forward: ['cookie'], cache: undefined } });
    const publicH = createHandler({ files: async (p) => (tree[p] ? { body: tree[p] } : null), render });
    const [a, b] = await Promise.all(['a', 'b'].map((c) => get(personal, '/account', { cookie: `sid=${c}` }).then((r) => r.text())));
    expect(a).toContain('<h1>hello sid=a</h1>');
    expect(b).toContain('<h1>hello sid=b</h1>');
    expect(typeof globalThis.window).toBe('undefined'); // no DOM globals in the server's own process
    const p1 = await get(publicH, '/products/7');
    expect(await p1.text()).toMatch(/<title[^>]*>Tea · Shop<\/title>[\s\S]*<h1>Tea<\/h1>/);
    const before = hits;
    expect((await get(publicH, '/products/7')).headers.get('x-xoong-cache')).toBe('HIT');
    expect(hits).toBe(before); // served from the cache, the API was not asked again
  }, 30000);
});
