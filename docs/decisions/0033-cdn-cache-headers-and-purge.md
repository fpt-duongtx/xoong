# ADR-0033: Cache headers for a CDN, cache tags, and a purge hook

Status: Accepted, implemented in 0.0.67 (`cache.sMaxAge`, `cache.store`, `cache.tags`, `Cache-Tag` and `Vercel-Cache-Tag`, `render.purge`, `vercelPurge`). Extends [ADR-0020](0020-cache-from-the-contract.md), whose "Not in this decision" listed a CDN purge integration.

## Context

On a serverless host the function has no memory worth keeping between requests, so the page cache of ADR-0020 (in the process) does little: the CDN in front is the cache.
A CDN wants `s-maxage` (a time for shared caches that browsers ignore), a revalidation window, and a way to drop pages after a write. ADR-0020 already derives the tags a
page depends on (the API paths its views read); they only stayed inside the process.

## Decision

1. **`cache: { sMaxAge, maxAge?, staleWhileRevalidate?, store?, tags? }`.** `Cache-Control: public, max-age=<maxAge or 0>, s-maxage=<sMaxAge>, stale-while-revalidate=<n>`. The browser
   asks again (it holds nothing for long), the CDN serves the page for `sMaxAge` and then a stale one while one request renders it again. An error page (404) is shared for 60 seconds at most and
   is never `stale-while-revalidate`, so a record added a minute later is found. `ETag` and `If-None-Match` stay as in ADR-0020.
2. **`store: false`** keeps rendered pages out of the process memory: the CDN is the cache. The default stays `true` for a long-running server.
3. **Cache tags.** A public page answers `Cache-Tag` and `Vercel-Cache-Tag` with `route:<pattern>` and the API path of every read of its views (`/days/2026-01-05`), at most 64, none with a comma
   or longer than 256 characters. `tags: false` leaves them out. A page that forwards credentials is private and has none.
4. **`render.purge({ tags, all })`**, called after a write that passed through the proxy and after `POST /_xoong/revalidate`. The tags are those of the stored pages that matched, plus the
   written path and the lists above it (`PATCH /days/5` names `/days/5` and `/days`). A failing purge goes to `onError` and never fails the write.
5. **`vercelPurge()`** (`@xoong/server/vercel`) calls `invalidateByTag` of `@vercel/functions`, loaded when first needed and not a dependency.

## Limits, stated

* With `store: false` the process knows no stored page, so a write names only the path it wrote and the lists above it. A page tagged with a path *below* the written one
  (`/days/5/comments` after `PATCH /days/5`) is not purged: give `invalidate` the path, or call `/_xoong/revalidate` with the tag.
* `{ all: true }` names the `route:` tag of every configured pattern and the tags of the stored pages.
* Not verified without an account: that Vercel honours `Vercel-Cache-Tag` and that `invalidateByTag` takes an array as written. The code paths are tested with fakes only.
* Other CDNs: `Cache-Tag` is what Cloudflare and Fastly read; their purge calls are a `purge` function the app writes (three lines).

## Not in this decision

Caching API answers, per-user caching, and a purge that waits until the CDN has dropped the page.
