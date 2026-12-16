// A real browser downloads the CSV of <xo-table export> (ADR-0031): the Blob and <a download> path, the byte order mark, CRLF, every page, the ticked rows.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDev } from '../../cli/src/dev.js';
import { launchChromium } from '../../../tools/browser.mjs';

const repo = new URL('../../..', import.meta.url).pathname;
let dev, browser, page;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/@xoong/ui/src/xoong.css"></head><body>
<xo-view get="listPeople"><xo-table columns="name,note:Note,age" selectable page-size="2" export="people.csv"></xo-table></xo-view>
<script type="module">
import { configure } from '@xoong/data';
import '@xoong/ui';
const rows = Array.from({ length: 5 }, (_, i) => ({ id: i + 1, name: i === 0 ? '=1+1' : 'Zoë ' + (i + 1), note: i === 1 ? 'a, "b"\\nc' : 'ok', age: 20 + i }));
configure({
  api: { version: 1, entities: { Person: { id: 'id' } }, export: { pageSize: 2 }, operations: { listPeople: { id: 'listPeople', method: 'GET', path: '/people', query: ['limit', 'offset'], response: { t: 'object', props: { items: { t: 'array', items: { t: 'entity', name: 'Person' } } } } } } },
  fetch: async (url) => { const u = new URL(url, location.href); const o = Number(u.searchParams.get('offset') || 0), l = Number(u.searchParams.get('limit') || 2); return new Response(JSON.stringify({ items: rows.slice(o, o + l), total: rows.length }), { headers: { 'content-type': 'application/json' } }); },
});
window.ready = true;
</script></body></html>`;

beforeAll(async () => {
  const root = await mkdtemp(join(tmpdir(), 'xoong-export-'));
  await writeFile(join(root, 'index.html'), PAGE);
  dev = await startDev({ root, resolveFrom: repo, port: 0, quiet: true, spa: true });
  browser = await launchChromium();
  page = await (await browser.newContext({ acceptDownloads: true })).newPage();
  await page.goto(`${dev.url}/index.html`);
  await page.waitForFunction(() => window.ready && document.querySelector('tbody tr input[type=checkbox]'));
}, 60000);
afterAll(async () => { await browser?.close(); await dev?.close(); });

const download = async () => {
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('[data-export]')]);
  return { name: d.suggestedFilename(), bytes: await readFile(await d.path()) };
};

describe('<xo-table export> in a real browser', () => {
  it('downloads every page as UTF-8 CSV with a BOM and CRLF, quoted and injection-safe', async () => {
    const { name, bytes } = await download();
    expect(name).toBe('people.csv');
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(bytes.subarray(3).toString('utf8')).toBe("Name,Note,Age\r\n'=1+1,ok,20\r\nZoë 2,\"a, \"\"b\"\"\nc\",21\r\nZoë 3,ok,22\r\nZoë 4,ok,23\r\nZoë 5,ok,24\r\n");
  });

  it('downloads only the ticked rows when some are ticked', async () => {
    await page.click('tbody tr:nth-child(2) input[type=checkbox]');
    const { bytes } = await download();
    expect(bytes.subarray(3).toString('utf8')).toBe('Name,Note,Age\r\nZoë 2,"a, ""b""\nc",21\r\n');
  });
});
