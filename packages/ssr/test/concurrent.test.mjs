// Isolation of request-time rendering: many requests at once, each with its own data, must never see each other's.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { createRenderer } from '../src/index.js';

const operations = { version: 1, entities: {}, operations: {
  getDay: { id: 'getDay', method: 'GET', path: '/days/{date}', response: { t: 'object', props: { title: { t: 'string' } } } },
  me: { id: 'me', method: 'GET', path: '/me', response: { t: 'object', props: { name: { t: 'string' } } } },
} };
let server, baseUrl;
beforeAll(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const wait = Number(u.searchParams.get('wait') ?? 0);
    const answer = () => {
      const m = /^\/days\/([\w-]+)$/.exec(u.pathname);
      res.writeHead(200, { 'content-type': 'application/json' });
      if (m) return res.end(JSON.stringify({ title: `Day ${m[1]}` }));
      res.end(JSON.stringify({ name: `user ${req.headers.cookie ?? 'anonymous'}` }));
    };
    setTimeout(answer, wait || Math.floor(Math.random() * 15)); // answers come back in a different order than they were asked
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());

const page = '<!doctype html><html><head><title xo-from="day">{title}</title></head><body><xo-view id="day" get="getDay" p-date=":date"><h1>{title}</h1></xo-view></body></html>';

describe('createRenderer under concurrency', () => {
  it('50 renders at once, each with its own data, never mix', async () => {
    const renderer = createRenderer({ operations, baseUrl, workers: 4, timeoutMs: 20000 });
    try {
      const dates = Array.from({ length: 50 }, (_, i) => `2026-01-${String(i + 1).padStart(2, '0')}`);
      const outs = await Promise.all(dates.map((d) => renderer.render(page, { url: `http://site/ngay/${d}`, pattern: '/ngay/:date' })));
      outs.forEach((out, i) => {
        expect(out.html).toContain(`<h1>Day ${dates[i]}</h1>`);
        expect(out.html).toMatch(new RegExp(`<title[^>]*>Day ${dates[i]}</title>`)); // the head carries the same day
        for (const other of dates) if (other !== dates[i]) expect(out.html).not.toContain(`Day ${other}<`);
        expect(out.status).toBe(200);
      });
    } finally { await renderer.close(); }
  }, 60000);

  it('one worker, one URL, different cookies: no answer is reused for another visitor', async () => {
    const renderer = createRenderer({ operations, baseUrl, workers: 1, timeoutMs: 20000 });
    const me = '<!doctype html><html><body><xo-view get="me"><p>{name}</p></xo-view></body></html>';
    try {
      const outs = await Promise.all(Array.from({ length: 20 }, (_, i) => renderer.render(me, { url: 'http://site/account', headers: { cookie: `s=${i}` } })));
      outs.forEach((out, i) => {
        expect(out.html).toContain(`<p>user s=${i}</p>`);
        for (let j = 0; j < 20; j++) if (j !== i) expect(out.html).not.toContain(`user s=${j}<`);
      });
    } finally { await renderer.close(); }
  }, 60000);

  it('the server process keeps no DOM globals', async () => {
    const renderer = createRenderer({ operations, baseUrl, workers: 1 });
    try { await renderer.render(page, { url: 'http://site/ngay/2026-01-01', pattern: '/ngay/:date' }); } finally { await renderer.close(); }
    expect(typeof globalThis.window).toBe('undefined');
    expect(typeof globalThis.document).toBe('undefined');
  });
});
