// ADR-0034: sitemap.xml, the index past 50,000 URLs, robots.txt; at build time and as routes of the handler.
import { describe, it, expect } from 'vitest';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHandler, buildSitemaps, robotsTxt } from '../src/index.js';
import { writeSitemaps } from '../src/node.js';

const origin = 'https://hom-nay.example';
const locs = (xml) => [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
const days = (n) => Array.from({ length: n }, (_, i) => `/ngay/d${i}`);

describe('buildSitemaps', () => {
  it('one file when it fits: absolute URLs, escaped, with a valid lastmod', async () => {
    const files = await buildSitemaps({ origin, urls: async () => ['/ngay/a&b', { loc: '/ngay/x', lastmod: new Date('2026-01-05T10:00:00Z'), changefreq: 'daily', priority: 0.8 }, { loc: '/ngay/y', lastmod: '2026-01-06' }, { loc: '/ngay/z', lastmod: 'yesterday' }] });
    expect(files.map((f) => f.name)).toEqual(['sitemap.xml']);
    const x = files[0].xml;
    expect(locs(x)).toEqual([`${origin}/ngay/a&amp;b`, `${origin}/ngay/x`, `${origin}/ngay/y`, `${origin}/ngay/z`]);
    expect(x).toContain('<lastmod>2026-01-05T10:00:00.000Z</lastmod>');
    expect(x).toContain('<lastmod>2026-01-06</lastmod>');
    expect(x).not.toContain('yesterday');
    expect(x).toContain('<changefreq>daily</changefreq><priority>0.8</priority>');
    expect(x.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
  });
  it('leaves out and reports a URL that is not on the origin, not http(s), or too long', async () => {
    const bad = [];
    const files = await buildSitemaps({ origin, urls: ['https://other.example/x', 'ftp://hom-nay.example/x', '/' + 'a'.repeat(2100), '/ok'], onInvalid: (e, why) => bad.push(why) });
    expect(locs(files[0].xml)).toEqual([`${origin}/ok`]);
    expect(bad).toEqual(['not on https://hom-nay.example', 'not http(s)', 'longer than 2048 characters']);
  });
  it('splits at the URL limit into an index and files; 50,001 URLs make two', async () => {
    const files = await buildSitemaps({ origin, urls: () => days(50001) });
    expect(files.map((f) => f.name)).toEqual(['sitemap.xml', 'sitemap-1.xml', 'sitemap-2.xml']);
    expect(locs(files[0].xml)).toEqual([`${origin}/sitemap-1.xml`, `${origin}/sitemap-2.xml`]);
    expect(locs(files[1].xml)).toHaveLength(50000);
    expect(locs(files[2].xml)).toEqual([`${origin}/ngay/d50000`]);
    expect(files[0].xml).toContain('<sitemapindex');
  }, 30000);
  it('exactly 50,000 URLs stay in one file', async () => {
    expect((await buildSitemaps({ origin, urls: () => days(50000) })).map((f) => f.name)).toEqual(['sitemap.xml']);
  }, 30000);
  it('also splits at the byte limit, and takes an async iterable and a { count, page } source', async () => {
    const files = await buildSitemaps({ origin, maxBytes: 600, urls: async function* () { for (const d of days(20)) yield d; } });
    expect(files.length).toBeGreaterThan(2);
    for (const f of files.slice(1)) expect(new TextEncoder().encode(f.xml).length).toBeLessThan(900);
    const rows = days(7);
    const paged = await buildSitemaps({ origin, maxUrls: 3, urls: { count: async () => rows.length, page: async ({ offset, limit }) => rows.slice(offset, offset + limit) } });
    expect(paged.map((f) => f.name)).toEqual(['sitemap.xml', 'sitemap-1.xml', 'sitemap-2.xml', 'sitemap-3.xml']);
    expect(locs(paged[3].xml)).toEqual([`${origin}/ngay/d6`]);
  });
});

describe('robotsTxt', () => {
  it('allows everything by default and lists the sitemaps', () => {
    expect(robotsTxt({ sitemaps: [`${origin}/sitemap.xml`] })).toBe(`User-agent: *\nDisallow:\n\nSitemap: ${origin}/sitemap.xml\n`);
  });
  it('rules per agent, allow and disallow', () => {
    expect(robotsTxt({ rules: [{ userAgent: 'GPTBot', disallow: ['/'] }, { disallow: ['/admin', '/api'], allow: ['/api/public'] }] }))
      .toBe('User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nAllow: /api/public\nDisallow: /admin\nDisallow: /api\n');
  });
});

describe('as routes of the handler', () => {
  const make = (urls, extra = {}) => createHandler({ sitemap: { origin, urls, ...extra }, robots: { disallow: ['/admin'] } });
  const get = (h, p, init) => h(new Request(`${origin}${p}`, init));
  it('GET /sitemap.xml answers XML with CDN cache headers; HEAD has no body', async () => {
    const h = make(async () => ['/ngay/a', '/ngay/b']);
    const res = await get(h, '/sitemap.xml');
    expect([res.status, res.headers.get('content-type')]).toEqual([200, 'application/xml; charset=utf-8']);
    expect(res.headers.get('cache-control')).toMatch(/s-maxage=3600/);
    expect(locs(await res.text())).toEqual([`${origin}/ngay/a`, `${origin}/ngay/b`]);
    const head = await get(h, '/sitemap.xml', { method: 'HEAD' });
    expect([head.status, await head.text()]).toEqual([200, '']);
  });
  it('past maxUrls /sitemap.xml is the index and /sitemap-N.xml are the pages; N out of range is 404', async () => {
    const h = make(() => days(7), { maxUrls: 3 });
    expect(locs(await (await get(h, '/sitemap.xml')).text())).toEqual([1, 2, 3].map((n) => `${origin}/sitemap-${n}.xml`));
    expect(locs(await (await get(h, '/sitemap-3.xml')).text())).toEqual([`${origin}/ngay/d6`]);
    expect(locs(await (await get(h, '/sitemap-2.xml')).text())).toEqual([`${origin}/ngay/d3`, `${origin}/ngay/d4`, `${origin}/ngay/d5`]);
    expect((await get(h, '/sitemap-4.xml')).status).toBe(404);
    expect((await get(h, '/sitemap-0.xml')).status).toBe(404);
  });
  it('a { count, page } source reads one page per request', async () => {
    const asked = [];
    const rows = days(7);
    const h = make({ count: async () => rows.length, page: async (a) => { asked.push(a); return rows.slice(a.offset, a.offset + a.limit); } }, { maxUrls: 3 });
    await get(h, '/sitemap-2.xml');
    expect(asked.at(-1)).toEqual({ offset: 3, limit: 3 });
  });
  it('robots.txt names the sitemap; a failing source answers 500 without its message', async () => {
    expect(await (await get(make(() => []), '/robots.txt')).text()).toBe(`User-agent: *\nDisallow: /admin\n\nSitemap: ${origin}/sitemap.xml\n`);
    const errors = [];
    const res = await get(make(() => { throw new Error('db password in message'); }, { onError: (e) => errors.push(e) }), '/sitemap.xml');
    expect(res.status).toBe(500);
    expect(await res.text()).not.toMatch(/password/);
    expect(errors).toHaveLength(1);
  });
  it('other paths and methods are left to the rest of the handler', async () => {
    const h = make(() => []);
    expect((await get(h, '/sitemap.xml', { method: 'POST' })).status).toBe(405);
    expect((await get(h, '/nothing')).status).toBe(404);
  });
});

describe('writeSitemaps (build time)', () => {
  it('writes the files and robots.txt with the sitemap line', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xoong-sitemap-'));
    try {
      const names = await writeSitemaps(dir, { origin, urls: () => days(5), maxUrls: 2, robots: { disallow: ['/admin'] } });
      expect(names.sort()).toEqual(['robots.txt', 'sitemap-1.xml', 'sitemap-2.xml', 'sitemap-3.xml', 'sitemap.xml']);
      expect((await readdir(dir)).length).toBe(5);
      expect(await readFile(join(dir, 'robots.txt'), 'utf8')).toContain(`Sitemap: ${origin}/sitemap.xml`);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
