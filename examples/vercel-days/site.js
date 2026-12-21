// The site, as a function of where its build is: the Vercel function (api/xoong.js) and the test both use it.
import { readFile } from 'node:fs/promises';
import { vercelSSR, vercelPurge } from '@xoong/server/vercel';
import { dataApi } from '@xoong/ssr';
import { getDay, listDays } from './data.js';

/** @param {{ dist: string, origin?: string, purge?: any, secret?: string }} options  `dist`: the folder `xoong build` wrote. */
export async function createSite({ dist, origin = 'https://hom-nay.example', purge, secret }) {
  const operations = JSON.parse(await readFile(`${dist}/operations.json`, 'utf8'));

  // The data provider: the same operation the browser asks over HTTP at /api/days/:date, answered in-process. null is a 404, and so is a date that is not one.
  const api = dataApi({
    '/days/:date': ({ params }) => (/^\d{4}-\d{2}-\d{2}$/.test(params.date) ? getDay(params.date) : null),
  }, { base: '/api', cache: 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600' });

  return vercelSSR({
    dir: dist,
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
    purge: purge ?? vercelPurge(), // needs @vercel/functions: POST /_xoong/revalidate { "tags": ["/days/2026-01-05"] } with the secret
    secret,
    sitemap: { origin, urls: listDays },
    robots: {},
  });
}
