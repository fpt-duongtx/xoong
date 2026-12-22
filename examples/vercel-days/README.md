# Hôm Nay: a content site rendered on request, on Vercel

One page template (`ngay.html`), one record per day (`data/days.json`), one Vercel Function (`api/xoong.js`). `/ngay/2026-01-05` is rendered on the server with that day's data
(title, canonical, Open Graph and JSON-LD included), a day that does not exist is a 404 with `noindex,follow`, `/ngay/2026-1-5` is a 301 to the canonical address, and the Vercel CDN caches the answers.

| File | What it is |
|---|---|
| `openapi.json` | the contract: `GET /days/{date}` |
| `ngay.html` | the page; `<meta name="xo-pattern" content="/ngay/:date">` says which URLs it answers |
| `data.js`, `data/days.json` | the data provider's source. Replace `data.js` with a query and nothing else changes |
| `site.js` | the site as a function of its build folder: data provider, redirects, cache, sitemap |
| `api/xoong.js` | the Vercel Function |
| `vercel.json` | the rewrites that send those paths to the function, and the files the function carries |
| `test/site.test.mjs` | the whole site through the function, with no network and no account |

```bash
npm run check    # xoong check on the pages
npm run build    # xoong sync + xoong build -> dist/
npx vercel deploy
```

`@vercel/functions` is only needed for the CDN purge (`POST /_xoong/revalidate` with `Authorization: Bearer $XOONG_REVALIDATE_SECRET` and `{ "tags": ["/days/2026-01-05"] }`).
Set `SITE_ORIGIN` for the sitemap. **Not tried on a real Vercel project:** the rewrite, `includeFiles`, cold start and the purge (see [docs/deploying.md](../../docs/deploying.md)).
