# ADR-0034: Sitemaps and robots.txt

Status: Accepted, implemented in 0.0.67 (`buildSitemaps`, `robotsTxt`, `createHandler({ sitemap, robots })`, `writeSitemaps`).

## Context

A site whose pages are rendered on request has no files to list. Search engines need `sitemap.xml` (at most 50,000 URLs and 50 MB per file, an index above that) and `robots.txt`.

## Decision

1. **One pure module, two uses.** `buildSitemaps({ origin, urls })` returns the files (`sitemap.xml`, or an index plus `sitemap-N.xml`); `@xoong/server/node`'s `writeSitemaps(dir, options)` writes them at build time.
   The same code answers `GET /sitemap.xml` and `/sitemap-N.xml` from `createHandler({ sitemap })`, so a build script and a route cannot disagree.
2. **The source is the app's.** A function returning an array, an iterable or an async iterable of `/path` or `{ loc, lastmod, changefreq, priority }`, or `{ count(), page({ offset, limit }) }` for a
   database, which then reads one page per request. A URL not on `origin`, not http(s) or over 2,048 characters is left out and reported with `onInvalid`; `lastmod` must be a W3C date.
3. **The split.** A file is closed at 50,000 URLs (`maxUrls`) or, in `buildSitemaps`, at 49,000,000 bytes. As a route only the URL count splits a file, because a chunk must be a fixed range of the
   source to be served alone; 50,000 URLs with short paths are far below 50 MB.
4. **No generic routes.** `sitemap` and `robots` are two named options, not a way to mount handlers: ADR-0005 keeps API routes out of the server. `robots.txt` names the sitemap when there is one.
5. **CDN headers.** A route answers `public, max-age=0, s-maxage=3600, stale-while-revalidate=86400` (`sitemap.cache` changes it). A failing source answers 500 with no detail, and `onError` gets the error.

## Not in this decision

Image, video and news sitemaps, `hreflang` alternates, compressed (`.gz`) files, and pinging search engines.
