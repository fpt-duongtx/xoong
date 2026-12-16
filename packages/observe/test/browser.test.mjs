// The vitals in real Chromium (ADR-0030): LCP, FCP, TTFB, CLS and INP come from the browser's own PerformanceObserver entries, the batch goes out with
// a real sendBeacon, and the endpoint receives what the schema says. Chromium only: Firefox and WebKit report what they support (docs/browser-support.md).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { launchChromium } from '../../../tools/browser.mjs';
import { schema } from '../src/schema.js';

const src = new URL('../src/', import.meta.url);
const PAGE = `<!doctype html><meta charset=utf-8><title>observe</title>
<body style="margin:0;font:16px sans-serif">
<div id="top"></div>
<main><h1 style="margin:0;padding:20px">A heading that is the largest paint of the page</h1>
<p style="padding:20px">Some text under it, so a shift of the top is a shift of the content.</p>
<button id="slow" style="margin:20px;padding:10px">Slow</button></main>
<script type="module">
import { observe } from '/src/index.js';
window.boom = () => { throw new Error('broken on purpose'); };
window.observer = observe({ endpoint: '/api/observe', release: 'test-1' });
document.querySelector('#slow').addEventListener('click', () => { const t = performance.now(); while (performance.now() - t < 160); });
setTimeout(() => { document.querySelector('#top').style.height = '120px'; }, 150); // moves everything below it, with no input: a layout shift
</script>`;

// Run in Chromium only: with XOONG_BROWSER=firefox or webkit the whole file is skipped (and shows as skipped), as the ADR says.
const chromium = (process.env.XOONG_BROWSER ?? 'chromium') === 'chromium';
let server, port, browser, page;
const received = [];

beforeAll(async () => {
  if (!chromium) return;
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'POST' && url.pathname === '/api/observe') {
      let body = ''; for await (const chunk of req) body += chunk;
      received.push({ type: req.headers['content-type'], batch: JSON.parse(body) });
      res.writeHead(204); return res.end();
    }
    if (url.pathname.startsWith('/src/')) { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(await readFile(new URL(url.pathname.slice(5), src))); }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  browser = await launchChromium();
  page = await (await browser.newContext()).newPage();
}, 60000);

afterAll(async () => { await browser?.close(); await new Promise((r) => { server?.closeAllConnections(); server?.close(r); }); });

describe.skipIf(!chromium)('@xoong/observe in Chromium', () => {
  it('measures the five vitals and sends them when the page is hidden', async () => {
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.evaluate(() => { // the page's own look at the entries: they are only readable through an observer
      window.entries = new Set();
      for (const type of ['largest-contentful-paint', 'layout-shift']) new PerformanceObserver(() => window.entries.add(type)).observe({ type, buffered: true });
    });
    await page.waitForFunction(() => window.entries.size === 2, null, { timeout: 10000 });
    await page.click('#slow'); // a real click: the browser makes the event timing entry with an interactionId
    await page.waitForTimeout(400); // the browser reports the event timing of the click a frame or two later
    await page.evaluate(() => { // hidden, as a tab switch does it
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await new Promise((r) => { const t = setInterval(() => { if (received.length) { clearInterval(t); r(); } }, 20); });
    const { type, batch } = received.flat()[0];
    expect(type).toBe('application/json');
    const v = Object.fromEntries(batch.filter((e) => e.type === 'vital').map((e) => [e.name, e.value]));
    expect(Object.keys(v).sort()).toEqual(['CLS', 'FCP', 'INP', 'LCP', 'TTFB']);
    expect(v.TTFB).toBeGreaterThanOrEqual(0);
    expect(v.FCP).toBeGreaterThan(0);
    expect(v.LCP).toBeGreaterThanOrEqual(v.FCP);
    expect(v.CLS).toBeGreaterThan(0); // the 120 px that appeared above the content
    expect(v.INP).toBeGreaterThanOrEqual(100); // the 160 ms handler
    expect(batch.every((e) => e.release === 'test-1' && e.view === batch[0].view)).toBe(true);
  }, 30000);

  it('sends a window error of the page, with the module URL and no query', async () => {
    received.length = 0;
    await page.evaluate(() => setTimeout(window.boom));
    await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await new Promise((r) => { const t = setInterval(() => { if (received.length) { clearInterval(t); r(); } }, 20); });
    const e = received.flatMap((r) => r.batch).find((x) => x.type === 'error');
    expect(e.message).toContain('broken on purpose');
    expect(e.stack).toContain(`at window.boom (http://127.0.0.1:${port}/`);
    expect(e.source).toBe(`http://127.0.0.1:${port}/`);
    expect(schema.items.oneOf[1].required.every((k) => k in e)).toBe(true);
  }, 15000);
});
