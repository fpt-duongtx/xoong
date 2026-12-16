// The deploy adapters of ADR-0029, each through the real createHandler with a fake of the host's API (no accounts, no network).
// Bun and Deno also run the same checks under the real binary when it is installed; otherwise those tests are skipped and say why.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deployHandler, isHashedAsset, rootedPath, IMMUTABLE } from '../src/index.js';
import { cloudflareWorker, cloudflareFiles } from '../src/cloudflare.js';
import { vercelFunction } from '../src/vercel.js';
import { bunFiles, bunServe } from '../src/bun.js';
import { denoFiles, denoServe } from '../src/deno.js';

const CSP = "default-src 'none'; script-src 'self'";
const TREE = { '/index.html': '<h1>home</h1>', '/about.html': '<h1>about</h1>', '/sw.js': 'self', '/app.3f9a1c7e.js': 'export {}', '/app.js': 'export {}', '/style.css': 'p{}' };
const get = (handler, path, init) => handler(new Request(`http://site.test${path}`, init));
const headersOf = (res) => [res.headers.get('content-security-policy'), res.headers.get('cache-control')];

/** The checks every adapter must pass, whatever the host: the files, the headers, the SPA fallback and the proxy. */
function behaves(name, make) {
  describe(`${name}: the headers and routes of a build`, () => {
    it('sends the CSP on every answer, no-cache for HTML and sw.js, immutable for hashed assets', async () => {
      const handler = make({ csp: CSP, spa: true });
      expect(headersOf(await get(handler, '/'))).toEqual([CSP, 'no-cache']);
      expect(headersOf(await get(handler, '/about.html'))).toEqual([CSP, 'no-cache']);
      expect(headersOf(await get(handler, '/sw.js'))).toEqual([CSP, 'no-cache']);
      expect(headersOf(await get(handler, '/app.3f9a1c7e.js'))).toEqual([CSP, IMMUTABLE]);
      expect(headersOf(await get(handler, '/app.js'))).toEqual([CSP, 'no-cache']); // not hashed: revalidated
      expect(await (await get(handler, '/style.css')).text()).toBe('p{}');
    });
    it('answers a route with the shell in spa mode, and a missing file with 404 and the CSP', async () => {
      const handler = make({ csp: CSP, spa: true });
      const route = await get(handler, '/users/7');
      expect([route.status, await route.text(), route.headers.get('cache-control')]).toEqual([200, '<h1>home</h1>', 'no-cache']);
      const missing = await get(handler, '/missing.js');
      expect([missing.status, missing.headers.get('content-security-policy')]).toEqual([404, CSP]);
      expect(missing.headers.get('cache-control')).not.toBe(IMMUTABLE);
      expect((await get(make({ csp: CSP }), '/users/7')).status).toBe(404); // without spa
    });
    it('refuses a path that leaves the folder', async () => {
      expect((await get(make({ csp: CSP }), '/%2e%2e/secret')).status).toBe(404);
      expect((await get(make({ csp: CSP }), '/a%5C..%5Csecret')).status).toBe(404);
    });
  });
}

/** `new Response` whose headers are the host's own and immutable, as a fetch() answer's are. */
const fakeAssets = (tree) => ({
  async fetch(request) {
    const path = decodeURIComponent(new URL(request.url).pathname);
    if (path.endsWith('/index')) return new Response(null, { status: 307, headers: { location: '/' } }); // what html_handling would do
    return path in tree ? new Response(tree[path], { headers: { 'content-type': path.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript' } }) : new Response('nope', { status: 404 });
  },
});
const cloudflare = (options) => { const worker = cloudflareWorker(options); const env = { ASSETS: fakeAssets(TREE) }; return (request) => worker.fetch(request, env, {}); };

/** What Bun.file and Deno.readFile look like to the adapters. */
const BunFake = { file: (path) => ({ exists: async () => path.replace('/site', '') in TREE, arrayBuffer: async () => { if (!(path.replace('/site', '') in TREE)) throw new Error('ENOENT'); return new TextEncoder().encode(TREE[path.replace('/site', '')]).buffer; } }), serve: (o) => o };
const DenoFake = { readFile: async (path) => { const key = path.replace('/site', ''); if (!(key in TREE)) throw new Error('NotFound'); return new TextEncoder().encode(TREE[key]); }, serve: (o, h) => ({ o, h }) };

describe('shared pieces', () => {
  it('knows a hashed asset by a hash with a digit and a letter before the extension', () => {
    for (const p of ['/app.3f9a1c7e.js', '/assets/chunk-Q1W2E3R4.js', '/f/font-9a8b7c6d5e.woff2']) expect(isHashedAsset(p), p).toBe(true);
    for (const p of ['/app.js', '/index.html', '/data-20240101.json', '/application.js', '/a/b.c8.css']) expect(isHashedAsset(p), p).toBe(false);
  });
  it('joins a root and a URL path, and refuses what could leave the root', () => {
    expect(rootedPath('/site/', '/a//b.js')).toBe('/site/a/b.js');
    for (const p of ['/../x', '/a/../x', '/a\\b', '/a\0b', '/C:/x']) expect(rootedPath('/site', p), p).toBeNull();
  });
  it('does not touch what the backend answered', async () => {
    const handler = deployHandler({ files: async () => null, csp: CSP, proxy: { '/api': 'https://api.example.com' }, fetch: async () => new Response('{"a":1}', { headers: { 'content-type': 'application/json' } }) });
    const res = await get(handler, '/api/users');
    expect([await res.text(), res.headers.get('content-security-policy'), res.headers.get('cache-control')]).toEqual(['{"a":1}', null, null]);
  });
  it('finds a proxy prefix below the base the app is mounted under', async () => {
    const handler = deployHandler({ files: async () => null, csp: CSP, base: '/app', proxy: { '/api': 'https://api.example.com' }, fetch: async () => new Response('ok') });
    expect((await get(handler, '/app/api/x')).headers.get('content-security-policy')).toBeNull();
  });
});

describe('cloudflare', () => {
  behaves('cloudflare', cloudflare);
  it('reads the files from the ASSETS binding and treats a redirect as not there', async () => {
    const files = cloudflareFiles(fakeAssets(TREE));
    expect((await files('/about.html')).type).toBe('text/html; charset=utf-8');
    expect(await files('/index')).toBeNull();
    expect(await files('/nope.js')).toBeNull();
  });
  it('proxies the API with the backend to the origin you gave, and says what is missing without the binding', async () => {
    const seen = [];
    const worker = cloudflareWorker({ csp: CSP, proxy: { '/api': 'https://api.example.com/v1' }, fetch: async (url, init) => { seen.push([String(url), init.method]); return new Response('[]'); } });
    const res = await worker.fetch(new Request('http://site.test/api/users?x=1', { method: 'POST', body: '{}' }), { ASSETS: fakeAssets(TREE) });
    expect([res.status, seen]).toEqual([200, [['https://api.example.com/v1/users?x=1', 'POST']]]);
    const none = await worker.fetch(new Request('http://site.test/'), {});
    expect(none.status).toBe(500);
    expect(await none.text()).toMatch(/ASSETS/);
  });
});

describe('vercel', () => {
  it('answers the proxy routes and nothing else', async () => {
    const seen = [];
    const fn = vercelFunction({ csp: CSP, proxy: { '/api': 'https://api.example.com' }, fetch: async (url) => { seen.push(String(url)); return new Response('[1]'); } });
    expect(await (await fn.fetch(new Request('http://site.test/api/users'))).text()).toBe('[1]');
    expect(seen).toEqual(['https://api.example.com/users']);
    const other = await fn.fetch(new Request('http://site.test/index.html'));
    expect([other.status, other.headers.get('content-security-policy')]).toEqual([404, CSP]);
  });
  it('works with no options', async () => { expect((await vercelFunction().fetch(new Request('http://site.test/'))).status).toBe(404); });
});

describe('bun (a fake of Bun.file and Bun.serve)', () => {
  behaves('bun', (o) => deployHandler({ ...o, files: bunFiles('/site', { Bun: BunFake }) }));
  it('starts Bun.serve with the handler, and says where it runs when this is not Bun', () => {
    const handler = () => new Response('x');
    expect(bunServe(handler, { port: 4000, host: '127.0.0.1', Bun: BunFake })).toEqual({ port: 4000, hostname: '127.0.0.1', fetch: handler });
    expect(bunServe(handler, { Bun: BunFake })).toMatchObject({ port: 3000, hostname: '0.0.0.0' });
    expect(() => bunFiles('/site', { Bun: null })).toThrow(/runs on Bun/);
    expect(() => bunServe(handler, { Bun: null })).toThrow(/runs on Bun/);
  });
});

describe('deno (a fake of Deno.readFile and Deno.serve)', () => {
  behaves('deno', (o) => deployHandler({ ...o, files: denoFiles('/site', { Deno: DenoFake }) }));
  it('starts Deno.serve with the handler, and says where it runs when this is not Deno', () => {
    const handler = () => new Response('x');
    const started = denoServe(handler, { port: 4000, host: '127.0.0.1', Deno: DenoFake });
    expect([started.o, started.h]).toEqual([{ port: 4000, hostname: '127.0.0.1' }, handler]);
    expect(denoServe(handler, { Deno: DenoFake }).o).toEqual({ port: 3000, hostname: '0.0.0.0' });
    expect(() => denoFiles('/site', { Deno: null })).toThrow(/runs on Deno/);
    expect(() => denoServe(handler, { Deno: null })).toThrow(/runs on Deno/);
  });
});

/** The same files and the same questions under the real runtime. */
function hasBinary(name) { return spawnSync(name, ['--version'], { stdio: 'ignore' }).status === 0; }
async function distFolder() {
  const dir = await mkdtemp(join(tmpdir(), 'xoong-host-'));
  for (const [path, body] of Object.entries(TREE)) await writeFile(join(dir, path.slice(1)), body);
  return dir;
}
function expectRealAnswers(out) {
  const a = JSON.parse(out.trim().split('\n').at(-1));
  expect(a.home).toMatchObject({ status: 200, cache: 'no-cache', csp: "default-src 'none'", body: '<h1>home</h1>' });
  expect(a.js).toMatchObject({ status: 200, cache: IMMUTABLE, type: 'text/javascript; charset=utf-8' });
  expect(a.route).toMatchObject({ status: 200, body: '<h1>home</h1>' });
  expect(a.missing.status).toBe(404);
  expect(a.escape.status).toBe(404);
}
const probe = new URL('./hosts/probe.mjs', import.meta.url).pathname;
describe('the real hosts', () => {
  it('bun: the adapter on Bun.file', async (ctx) => {
    if (!hasBinary('bun')) return ctx.skip('bun is not installed: the Bun adapter was tested with a fake of Bun.file only');
    const run = spawnSync('bun', ['run', probe, await distFolder()], { encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    expectRealAnswers(run.stdout);
  });
  it('deno: the adapter on Deno.readFile', async (ctx) => {
    if (!hasBinary('deno')) return ctx.skip('deno is not installed: the Deno adapter was tested with a fake of Deno.readFile only');
    const run = spawnSync('deno', ['run', '--allow-read', '--node-modules-dir=auto', probe, await distFolder()], { encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    expectRealAnswers(run.stdout);
  });
});
