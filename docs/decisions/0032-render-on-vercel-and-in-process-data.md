# ADR-0032: Request-time rendering on Vercel Functions, with the app's own data in-process

Status: Accepted, implemented in 0.0.67 (`dataApi`, `createRenderer({ api })`, `redirects`, `vercelSSR`). Extends [ADR-0019](0019-request-time-rendering.md) and [ADR-0029](0029-deploy-adapters.md); checked against [ADR-0005](0005-optional-server.md).

## Context

A public, content site (thousands of pages of one template, such as `/ngay/:date`) should not prebuild every page. ADR-0019 already renders a page per request in isolated
worker threads, and ADR-0029's Vercel adapter answers only the proxy routes ("no request-time rendering"). Two things were missing for a site whose data is a JSON bundle
(later a database) read by the app itself:

* the page's API calls could only go over HTTP to `baseUrl`, so the app would have to run a second server just to answer its own renderer;
* the Vercel adapter had no way to render, redirect or answer 404 for an unknown parameter.

## Decision

1. **The data provider is an `api`, a `(Request) => Response` that stands in for the backend.** `createRenderer({ api })` answers each API call of a page by calling it
   on the main thread; the worker's `fetch` is a message bridge (functions cannot be passed to a worker). The page keeps reading OpenAPI operations
   exactly as in the browser ([ADR-0003](0003-openapi-driven-data.md)); only the transport differs. `dataApi({ '/days/:date': async ({ params }) => record | null })` builds
   one: a value is JSON, `null` is 404, a `Response` is used as it is, a thrown error is a 500 whose message is not sent.
   *This is not a backend inside xoong* (ADR-0005, "no API routes, no business logic"): xoong supplies the bridge and a path matcher, the app supplies every
   line that reads data, and the same contract can be served over HTTP by the real backend, which is what `baseUrl` still does.
2. **The status comes from the data.** A record that does not exist makes the primary view answer 404, so the page answers 404 (ADR-0019). There is no second
   validation hook.
3. **`createHandler({ redirects })`**: a list of `{ from: '/old/:id', to: '/new/:id', status }` or a function `(url, request) => path | { location, status } | null`. The default
   status is 301; the query string is kept; a location that is not a path or an http(s) URL is ignored.
4. **`vercelSSR(options)` in `@xoong/server/vercel`** returns `{ fetch(request) }`, the Web-standard handler of a Vercel Node function: the build's files (`includeFiles`),
   the pages to render, `api` or `baseUrl`, `redirects`, the build's CSP and cache rules. Everything it needs is imported on the first request. A rendered page keeps the
   `Cache-Control` it chose; `deployHandler` no longer overwrites it.

## Consequences

+ A data-driven site runs on one Vercel function with its data in memory, no second server, and the browser still renders from the same template.
+ The in-process answer and the HTTP answer cannot drift: both are the same operations of the contract.
- Each worker is one DOM in the function's memory; `vercelSSR` defaults to one worker. The function's cold start includes loading happy-dom.
- Data read by `api` is read in the main thread of the function: a slow provider delays every render. Keep it a lookup, not a computation.
- Unverified without an account: the rewrite in `vercel.json` must give the function the visitor's original path ([deploying.md](../deploying.md)).

## Not in this decision

Cache headers, tags and purge for a CDN (ADR-0033), sitemaps and robots (ADR-0034), head data (`<link rel=canonical>`, JSON-LD), the in-page URL pattern (ADR-0035).
