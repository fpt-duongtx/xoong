// ADR-0032: request-time rendering in a Vercel Function. The Web-standard `fetch` of vercelSSR, on a built folder, with the app's data in-process.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vercelSSR } from '../src/vercel.js';
import { dataApi } from '../../ssr/src/index.js';

const operations = { version: 1, entities: {}, operations: { getDay: { id: 'getDay', method: 'GET', path: '/days/{date}', response: { t: 'object', props: { title: { t: 'string' } } } } } };
const shell = '<!doctype html><html><head><title xo-from="day">{title}</title></head><body><xo-view id="day" get="getDay" p-date=":date"><h1>{title}</h1></xo-view></body></html>';
const days = { '2026-01-05': { title: 'Monday' }, '2026-01-06': { title: 'Tuesday' } };
let dir, fn;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'xoong-vercel-'));
  await writeFile(join(dir, 'ngay.html'), shell);
  await writeFile(join(dir, 'style.css'), 'p{}');
  fn = vercelSSR({
    dir, operations, api: dataApi({ '/days/:date': ({ params }) => days[params.date] ?? null }),
    pages: [{ path: '/ngay/:date', file: '/ngay.html' }],
    redirects: (url) => { const m = /^\/ngay\/(\d{4})-(\d)-(\d{1,2})$/.exec(url.pathname); return m ? `/ngay/${m[1]}-0${m[2]}-${m[3].padStart(2, '0')}` : null; },
    workers: 2,
  });
});
afterAll(() => rm(dir, { recursive: true, force: true }));
const get = (path, init) => fn.fetch(new Request(`https://site.test${path}`, init));

describe('vercelSSR', () => {
  it('renders a route with its data: 200', async () => {
    const res = await get('/ngay/2026-01-05');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    const html = await res.text();
    expect(html).toContain('<h1>Monday</h1>');
    expect(html).toMatch(/<title[^>]*>Monday<\/title>/);
  });
  it('a parameter with no record answers 404, and HEAD has no body', async () => {
    expect((await get('/ngay/1999-01-01')).status).toBe(404);
    const head = await get('/ngay/2026-01-05', { method: 'HEAD' });
    expect([head.status, await head.text()]).toEqual([200, '']);
  });
  it('a path that is not canonical redirects with 301 and keeps the query', async () => {
    const res = await get('/ngay/2026-1-5?utm=x');
    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('/ngay/2026-01-05?utm=x');
  });
  it('serves the files of the build and answers 404 for a missing one', async () => {
    const css = await get('/style.css');
    expect([css.status, await css.text()]).toEqual([200, 'p{}']);
    expect((await get('/nope.js')).status).toBe(404);
  });
  it('50 requests at once each get their own page', async () => {
    const paths = Array.from({ length: 50 }, (_, i) => (i % 2 ? '/ngay/2026-01-05' : '/ngay/2026-01-06'));
    const outs = await Promise.all(paths.map(async (p) => [p, await (await get(p)).text()]));
    for (const [p, html] of outs) {
      const mine = p.endsWith('05') ? 'Monday' : 'Tuesday', other = p.endsWith('05') ? 'Tuesday' : 'Monday';
      expect(html).toContain(`<h1>${mine}</h1>`);
      expect(html).not.toContain(other);
    }
  }, 30000);
});

describe('a page that names its own URL (xo-pattern)', () => {
  it('`pages: [{ file }]` answers the URLs of the meta, and no others', async () => {
    const own = await mkdtemp(join(tmpdir(), 'xoong-pattern-'));
    try {
      await writeFile(join(own, 'ngay.html'), shell.replace('<head>', '<head><meta name="xo-pattern" content="/ngay/:date">'));
      const f = vercelSSR({ dir: own, operations, api: dataApi({ '/days/:date': ({ params }) => days[params.date] ?? null }), pages: [{ file: '/ngay.html' }], workers: 1 });
      const ok = await f.fetch(new Request('https://site.test/ngay/2026-01-06'));
      expect([ok.status, (await ok.text()).includes('<h1>Tuesday</h1>')]).toEqual([200, true]);
      expect((await f.fetch(new Request('https://site.test/ngay/1999-01-01'))).status).toBe(404);
      expect((await f.fetch(new Request('https://site.test/elsewhere/1'))).status).toBe(404); // not the pattern: a plain file lookup, which finds nothing
    } finally { await rm(own, { recursive: true, force: true }); }
  });
});
