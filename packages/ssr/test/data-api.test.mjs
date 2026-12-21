// The app's own data answers the page's API calls in-process (createRenderer({ api }) + dataApi): no HTTP server, no baseUrl.
import { describe, it, expect } from 'vitest';
import { createRenderer, dataApi } from '../src/index.js';

const operations = { version: 1, entities: {}, operations: {
  getDay: { id: 'getDay', method: 'GET', path: '/days/{date}', response: { t: 'object', props: { title: { t: 'string' } } } },
} };
const bundle = { '2026-01-05': { title: 'Ngày 5 tháng 1 "đầu tuần"' }, '2026-01-06': { title: 'Ngày 6' } };
const page = '<!doctype html><html><head><title xo-from="day">{title}</title></head><body><xo-view id="day" get="getDay" p-date=":date"><h1>{title}</h1></xo-view></body></html>';

describe('dataApi', () => {
  const api = dataApi({ '/days/:date': async ({ params }) => bundle[params.date] ?? null, '/boom': () => { throw new Error('secret detail'); }, '/raw': () => new Response('x', { status: 201 }) });
  const ask = (path, init) => api(new Request(`http://x${path}`, init));
  it('answers the value as JSON, null as 404, a Response as it is', async () => {
    const ok = await ask('/days/2026-01-06');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ title: 'Ngày 6' });
    expect((await ask('/days/1999-01-01')).status).toBe(404);
    expect((await ask('/nothing')).status).toBe(404);
    expect((await ask('/raw')).status).toBe(201);
    expect((await ask('/days/2026-01-06', { method: 'POST' })).status).toBe(405);
  });
  it('a thrown error answers 500 without its message', async () => {
    const res = await ask('/boom');
    expect(res.status).toBe(500);
    expect(await res.text()).not.toMatch(/secret/);
  });
});

describe('createRenderer with api', () => {
  it('renders from the in-process data, and a missing record gives the page a 404', async () => {
    const renderer = createRenderer({ operations, api: dataApi({ '/days/:date': ({ params }) => bundle[params.date] ?? null }), workers: 2 });
    try {
      const ok = await renderer.render(page, { url: 'http://site/ngay/2026-01-05', pattern: '/ngay/:date' });
      expect(ok.status).toBe(200);
      expect(ok.html).toContain('<h1>Ngày 5 tháng 1 "đầu tuần"</h1>');
      const missing = await renderer.render(page, { url: 'http://site/ngay/2030-01-01', pattern: '/ngay/:date' });
      expect(missing.status).toBe(404);
      expect(ok.tags.map((t) => t.operationId)).toEqual(['getDay']);
    } finally { await renderer.close(); }
  });
  it('50 concurrent renders through the bridge do not mix', async () => {
    const days = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`d${i}`, { title: `Day-${i}-x` }]));
    const renderer = createRenderer({ operations, api: dataApi({ '/days/:date': async ({ params }) => { await new Promise((r) => setTimeout(r, Math.random() * 10)); return days[params.date] ?? null; } }), workers: 4 });
    try {
      const outs = await Promise.all(Object.keys(days).map((d) => renderer.render(page, { url: `http://site/ngay/${d}`, pattern: '/ngay/:date' })));
      outs.forEach((o, i) => { expect(o.html).toContain(`<h1>Day-${i}-x</h1>`); expect(o.html.match(/Day-\d+-x/g).every((m) => m === `Day-${i}-x`)).toBe(true); });
    } finally { await renderer.close(); }
  }, 30000);
});
