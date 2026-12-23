// `xoong dev` live reload: the SSE endpoint, the injected module, CSS swapped in place, a full reload for anything else, an overlay for a model
// that does not apply, --no-reload, and a build that never carries the script.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtemp, writeFile, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDev, watchProject } from '../src/dev.js';
import { build } from '../src/build.js';
import { injectReload, createReloadHub } from '../../server/src/node.js';
import { launchChromium } from '../../../tools/browser.mjs';

const repo = new URL('../../..', import.meta.url).pathname;
const cleanup = [];
afterEach(async () => { await Promise.all(cleanup.splice(0).map((f) => f())); });
const realSetTimeout = setTimeout; // the watcher test fakes the global one
const sleep = (ms) => new Promise((r) => realSetTimeout(r, ms));
async function project(files) {
  const root = await mkdtemp(join(tmpdir(), 'xoong-reload-'));
  for (const [name, text] of Object.entries(files)) { await mkdir(join(root, name, '..'), { recursive: true }); await writeFile(join(root, name), text); }
  return root;
}
const PAGE = '<!doctype html><html><head><title>t</title><link rel="stylesheet" href="/a.css"></head><body><h1>hi</h1></body></html>';

describe('xoong dev live reload', () => {
  it('injects the module into HTML pages only, serves it and the event stream, and --no-reload turns all of it off', async () => {
    const root = await project({ 'index.html': PAGE, 'a.css': 'h1{color:red}', 'x.js': 'export {}' });
    const dev = await startDev({ root, resolveFrom: repo, port: 0, quiet: true });
    cleanup.push(() => dev.close());
    const html = await (await fetch(`${dev.url}/`)).text();
    expect(html).toContain('<script type="module" src="/_xoong/reload.js"></script>');
    expect(html.indexOf('reload.js')).toBeGreaterThan(html.indexOf('</h1>')); // after the page's own content: an import map must come before every module script
    expect(await (await fetch(`${dev.url}/a.css`)).text()).toBe('h1{color:red}');
    expect(await (await fetch(`${dev.url}/x.js`)).text()).toBe('export {}');
    const js = await fetch(`${dev.url}/_xoong/reload.js`);
    expect(js.headers.get('content-type')).toMatch(/javascript/);
    expect(await js.text()).toContain('EventSource');
    const stream = await fetch(`${dev.url}/_xoong/reload`);
    expect(stream.headers.get('content-type')).toBe('text/event-stream');
    await stream.body.cancel();

    const off = await startDev({ root, resolveFrom: repo, port: 0, quiet: true, reload: false });
    cleanup.push(() => off.close());
    expect(await (await fetch(`${off.url}/`)).text()).not.toContain('_xoong');
    expect((await fetch(`${off.url}/_xoong/reload`)).status).toBe(404);
  });

  it('injectReload goes before </body>, else </head>, else the end, and honours a base', () => {
    expect(injectReload('<head></head><body></body>')).toMatch(/reload\.js"><\/script>\n<\/body>/);
    expect(injectReload('<head></head>')).toMatch(/reload\.js"><\/script>\n<\/head>/);
    expect(injectReload('<p>x</p>', '/admin')).toMatch(/src="\/admin\/_xoong\/reload\.js"/);
  });

  it('a hub tells a page that connects late about an error that is still showing', async () => {
    const hub = createReloadHub();
    hub.send({ type: 'error', message: 'boom' });
    const reader = hub.connect().body.getReader();
    const text = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await text()).toContain(': xoong dev');
    expect(await text()).toBe('data: {"type":"error","message":"boom"}\n\n');
    hub.send({ type: 'reload' });
    expect(await text()).toBe('data: {"type":"reload"}\n\n');
    await reader.cancel();
    expect(hub.clients).toBe(0);
  });

  it('watchProject: css files alone are swapped, any other change reloads, tooling folders and the model file are quiet', async () => {
    const root = await project({ 'index.html': PAGE, 'a.css': 'h1{}', 'model.json': '{}', 'node_modules/x/i.js': '', '.xoong/dev.db': '' });
    const events = [];
    // The watcher gathers changes for 60 ms. On a busy machine the OS can report two writes further apart than that, which is two
    // batches and a correct result. So the gathering timer is faked: everything written before settle() is one batch.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const stop = watchProject(root, { send: (e) => events.push(e) }, join(root, 'model.json'));
    cleanup.push(async () => { stop(); vi.useRealTimers(); });
    const settle = async () => {
      for (let i = 0; i < 100 && !vi.getTimerCount(); i++) await sleep(50); // until the OS reports the first change
      await sleep(400); // and the rest of them
      expect(events).toEqual([]); // nothing is sent while changes are still being gathered
      vi.advanceTimersByTime(60);
    };
    await sleep(400); // the events of the files just created (the OS may still report them)
    vi.advanceTimersByTime(60);
    events.length = 0;
    await writeFile(join(root, 'a.css'), 'h1{color:blue}');
    await writeFile(join(root, 'model.json'), '{"a":1}');
    await writeFile(join(root, 'node_modules/x/i.js'), 'x');
    await writeFile(join(root, '.xoong/dev.db'), 'x');
    await settle();
    expect(events).toEqual([{ type: 'css', path: '/a.css' }]);
    events.length = 0;
    await writeFile(join(root, 'a.css'), 'h1{color:green}');
    await writeFile(join(root, 'index.html'), PAGE + ' ');
    await settle();
    expect(events).toEqual([{ type: 'reload' }]);
  }, 20000);

  it('watchProject: a .tmp write is quiet, and reload.ignore skips a file store without skipping openapi.json', async () => {
    const root = await project({ 'index.html': PAGE, 'openapi.json': '{}', 'data/rainlet.json': '{"n":0}' });
    const events = [];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const stop = watchProject(root, { send: (e) => events.push(e) }, null, () => [], ['data/**']);
    cleanup.push(async () => { stop(); vi.useRealTimers(); });
    await sleep(400);
    vi.advanceTimersByTime(60);
    events.length = 0;
    await writeFile(join(root, 'data/rainlet.json'), '{"n":1}');
    await writeFile(join(root, 'data/rainlet.json.99.tmp'), '{"n":2}');
    await sleep(500);
    vi.advanceTimersByTime(60);
    expect(events).toEqual([]);
    events.length = 0;
    await writeFile(join(root, 'openapi.json'), '{"changed":true}');
    for (let i = 0; i < 100 && !vi.getTimerCount(); i++) await sleep(50);
    await sleep(400);
    vi.advanceTimersByTime(60);
    expect(events).toEqual([{ type: 'reload' }]);
  }, 20000);

  it('a model that does not apply is an overlay, a good one reloads the page; css is swapped without a reload (real browser)', async () => {
    const root = await project({ 'index.html': PAGE, 'a.css': 'h1{color:rgb(255,0,0)}', 'model.json': JSON.stringify({ entities: { Note: { fields: { title: { type: 'string' } } } } }) });
    const dev = await startDev({ root, resolveFrom: repo, port: 0, quiet: true, model: 'model.json', backendPort: 0 });
    cleanup.push(() => dev.close());
    const browser = await launchChromium();
    cleanup.push(() => browser.close());
    const page = await browser.newPage();
    await page.goto(`${dev.url}/`);
    const color = () => page.evaluate(() => getComputedStyle(document.querySelector('h1')).color);
    expect(await color()).toBe('rgb(255, 0, 0)');
    await page.evaluate(() => { window.__same = 1; });
    await writeFile(join(root, 'a.css'), 'h1{color:rgb(0,0,255)}');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('h1')).color === 'rgb(0, 0, 255)');
    expect(await page.evaluate(() => window.__same)).toBe(1); // no reload
    expect(await page.locator('link[rel~=stylesheet]').count()).toBe(1);
    await writeFile(join(root, 'model.json'), '{ not json');
    await page.waitForSelector('#xoong-dev-error');
    expect(await page.locator('#xoong-dev-error').innerText()).toContain('model did not apply');
    await writeFile(join(root, 'model.json'), JSON.stringify({ entities: { Note: { fields: { title: { type: 'string' }, body: { type: 'string' } } } } }));
    await page.waitForFunction(() => !window.__same); // reloaded
    expect(await page.locator('#xoong-dev-error').count()).toBe(0);
  }, 60000);
});

describe('xoong build and live reload', () => {
  it('never writes the reload script or its path', async () => {
    const root = await project({ 'index.html': PAGE, 'a.css': 'h1{}' });
    const out = join(root, 'dist');
    const r = await build({ root, out });
    for (const f of r.files) expect(await readFile(join(out, f.path), 'utf8').catch(() => '')).not.toMatch(/_xoong\/reload|EventSource|xoong-dev-error/);
    expect(r.files.some((f) => /reload/.test(f.path))).toBe(false);
  });
});
