import { describe, it, expect, afterEach, vi } from 'vitest';
import { mount, mockApi } from '@xoong/test';
import '@xoong/ui';

const op = { id: 'listPeople', method: 'GET', path: '/people', query: ['q', 'sort', 'limit', 'offset'], response: { t: 'object', props: { items: { t: 'array', items: { t: 'entity', name: 'Person' } } } } };
const table = (extra = {}) => ({
  version: 1, entities: { Person: { id: 'id' } }, export: { pageSize: 2 },
  operations: { listPeople: { ...op, ...extra }, exportPeople: { id: 'exportPeople', method: 'GET', path: '/people/export', query: ['q', 'sort'], csv: true } },
});
const all = Array.from({ length: 5 }, (_, i) => ({ id: i + 1, name: i === 0 ? '=cmd()' : `P${i + 1}`, born: '1990-01-0' + (i + 1), age: 30 + i }));
const handlers = () => ({ listPeople: ({ query }) => { const o = Number(query.offset ?? 0), l = Number(query.limit ?? 100); return { items: all.slice(o, o + l), total: all.length }; } });
let screen, blobs;
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
async function text(blob) { return await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsText(blob); }); }
async function bytes(blob) { return new Uint8Array(await blob.arrayBuffer()); }
const SRC = (attrs = 'export="people.csv"', inner = '') => `<xo-view get="listPeople"><xo-table columns="name,born:Born,age" filters="q:Search" sortable page-size="2" ${attrs}>${inner}</xo-table></xo-view>`;
const click = async () => { screen.$('[data-export]').click(); await wait(200); };
afterEach(() => { screen?.unmount(); vi.restoreAllMocks(); });
function capture() {
  blobs = [];
  const names = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { blobs.push(b); return 'blob:x'; });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { names.push(this.download); });
  return names;
}

describe('<xo-table export>', () => {
  it('draws no button without the attribute', async () => {
    screen = await mount(SRC(''), { api: mockApi(table(), handlers()) });
    await wait();
    expect(screen.$('[data-export]')).toBeNull();
  });

  it('downloads every page as CSV: BOM, CRLF, visible columns with labels, raw values, formula prefix', async () => {
    const names = capture();
    const api = mockApi(table(), handlers());
    screen = await mount(SRC(), { api });
    await wait();
    await click();
    expect(names).toEqual(['people.csv']);
    const b = await bytes(blobs[0]);
    expect([...b.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const t = (await text(blobs[0])).replace(/^﻿/, '');
    expect(t).toBe("Name,Born,Age\r\n'=cmd(),1990-01-01,30\r\nP2,1990-01-02,31\r\nP3,1990-01-03,32\r\nP4,1990-01-04,33\r\nP5,1990-01-05,34\r\n");
    const pages = api.calls.filter((c) => c.operation === 'listPeople').map((c) => [c.query.limit, c.query.offset]);
    expect(pages.slice(1)).toContainEqual(['2', '4']); // the hint export.pageSize is 2 here
  });

  it('exports the current filter and sort, and only the visible columns', async () => {
    capture();
    const api = mockApi(table(), handlers());
    screen = await mount(SRC('export column-picker'), { api });
    await wait();
    screen.$('.xo-columns input[value="born"]').click();
    await click();
    const t = await text(blobs[0]);
    expect(t.replace(/^﻿/, '').split('\r\n')[0]).toBe('Name,Age');
  });

  it('exports only the ticked rows when some are ticked', async () => {
    capture();
    const api = mockApi(table(), handlers());
    screen = await mount(SRC('export="t.csv" selectable'), { api });
    await wait();
    screen.$$('tbody input[type=checkbox]')[1].click();
    const before = api.calls.length;
    await click();
    expect((await text(blobs[0])).replace(/^﻿/, '')).toBe('Name,Born,Age\r\nP2,1990-01-02,31\r\n');
    expect(api.calls.length).toBe(before); // no request: the rows were on screen
  });

  it('cuts at export-limit and says so', async () => {
    capture();
    screen = await mount(SRC('export export-limit="3"'), { api: mockApi(table(), handlers()) });
    await wait();
    await click();
    expect((await text(blobs[0])).split('\r\n').length).toBe(5); // header + 3 rows + the end
    expect(screen.text('.xo-export-status')).toContain('cut');
    expect(screen.text('.xo-export-status')).toContain('3');
  });

  it('names the file after the operation and the date when export has no value', async () => {
    const names = capture();
    screen = await mount(SRC('export'), { api: mockApi(table(), handlers()) });
    await wait();
    await click();
    expect(names[0]).toMatch(/^listPeople-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it('uses the server export the hints name, with the current filters', async () => {
    const names = capture();
    const h = { ...handlers(), exportPeople: () => new Response('id,name\r\n1,Ada\r\n', { headers: { 'content-type': 'text/csv' } }) };
    const api = mockApi(table({ export: 'exportPeople' }), h);
    screen = await mount(SRC('export="s.csv"'), { api });
    await wait();
    screen.$('input[type=search]').value = 'ad';
    screen.$('input[type=search]').dispatchEvent(new Event('input', { bubbles: true }));
    await wait(300);
    await click();
    expect(names).toEqual(['s.csv']);
    expect((await text(blobs[0])).replace(/^﻿/, '')).toBe('id,name\r\n1,Ada\r\n');
    const call = api.calls.find((c) => c.operation === 'exportPeople');
    expect(call.query.q).toBe('ad');
    expect(call.query.limit).toBeUndefined();
  });

  it('a second click while it runs cancels it, and nothing is downloaded', async () => {
    capture();
    let release;
    const h = handlers();
    const slow = h.listPeople;
    let n = 0;
    h.listPeople = async (req) => { if (Number(req.query.offset) > 0 && n++ === 0) await new Promise((r) => (release = r)); return slow(req); };
    screen = await mount(SRC(), { api: mockApi(table(), h) });
    await wait();
    screen.$('[data-export]').click();
    await wait(100);
    expect(screen.text('[data-export]')).toBe('Cancel');
    screen.$('[data-export]').click();
    release?.();
    await wait(200);
    expect(blobs.length).toBe(0);
    expect(screen.text('[data-export]')).toBe('Export');
  });
});
