// The one Vercel Function of the site: renders /ngay/:date, answers /api/days/:date for the browser, redirects, sitemap and robots.
import { readFile } from 'node:fs/promises';
import { vercelSSR, vercelPurge } from '@xoong/server/vercel';
import { dataApi } from '@xoong/ssr';
import { getDay, listDays } from '../data.js';

const ORIGIN = process.env.SITE_ORIGIN ?? 'https://hom-nay.example';
const operations = JSON.parse(await readFile(new URL('../.xoong/operations.json', import.meta.url), 'utf8'));

// The data provider: the same operation the browser asks over HTTP at /api/days/:date, answered in-process. null is a 404.
const api = dataApi({
  '/days/:date': ({ params }) => (/^\d{4}-\d{2}-\d{2}$/.test(params.date) ? getDay(params.date) : null),
}, { base: '/api', cache: 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600' });

export default vercelSSR({
  dir: 'dist',
  operations,
  baseUrl: '/api',
  api,
  proxy: { '/api': api }, // the browser re-renders from the template and asks the same data
  pages: [{ file: '/ngay.html' }], // its URL is the page's own <meta name="xo-pattern">
  // /ngay/2026-1-5 -> /ngay/2026-01-05 (301)
  redirects: (url) => {
    const m = /^\/ngay\/(\d{4})-(\d{1,2})-(\d{1,2})\/?$/.exec(url.pathname);
    const fixed = m && `/ngay/${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    return fixed && fixed !== url.pathname ? fixed : null;
  },
  cache: { sMaxAge: 300, staleWhileRevalidate: 86400, store: false }, // the Vercel CDN is the cache
  purge: vercelPurge(), // needs @vercel/functions; POST /_xoong/revalidate { "tags": ["/days/2026-01-05"] } with the secret
  secret: process.env.XOONG_REVALIDATE_SECRET,
  sitemap: { origin: ORIGIN, urls: listDays },
  robots: { disallow: [] },
});
