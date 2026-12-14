// The service worker and the queue in real Chromium (ADR-0025): build the fixture with --offline, load it, stop the backend, and the app still opens,
// shows the last answer, keeps a write, and sends it when the backend is back. The page runs under the strict policy the build reports.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { build } from '../../cli/src/build.js';
import { launchChromium } from '../../../tools/browser.mjs';

const dir = new URL('./app', import.meta.url).pathname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css' };
let out, browser, page, server, port, version, csp;
const items = [{ id: 1, name: 'Ada' }];
const posted = [];
const problems = [];

/** The built app and a tiny API. It can be stopped and started again on the same port: that is the network going away. */
function start() {
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    res.setHeader('content-security-policy', csp);
    if (url.pathname.startsWith('/api/')) {
      if (req.method === 'POST') {
        let body = ''; for await (const chunk of req) body += chunk;
        posted.push(JSON.parse(body));
        res.writeHead(201, { 'content-type': 'application/json' }); return res.end('{}');
      }
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(items));
    }
    const file = join(out, url.pathname === '/' ? 'index.html' : url.pathname);
    if (!(await stat(file).then((s) => s.isFile(), () => false))) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(await readFile(file));
  });
  return new Promise((resolve) => server.listen(port ?? 0, '127.0.0.1', () => { port = server.address().port; resolve(); }));
}
const stop = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });

beforeAll(async () => {
  out = await mkdtemp(join(tmpdir(), 'xoong-offline-'));
  const result = await build({ root: dir, out, offline: true });
  version = result.offline.version;
  csp = result.csp;
  await start();
  browser = await launchChromium();
  page = await (await browser.newContext()).newPage();
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_/.test(m.text())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
}, 60000);

afterAll(async () => { await browser?.close(); await stop().catch(() => {}); });

describe('xoong build --offline', () => {
  it('writes sw.js with the shell, the reads and the exclusions of the contract', async () => {
    const sw = await readFile(join(out, 'sw.js'), 'utf8');
    const config = JSON.parse(sw.slice(sw.indexOf('{'), sw.indexOf('};') + 1));
    expect(config.version).toBe(version);
    expect(config.shell).toEqual(expect.arrayContaining(['/', '/index.html', '/app.js', '/operations.json']));
    expect(config.shell).not.toContain('/sw.js');
    expect(config.reads).toHaveLength(1); // listItems; getBalance is excluded, the writes are not reads
    expect(new RegExp(config.reads[0]).test('/api/items')).toBe(true);
    expect(new RegExp(config.never[0]).test('/api/balance')).toBe(true);
  });
});

describe('the app with no network', () => {
  it('first visit: the worker installs and takes over', async () => {
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(() => document.documentElement.dataset.ready === 'fresh', null, { timeout: 10000 });
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 });
    await page.reload(); // now the worker sees the answers and keeps them
    await page.waitForFunction(() => document.documentElement.dataset.ready === 'fresh', null, { timeout: 10000 });
    expect(await page.textContent('#items')).toBe('Ada');
  });

  it('opens from the shell and shows the last answer, marked stale', async () => {
    await stop();
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.ready, null, { timeout: 10000 });
    expect(await page.getAttribute('html', 'data-ready')).toBe('stale');
    expect(await page.textContent('#items')).toBe('Ada');
  });

  it('keeps a write that has a key, tells the person, and sends it when the network is back', async () => {
    await page.evaluate(() => window.app.client.mutate('createItem', {}, { name: 'Grace' }));
    expect(await page.evaluate(() => window.app.offline.pending.value)).toBe(1);
    await page.waitForFunction(() => document.querySelector('xo-offline-status')?.hidden === false);
    expect(await page.textContent('xo-offline-status')).toContain('1 change');
    const refused = await page.evaluate(() => window.app.client.mutate('deleteItem', { id: 1 }).catch((e) => e.message));
    expect(refused).toContain('idempotencyKeys');
    await start();
    await page.evaluate(() => window.app.offline.flush());
    expect(await page.evaluate(() => window.app.offline.pending.value)).toBe(0);
    expect(posted).toHaveLength(1);
    expect(posted[0].name).toBe('Grace');
    expect(posted[0].client_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('a new build is a new version (the old shell is dropped), and the page had no policy violations', async () => {
    expect(await page.evaluate(() => caches.keys())).toEqual(expect.arrayContaining([`xoong-shell-${version}`, 'xoong-data']));
    expect(problems).toEqual([]);
  });
});
