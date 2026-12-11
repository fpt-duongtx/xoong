// ADR-0019: path params, title/meta from data, the worker pool, status, tags and the head sent first.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { renderPage, renderDocument, matchPath, createRenderer, routesFromOperation, routeUrl } from '../src/index.js';

const operations = { version: 1, entities: { Product: { id: 'id' } }, operations: {
  listProducts: { id: 'listProducts', method: 'GET', path: '/products', query: ['limit', 'offset'], response: { t: 'object', props: { items: { t: 'array', items: { t: 'entity', name: 'Product' } } } } },
  getProduct: { id: 'getProduct', method: 'GET', path: '/products/{id}', response: { t: 'entity', name: 'Product' } },
  me: { id: 'me', method: 'GET', path: '/me', response: { t: 'object', props: { name: { t: 'string' } } } },
  slow: { id: 'slow', method: 'GET', path: '/slow', response: null },
} };
const products = [{ id: 1, name: 'Tea' }, { id: 2, name: 'Cake' }, { id: 3, name: 'Jam' }];
let server, baseUrl; const seen = [];
beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    seen.push({ url: req.url, cookie: req.headers.cookie });
    const u = new URL(req.url, 'http://x');
    const json = (status, body) => { res.writeHead(status, { 'content-type': status >= 400 ? 'application/problem+json' : 'application/json' }); res.end(JSON.stringify(body)); };
    if (u.pathname === '/products') { const l = Number(u.searchParams.get('limit') ?? 100), o = Number(u.searchParams.get('offset') ?? 0); return json(200, { items: products.slice(o, o + l), total: 3 }); }
    if (u.pathname === '/me') return json(200, { name: `user of ${req.headers.cookie ?? 'nobody'}` });
    if (u.pathname === '/slow') return setTimeout(() => json(200, null), 20000);
    const m = /^\/products\/(\d+)$/.exec(u.pathname);
    const p = m && products.find((x) => x.id === Number(m[1]));
    return p ? json(200, p) : json(404, { title: 'Not found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());
const page = (head, body) => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

describe('path parameters', () => {
  it('matches a pattern', () => {
    expect(matchPath('/products/:id', '/products/7')).toEqual({ id: '7' });
    expect(matchPath('/products/:id', '/products/a%20b')).toEqual({ id: 'a b' });
    expect(matchPath('/products/:id', '/products')).toBeNull();
    expect(matchPath('/docs/*', '/docs/a/b')).toEqual({});
  });
  it('p-id=":id" takes the value from the URL with no router', async () => {
    const html = await renderPage(page('', '<xo-view get="getProduct" p-id=":id"><h1>{name}</h1></xo-view>'), { operations, baseUrl, url: 'http://s/products/2', pattern: '/products/:id' });
    expect(html).toMatch(/<h1>Cake<\/h1>/);
  });
});

describe('metadata from data and status', () => {
  const html = page('<title xo-from="product">{name} · Shop</title><meta name="description" xo-from="product" content="Buy {name} now">', '<xo-view id="product" get="getProduct" p-id=":id"><h1>{name}</h1></xo-view>');
  it('resolves <title> and <meta> from a view, keeps the source for the browser', async () => {
    const out = await renderDocument(html, { operations, baseUrl, url: 'http://s/products/3', pattern: '/products/:id' });
    expect(out.html).toMatch(/<title[^>]*>Jam · Shop<\/title>/);
    expect(out.html).toMatch(/content="Buy Jam now"/);
    expect(out.html).toMatch(/data-xo-source="\{name\} · Shop"/);
    expect(out.html).not.toMatch(/data-xo-meta/);
    expect(out.status).toBe(200);
  });
  it('the primary view answering 404 gives the page a 404, and the title loses its placeholders', async () => {
    const out = await renderDocument(html, { operations, baseUrl, url: 'http://s/products/99', pattern: '/products/:id' });
    expect(out.status).toBe(404);
    expect(out.html).toMatch(/<title[^>]*>· Shop<\/title>/);
  });
  it('a view that is not primary does not change the status', async () => {
    const two = page('', '<xo-view get="getProduct" p-id="99"><b>x</b></xo-view><xo-view get="listProducts"><i xo-each="items">{id}</i></xo-view>');
    expect((await renderDocument(two, { operations, baseUrl })).status).toBe(200);
    const marked = page('', '<xo-view get="getProduct" p-id="99"><b>x</b></xo-view><xo-view xo-primary get="getProduct" p-id="99"><i>y</i></xo-view>');
    expect((await renderDocument(marked, { operations, baseUrl })).status).toBe(404);
  });
});

describe('tags', () => {
  it('records every read with its operationId', async () => {
    const out = await renderDocument(page('', '<xo-view get="/products"><i xo-each="items">{id}</i></xo-view><xo-view get="getProduct" p-id="2"><b>{name}</b></xo-view>'), { operations, baseUrl });
    expect(out.tags.map((t) => [t.path, t.operationId]).sort()).toEqual([['/products', 'listProducts'], ['/products/2', 'getProduct']]);
  });
});

describe('the head is sent before the data', () => {
  it('onShell gets the document up to the end of <head>; the tail is the body', async () => {
    let shell;
    const out = await renderDocument(page('<title>T</title>', '<h1>Hi</h1><xo-view get="/products"><i xo-each="items">{id}</i></xo-view>'), { operations, baseUrl, onShell: (s) => { shell = s; } });
    expect(shell).toMatch(/<\/head>\n$/);
    expect(shell + out.tail).toBe(out.html);
    expect(out.tail).toMatch(/^<body>/);
  });
  it('a head that needs data is not sent early', async () => {
    let shell = null;
    const out = await renderDocument(page('<title xo-from="p">{name}</title>', '<xo-view id="p" get="getProduct" p-id="1"><b>{name}</b></xo-view>'), { operations, baseUrl, onShell: (s) => { shell = s; } });
    expect(shell).toBeNull();
    expect(out.tail).toBeNull();
  });
});

describe('createRenderer (worker threads)', () => {
  it('renders in workers and keeps visitors apart: each render sends only its own headers, and DOM globals stay out of this process', async () => {
    const renderer = createRenderer({ operations, baseUrl, workers: 2 });
    try {
      const doc = page('', '<xo-view get="me"><h1>{name}</h1></xo-view>');
      const names = ['a', 'b', 'c', 'd', 'e', 'f'];
      const outs = await Promise.all(names.map((n) => renderer.render(doc, { headers: { cookie: `sid=${n}` } })));
      outs.forEach((o, i) => { expect(o.html).toContain(`user of sid=${names[i]}`); expect(o.html).not.toContain('user of nobody'); });
      const noCreds = await renderer.render(doc);
      expect(noCreds.html).toContain('user of nobody');
    } finally { await renderer.close(); }
  });
  it('a render that takes too long rejects with XO_RENDER_TIMEOUT and the pool still works', async () => {
    const renderer = createRenderer({ operations, baseUrl, workers: 1, timeoutMs: 300 });
    try {
      await expect(renderer.render(page('', '<xo-view get="slow"><p>x</p></xo-view>'))).rejects.toMatchObject({ code: 'XO_RENDER_TIMEOUT' });
      const ok = await renderer.render(page('', '<xo-view get="/products"><i xo-each="items">{id}</i></xo-view>'));
      expect(ok.html).toMatch(/<i[^>]*>3<\/i>/);
    } finally { await renderer.close(); }
  }, 30000);
});

describe('routes', () => {
  it('routeUrl fills and encodes, and names a missing value', () => {
    expect(routeUrl('/p/:id', { id: 'a b' })).toBe('/p/a%20b');
    expect(() => routeUrl('/p/:id', {})).toThrow(/:id/);
  });
  it('routesFromOperation takes the ids from a list, following pages', async () => {
    expect(await routesFromOperation({ operations, operation: 'listProducts', param: 'id', pattern: '/products/:id', baseUrl, pageSize: 2 })).toEqual(['/products/1', '/products/2', '/products/3']);
    await expect(routesFromOperation({ operations, operation: 'getProduct', param: 'id', pattern: '/p/:id', baseUrl })).rejects.toThrow(/needs a list/);
  });
});

describe('xoong render --routes', () => {
  it('renders one file per URL, from a list and from an operation', async () => {
    const { mkdtemp, writeFile, readFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const dir = await mkdtemp(join(tmpdir(), 'xo-routes-'));
    await writeFile(join(dir, 'ops.json'), JSON.stringify(operations));
    await writeFile(join(dir, 'p.html'), page('<title xo-from="p">{name}</title>', '<xo-view id="p" get="getProduct" p-id=":id"><h1>{name}</h1></xo-view>'));
    await writeFile(join(dir, 'routes.json'), JSON.stringify(['/products/1']));
    const cli = new URL('../../cli/src/cli.js', import.meta.url).pathname;
    const run = (...args) => promisify(execFile)('node', [cli, 'render', join(dir, 'p.html'), '--api', baseUrl, '--operations', join(dir, 'ops.json'), '--pattern', '/products/:id', '--out', join(dir, 'dist'), ...args]);
    await run('--routes', join(dir, 'routes.json'));
    expect(await readFile(join(dir, 'dist/products/1/index.html'), 'utf8')).toMatch(/<h1>Tea<\/h1>/);
    await run('--from-operation', 'listProducts', '--param', 'id');
    expect(await readFile(join(dir, 'dist/products/3/index.html'), 'utf8')).toMatch(/<title[^>]*>Jam<\/title>/);
  }, 30000);
});
