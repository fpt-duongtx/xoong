// @ts-check
/**
 * Sitemaps and robots.txt (ADR-0034). Portable: no Node import, so the same code runs in a build script and as a route of the handler.
 *
 *   // at build time, or in any script
 *   const files = await buildSitemaps({ origin: 'https://hom-nay.example', urls: async () => days.map((d) => ({ loc: `/ngay/${d.date}`, lastmod: d.updated })) });
 *
 *   // as a route of the server: GET /sitemap.xml (and /sitemap-1.xml, ... past 50,000 URLs)
 *   createHandler({ sitemap: { origin, urls }, robots: { disallow: ['/admin'] }, ... })
 *
 * A URL is a string or `{ loc, lastmod?, changefreq?, priority? }`; a path is completed with `origin`. A source is a function returning an array, an iterable or an
 * async iterable, or `{ count(), page({ offset, limit }) }` for a database that can count and page (the handler then reads one page per request).
 * A URL that is not on `origin`, not http(s) or longer than 2,048 characters is left out and reported with `onInvalid`.
 */

/** The protocol's limits: 50,000 URLs and 50 MB (uncompressed) per file. The byte limit keeps a margin. */
export const MAX_URLS = 50000;
export const MAX_BYTES = 49_000_000;

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n';
const bytes = (s) => new TextEncoder().encode(s).length;
const CHANGEFREQ = new Set(['always', 'hourly', 'daily', 'weekly', 'monthly', 'yearly', 'never']);
const W3C = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

/** @typedef {string | { loc: string, lastmod?: Date | string | number, changefreq?: string, priority?: number }} UrlEntry */

/**
 * One `<url>` element, or null when the entry is not valid.
 * @param {UrlEntry} entry @param {string} origin
 * @param {(entry: unknown, reason: string) => void} [onInvalid]
 */
export function urlElement(entry, origin, onInvalid) {
  const e = typeof entry === 'string' ? { loc: entry } : entry;
  let loc;
  try { loc = new URL(String(e?.loc ?? ''), origin); } catch { onInvalid?.(entry, 'not a URL'); return null; }
  if (!/^https?:$/.test(loc.protocol)) { onInvalid?.(entry, 'not http(s)'); return null; }
  if (loc.origin !== new URL(origin).origin) { onInvalid?.(entry, `not on ${new URL(origin).origin}`); return null; }
  if (loc.href.length > 2048) { onInvalid?.(entry, 'longer than 2048 characters'); return null; }
  let out = `<url><loc>${xml(loc.href)}</loc>`;
  if (e.lastmod != null && e.lastmod !== '') {
    const d = e.lastmod instanceof Date || typeof e.lastmod === 'number' ? new Date(e.lastmod) : null;
    const text = d ? (Number.isNaN(d.getTime()) ? null : d.toISOString()) : String(e.lastmod);
    if (text && W3C.test(text)) out += `<lastmod>${xml(text)}</lastmod>`; else onInvalid?.(entry, 'lastmod is not a W3C date');
  }
  if (e.changefreq && CHANGEFREQ.has(e.changefreq)) out += `<changefreq>${e.changefreq}</changefreq>`;
  if (typeof e.priority === 'number' && e.priority >= 0 && e.priority <= 1) out += `<priority>${e.priority.toFixed(1)}</priority>`;
  return out + '</url>';
}

const urlset = (items) => `${HEAD}<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items.join('\n')}\n</urlset>\n`;
const index = (locs) => `${HEAD}<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${locs.map((l) => `<sitemap><loc>${xml(l)}</loc></sitemap>`).join('\n')}\n</sitemapindex>\n`;

/** @param {any} source a function, array or iterable, or { count, page } */
async function entries(source) {
  const value = typeof source === 'function' ? await source() : source;
  return value;
}

/**
 * Build the files: `sitemap.xml` alone when it fits, otherwise `sitemap.xml` as an index and `sitemap-1.xml`, `sitemap-2.xml`, ... A file is closed at
 * `maxUrls` URLs or `maxBytes` bytes, whichever comes first.
 * @param {{ origin: string, urls: any, maxUrls?: number, maxBytes?: number, name?: string, onInvalid?: (entry: unknown, reason: string) => void }} options
 * @returns {Promise<{ name: string, xml: string }[]>}
 */
export async function buildSitemaps({ origin, urls, maxUrls = MAX_URLS, maxBytes = MAX_BYTES, name = 'sitemap.xml', onInvalid }) {
  if (!origin) throw new Error('xoong sitemap: origin is required (https://example.com)');
  const stem = name.replace(/\.xml$/, '');
  /** @type {string[][]} */ const chunks = [[]];
  let size = 0;
  const source = await entries(urls);
  const iterate = source && typeof source.page === 'function'
    ? (async function* () { const total = await source.count(); for (let offset = 0; offset < total; offset += maxUrls) yield* await source.page({ offset, limit: maxUrls }); })()
    : source;
  for await (const entry of iterate) {
    const el = urlElement(entry, origin, onInvalid);
    if (!el) continue;
    const n = bytes(el) + 1;
    const last = chunks[chunks.length - 1];
    if (last.length >= maxUrls || size + n > maxBytes) { chunks.push([]); size = 0; }
    chunks[chunks.length - 1].push(el);
    size += n;
  }
  if (chunks.length === 1) return [{ name, xml: urlset(chunks[0]) }];
  const files = chunks.map((items, i) => ({ name: `${stem}-${i + 1}.xml`, xml: urlset(items) }));
  return [{ name, xml: index(files.map((f) => new URL(`/${f.name}`, origin).href)) }, ...files];
}

/**
 * `robots.txt`. `rules`: one object or a list of `{ userAgent?, allow?, disallow?, crawlDelay? }` (default `User-agent: *` with an empty Disallow, which allows everything).
 * @param {{ rules?: any, allow?: string[], disallow?: string[], userAgent?: string, sitemaps?: string[] }} [options]  `allow`, `disallow` and `userAgent` are shorthand for one rule.
 */
export function robotsTxt({ rules, allow, disallow, userAgent, sitemaps = [] } = {}) {
  const list = rules ? [].concat(rules) : [{ userAgent, allow, disallow }];
  const lines = [];
  for (const r of list) {
    lines.push(`User-agent: ${r.userAgent ?? '*'}`);
    for (const p of r.allow ?? []) lines.push(`Allow: ${p}`);
    const dis = r.disallow ?? [];
    if (!dis.length && !(r.allow ?? []).length) lines.push('Disallow:');
    for (const p of dis) lines.push(`Disallow: ${p}`);
    if (r.crawlDelay) lines.push(`Crawl-delay: ${Number(r.crawlDelay)}`);
    lines.push('');
  }
  for (const s of sitemaps) lines.push(`Sitemap: ${s}`);
  return lines.join('\n').replace(/\n+$/, '') + '\n';
}

/**
 * The route half of ADR-0034: answers `GET /sitemap.xml`, `/sitemap-N.xml` and `/robots.txt`, or null for any other path.
 * @param {{ origin?: string, urls?: any, path?: string, maxUrls?: number, cache?: string, onInvalid?: (entry: unknown, reason: string) => void, onError?: (error: unknown, request: Request) => void } | undefined} sitemap
 * @param {true | string | { rules?: any, allow?: string[], disallow?: string[], userAgent?: string, sitemaps?: string[] } | undefined} robots
 */
export function createSeoRoutes(sitemap, robots) {
  const path = sitemap?.path ?? '/sitemap.xml';
  const stem = path.replace(/\.xml$/, '');
  const maxUrls = sitemap?.maxUrls ?? MAX_URLS;
  const cache = sitemap?.cache ?? 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400';
  const reply = (body, type, request, cacheControl) => new Response(request.method === 'HEAD' ? null : body, { status: 200, headers: { 'content-type': type, 'cache-control': cacheControl } });
  const sitemapUrl = sitemap?.origin ? new URL(path, sitemap.origin).href : null;

  /** Rows of the source from `offset`, at most `limit`; with a plain list, the list is walked. */
  async function slice(offset, limit) {
    const source = await entries(sitemap?.urls);
    if (source && typeof source.page === 'function') return { rows: await source.page({ offset, limit }), total: await source.count() };
    const rows = []; let total = 0;
    for await (const e of source) { if (total >= offset && rows.length < limit) rows.push(e); total++; }
    return { rows, total };
  }
  /** Rows that pass the validity check do not shift the chunks: a chunk is a range of the source, and an invalid row is left out of its chunk. */
  const chunkXml = (rows) => urlset(rows.map((r) => urlElement(r, /** @type {string} */ (sitemap?.origin), sitemap?.onInvalid)).filter(Boolean));

  return async function handle(/** @type {Request} */ request, /** @type {string} */ pathname) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return null;
    if (pathname === '/robots.txt' && robots) {
      const o = robots === true ? {} : typeof robots === 'string' ? null : robots;
      const text = o ? robotsTxt({ ...o, sitemaps: [...(o.sitemaps ?? []), ...(sitemapUrl ? [sitemapUrl] : [])] }) : /** @type {string} */ (robots);
      return reply(text, 'text/plain; charset=utf-8', request, 'public, max-age=0, s-maxage=3600');
    }
    if (!sitemap) return null;
    const part = new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)\\.xml$`).exec(pathname);
    const main = pathname === path;
    if (!main && !part) return null;
    const n = part ? Number(part[1]) : 0;
    if (!sitemap.origin) throw new Error('xoong sitemap: origin is required (https://example.com)');
    try {
      if (main) { // the index when there is more than one file, the only file otherwise
        const { rows, total } = await slice(0, maxUrls);
        if (total <= maxUrls) return reply(chunkXml(rows), 'application/xml; charset=utf-8', request, cache);
        const count = Math.ceil(total / maxUrls);
        return reply(index(Array.from({ length: count }, (_, i) => new URL(`${stem}-${i + 1}.xml`, sitemap.origin).href)), 'application/xml; charset=utf-8', request, cache);
      }
      if (n < 1) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
      const { rows, total } = await slice((n - 1) * maxUrls, maxUrls);
      if ((n - 1) * maxUrls >= total || total <= maxUrls) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
      return reply(chunkXml(rows), 'application/xml; charset=utf-8', request, cache);
    } catch (error) {
      sitemap.onError?.(error, request);
      return new Response('Sitemap unavailable', { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
    }
  };
}
