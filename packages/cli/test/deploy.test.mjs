// `xoong build --target <host>` (ADR-0029): the entry file and the host's configuration, the refusals, and the written entries running through the real adapters.
import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from '../src/build.js';
import { resolveDeploy, deployFiles, cacheRules, TARGETS } from '../src/deploy.js';
import { cloudflareWorker } from '@xoong/server/cloudflare';

const OPERATIONS = JSON.stringify({ operations: {} });
/** A project with a page, a script, a hashed script and a stylesheet; `config` is its xoong.config.json. */
async function app(config, { operations = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'xoong-deploy-'));
  const w = async (p, t) => { await mkdir(join(root, p, '..'), { recursive: true }); await writeFile(join(root, p), t); };
  await w('site/index.html', '<!doctype html><html><head><title>x</title><link rel="stylesheet" href="/style.css"></head><body><script type="module" src="/app.js"></script></body></html>');
  await w('site/about.html', '<!doctype html><html><head><title>a</title></head><body><p>about</p></body></html>');
  await w('site/app.js', "import './chunk-A1B2C3D4.js';\nconsole.log('app');\n");
  await w('site/chunk-A1B2C3D4.js', 'export const x = 1;\n');
  await w('site/style.css', 'p { color: red }\n');
  if (config) await w('site/xoong.config.json', JSON.stringify(config));
  if (operations) await w('site/.xoong/operations.json', OPERATIONS);
  return { root: join(root, 'site'), out: join(root, 'out', 'dist'), beside: join(root, 'out') };
}
const names = async (dir) => (await readdir(dir)).sort();
const exists = (p) => stat(p).then(() => true, () => false);

describe('xoong build --target: the files of each host', () => {
  it('static: _headers and _redirects inside the output folder, with the CSP and the cache rules of the files', async () => {
    const a = await app({ spa: true, deploy: { headers: { 'X-Frame-Options': 'DENY' }, proxy: { '/api': 'https://api.example.com' } } });
    const r = await build({ root: a.root, out: a.out, target: 'static' });
    expect(r.deploy.target).toBe('static');
    const headers = await readFile(join(a.out, '_headers'), 'utf8');
    expect(headers.startsWith(`/*\n  Content-Security-Policy: ${r.csp}\n  X-Frame-Options: DENY\n`)).toBe(true);
    expect(headers).toContain('/\n  Cache-Control: no-cache\n');
    expect(headers).toContain('/about\n  Cache-Control: no-cache\n');
    expect(headers).toContain('/chunk-A1B2C3D4.js\n  Cache-Control: public, max-age=31536000, immutable\n');
    expect(headers).not.toContain('/app.js\n');
    expect(await readFile(join(a.out, '_redirects'), 'utf8')).toBe('/api/* https://api.example.com/:splat 200\n/* /index.html 200\n');
    expect(r.warnings.join('\n')).toMatch(/Cloudflare Pages does not proxy/);
    expect(await exists(join(a.beside, 'server.mjs'))).toBe(false);
  });
  it('the target of xoong.config.json is used when --target is not given; a plain build writes nothing more', async () => {
    const a = await app({ deploy: { target: 'static' } });
    expect((await build({ root: a.root, out: a.out })).deploy.target).toBe('static');
    const b = await app({});
    const r = await build({ root: b.root, out: b.out });
    expect([r.deploy, await exists(join(b.out, '_headers'))]).toEqual([null, false]);
    const c = await app({ deploy: { target: 'vercel' } });
    expect((await build({ root: c.root, out: c.out, target: 'static' })).deploy.target).toBe('static'); // the option wins
  });
  it('static with a long list of files stays within the 100 rules Cloudflare Pages reads, and says so', () => {
    const paths = Array.from({ length: 150 }, (_, i) => `/a${i}.1a2b3c4d.js`);
    const { files, warnings } = deployFiles(resolveDeploy({ target: 'static', config: {}, basePath: '' }), { csp: 'x', paths, outName: 'dist', rootName: 'app' });
    expect(files[0].content.split('\n\n').length).toBeLessThanOrEqual(101);
    expect(warnings[0]).toMatch(/100 rules/);
  });
  it('node and bun: server.mjs next to the output folder, with the CSP and the settings in it', async () => {
    for (const target of ['node', 'bun']) {
      const a = await app({ spa: true, deploy: { proxy: { '/api': 'https://api.example.com' } } });
      const r = await build({ root: a.root, out: a.out, target });
      const entry = await readFile(join(a.beside, 'server.mjs'), 'utf8');
      expect(entry).toContain(`@xoong/server/${target}`);
      expect(entry).toContain(JSON.stringify(r.csp));
      expect(entry).toContain('"/api": "https://api.example.com"');
      expect(entry).toContain("'./dist/'");
      expect(entry).not.toContain('nodeRender');
      expect(r.deploy.files).toHaveLength(1);
    }
  });
  it('node with render: the entry renders at request time with the operations of the build and a secret from the environment', async () => {
    const a = await app({ deploy: { render: { pages: ['/account'], forward: ['cookie'], baseUrl: 'https://api.example.com' } } }, { operations: true });
    await build({ root: a.root, out: a.out, target: 'node' });
    const entry = await readFile(join(a.beside, 'server.mjs'), 'utf8');
    expect(entry).toContain('nodeRender');
    expect(entry).toContain('"pages": [');
    expect(entry).toContain("process.env.XOONG_REVALIDATE_SECRET");
    expect(entry).toContain("dist + 'operations.json'");
    expect(await readFile(join(a.out, 'operations.json'), 'utf8')).toBe(OPERATIONS);
  });
  it('deno: server.ts with the version of @xoong/server and the permissions to run it', async () => {
    const a = await app({});
    await build({ root: a.root, out: a.out, target: 'deno' });
    const entry = await readFile(join(a.beside, 'server.ts'), 'utf8');
    expect(entry).toMatch(/npm:@xoong\/server@\d+\.\d+\.\d+"/);
    expect(entry).toContain('--allow-net --allow-read');
    expect(entry).toContain('denoServe');
  });
  it('cloudflare: worker.js and wrangler.toml with the ASSETS binding, the worker running first and no HTML rewriting', async () => {
    const a = await app({ deploy: { name: 'My App!' } });
    await build({ root: a.root, out: a.out, target: 'cloudflare' });
    expect(await names(a.beside)).toEqual(['dist', 'worker.js', 'wrangler.toml']);
    const toml = await readFile(join(a.beside, 'wrangler.toml'), 'utf8');
    for (const line of ['name = "my-app"', 'main = "worker.js"', 'directory = "./dist"', 'binding = "ASSETS"', 'html_handling = "none"', 'run_worker_first = true']) expect(toml).toContain(line);
    expect(toml).toMatch(/compatibility_date = "\d{4}-\d\d-\d\d"/);
  });
  it('vercel: api/xoong.js and vercel.json that serve the output folder, rewrite the proxy routes and set the headers', async () => {
    const a = await app({ spa: true, deploy: { proxy: { '/api': 'https://api.example.com' } } });
    const r = await build({ root: a.root, out: a.out, target: 'vercel' });
    const vercel = JSON.parse(await readFile(join(a.beside, 'vercel.json'), 'utf8'));
    expect(vercel.outputDirectory).toBe('dist');
    expect(vercel.rewrites).toEqual([{ source: '/api/:path*', destination: '/api/xoong' }, { source: '/((?!api/).*)', destination: '/index.html' }]);
    expect(vercel.headers[0]).toEqual({ source: '/(.*)', headers: [{ key: 'Content-Security-Policy', value: r.csp }] });
    expect(vercel.headers.find((h) => h.source === '/chunk-A1B2C3D4.js').headers[0].value).toMatch(/immutable/);
    expect(vercel.headers.find((h) => h.source === '/about').headers[0].value).toBe('no-cache');
    const entry = await readFile(join(a.beside, 'api/xoong.js'), 'utf8');
    expect(entry).toContain('@xoong/server/vercel');
    expect(entry).toContain('https://api.example.com');
    const bare = await build({ root: (await app({})).root, out: (await app({})).out, target: 'vercel' });
    expect(bare.warnings.join()).toMatch(/proxy is empty/);
  });
  it('the written Cloudflare worker runs: its config is a literal that the adapter accepts, with the build\'s CSP', async () => {
    const a = await app({ spa: true });
    const r = await build({ root: a.root, out: a.out, target: 'cloudflare' });
    const source = await readFile(join(a.beside, 'worker.js'), 'utf8');
    const config = JSON.parse(source.slice(source.indexOf('cloudflareWorker(') + 'cloudflareWorker('.length, source.lastIndexOf(');')));
    expect(config.csp).toBe(r.csp);
    const worker = cloudflareWorker(config);
    const tree = Object.fromEntries(await Promise.all((await readdir(a.out)).map(async (f) => ['/' + f, await readFile(join(a.out, f))])));
    const res = await worker.fetch(new Request('http://x/chunk-A1B2C3D4.js'), { ASSETS: { fetch: async (req) => { const p = new URL(req.url).pathname; return p in tree ? new Response(tree[p]) : new Response('', { status: 404 }); } } });
    expect([res.status, res.headers.get('content-security-policy'), res.headers.get('cache-control')]).toEqual([200, r.csp, 'public, max-age=31536000, immutable']);
  });
  it('the written Node entry is valid JavaScript for its host', async () => {
    const a = await app({ spa: true });
    await build({ root: a.root, out: a.out, target: 'node' });
    const { spawnSync } = await import('node:child_process');
    expect(spawnSync(process.execPath, ['--check', join(a.beside, 'server.mjs')], { encoding: 'utf8' }).status).toBe(0);
    await build({ root: a.root, out: a.out, target: 'bun' });
    expect(spawnSync(process.execPath, ['--check', join(a.beside, 'server.mjs')], { encoding: 'utf8' }).status).toBe(0);
  });
});

describe('xoong build --target: what it refuses', () => {
  const refuse = async (config, target, message) => {
    const a = await app(config, { operations: true });
    await expect(build({ root: a.root, out: a.out, target })).rejects.toThrow(message);
    expect(await exists(a.out)).toBe(false); // refused before anything is written
  };
  it('a localhost proxy target, in each spelling', async () => {
    for (const to of ['http://localhost:8080', 'http://127.0.0.1:3000', 'http://[::1]:3000', 'http://api.localhost', 'http://0.0.0.0:80', 'http://127.1.2.3']) await refuse({ deploy: { proxy: { '/api': to } } }, 'cloudflare', /points at .* which only your own machine can reach/);
  });
  it('render on a host that cannot run it, naming the reason and the hosts that can', async () => {
    for (const [target, reason] of [['cloudflare', /Workers has no DOM/], ['vercel', /proxy routes only/], ['deno', /Deno adapter does not have yet/], ['static', /only serves files/]]) await refuse({ deploy: { render: { pages: ['/a'] } } }, target, new RegExp(`cannot run on ${target}: .*${reason.source}.*--target node or --target bun`));
  });
  it('render without the operations of the API in the build', async () => {
    const a = await app({ deploy: { render: { pages: ['/a'] } } });
    await expect(build({ root: a.root, out: a.out, target: 'node' })).rejects.toThrow(/xoong sync first/);
  });
  it('a secret written in the config, an unknown target and malformed settings', async () => {
    await refuse({ deploy: { render: { secret: 's' } } }, 'node', /XOONG_REVALIDATE_SECRET/);
    await refuse({ deploy: { render: { operations: {} } } }, 'node', /read from the build/);
    await refuse({}, 'lambda', /must be one of static, node, bun, deno, cloudflare, vercel, not "lambda"/);
    await refuse({ deploy: 'cloudflare' }, 'node', /"deploy" .* must be an object/);
    await refuse({ deploy: { proxy: [] } }, 'node', /deploy\.proxy must be an object/);
    await refuse({ deploy: { proxy: { api: 'https://a.example.com' } } }, 'node', /prefix "api"/);
    await refuse({ deploy: { proxy: { '/api': 'not a url' } } }, 'node', /is not a URL/);
    await refuse({ deploy: { proxy: { '/api': 'ftp://a.example.com' } } }, 'node', /http or https/);
    await refuse({ deploy: { headers: { 'X-A': 1 } } }, 'node', /deploy\.headers must be an object/);
    await refuse({ deploy: { headers: { 'X A': 'b' } } }, 'node', /invalid header/);
    await refuse({ deploy: { allowedHosts: 'a' } }, 'node', /allowedHosts/);
    await refuse({ deploy: { render: 'yes' } }, 'node', /deploy\.render must be an object/);
  });
});

describe('the pieces', () => {
  it('lists every target and sorts the cache rules of the pages', () => {
    expect(TARGETS).toEqual(['static', 'node', 'bun', 'deno', 'cloudflare', 'vercel']);
    expect(cacheRules(['/index.html', '/docs/index.html', '/a.html', '/sw.js', '/x.js', '/m.12ab34cd.css'])).toEqual({
      revalidate: ['/', '/a', '/a.html', '/docs', '/docs/', '/docs/index.html', '/index.html', '/sw.js'], immutable: ['/m.12ab34cd.css'],
    });
  });
  it('render false is the same as no render, and the project name is the default host name', () => {
    const plan = resolveDeploy({ target: 'cloudflare', config: { deploy: { render: false } }, basePath: '' });
    expect(plan.render).toBeUndefined();
    const { files } = deployFiles(plan, { csp: 'c', paths: [], outName: 'dist', rootName: 'My_Site' });
    expect(files.find((f) => f.path === 'wrangler.toml').content).toContain('name = "my-site"');
  });
});
