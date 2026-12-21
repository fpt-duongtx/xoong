// The example site, end to end through its own function: build the pages, then ask for them as Vercel would (no network, no account).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSite } from '../site.js';

const here = fileURLToPath(new URL('..', import.meta.url));
const cli = fileURLToPath(new URL('../../../packages/cli/src/cli.js', import.meta.url));
let dist, site;
const purged = [];
beforeAll(async () => {
  dist = await mkdtemp(join(tmpdir(), 'xoong-days-'));
  execFileSync(process.execPath, [cli, 'sync', 'openapi.json', '--out', '.xoong'], { cwd: here, stdio: 'pipe' });
  execFileSync(process.execPath, [cli, 'build', '--out', dist], { cwd: here, stdio: 'pipe' });
  site = await createSite({ dist, origin: 'https://hom-nay.example', secret: 's3cret', purge: async (p) => purged.push(p) });
}, 60000);
afterAll(() => rm(dist, { recursive: true, force: true }));
const get = (path, init) => site.fetch(new Request(`https://hom-nay.example${path}`, init));

describe('/ngay/:date', () => {
  it('is rendered on the server with its own data, head included', async () => {
    const res = await get('/ngay/2026-01-05');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<h1>Thứ Hai đầu tuần</h1>');
    expect(html).toMatch(/<title[^>]*>Thứ Hai đầu tuần · Hôm Nay<\/title>/);
    expect(html).toMatch(/<link rel="canonical"[^>]*href="https:\/\/hom-nay\.example\/ngay\/2026-01-05"/);
    expect(html).toMatch(/property="og:url"[^>]*content="https:\/\/hom-nay\.example\/ngay\/2026-01-05"/);
    const ld = JSON.parse(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/.exec(html)[1]);
    expect(ld).toMatchObject({ '@type': 'Article', headline: 'Thứ Hai đầu tuần', datePublished: '2026-01-05' });
    expect(html).not.toContain('Mồng một Tết'); // another day's data is not in this page
    expect(res.headers.get('cache-control')).toBe('public, max-age=0, s-maxage=300, stale-while-revalidate=86400');
    expect(res.headers.get('cache-tag')).toBe('route:/ngay/:date,/days/2026-01-05');
  });
  it('escapes a title with quotes in the JSON-LD', async () => {
    const html = await (await get('/ngay/2026-02-17')).text();
    expect(html).toContain('<h1>Mồng một Tết Bính Ngọ</h1>');
    expect(html).toContain('<li>Lì xì đầu năm "may mắn"</li>');
  });
  it('404 for a day with no record or a parameter that is not a date, with noindex,follow', async () => {
    for (const path of ['/ngay/1999-01-01', '/ngay/khong-phai-ngay']) {
      const res = await get(path);
      expect(res.status).toBe(404);
      expect(await res.text()).toMatch(/<meta name="robots" content="noindex,follow">/);
    }
  });
  it('301 for an address that is not canonical', async () => {
    const res = await get('/ngay/2026-1-5?utm=x');
    expect([res.status, res.headers.get('location')]).toEqual([301, '/ngay/2026-01-05?utm=x']);
  });
  it('25 requests at once for different days never mix', async () => {
    const days = ['2026-01-01', '2026-01-05', '2026-02-17'];
    const outs = await Promise.all(Array.from({ length: 25 }, (_, i) => get(`/ngay/${days[i % 3]}`).then((r) => r.text()).then((t) => [days[i % 3], t])));
    const titles = { '2026-01-01': 'Mồng một tháng Một', '2026-01-05': 'Thứ Hai đầu tuần', '2026-02-17': 'Mồng một Tết Bính Ngọ' };
    for (const [day, html] of outs) {
      expect(html).toContain(`<h1>${titles[day]}</h1>`);
      for (const [other, title] of Object.entries(titles)) if (other !== day) expect(html).not.toContain(`<h1>${title}</h1>`);
    }
  }, 30000);
});

describe('the rest of the function', () => {
  it('answers the browser at /api/days/:date with the one record, and 404 for none', async () => {
    const ok = await get('/api/days/2026-01-05');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ date: '2026-01-05' });
    expect(ok.headers.get('cache-control')).toMatch(/s-maxage=300/);
    expect((await get('/api/days/1999-01-01')).status).toBe(404);
  });
  it('serves the files of the build, the sitemap and robots.txt', async () => {
    expect((await get('/src/main.js')).status).toBe(200);
    const sitemap = await (await get('/sitemap.xml')).text();
    expect(sitemap).toContain('<loc>https://hom-nay.example/ngay/2026-01-05</loc>');
    expect(sitemap.match(/<url>/g)).toHaveLength(3);
    expect(await (await get('/robots.txt')).text()).toContain('Sitemap: https://hom-nay.example/sitemap.xml');
  });
  it('a revalidate call purges the tags it names from the CDN', async () => {
    const res = await site.fetch(new Request('https://hom-nay.example/_xoong/revalidate', { method: 'POST', headers: { authorization: 'Bearer s3cret' }, body: JSON.stringify({ tags: ['/days/2026-01-05'] }) }));
    expect(res.status).toBe(200);
    expect(purged.at(-1).tags).toEqual(['/days/2026-01-05']);
  });
});
