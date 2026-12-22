// ADR-0033: cache headers for a CDN (s-maxage, tags), CDN-only pages (no in-process store) and the purge hook.
import { describe, it, expect } from 'vitest';
import { createHandler } from '../src/index.js';
import { vercelPurge } from '../src/vercel.js';

const operations = { version: 1, entities: {}, operations: {
  getDay: { id: 'getDay', method: 'GET', path: '/days/{date}', response: null },
  updateDay: { id: 'updateDay', method: 'PATCH', path: '/days/{date}', response: null },
} };
const SHELL = '<!doctype html><html><body>x</body></html>';
const files = async (path) => (path === '/ngay.html' ? { body: SHELL } : null);
function renderer({ status = 200, fixed = false } = {}) {
  const calls = [];
  return { calls, async render(_html, o) { calls.push(o); return { html: `<html>day ${fixed ? 0 : calls.length}</html>`, status, tags: [{ method: 'GET', path: '/days/2026-01-05', operationId: 'getDay' }], tail: null }; } };
}
const page = { path: '/ngay/:date', file: '/ngay.html' };
const make = (r, cache, extra = {}) => createHandler({ files, proxy: { '/api': 'http://backend.test' }, fetch: async () => new Response('{}', { status: 200 }), render: { renderer: r, operations, pages: [page], cache, ...extra } });
const get = (h, path, headers = {}) => h(new Request('http://x' + path, { headers }));

describe('headers for a CDN', () => {
  it('s-maxage and stale-while-revalidate for shared caches, max-age 0 for browsers, ETag, and the cache tags', async () => {
    const res = await get(make(renderer(), { sMaxAge: 300, staleWhileRevalidate: 86400 }), '/ngay/2026-01-05');
    expect(res.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=300, stale-while-revalidate=86400');
    expect(res.headers.get('etag')).toMatch(/^"/);
    expect(res.headers.get('cache-tag')).toBe('route:/ngay/:date,/days/2026-01-05');
    expect(res.headers.get('vercel-cache-tag')).toBe('route:/ngay/:date,/days/2026-01-05');
  });
  it('maxAge and sMaxAge together; the old policy is unchanged apart from the tags', async () => {
    const both = await get(make(renderer(), { maxAge: 10, sMaxAge: 60 }), '/ngay/2026-01-05');
    expect(both.headers.get('cache-control')).toBe('public, max-age=10, s-maxage=60');
    const old = await get(make(renderer(), { maxAge: 60, staleWhileRevalidate: 300 }), '/ngay/2026-01-05');
    expect(old.headers.get('cache-control')).toBe('public, max-age=60, stale-while-revalidate=300');
  });
  it('tags: false leaves the tag headers out; an error page is kept for a minute at most and is not stale-while-revalidate', async () => {
    expect((await get(make(renderer(), { sMaxAge: 300, tags: false }), '/ngay/2026-01-05')).headers.get('cache-tag')).toBeNull();
    const gone = await get(make(renderer({ status: 404 }), { sMaxAge: 3600, staleWhileRevalidate: 600 }), '/ngay/1999-01-01');
    expect([gone.status, gone.headers.get('cache-control')]).toEqual([404, 'public, max-age=0, s-maxage=60']);
  });
  it('a conditional request with the ETag answers 304', async () => {
    const h = make(renderer({ fixed: true }), { sMaxAge: 300, store: false }); // the same page renders to the same bytes, so the same ETag
    const first = await get(h, '/ngay/2026-01-05');
    const again = await get(h, '/ngay/2026-01-05', { 'if-none-match': first.headers.get('etag') });
    expect(again.status).toBe(304);
  });
  it('a page that forwards credentials is private and carries no tags', async () => {
    const res = await get(make(renderer(), { sMaxAge: 300 }, { forward: ['cookie'] }), '/ngay/2026-01-05', { cookie: 'a=1' });
    expect(res.headers.get('cache-control')).toMatch(/^private/);
    expect(res.headers.get('cache-tag')).toBeNull();
  });
});

describe('store: false (the CDN is the cache)', () => {
  it('renders on every request that reaches the function', async () => {
    const r = renderer();
    const h = make(r, { sMaxAge: 300, store: false });
    await get(h, '/ngay/2026-01-05'); await get(h, '/ngay/2026-01-05');
    expect(r.calls).toHaveLength(2);
    const kept = renderer(); const h2 = make(kept, { sMaxAge: 300 });
    await get(h2, '/ngay/2026-01-05'); await get(h2, '/ngay/2026-01-05');
    expect(kept.calls).toHaveLength(1); // in-process store on: the second is a hit
  });
});

describe('purge hook', () => {
  it('a write through the proxy purges the tags of the pages that read it, and the lists above', async () => {
    const purged = [];
    const h = make(renderer(), { sMaxAge: 300 }, { purge: async (p) => purged.push(p) });
    await get(h, '/ngay/2026-01-05'); // stored with its tags
    await h(new Request('http://x/api/days/2026-01-05', { method: 'PATCH', body: '{}' }));
    expect(purged).toHaveLength(1);
    expect(purged[0].tags.sort()).toEqual(['/days', '/days/2026-01-05']);
  });
  it('/_xoong/revalidate purges the tags it was given, and `all` names every route', async () => {
    const purged = [];
    const h = make(renderer(), { sMaxAge: 300 }, { purge: async (p) => purged.push(p), secret: 's3cret' });
    const post = (body) => h(new Request('http://x/_xoong/revalidate', { method: 'POST', headers: { authorization: 'Bearer s3cret' }, body: JSON.stringify(body) }));
    await post({ tags: ['/days/2026-01-06'] });
    expect(purged[0]).toEqual({ tags: ['/days/2026-01-06'], all: false });
    await post({ all: true });
    expect(purged[1].tags).toContain('route:/ngay/:date');
    expect(purged[1].all).toBe(true);
  });
  it('a failing purge does not fail the write', async () => {
    const errors = [];
    const h = make(renderer(), { sMaxAge: 300 }, { purge: async () => { throw new Error('cdn down'); } });
    const res = await h(new Request('http://x/api/days/2026-01-05', { method: 'PATCH', body: '{}' }));
    expect(res.status).toBe(200);
  });
  it('vercelPurge calls invalidateByTag with the tags, and says what to install when the package is missing', async () => {
    const calls = [];
    await vercelPurge({ load: async () => ({ invalidateByTag: async (t) => calls.push(t) }) })({ tags: ['/days/1'] });
    expect(calls).toEqual([['/days/1']]);
    await expect(vercelPurge({ load: async () => { throw new Error('nope'); } })({ tags: ['x'] })).rejects.toThrow(/npm install @vercel\/functions/);
  });
});
