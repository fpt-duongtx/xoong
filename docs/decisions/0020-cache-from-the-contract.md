# ADR-0020: Caching rendered pages, with invalidation derived from the OpenAPI document

Status: Accepted, implemented in 0.0.66 (memory store, tags from reads, invalidation on proxied mutations, stale-while-revalidate, `/_xoong/revalidate`). Differences: the store port is `get`, `set`, `delete(key)`, `entries()` (an invalidated entry is kept, marked stale, so it can be served while it renders again); not done: `revalidate: { stream }` and `dist/_xoong/tags.json`. 0.0.67: `sMaxAge`, cache tags and a purge hook for CDNs, [ADR-0033](0033-cdn-cache-headers-and-purge.md). Builds on [ADR-0019](0019-request-time-rendering.md) (request-time rendering) and [ADR-0003](0003-openapi-driven-data.md).

## Context

A rendered page is expensive compared with a static file: a worker, a DOM, one or more API calls. Next.js answers this with incremental static
regeneration and `revalidateTag`: pages are cached, and the developer tags each fetch and calls `revalidateTag('products')` after every write that
should change them. The hard part is the tagging, and it is done by hand in every project.

xoong already knows what Next.js asks the developer to write. The client cache invalidates by the REST path structure of the document
(`@xoong/data/invalidate`: a mutation on `/users/42/disable` invalidates the cached `GET /users` and `GET /users/42`, keeps `/users/43`), plus the
explicit `invalidate` overrides (mutation operationId → operationIds) for what the paths do not say. The same rule can drive a server cache.

## Decision

**`@xoong/server` caches rendered pages by URL, tags each entry with the concrete API paths its views read, and drops the entries that a mutation
invalidates, with the same rule and the same overrides as the client cache. HTTP does the rest.**

1. **Policy per page, in HTTP terms.** `render.pages` entries take `cache: { maxAge, staleWhileRevalidate }` (seconds). The response carries
   `Cache-Control: public, max-age=…, stale-while-revalidate=…` and an `ETag` of the HTML, and a conditional request answers 304. A page that forwards
   credentials (ADR-0019) is `private` and never stored in the shared cache, whatever its policy says, and the docs say why.
2. **Tags come from the views.** While rendering, the renderer records the concrete path of every query a view made, with its operationId
   (`GET /products` as `listProducts`, `GET /products/7` as `getProduct`). Those are the entry's tags. Nobody writes a tag.
3. **Invalidation comes from the mutations.** The proxy of `@xoong/server` sees every mutation the browser sends to the API. After a 2xx answer it
   drops the entries with a tag that `pathsOverlap` the mutation's path, and those whose operationId the configured `invalidate` overrides name, imported
   from `@xoong/data/invalidate` so the browser and the server cannot disagree: `PATCH /products/7` drops the pages that read `/products/7` and
   `/products`. Mutations that do not pass through the proxy (another service, a job) call `POST /_xoong/revalidate` with tags or an
   operation id and its params, authorised by a secret from the config; the backend's live stream events (`patch`, `upsert`, `delete`) can be
   subscribed to instead, with `revalidate: { stream: '/events' }`.
4. **Stale while revalidate.** A dropped entry is not deleted at once: the next request gets the old page and starts one new render in the background
   (one per URL at a time). A first request with nothing cached waits for the render as in ADR-0019.
5. **The store is a port.** `get`, `set`, `delete(tags)`. In memory by default (an LRU with a size limit); a project with several server processes
   passes its own (Redis, a KV store). The same shape as the backend's store port (ADR-0017).
6. **Prerendered pages too.** `xoong build` writes `dist/_xoong/tags.json` (URL → tags) for pages it prerendered, so a server in front of a static
   build can re-render only the prerendered pages a mutation touched.

## Why this way

* **The contract already has the information.** Deriving tags from operations is the same move as deriving the client, the cache and the forms:
  nothing hand-written that the document can say.
* **HTTP first.** `Cache-Control`, `ETag` and `stale-while-revalidate` are understood by browsers and every CDN, so a project can put a CDN in front
  and the server cache becomes the second layer. No xoong-only caching vocabulary.
* **Private stays private.** The most common caching bug in server-rendered apps is a personalised page in a shared cache. Here it cannot happen by
  configuration, only by passing `forward: []`.

## Consequences

+ Pages that change only when data changes are served from the cache and refresh within one request after the write, with no tags in the app.
+ The same rule drives the browser cache, the server cache and the build's tags file, so they agree.
- Invalidation is only as precise as the path rule. A mutation whose path does not overlap what it changes (a `POST /actions/run` that changes
  products) needs an `invalidate` override, the same one the client cache needs.
- A CDN in front does not see the server's tag drops. The docs show `stale-while-revalidate` short enough for that case, and the purge hook for CDNs
  that have an API is a later step.

## Not in this decision

Caching API responses on the server (the backend's job), per-user caching, partial page caching, and a CDN-specific purge integration.
