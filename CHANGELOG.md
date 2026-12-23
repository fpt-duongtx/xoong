# Changelog

All notable changes are listed here. The project follows semantic versioning; it stays `0.x` until at least three real
projects run xoong in production. The `@xoong/*` packages are published to npm under the tag `next`; the repository is public and each version is also a GitHub prerelease.

## 0.0.68 (live reload ignores a file store, view-transition aborts stay quiet, touched on removal)

breaking: none.

- Fixed (cli): `xoong dev` no longer reloads the page when a `.tmp` file is written, and `"reload": { "ignore": ["data/**"] }` in `xoong.config.json` keeps a JSON file store the backend writes from counting as a source change. `openapi.json` and other source files still reload.
- Fixed (ui): a newer route change that skips a running view transition no longer surfaces `AbortError` as a page error (Chromium, Firefox and WebKit).
- Fixed (core, forms): when the focused node inside a control or a named field is removed, the control is marked touched on WebKit and Firefox as it already was on Chromium.

## 0.0.67 (rendering on request on Vercel Functions, deploy adapters, observe, table export)

breaking: none. Everything below is an addition or a fix; no option, attribute or export was removed or changed in meaning. Two behaviours differ from 0.0.66 and are listed where they happen (the `Cache-Control` of a rendered page behind `deployHandler`, `/_xoong/revalidate` with `all`).

- Added (ssr, server, docs): **request-time rendering with the app's own data, on Vercel Functions** ([ADR-0032](docs/decisions/0032-render-on-vercel-and-in-process-data.md), example [examples/vercel-days](examples/vercel-days)).
  `createRenderer({ api })` answers the page's API calls from a `(Request) => Response` in the server process (the worker's `fetch` is a message bridge); `dataApi({ '/days/:date': async ({ params }) => record | null })` builds one (`null` is 404, a thrown error a 500 without its message). `createHandler({ redirects })` (a list or a function; 301 by default, the query is kept), and a `proxy` target may be a function. `vercelSSR(options)` in `@xoong/server/vercel` returns `{ fetch(request) }` for a Vercel Node function: pages rendered on request, 200, 404 and 301, the build's files, the CSP and cache rules of `deployHandler`. Isolation is `createRenderer` (one DOM per worker thread, nothing on the server's `globalThis`): a test sends 50 renders at once with different data and cookies and checks that no page holds another's data. `renderPage` stays for build scripts and says so.
  breaking: none. `deployHandler` no longer overwrites a `Cache-Control` that a rendered HTML page chose (before, every HTML answer became `no-cache`); static HTML files are `no-cache` as before.
- Added (ssr, cli, mcp, docs): **head data from a view**. `xo-from` now works on `<link rel="canonical" href>` and `<script type="application/ld+json">` as well as `<title>` and `<meta>`: each `{value}` in JSON-LD is written as a JSON string (quotes, `<`, `>`, `&` escaped; a block that does not parse is left out; no change to a CSP, the block does not run), `og:url`, `og:image` and the canonical become absolute with the request's origin, a canonical, `og:*` or robots that cannot be filled is left out (a `<title>` and `description` keep their old behaviour), and a page that answers an error status gets `<meta name="robots" content="noindex,follow">` unless it or its data sets one. `xoong check` knows `xo-from` and `xo-primary` (before, both were reported as unknown attributes) and reports XO265 for a view id that does not exist.
  breaking: none (the status still comes from the primary view's 404 or 401; no `xo-status` was added).
- Added (server, docs): **cache for a CDN** ([ADR-0033](docs/decisions/0033-cdn-cache-headers-and-purge.md)). `cache: { sMaxAge, store: false, tags }`, `Cache-Tag` and `Vercel-Cache-Tag` from the API paths a page read (and `route:<pattern>`), a 404 shared for 60 seconds at most, `render.purge({ tags, all })` after a write and after `/_xoong/revalidate`, and `vercelPurge()` (`@vercel/functions`, not a dependency). A public page now also carries the tag headers.
  breaking: none. `/_xoong/revalidate` with `{ "all": true }` marks stored pages without tags stale too (it skipped them before).
- Added (server, docs): **`sitemap.xml` and `robots.txt`** ([ADR-0034](docs/decisions/0034-sitemap-and-robots.md)): `buildSitemaps`, `robotsTxt`, `createHandler({ sitemap, robots })` (an index and `sitemap-N.xml` past 50,000 URLs; a `{ count, page }` source reads one page per request), and `writeSitemaps(dir, options)` in `@xoong/server/node` for a build.
  breaking: none.
- Added (data, ssr, server, cli, mcp, docs): **`<meta name="xo-pattern" content="/ngay/:date">`** ([ADR-0035](docs/decisions/0035-page-url-pattern.md)): a page names its own URL, and `p-date=":date"` works on it without a router in `xoong check` (XO263 no longer fires; XO264 for a bad value, a second one, or a page with an `<xo-router>`), in the renderer, in the browser (`@xoong/data`, +0.12 KB gzip, budget 22.2) and in `pages: [{ file }]`.
  breaking: none.

Also in 0.0.67, from the entries that were unreleased:

- Added (server, cli, docs): **deploy adapters** ([ADR-0029](docs/decisions/0029-deploy-adapters.md), guide [docs/deploying.md](docs/deploying.md)). `@xoong/server` gets the subpaths `/cloudflare` (`cloudflareWorker`, files from the `ASSETS` binding), `/bun` (`bunFiles`, `bunServe`), `/deno` (`denoFiles`, `denoServe`) and `/vercel` (`vercelFunction`, proxy routes only), and `deployHandler` (`createHandler` plus the build's CSP, `no-cache` for pages and `sw.js`, immutable caching for hashed file names). `xoong build --target static|node|bun|deno|cloudflare|vercel` writes the entry file and the host's configuration (`_headers` and `_redirects` inside `dist/`; `server.mjs`, `server.ts`, `worker.js` with `wrangler.toml`, `api/xoong.js` with `vercel.json` next to it) from the `deploy` object of `xoong.config.json` (`target`, `proxy`, `headers`, `render`, `allowedHosts`, `name`). The build refuses a `localhost` proxy target and `render` on a host that cannot run it. Tested with fakes of each host's API; the Bun and Deno tests also run the real binary when it is installed and are reported as skipped when it is not.
  breaking: none (without `--target` and without a `deploy` object `xoong build` writes what it wrote before).
- `@xoong/ui`: `<xo-table export="people.csv">` adds an Export button (ADR-0031): the ticked rows, or every page of the list with the current filters and sort
  (`export.pageSize` hint, default 200; `export-limit`, default 10000, with a message when the file is cut), the visible columns with their labels and
  raw values, as RFC 4180 CSV with a byte order mark and a formula-injection prefix. Progress and cancel on the button. The code loads on the first click.
  A hinted server export (`"export": { "listUsers": "exportUsers" }`, answering `text/csv`) is used instead. `@xoong/data`: `client.download()` and `client.api`.
  `@xoong/cli`: the `export` hint, `csv: true` on operations that answer `text/csv`, `xoong check` XO256 and XO257 (explained in the MCP server).
  breaking: none (new attributes, hint and codes; a `text/csv` GET no longer gets XO120).
- `@xoong/data`: after a `DELETE` of a record (`DELETE /users/{id}`), the queries of that record and of the paths under it are marked stale and no longer
  refetched at once. A detail screen whose Delete button goes on to the list (`xo-then`) no longer shows the server's 404 for a moment first.
  breaking: none (a view that shows the deleted record later still asks again and shows the error).
- `@xoong/observe` (new package, ADR-0030): `observe({ endpoint, release, sample, user })` measures LCP, INP, CLS, FCP and TTFB, catches window errors and
  `xo-error`s (the operation id and the template path, never ids, bodies, headers or query strings), and sends them in batches to one endpoint of the
  app's own origin. Under 2.5 kB gzip, no dependency. The batch JSON Schema is `@xoong/observe/schema`; `docs/observe.md` has the OpenAPI operation and recipes.
  `xoong dev` accepts the batches at `/api/observe` (config key `observe`) when the backend does not, and prints a line per event.
  `@xoong/data`: the `XoongError` that `xo-error` reports now has `method`, `path` (the template) and `ms`.
  breaking: none (a new opt-in package; the new fields are additions). The package name is new on npm: publish it by hand once before the workflow can (docs/publishing.md).

## 0.0.66 (sign-in, offline, a mock backend, upgrades, and every screen of a CRUD app from the API document)

breaking: none.

* Added (cli, mcp, docs): **`xoong generate`** ([ADR-0028](docs/decisions/0028-generate-screens.md), guide [docs/generate.md](docs/generate.md)): list, detail, new and edit screens for each resource of the API document (a collection with a list operation, its item operations, item actions and collections under an item), as route files in `screens/<resource>/`, and the `<xo-router>` page that joins them. Only existing syntax is written (`<xo-table>`, `<xo-form>`, `xo-click` with `xo-confirm`/`xo-then`/`xo-notice`, `auth="required"` and `xo-can` where the document asks for a credential, a sign-in route from the `auth.login` hint). An existing file is never changed without `--force`; an existing page gets only the missing routes and nav links; `--only users`, `--dry`. Every file written passes `xoong check`. MCP tool `generate_screens` returns the plan without writing.
* Changed (cli): **`xoong new`** writes every screen through `xoong generate` instead of one table, sets `"spa": true` (route addresses answer with `index.html`), imports `@xoong/ui`, and uses `configureAuth` when the document has security schemes. A document without a resource still gets the single list screen. breaking: none
* Added (cli): **`xoong check` reads route files in their route.** A file that a checked page loads with `<template xo-route src>` is checked as the content of that route (its `:params`, its `auth`), so `p-id=":id"` in it is no longer reported as XO263. The `index.html` of the current folder counts as a checked page.
* Fixed (auth): `returnTo` with a tab, a newline or a backslash is refused (the URL parser drops tabs and newlines, so `/\t/evil.example` was `//evil.example`); the retry after a refresh no longer sends an `x-xoong-retried` header (it forced a CORS preflight; the retry bypasses the wrapper, so it runs once anyway).
* Added (auth, offline): **a sign-out clears what offline kept.** `@xoong/auth` dispatches `xo-signed-out` on `window` (`detail.reason`: `sign-out` or `expired`); `@xoong/offline` deletes its saved answers on both, and its queued writes on a sign-out (an expired session keeps them, to be sent after the next sign-in). Neither package depends on the other.
* Fixed (offline): the read timeout stops when the network answers, so a large answer is not cut off while it is read and saved.
* Added (auth, cli, ui, docs): **sign-in from the security schemes** ([ADR-0023](docs/decisions/0023-auth-from-security-schemes.md), guide [docs/auth.md](docs/auth.md)). New package `@xoong/auth`: `configureAuth({ api, clientId })` for a cookie session, a bearer token from the app's own login (hints `auth: { login, refresh, logout, me, permissions }`) or OAuth 2 with PKCE only; one shared refresh for all the requests that answer 401; `auth.status`, `auth.user`, `auth.scopes` signals, `auth.signIn(returnTo)`, `auth.signOut()`. `xoong sync` writes `securitySchemes`, `auth` and the `security` of each operation into `operations.json`, and `SecuritySchemeName` and `Scope` into `api.d.ts`.
* Added (ui): **`auth="required"`** on a route or on `<xo-router>` (`auth="none"` opts out): a signed-out person goes to the sign-in route with `returnTo`. `@xoong/ui` now depends on `@xoong/auth`.
* Added (auth, cli, mcp, docs): **`xo-can` and `xo-can-else="disable"`** ([ADR-0024](docs/decisions/0024-xo-can.md)): an element is shown only when the person may call an operation (by the scopes of its `security`, or by the operation the hints name `auth.permissions`). Presentation only.
* Added (cli, mcp): the findings XO190 to XO193 (`doctor`: undefined scheme, no way to get a credential, an OAuth flow the client refuses, an `auth` hint that names nothing) and XO194 to XO196 (`check`: a secured operation on a route without `auth`, `xo-can` on an operation with no `security`, `xo-can` without an operation).
* Not done yet: per-record `x-xoong-can` read from the enclosing view, `<xo-table>` columns left out by `xo-can`, `xoong check-backend` for the permissions operation.
* Added (offline, cli, data, docs): **working offline** ([ADR-0025](docs/decisions/0025-offline.md), guide [docs/offline.md](docs/offline.md)). New package `@xoong/offline` (depends only on `@xoong/core`): `xoong build --offline` writes `sw.js` (the shell of the build, cached by content hash, and network-first reads that fall back to the last answer of every GET); `createClient({ offline })` keeps a mutation that gets no answer in IndexedDB when its operation has an idempotency key, applies it optimistically and sends the queue in order when the network is back, through `client.mutate` (so entities are stored and queries invalidated by `pathsOverlap`). A 4xx drops the item, takes its change back and raises `xo-error`; a mutation without a key fails at once, naming the hint. `offline.status`, `offline.pending`, `offline.flush()`, `offline.update()`, `offline.clear()`; `<xo-offline-status>`; `$stale` in a view; hint `offline.exclude` (XO172 for an unknown operation).
* Not done (offline): `xoong check` has no finding for offline.
* Added (cli, mcp, docs): **other API descriptions become OpenAPI before sync** ([ADR-0018](docs/decisions/0018-other-api-descriptions.md), guide [docs/converting.md](docs/converting.md)). `xoong sync` and `xoong doctor` take a Postman collection (v2.0, v2.1), a HAR file, a `.proto` file with `google.api.http` annotations or a Swagger 2 document where they took OpenAPI, convert it, and write the result to `.xoong/openapi.json` with `x-xoong-converted-from` (a generated file, like `api.d.ts`). The converters are in `packages/cli/src/convert/`, one module per format with `{ name, detect, convert }` and one shared schema-from-examples merge; the protobuf parser is written for the part of the language needed, with no new dependency. `--format`, `--origin` (HAR) and `--proto-path` (proto) on `sync`, `doctor` and the new `xoong convert <in> [--out openapi.json]`, which writes an ordinary OpenAPI 3.1 file to keep.
* Added (cli, mcp): the findings XO180 (format not recognised), XO181 (a shape inferred from examples, or none), XO182 (`/users/me` next to `/users/{id}`), XO183 (an `operationId` that was made up) and XO184 (something of the source was left out), printed by `doctor` and explained by `explain_error`; the hints `paths` and `operationIds`; and the MCP tool `convert_api` (a preview of the operations and findings; `apply: true` runs the sync). `@xoong/cli` also exports `./convert` and `./commands`.
* Added (cli, docs): **`xoong dev` re-syncs a converted source** (ADR-0018, point 7): `"spec"` (and `"hints"`) in `xoong.config.json` name the API document; it is synced when `dev` starts and again, with a page reload, when it or a file it is made of changes. A document that does not apply is shown as an overlay and the last good sync stays.
* Added (ssr, cli, docs): **path parameters from the URL**: `renderPage(html, { url, pattern: '/products/:id' })` gives `p-id=":id"` its value without a router. `xoong render page.html --pattern '/products/:id' --routes routes.json --out dist` prerenders many URLs, and `--from-operation listProducts --param id` asks the API for them (pages of `limit` and `offset` are followed). New exports: `matchPath`, `routesFromOperation`, `routeUrl`.
* Added (ssr, docs): **`createRenderer({ operations, baseUrl, workers, timeoutMs })`** ([ADR-0019](docs/decisions/0019-request-time-rendering.md)): a pool of `worker_threads`, each with its own happy-dom window, one render at a time, so DOM globals stay out of the server's process and visitors never share a DOM or credentials. A render that is too slow rejects with `code: 'XO_RENDER_TIMEOUT'` and its worker is replaced. `renderDocument` returns `{ html, status, tags, tail }` besides the HTML. Importing `@xoong/ssr` no longer loads happy-dom until the first render.
* Added (ssr): **`<title xo-from="viewId">` and `<meta xo-from="viewId" content="...">`** use the data of a top-level view (`{name} · Shop`); the source is kept in `data-xo-source`. The page status is the primary view's 404 or 401 (`xo-primary`, or the only view).
* Added (server, docs): **`createHandler({ render })`** serves matching pages (`pages`: patterns, `{ path, file, cache, stream }`, or a function) rendered with the visitor's data. `forward` lists the only request headers the API sees. A slow or failed render falls back to the client-rendered page with `Server-Timing`. `stream: true` sends `<head>` first. `nodeRender()` in `@xoong/server/node` builds the worker pool.
* Added (server, data, docs): **the page cache** ([ADR-0020](docs/decisions/0020-cache-from-the-contract.md)): pages are stored by URL and tagged with the API paths their views read; a 2xx write through the proxy makes the entries stale with the client cache's rule (`@xoong/data/invalidate`, now exported) and its `invalidate` overrides; stale-while-revalidate with one background render per URL; `Cache-Control`, `ETag` and 304; `POST /_xoong/revalidate` with a secret; `memoryStore()` as the store port. A page that forwards credentials is `private` and never stored. `@xoong/server` now depends on `@xoong/data`.
* Not done: `xoong check` for `xo-from`, the router updating `xo-from` metadata on navigation, `revalidate: { stream }`, and `dist/_xoong/tags.json`.
* Added (core): **`this.signal`** on `XoElement`: an `AbortSignal` that aborts when the element disconnects, with a new one on the next connect. Use it for `addEventListener(..., { signal })`, `fetch` and a library's `destroy()`. `<xo-command>`, `<xo-consent>`, `<xo-theme-toggle>` and `<xo-carousel>` use it instead of their own cleanup.
* Added (core): **`xo-inview`** on any element sets `data-inview` when it enters the viewport (`xo-inview="toggle"` removes it again on leave; a value with a length is the root margin), so CSS can animate it. One shared IntersectionObserver per root margin.
* Added (core, internal): `@xoong/core/internals` (`intersect`, `resized`, `frame`, `cssNumber`): one IntersectionObserver per margin, one ResizeObserver, one `requestAnimationFrame` loop that stops while the document is hidden. Not public API.
* Changed (controls): the carousel reads `--xo-carousel-items`, `--xo-carousel-gap` and the new `--xo-carousel-autoplay` from CSS on connect and resize; the attribute is the default and CSS wins (before, the `items` attribute set an inline style that beat a media query).
* Added (ui): `--xo-scrollbar-width` on `:root` (the width of the classic scrollbar, `0px` with overlay scrollbars), used by the scroll lock under `<xo-dialog>` and `<xo-drawer>` so the page does not shift.
* Added (cli, docs): **`xoong add widget <name>`** writes a custom element around a vanilla library (`marquee`, `split-text`, `chart`, `map`, or any name), and `docs/widgets.md` has the pattern with Vevet Marquee and SplitText, Chart.js and MapLibre examples. No package depends on those libraries.
* Added (cli, docs): **speculation rules in built pages**: `xoong build` writes one `<script type="speculationrules">` per page (prefetch on hover or press, `eagerness: "moderate"`, not for `rel="nofollow"`, `download`, `target` or `build.noPrefetch`, default `["/logout", "/api/*"]`). `build.speculation`: `true` (default), `false`, `"prerender"`. Chromium and WebKit check an inline block against `script-src`, so the policy `xoong build` reports (`csp` of the result and of `build-report.json`) carries the block's `'sha256-…'` hash, the same on every page; Firefox ignores the block. ([ADR-0021](docs/decisions/0021-navigation-from-the-platform.md))
* Added (ui): **view transitions in `<xo-router>`**: a route change runs inside `document.startViewTransition` (not for the first render, Back/Forward, `transition="none"` or reduced motion); `xoong.css` has `@view-transition { navigation: auto }` (off for reduced motion) for multi-page sites.
* Added (cli, server, docs): **live reload in `xoong dev`**: an injected module follows `/_xoong/reload` (server-sent events); a changed `.css` file is swapped in place, anything else reloads, a model that does not apply is an overlay. `--no-reload` or `"reload": false` turns it off; `xoong build` never writes it. `createDevHandler` takes `reload` (a `createReloadHub()`).
* Changed (cli): the `csp` that `build()` returns is the base policy plus the speculation hash, not the exported `CSP` constant; serve built output with the returned one.
* Added (cli, mcp, docs): **`xoong upgrade [--from] [--to] [--write] [--force]`** and the codemods ([ADR-0027](docs/decisions/0027-codemods.md), guide [docs/upgrading.md](docs/upgrading.md)). Each breaking change is a module in `packages/cli/src/codemods/` (a pure text transform with before/after fixtures); the command runs those between your version and this one, prints the diff and the notes for what is left by hand, and writes only with `--write` (refused on a dirty git tree without `--force`). Codemods: `0.0.53-inline-scripts`, `0.0.65-backend-handler-store`, `0.0.65-problem-details`. The MCP tool `upgrade_preview` returns the same for given files.
* Added (repo): **the changelog rule**: a `breaking:` line says `none`, names a codemod (`codemod: 0.0.66-slug`) or says `codemod: none (the reason)`; a test fails otherwise, and for a codemod no line names. The eight existing breaking lines have their marker.

* Added (cli, mcp, docs): **`xoong mock <document>`** ([ADR-0026](docs/decisions/0026-mock-backend-from-any-document.md), guide [docs/mock.md](docs/mock.md)): a development backend with a real SQLite database (`.xoong/mock.db`) from any API document: OpenAPI, a folder of files, Postman, HAR, proto or a JSON Schema. `modelFromOpenApi` (in `@xoong/cli/model`) infers the tables (a schema with an id behind `/things` and `/things/{id}`); tables are filled from the document's examples, then the recorded responses of a HAR or Postman source, then generated rows (`--rows`, `--seed`, the same seed gives the same rows); what is not a table is answered from the document's examples. `--export-model` keeps the model as your own, `xoong dev --mock` runs it behind `/api` and restarts it when the document changes, the hint `mock` turns a `POST /things/{id}/word` into a named write, and the MCP tool `mock_status` lists the tables and findings. Findings XO293 to XO296. `startBackend` gained `handler` and `beforeListen`.
* Added (cli): **a document of several files**: `xoong sync`, `doctor` and `mock` read a folder (its `openapi.yaml`, `openapi.json`, `swagger.*` or `api.*`) and follow relative `$ref`s to files below it, so XO151 goes away for local files (XO290 says what could not be followed, XO292 a folder with no single entry file); YAML merge keys are expanded within a limit of 250000 values and a document past it is refused (XO291). The approach of the loader and of the sample generator comes from schema-tool; the code is a rewrite and takes no dependency on it.

## 0.0.65 (the rules of the model as a library: one model.json for the document and the backend)

breaking: `createBackendHandler` takes a store and returns a Web handler: `createBackendHandler(model, store, { context, hooks, onEvent, basePath })` is `(request) => Promise<Response | null>`, `null` for a path the model does not have. The 0.0.64 form `createBackendHandler(model, db)` with a `node:sqlite` database still returns `{ handler, close }` and prints a deprecation warning once; it goes away in 0.1. Migrating: `createBackendHandler(model, createSqliteStore(model, db))`, and mount it in your server (`(await handle(request)) ?? next()`); CORS and `/_events` stay in `xoong backend`. codemod: 0.0.65-backend-handler-store

breaking: the errors of `xoong backend` are RFC 9457 `application/problem+json` with `errors: [{ "pointer": "#/email", "detail": "is already used" }]`, not `{ "error": { "code", "message", "fields" } }`, and the document's error schema is `ProblemDetails` (was `ErrorResponse`). Migrating: `@xoong/data` reads both, so screens need nothing; code that read `error.fields` from the body reads `errors`. Run `xoong sync` again for the new type name. codemod: 0.0.65-problem-details (renames the `ErrorResponse` type and reports `error.fields`).

breaking: the backend owns `id`, `createdAt` and `updatedAt`: they are left out of the `New*` and `Update*` schemas of the document, a value sent for them is ignored, `updatedAt` is written on every change, and an integer id is given by the store (the next one, never reused). Migrating: stop sending them; a form made from the schema already does not. codemod: none (a behaviour of the backend: nothing in your files to rewrite).

* Added (cli, docs): **`@xoong/cli/backend`**: `createBackendHandler`, `createMemoryStore(model)`, `createSqliteStore(model, db)` and `BackendError` ([ADR-0017](docs/decisions/0017-backend-rules-library.md)). Everything that follows from the model and the backend contract, over any store with `list`, `get`, `insert`, `update`, `remove` (and `transaction` when the database has one; otherwise a failed write is undone): validation with a pointer per field (nested: `#/title/en`), `unique` and unique lists (also across a bulk batch), references to live records, `onDelete` on soft and hard deletes, lists with `limit`, `offset`, `sort` (a `400` on an unknown field), filters, `q` and `counts`, and the live events after each commit. It loads none of the command line's dependencies and needs no driver.
* Added (cli, docs): hooks for the app's own rules: `beforeWrite` before every write (create, update, delete, a named write, each record of a bulk), `afterWrite` after it in the same transaction with a `db` that writes other records through the same rules, `upload` for an entity with `"upload": true`, and `context(request)` for the user and the session. Authentication, CSRF, permissions and audit stay in the app.
* Added (cli, docs): the model learns `"singleton": true` (one record, `GET` and `PUT` with no id; a required field needs a default), `"softDelete": true` (`deletedAt`, hidden from lists, restored by a named write), `object` fields with `fields` and `list` fields with `items`, `"search"` for `q`, `"counts"` on an enum field, `"upload": true`, and **named writes of one record**: `"actions": { "publish": { "set": { "status": "published", "publishedAt": "now" } } }`, `copy` (`{slug}-copy`) and `delete` (a purge), with values from the record (`{slug}`) or the body (`{body.comment}`). `"bulk"` is `set` or `delete` on every record of `ids` (`POST /articles/bulk/status`), which `xo-selected="ids"` sends; all records change or none. Each is an operation in the document. A write to another record or one that depends on who asks is refused by `validateModel`, with `afterWrite` as the fix.
* Changed (cli): `validateModel` checks a default like a value (`maxLength`, nested fields), and a date like `2026-02-31` is refused. Object schemas with `fields` have `additionalProperties: false`.
* Fixed (cli): a bulk write that swaps two values of a unique field is refused in both stores; a body over 1 MB gets a `413` with its own title and the connection closed; a composite key keeps a `/` inside one part (each part is encoded); an empty key part is a `422`; an integer natural key must be above 0; a field of an object takes its default; a cascade or set-null works on the current row, not a snapshot; a SQLite transaction that fails to begin does not leave the handler in a transaction; an `onEvent` listener that throws after the commit no longer turns the write into a 500 (and, on a store without `transaction`, no longer undoes it); a hook error with a status of 500 or more no longer sends its message to the client (it goes to the console).
* Changed (docs): the backend contract lists `q`, `counts`, soft delete, singletons and bulk endpoints, and says a pointer is `#/field` or `/field`. ADR-0015 and the non-goal "xoong never contains business logic" say where the line is (ADR-0017).

## 0.0.64 (a data model, a development backend, and Drizzle: the start of a backend for xoong)

* Added (cli, docs): **`xoong check-backend <url>`** asks a running backend whether it follows the new **backend contract** (`docs/backend-contract.md`): the list shape (`items`, `total`), the id of every row, `limit` and `sort`, a JSON `404`, and with `--stream` the content type and first event of the live endpoint. It sends only GET requests and never writes. Codes `XB01`-`XB34`.

* Added (cli, docs): **`xoong model <model.json>`** makes the OpenAPI document and the SQL (`--dialect sqlite|postgres|mysql`) from a small data model: the first slice of [ADR-0015](docs/decisions/0015-model-and-dev-backend.md). The document follows the backend contract and is the same for every database. The model and the operations that change it (`addEntity`, `renameEntity`, `removeEntity`, `addField`, `changeField`, `renameField`, `removeField`, `validateModel`, `formatModel`) are exported from `@xoong/cli` as pure functions for the command line, the MCP server and libraries built on xoong; they return the new model and what the change touches. The SQL of SQLite is run by the tests; PostgreSQL and MySQL are compared with stored files and have not been run on a real server. Draft: the model format may change in any 0.0.x release.

* Added (cli, docs): **`xoong backend <model.json>`** runs a development backend from the model (the second slice of [ADR-0015](docs/decisions/0015-model-and-dev-backend.md)): list (`limit`, `offset`, `sort`, a filter for every enum and boolean field), create, read, update and delete for every entity over SQLite, a `422` with a message per field, and the live endpoint `/_events` (`patch` for a changed field, `resync` for a create or delete). It follows the backend contract and passes `xoong check-backend`. Development only: `127.0.0.1`, any origin, no authentication, no migrations (`--reset` makes the database again). It uses `node:sqlite`, so it adds no dependency and needs Node 22.13 or later. Exported from `@xoong/cli`: `startBackend`, `createBackendHandler`.

* Added (cli, docs): **`xoong dev --model model.json`** (or `"model"` in `xoong.config.json`) is the one terminal for a project that starts from a data model: it writes `generated/openapi.json` and runs `sync`, runs the development backend and proxies `/api` to it, and watches the model file. After a valid change it writes everything again and restarts the backend; a change that is not valid is printed and the last good model keeps running. `--backend-port`, `--db` and `--reset` go with it. `xoong backend` now adds a new simple column to an existing table by itself (not a unique one, nor a required one with no default), so a new field does not need `--reset`.

* Added (cli, mcp, docs): the data model gets what real schemas need: **`"id": "uuid"`** on an entity (`xoong model add-entity --id uuid`), a **`json`** field type, and **`ref`** fields (`--type ref --to User --on-delete cascade`, or `--field authorId:ref:User`): the id of a record of another entity, written as a foreign key in SQL (tables are created parents first), a filter on the list, a field message when the record does not exist, and a `409` when a record that is still used is deleted. A reference follows `renameEntity`; an entity that is pointed at cannot be removed; a cycle between entities is refused. The SQL runs on real PostgreSQL 17 and MySQL 8.4 in a test that uses docker containers named `xoong-pg` and `xoong-mysql` when they are up (it is skipped otherwise; CI does not start them yet). Draft, like the rest of the model.

* Added (cli, docs): **`xoong model import <schema.sql>`** reads the data model of a database that already exists from its SQL (`pg_dump --schema-only`, drizzle-kit, MySQL and SQLite dumps) and writes `model.json`; it never connects to a database. Tables with a single `id` key, the column types of the model, NOT NULL, UNIQUE, plain defaults, enum checks and foreign keys (with ON DELETE) are read; everything else (indexes, join tables, arrays, expression defaults, other checks, names the model refuses) is left out and **listed with the reason**. Tested on the SQL `xoong model` writes for the three databases and on a real PostgreSQL 17 `pg_dump` when the `xoong-pg` container is up. Exported: `importSql`, `formatImport`.

* Added (cli, docs): **`xoong add drizzle`** connects the model to Drizzle, the way `sv add drizzle` does for Svelte ([ADR-0016](docs/decisions/0016-database-add-ons.md)): `--database postgres|mysql|sqlite`, `--client neon|postgres-js|pg|mysql2|better-sqlite3|libsql`, `--docker`, `--language`, `--dry-run`, `--force`. It writes the Drizzle schema made from the model, `drizzle.config`, `src/db/index`, `.env.example`, the `db:*` scripts and a `docker-compose.yml`, and installs nothing; drizzle-kit owns the migrations, so a database with data keeps its rows. `xoong model --drizzle` writes the schema again after a change. The schema was run with drizzle-kit on real PostgreSQL 17 (generate, migrate, and a later field on a table with rows), MySQL 8.4 and SQLite; the Neon, postgres.js, mysql2, better-sqlite3 and libSQL client files were not run. New page `docs/database.md`: a new project, an existing database (Neon and others), the clients, the way out. Exported: `planDrizzle`, `writePlan`, `generateDrizzle`, `DRIZZLE`.

* Added (cli, docs): the model learns what a real schema needs, found by importing the schema of a project on Neon (16 of 23 tables, from 24 left-out items to 12): a **`uuid`** field type (a uuid that is not an id), the default **`"now"`** for `date` and `datetime` (the database fills it: `now()`, `CURRENT_TIMESTAMP` or `strftime`), and a **default for `json`** (any JSON value). A field with a default is no longer required in the create schema of the OpenAPI document. A `unique` text with no `maxLength` is **accepted by the model** and by PostgreSQL and SQLite; only `--dialect mysql` refuses it, with the fix (MySQL cannot index unbounded text). `xoong model import` reads all of these (`now()`, `CURRENT_DATE`, `'{}'::jsonb`, plain uuid columns) and keeps unique texts. Run on real PostgreSQL 17 and MySQL 8.4 and with drizzle-kit for the three databases.

* Added (cli, mcp, docs): **entities with a natural key**: `"key": "slug"`, or a list for a join table, `"key": ["articleId", "tag"]` (`xoong model add-entity --key articleId,tag`), instead of the `id` the database makes. The API names the record by its key (`/article-tags/{articleId}/{tag}`) and the document says so with `x-xoong-id`; a key is given on create and does not change; a reference can point at an entity with a single key (the column holds the key, with its length); a reference to a composite key is refused for now. The SQL, the Drizzle schema, the development backend (two path parts, `409` and `422` messages, events with the parts joined by `/`) and `xoong check-backend` follow, and `xoong model import` turns a table whose primary key is not `id` into one. Found by importing the schema of a project on Neon: 22 of 23 tables now come in (16 before), and the OpenAPI document (110 operations, 0 errors in `doctor`), the SQL and the Drizzle schema made from it run on real PostgreSQL 17. Still not in the model: unique constraints on several columns, other checks, a table name that is not the plural of the entity.

* Added (cli, mcp, docs): three more things a real schema needs: **`"unique": [["module", "slug"]]`** on an entity (fields that are unique together; `add-entity --unique module,slug`), **`"table": "site_theme"`** on an entity (a table name that is not the plural of the entity; it is also the path of the API; `add-entity --table`), and **`"enum": [301, 302, 308]`** on an integer field (a `CHECK`, an `enum` in the document, checked and filtered by the development backend). `xoong model import` reads them. With these, the schema of the real project on Neon comes in **whole: 23 of 23 tables**; the OpenAPI document passes `xoong doctor` (115 operations, 0 errors), and the SQL and the Drizzle schema made from the model (migrated with drizzle-kit on PostgreSQL 17) give 177 columns with the same names, types and nullability as the original. Left out and listed: one check (`email = lower(email)`), the indexes, unique indexes with an expression or a condition.

## 0.0.63 (xo-src and xo-srcset: a plain <img> in a view with no early request)

* Added (data, cli, docs): **`xo-src` and `xo-srcset`**: `<img xo-src="{image.src}" alt="">` sets `src` when the row is bound, so the template holds no `src` and nothing is requested before the data is there (a plain `<img src="{path}">` in a view is requested with the literal text, also with `xo-if`; XO243), and prerendered HTML (`xoong render`, `@xoong/ssr`) has `<img src="/assets/x.webp">` as written, with `fetchpriority`, `loading` and the other attributes kept. Same safe-URL rule as `src`. Asked for by a consumer that keeps its LCP image as a plain `<img>` in server-rendered HTML. Correction (0.0.62): the advice to put the `<img>` in a `<template xo-if>` does not work in prerendered pages (the template stays inert there); XO243 still skips images inside a template, and its hint and the docs now point to `xo-src`.

## 0.0.62 (XO243 in templates; Firefox in the tests on macOS 27)

* Fixed (tests): the browser tests run in **Firefox on macOS 27** (`tools/browser.mjs` gives Firefox an empty temporary home, `CFFIXED_USER_HOME`; without it Playwright's Firefox exits with "Could not find profile folder"). Firefox, WebKit and Chromium all pass the 139 browser tests.

* Fixed (cli, docs): **XO243** no longer warns about an `<img src="{path}">` inside a `<template>` (a template is inert, so the browser requests nothing: measured), and its hint now says what works (`<xo-image>` or a `<template xo-if>`), and that an `xo-if` on the `<img>` or a wrapper does not help (it is requested with the literal text; measured in Chromium). Asked for by a rainlet consumer.

## 0.0.61 (layout elements; fixes found by running the tests in WebKit)

* Fixed (controls, richtext): **three bugs found by running the browser tests in WebKit** (the list now runs in Chromium and WebKit through Playwright's shared browser cache, `XOONG_BROWSER=webkit npm run test:browsers`; 139 tests in 18 files). Safari does not focus a button on click, so: `<xo-drawer>` did not give the focus back to the button that opened it (it now remembers the opener, also for `xo-open`), and a `<xo-popover>` (so the `<xo-color>` panel) did not close on Escape after a click in the panel because the key went to the page (it now listens on the document while open). An empty `<xo-richtext>` now starts in a paragraph, so the first typing is a block as the later ones are. Changed (tests): the multi-engine run is documented in `docs/browser-support.md`.

* Added (ui, cli, docs): **layout elements**: `<xo-stack>` (column), `<xo-row>` (line), `<xo-grid>` (equal columns) and `<xo-center>` (page column), the four arrangements every page needs, in `xoong.css` (CSS only, in the `xoong.components` layer so your own CSS wins; no utility classes). `gap` 0 to 4 is the `--xo-space-N` scale; `<xo-row>` takes `wrap`, `align` (start, center, end, baseline, stretch) and `justify` (start, center, end, between), and a child with `grow` takes the free space; `<xo-grid cols="1..4">` is one column on a phone, and without `cols` fits columns of `--xo-grid-min` (16rem); `<xo-center size="narrow|wide">` is 64rem at most (`--xo-center-max`). `xoong check` knows the elements and warns (XO271) about a value the CSS does not know; the editor data, `explain_syntax`, `llms.txt` and the reference page have them, and there is a page for them: **Layout** (`docs/layout.md`, and a page of the documentation site with live examples and recipes). Measured in Chromium (`packages/ui/test/layout.test.mjs`, 13 tests). **Breaking:** the class of a form-array row (a generated form with a list) is now `.xo-array-row`, `.xo-array-row-title` and `.xo-array-row-actions` (it was `.xo-row`, `.xo-row-title`, `.xo-row-actions`): the name belongs to the layout element now; a project that styled those classes renames them. `@xoong/core` budget 5.9 to 6.0 KB, `llms.txt` 3475 to 3560 tokens.

## 0.0.60 (xo-each with xo-if, templates defined inside a list, xo-view split into modules)

* Changed (data): **`<xo-view>` is no longer one 1026-line file.** `view.js` (the element, 324 lines) now holds the lifecycle only, and `XoView.start` (154 lines, 8 concerns) is eight methods of 12 to 31 lines (`#mustWait`, `#takeTemplate`, `#makeScope`, `#render`, `#tellErrors`, `#watchQuery`, `#clampPage`, `#syncUrl`). The rest moved to modules of their own: `bind.js` (the binding engine: `bindNode`, `xo-each`, `xo-if`, `xo-use`; `bindNode` is 40 lines instead of 108), `actions.js` (`xo-click` and `xo-submit` with their confirm, notice, then and events; `bindAction` is 45 lines instead of 95), `state.js` (`xo-param`, `xo-select`, route parameters), `arrays.js` (`xo-add`, `xo-remove`, `xo-move`, `xo-drag`), `scope.js` (paths and `{interpolation}`) and `safe-url.js`. No behaviour changed, no public export moved (`@xoong/data/view` still exports `setParamSource`, `setFormEngine`, `defineTemplate`, `setTranslator`, `setConfirm`, `ask`, `setFormat`, `setUrlSync`, `XoView`), and `package.json` lists `arrays.js` as having side effects. Cost: more modules repeat their imports and parameters, so the unminified budget measure grows (`@xoong/data` 20.5 to 21.5 KB gzip) while the minified bundle of the view grows by 177 bytes gzipped (11.53 to 11.70 KB).
* Fixed (data): **`xo-each` and `xo-if` on the same element** drew every row as raw `{name}` text and filtered nothing (the row had no parent for the `xo-if` to work with); each row is now shown when its own condition holds (`$index` still counts all items). Found with `xo-use`, but it was there before. Fixed (data): **a `<template xo-define>` written inside a list** (beside the element that uses it, or around it) was not found, because a row is bound before it is in the page; the lookup now goes up the parents the row has, then the view, then the page, so a row can define its own. Reported by a project that moved its nested blocks to `xo-use` (0.0.59).
* Changed (data, docs): a tree drawn by a template that uses itself no longer needs an empty list at every leaf: the examples (docs, reference, `llms.txt`) put `xo-if="children"` on the list (a tree of 13 nodes drew 9 empty `<ul>` without it, 38 elements instead of 29), and `xo-use` is removed from the element once it is read, as `xo-each` and `xo-if` already are. Measured: 1111 nodes draw in about 115 ms (happy-dom), wherever the template stands in the view.

## 0.0.59 (named templates and recursion in a view; the All controls page)

* Added (data, cli, mcp, docs): **named templates and recursion in a view**. `<template xo-define="name">` names markup; `xo-use="name"` draws it as the content of an element, bound against the current item, so a template that uses itself draws a tree (`<li xo-each="children" xo-use="node">`) from one template instead of one per level, and `xo-use="{type}"` (or `"block-{type}"`) lets each item choose its template. On a `<template xo-use>` the content stands with no element around it; what the element holds is the fallback when no template has the name; a name must be a plain word (it may come from data); nesting stops at 32 with one console message. A view looks in itself, then in the page. `xoong check`: **XO281** (a fixed `xo-use` name that no template defines, with the closest name) and **XO282** (`xo-define` off a `<template>`, or a name defined twice); `xo-each` inside a named template is no longer compared with the view's response (XO278). Works in `xoong render` (prerendered trees). `@xoong/data` budget 19.8 to 20.5 KB gzip and `llms.txt` 3400 to 3475 tokens for it. Asked for by a project that generated three fixed levels of nesting for blocks made in the admin. See `docs/scope-and-lifecycle.md`, "Named templates".
* Fixed (site): the **All controls** page showed no data table and no icons in the rich-text toolbar: it holds the markup of live elements but did not load the demo script, so `<xo-view>` and `<xo-richtext>` were never defined (the page CSS hides an undefined view). It now loads it. The **"On this page"** rail of that page listed the titles of the open dialogs and the editor content, and not its sections; the generator now lists headings that already had an id (so More controls, Components, Data states, Focus audit, Icons and Theme builder get a rail too) and leaves out headings inside examples (dialog, editor, side panel). `test/site-rail.test.mjs` keeps both.

## 0.0.58 (what the AI benchmark found: XO277 to XO280, response shapes, a benchmark suite)

* Added (benchmark): the **AI first-attempt suite, version 2**, repeatable and stored. Six tasks (new: `admin-table`, `paging-filter`); a **behaviour stage** that mounts the page in happy-dom against a mock of the task's API and exercises it (so "works" is measured, not only "looks right"); one fixed single-turn prompt per task with hashes of `llms.txt`, the instructions and the prompt (`tools/benchmark/prepare.mjs`); `extract.mjs` and `record.mjs` turn raw answers into a recorded run in `benchmarks/results/ai.json`, with the answers kept in `benchmarks/ai/answers/`. How to run it again: `tools/benchmark/README.md`.
* Measured (2026-11-18, baseline, `llms.txt` 729349, xoong 0.0.57): Claude Sonnet 5.5 5/18 and Claude Haiku 5.5 6/18 attempts work (all but one pass the static stage). The failures repeat across models and attempts and point at three gaps in what the assistant is given: an `llms.txt` example puts `<xo-form>` outside the `<xo-view>` that expands it (no form, no error), the operations list does not say whether a response is an array or `{ items }`, and `{...}` in an attribute takes a path, not an expression. See `docs/ai-integration.md` section 5.
* Fixed (cli, mcp, docs): the three gaps the baseline found. `xoong check` adds **XO277** (error: `<xo-form>`, `xo-click`, `xo-param` or `xo-refresh` outside an `<xo-view>`, where they draw nothing and say nothing), **XO278** (error: the first `xo-each` of a view does not match the response of its operation) and **XO279** (warning: an expression such as `{!$hasPrev}` in an attribute `{...}`, which takes a path only). `list_operations` now gives each operation's response shape (`Post[]`, `{ items: User[], total: integer }`). `llms.txt` states the rule that reads and writes live inside `<xo-view>`, that `{...}` is a path only, and what `xo-each` takes for an array response; its `<xo-form>` example is inside a view. Breaking for a page that had a stray `xo-click` or `<xo-form>` outside a view: `xoong check` now fails it, and it never worked. `llms.txt` budget 3250 to 3400 tokens.
* Measured (2026-11-18, after the fixes, `llms.txt` 836ea5): Claude Sonnet 5.5 18/18 and Claude Haiku 5.5 18/18 (from 5/18 and 6/18). The tasks are the ones the gaps were found on, so this shows the gaps closed, not how it generalises: see `docs/ai-integration.md` section 5.
* Fixed (ui, site): two look fixes that were made in generated files and lost when those were regenerated from the design kit, now made in the source (`design/brand-kit/css/controls-new.css`) and kept by a test (`test/kit-fixes.test.mjs`): the knob of a switch that is off sits at the left edge of its track (it was in the middle), and the arrow of a split button joins the main button with a square shared edge (the arrow is a trigger inside `<xo-menu>`, which the old rule did not reach). Both are in `@xoong/ui` (`mist.css`) and on the documentation site.
* Added (benchmark): **suite 3**: three tasks the fixes were not tuned on (`edit-article`, `bulk-delete`, `error-retry`) with a behaviour check and negative tests, and the loop measurement (the assistant runs `xoong check` up to three times and fixes what it reports; `benchmarks/results/ai-loop.json`, files in `benchmarks/ai/loop/`). Results: on the unseen tasks Sonnet 5.5 9/9 and Haiku 5.5 8/9; with the loop 9/9 and 9/9; on the released `llms.txt`, all nine tasks 27/27 and 26/27. The scorer was corrected twice on the way (it did not answer an `xo-confirm`, and a page that wrote the example's id in passed), each time re-scoring the same answers; see `docs/ai-integration.md` section 5.
* Added (cli, mcp, docs): **XO280** (warning): a form that edits a record (`{id}` in its operation) inside an `<xo-view>` that has no `get` and no `p-id`: it has neither the record nor the id, so the form is empty and the call has no id. Found by Haiku on `edit-article`; `llms.txt` now says an edit form goes directly inside the `<xo-view get>` that loads the record. New code family XO28 on the codes page.
* Changed (richtext): the built-in sanitiser is **basic on purpose**, and loses content less. A phrasing element that holds blocks is unwrapped instead of flattening them (Google Docs wraps its whole paste in `<b style="font-weight:normal">`: the paragraphs and lists used to turn into one bold line of text); a block flattened into inline text keeps a space around it (a table is `A B 1 2`, not `AB12`; `<li>b<p>para</p></li>` is `b para`); all 254 HTML 4 named entities decode (`&alpha;`, `&frac12;`, `&hearts;` were shown as literal text before); a protocol-relative `//host/x` is allowed wherever `https` is (the same exposure), while `\\host` and `/\host` are still refused. The safety floor is unchanged (allow-list, no `on*`/`style`, URL scheme checks, escaping), and the fuzz (about 200,000 inputs, judged in Chromium) found nothing. `@xoong/richtext` budget 14 to 15 KB gzip for the entity table.
* Documented (richtext, security): how strong the built-in filter is and is not, when to add DOMPurify, and a tested setup for the browser (`editor.sanitize`, `"packages": ["dompurify"]` in `xoong.config.json`) and for the server (`jsdom`, then the same profile). Checked with DOMPurify 3.4.18; under a strict CSP its inert parse logs harmless "inline event handler" messages, which the guide says.
* Fixed (richtext): `sanitizeHtml` was not stable on a second pass for a paragraph that ends in line breaks: `<p>a<br><br></p>` became `<p>a<br></p>` and then `<p>a</p>`, and a loose run such as `a<br>` was wrapped in a `<p>` that kept its last `<br>` until the next pass. All trailing line breaks of a block now go in one pass, and a block of breaks only keeps one. Found by the new fuzz (below); nothing dangerous was found. Client-then-server sanitising, and comparing a stored value with a re-sanitised one, now agree.
* Added (richtext, tests): a seeded fuzz of the sanitiser (`packages/richtext/test/sanitize-fuzz.test.mjs`): thousands of inputs built from the shapes that break sanitisers (raw-text and foreign elements, misnesting, comments, entities, obfuscated URL schemes), judged in Chromium: no script-capable element, no event handler, no `style`, no URL outside the allow-list, and a second pass changes nothing. 120,000 more inputs over three other seeds passed. `FUZZ_SEED` and `FUZZ_RUNS` look further.
* Added: **stability tiers**. Each package declares `"xoong": { "stability": "core" | "evolving" | "experimental" }` in `package.json`, its README says so, and `docs/stability.md` lists them (a test keeps the three in step). It says which packages are meant to settle first, since every 0.0.x release can break.
* Documented: `docs/when-not-to-use.md` (where xoong fits badly, and what you give up even in a good fit); README and SECURITY.md brought up to date (published, supported versions, and the accepted `picomatch` dev-tooling advisory).

## 0.0.57 (build ships @xoong/icons when a page only links it)

* Fixed (cli, server): a page that only `<link>`s `@xoong/icons` (`/@xoong/icons/icons.css` or `/src/icons.css`) now gets the stylesheet in `dist` and in the dev server. `@xoong/icons` was missing from the packages the build and the dev server look for by default, so the link was written but the file was reported as not found, and a project had to list `"packages": ["@xoong/icons"]` in `xoong.config.json`. In 0.0.56 that entry in `xoong.config.json` is the workaround; from 0.0.57 it is not needed.
* Added (cli): `xoong build` warns when a page uses `xi` icon classes and no stylesheet in the build defines `.xi`, and names the `<link>` to add. A project's own subset written by `npx xoong-icons --out` counts as a definition.
* Documented (server): the installed `@xoong/*` packages are copied on demand, so a package nothing imports (such as `@xoong/i18n` in an app that does not use it) is not in `dist`.

## 0.0.56 (xi icons, tooltip delay, placement and dialogs)

* Added (icons): **`@xoong/icons`**, a new package: 84 icons drawn for xoong on a 24px grid (rounded caps and joins, one 1.75 stroke), as SVG files (`packages/icons/src/svg`, plus a `fill/` drawing where a filled form makes sense). The class API is `<i class="xi xi-edit" aria-hidden="true"></i>`: the size follows `font-size` (`xi-sm`, `xi-lg`, `xi-xl`, `xi-2x`, `xi-3x`), the colour is `currentColor`, `xi-fw` fixes the width, `xi-spin` turns it, `xi-fill` and `xi-bold` choose the weight. The CSS is a mask generated from the SVG (`node tools/build-icons.mjs`; a test fails when it drifts), so it needs only `img-src data:` under a strict CSP.
* Added (icons): `npx xoong-icons --scan src --out icons.css` writes a stylesheet with only the icons a project uses (it reads `xi-<name>`, `data-ic` and `var(--ic-<name>)`; `--include` names the ones built at run time), so a large set costs a few kilobytes.
* Changed (controls, richtext, ui): no control draws an icon with a text character any more. The stepper, date, password, copy, command, file, split button, inline edit, avatar, steps, theme toggle, stat, combobox chips, breadcrumb, carousel, the rich text toolbar, the array row buttons of `<xo-form>` (move, remove, handle), the menu check, the rating star and the column picker use `xi` icons. Each package's stylesheet carries the icons it draws (a generated block), so a control needs neither the Mist stylesheet nor `@xoong/icons`.
* Compatible: `<span class="ic" data-ic="edit">` still works in the Mist stylesheet and in `@xoong/icons/icons.css` (`--ic-<name>` variables too). Three names changed because `xi-bold` is the weight: the icons `bold`, `italic`, `underline` are `text-bold`, `text-italic`, `text-underline` (the old `data-ic` names are mapped), and `file` is `page`. A test that looked for `.ic[data-ic=…]` inside a control now looks for `.xi.xi-…`.
* Added (site): the **Icons** page is a library: search by name or synonym, groups, preview by weight, size, colour and light or dark background, click to copy the class, download the SVG; it passes axe in both backgrounds at 390px.
* Added: `.claude/agents/icon-designer.md` and four skills for drawing icons in the house style (original drawings only; never SF Symbols or another library's paths).
* Added (controls): **`xo-tooltip-delay`** (ms, on the element or any ancestor, nearest wins; `0` at once) and `tooltip.delay` from script (`import { tooltip } from '@xoong/controls'`); the default stays 400 ms. A hover within 300 ms of a hint closing shows the next one at once.
* Added (controls): **`xo-tooltip-placement`** (`top` default, `bottom`, `left`, `right`); the hint flips to the other side when there is no room, stays inside the viewport and follows a scroll.
* Fixed (controls): `xo-tooltip` **inside a modal `<dialog>`**. The page behind a modal is inert and the dialog is in the top layer; a hint in `<body>` could not be hovered. The shared hint element is now placed in the open dialog while it describes an element in it, and returns to `<body>` for others. The hinted element is never changed. The first Escape closes the hint and leaves the dialog open.
* Fixed (controls): focus that follows a click or a tap no longer shows the hint (only keyboard focus does); touch does not show hints; the hint closes when its element is removed, disabled or scrolled out of view, and follows a changed `xo-tooltip` text; the author's own `aria-describedby` ids are kept (the hint used to remove the attribute).
* Migrating: nothing breaks. A page that relied on the hint staying in `<body>` inside a dialog should read `[role=tooltip]` by role, not by position.

## 0.0.55 (build keeps bindings in URL attributes, richtext profiles)

* Added (richtext): sanitiser **profiles**. `sanitizeHtml(html, profile)` keeps what a profile (plain data: tags, attributes with a type, class lists, renames, drops, URL schemes) lists. `default` is the old behaviour; `rich` adds `figure`/`figcaption`, `aside.note` (`note--info`, `note--warning`) and `target` on links. `defineRichtextProfile(name, profile)`, `getRichtextProfile(name)` and `profileAllows(profile, tag)` are exported. A profile that lists `style`, `on*`, `srcdoc`, a non-URL `href`/`src`, a free `id` or an always-removed tag throws when defined.
* Added (richtext): `@xoong/richtext/sanitize` needs no DOM and no dependency: a parser of its own, the same code and the same bytes in a browser and in Node, stable when applied twice. A shared case list (OWASP-style XSS shapes, entity and control-character tricks, misnested tags, mutation shapes) runs in Node and in Chromium. `@xoong/server` is unchanged: the backend calls `sanitizeHtml` itself.
* Added (richtext): `<xo-richtext profile="rich">` or `el.profile = {...}`; the toolbar shows only tools the profile allows; new tools **Note** and **Image with caption** (`el.insertFigure(src, alt, caption)`); notes and figures survive editing around them. `el.sanitize = (html, { source, profile }) => html` is your own step before the profile, which keeps the last word.
* Migrating (richtext): no breaking change for the editor; `default` is the old behaviour and `{ images: false }` still works. The sanitiser no longer uses `<template>`, so a few inputs follow its own parser (an unclosed `<math>`, `<svg>` or `<template>` removes everything after it; `<noscript>` content is dropped). Projects that stored Markdown convert it to HTML once and run `sanitizeHtml(html, profile)` on the result. See docs/richtext.md.
* Fixed (cli): `xoong build` no longer rewrites `src="{url}"` to `src="./{url}"` (also `srcset`, `poster`); a value with a `{binding}` is left as written. A URL that is not a file we can serve (a route) is returned as written, not with `./` added.

## 0.0.54 (attributes on template hosts, sticky columns, build budget)

breaking: an attribute written on a template host (`<xo-table>`, `<xo-pager>`, `<xo-form>`, or a template registered with `defineTemplate`) lands on the element the template becomes. `class` is appended after the component's classes. `style` is the component's style, then `;`, then the author's, so the author wins per property. Any other attribute is the author's, copied as written, so `{path}` and `p-*` bind once, in the view. A template reads an attribute it handles with `take(name)`, and that attribute is not copied. `<xo-pager>` is the `<nav>` itself, so `<xo-pager hidden>` hides; it is no longer wrapped in `display: contents`. `<xo-form>` takes `op`, `submit` and `xo-submit` and forwards every other attribute (the fixed modifier list is gone). An author `xo-submit` is dropped so it cannot disagree with `op`. A third-party template uses the same `take`. `<xo-table>`, `<xo-pager>` and `<xo-form>` written outside a view are now `display: none`. They used to render their raw children. codemod: none (the markup stays valid and only its rendering changed: check a `<xo-pager hidden>` or an `xo-form` modifier by eye).

* Changed (data, ui): attributes a person writes on a template host survive expansion, including ones xoong does not know yet (ADR-0014). The copy happens on the detached output, before it is inserted. A fragment template's nodes are bound, which they were not. `xo-table`, `xo-pager` and `xo-form` stay `display: none` until they are replaced, and outside a view. An unlayered `[hidden] { display: none }` keeps `hidden` working where a class sets `display` (the pager is `flex`, the form is `grid`). The page stays hidden while a view still holds an unexpanded `xo-table`, `xo-pager` or `xo-form`, so the content under it does not jump. `blocking="render"` is recommended in Chromium and Safari and is ignored by Firefox unless `dom.element.blocking.enabled` is set. `@xoong/data` 20271 bytes gzip of the source without comments (19.80 KB; was 20165; budget 19.8 KB). `@xoong/ui` 13109 bytes (was 13209; budget 12.9 KB).
* Fixed (controls): `<xo-popover>`, `<xo-carousel>` and `<xo-avatar>` no longer replace an `aria-label` the author wrote, including a bound `aria-label="{path}"`. `ownLabel` marks a label the component computed with `data-xo-label` and updates it, or removes it when the component clears it. `@xoong/controls` 37464 bytes (was 37386; budget 37 KB).

* Added (cli): `xoong build --budget <KB>` (or `"build": { "budget": 120 }`) prints the first load of every page (its HTML, stylesheets, module scripts and their static imports, gzip; images and data are not counted) and exits 1 when a page is over. `build-report.json` always carries `firstLoad`. A dynamic `import()` and the lazy dialogs are not counted; the router is, on a page with `<xo-router>`.
* Fixed (ui): the "Add" on an array-of-union button (`Add Text block`) is translatable (`xoong.form.add`); it was a literal. `@xoong/i18n` README says how an application catalog replaces any built-in word.
* Tested: a generated `<xo-form>` with 800 fields in Chromium: typing in one field rewrites no other input and mutates no other node (E8 on 0.0.53).
* Added (table): `xo-sticky-start` and `xo-sticky-end` on a column's `th` and `td` stick that column to the inline start or the inline end. `sticky="start"`, `sticky="end"` and `sticky="start end"` on a frame that stays in the page stick the first cell, the last cell, or both, with the same rules. The other columns scroll as before. One column per side. `<xo-table sticky="end">` works as written because the attribute survives expansion (ADR-0014). With `selectable`, that first cell is the checkbox, not the first data column. The default table does not pin a column and sets no scroll padding. A sticky column can cover a focused neighbour (WCAG 2.2 SC 2.4.11); keep it narrow, or use `cards`. The change is CSS.

## 0.0.53 (rainlet feedback: lazy routes, path prefix, bundle, Mist fixes)

breaking: `xoong build` removes an inline JavaScript `<script>` instead of copying it and warning. JSON and JSON-LD scripts stay. `--inline-scripts` and `build({ inlineScripts })` accept only `remove` or `error`; any other value is refused. `error` still removes the script and exits 1. When `.xoong/operations.json` exists, the build also writes it at `/operations.json` (the site root, not only `/.xoong/operations.json`). codemod: 0.0.53-inline-scripts

* Fixed (router): a lazy route or layout `src` that fails on Back or Forward puts the URL back with `history.go(-delta)`, so the address bar, the screen and the stored history position stay on the page that was showing, and one `xo-error` fires. A newer navigation does not restore or report the fetch it replaced. The failed fetch is not kept, so the next visit tries again. On the first load the address bar stays on the document URL, the route is not rendered, and one `xo-error` fires. A link click and `navigate()` are unchanged: the URL is written only after the fetch succeeds. When a Back or Forward has no stored position, the entry just shown is replaced, so the forward entries stay. `@xoong/ui` 13209 bytes gzip of the source without comments (12.90 KB; was 13203; budget 12.9 KB). A ten-second abort of that fetch measured 13275 bytes, past the budget, so the fetch is not timed out. The error messages of `<xo-form>`, `xo-open`, the router (redirect loop, undeclared layout, no `<xo-router>`) keep their fix hint in full, because errors must state the fix; the `@xoong/ui` budget is 13.1 KB for that reason (was 12.9).
* Added (ui): an `xo-error` toast shows `detail.action` (`{ label, run }`, for example Retry) and honours `detail.timeout`, the same way an `xo-notice` does. Set them on the error before the toast draws (it waits one microtask).
* Added (cli): `xoong dev --base` (or `base` in `xoong.config.json`, or a safe `X-Forwarded-Prefix`) prefixes the import map and root-absolute asset URLs the way `build --base` does, and serves a request that still carries the prefix from the project root. `allowedHosts` accepts `"*"` to turn the host check off. `X-Forwarded-Host` is not used in place of `Host`.
* Added (cli): `xoong build --bundle` (or `"build": { "bundle": true }`) bundles scripts into CSP-clean ESM with the esbuild the project has installed. Static imports go into the entry; a dynamic `import()` stays its own chunk. A copied `.js` file is deleted only when esbuild bundled it: metafile inputs are disk paths (`../../../packages/...` in this repository, `node_modules/@xoong/...` when installed) and are mapped back to the copied URL. A worker, a file fetched by URL, or a file named with `--include` stays. An import of `/.xoong/operations.json` resolves to that file. Without esbuild the build warns and copies every module (xoong does not depend on it). The repository lists esbuild 0.28.2 (the benchmark app's version) as a devDependency so CI runs those tests and fails if it is missing; a published package does not depend on it. When esbuild is installed and the bundle fails, the build throws and writes nothing. CSS stays separate.
* Fixed (data): `@xoong/data` lists `src/view.js` and `src/options.js` as side effects, so a bundler keeps `import '@xoong/data/view'` (it defines `<xo-view>`) and the `options-op` listener. The rest of the package stays free of side effects. `@xoong/core` stays `sideEffects: false`: importing it does not register an element. `@xoong/forms`, `@xoong/i18n`, `@xoong/ui`, `@xoong/controls` and `@xoong/richtext` were already `true`.
* Added (cli): when `.xoong/operations.json` exists, the build also writes it at `/operations.json` and rewrites an import of the dot path to that URL (with `--base` applied once). A URL that already starts with `--base` is not prefixed again.
* Changed (cli): the build summary prints how many `modulepreload` links it added and names `--no-preload`. `xoong sync` and `xoong doctor` now share one check for error-level findings. A duplicate `operationId` (XO111) or a `$ref` to a missing schema (XO150) already exited 1; the change is that both commands use that same check. Sync still writes its files. Warnings stay a zero exit.
* Added (router): `xo-current` on a link, a nav, or `<xo-router>` leaves `aria-current` as the author set it. An empty `<template xo-route src="...">` or layout template is fetched the first time it is shown, including the first navigation and a template added after the router started; a failed fetch on a link or `navigate()` does not change the URL, a failed fetch on Back or Forward is undone, and either way it is retried next time. A relative `src` resolves against the router's base, and a root-absolute one is prefixed when `base-links` is set. A response that is a full document contributes its `<body>`. A failed fetch on a link click is reported on `xo-error` and does not reject unhandled. `@xoong/ui` 13207 bytes gzip of the source without comments (12.90 KB; was 13061, 12.75 KB; budget 12.9 KB). `@xoong/core` 6016 bytes (was 6013; budget 5.9 KB) for the `xo-current` name. The router is still loaded only when an `<xo-router>` is on the page.
* Fixed (mist): the primary button's hover mixes with `black`, not the text token, so in dark mode it darkens (white text stays above 4.5:1; it was 4.37:1). The generator no longer rewrites `#000` in `color-mix`. `docs/styling.md` notes that an unlayered reset beats layered xoong styles.
* Fixed: a button's centering, `white-space: nowrap` and 40px minimum no longer hit every button. In `mist.css` they sit on `:where(button:not([role="switch"]))`, so a same-layer `button` rule can opt out (a tile with an empty child can stretch again). In `xoong.css` the 40px minimum is the same `:where(button:not([role="switch"]))`, so a switch that only sets `height: 24px` stays 24px (`height` does not override `min-height`). The admin shell no longer wraps the main column under the sidebar between 768px and about 824px (`.xo-app` is `nowrap`, `.xo-main` takes the rest). Drawer backdrops and primary hovers mix against `var(--text)` instead of `#1f2a33` and `#000`, so dark mode follows the theme. The generator emits the duplicated `.admin-demo` chunk once. New masks: `--ic-grid`, `--ic-file`, `--ic-layers`, `--ic-sliders`. `mist.css` gzip 23.44 KB before, 23.83 KB after (CSS, not the JS budget).

## 0.0.46 (dialogs, recipes, edge cases, animated diagrams)

breaking: a `{...}` in a view binds only when it holds a path (optionally with `| format`), so JSON, CSS and `\d{3}` stay as written; `{{name}}` is literal now (it rendered `{value}`), and `\{name}` escapes one binding. `packages/ui/src/confirm.js` is now `dialogs.js` (the package exports are unchanged and grew). codemod: none (before 0.0.50, the oldest the codemods go back to).

* Fixed: `<xo-switch>`'s `checked` property read the old state inside the `change` listener and, set from code before the button was drawn, never repainted it. `define()` replaced the class's own `checked` accessor with the default prop accessor (which only follows the attribute); it now keeps an accessor a class wrote itself for one of its props. `@xoong/core` budget 5.9 KB (was 5.8).
* Fixed (forms): a form whose save answers something that is not the record (`{ ok: true }`, `{}`, an array, nothing) no longer blanks itself: the answer replaces the baseline only when it shares a property with the request schema, otherwise the draft stays and is marked saved. A native `<button type="reset">` (or `form.reset()`) now resets the model too (Save used to send the old values). Checkboxes that share a `name` over an array node bind to membership in the array (they used to turn it into a boolean).
* Fixed (data): an edit that deletes the only row of the last page no longer shows an empty page ("5–4 of 4"): the view moves to the last page that exists. A dialog that holds its form inside the same `<xo-view>` closes when the form succeeds (`xo-done`, `xo-error`, `xo-invalid` and `xo-notice` now come from the button or form that ran the action and bubble). A `data:image/...` or `blob:` image source is allowed on `img` and `xo-image`; `xo-then` goes only to a relative path or the same origin. A module that awaits something before `configure()` no longer leaves the views stuck: they wait for it (and log one error after 3 s). Views set `aria-busy` while loading; a sort button in a `th` sets `aria-sort`. A date-only string (`2026-11-07`) is formatted as that calendar day in every time zone (it showed the day before west of UTC). `p-id=""` counts as a missing path parameter. Field errors of Laravel/Rails, Django REST, Spring, Zod and JSON:API are mapped onto the fields. `xo-param` accepts bracketed names (`filter[status]=open`). Behaviour change: a `{...}` binds only when it holds a path (optionally with `| format`), so JSON, CSS and `\d{3}` in a view stay as written; `{{name}}` is literal now and `\{name}` escapes one binding.
* Added (data): `getClient().reset()` for a sign-out: aborts requests in flight and drops cached queries and records; mounted views fetch again. `@xoong/data` budget 19.2 KB (was 18.3).
* Fixed (cli): `oneOf` with a `discriminator` but no `mapping`, where each member pins the tag with a one-value `enum` or `const`, now keys the union by the pinned values (`card`, `bank`), so a form draft with `kind: 'card'` picks that member and keeps it in the body (the response side had the same problem). `xoong build` rewrites and copies every URL of an `srcset` (`<img>`, `<source>`, `imagesrcset`), also under `--base`. `xoong sync` warns (XO113, once per kind) about what it leaves out of `operations.json`: required header parameters, cookie parameters, HEAD/OPTIONS operations, `servers`, and query parameters with `deepObject`, `pipeDelimited`, `spaceDelimited` or `explode: false`.
* Changed (errors are never silent): every failed read now raises `xo-error` from its view (bubbling, and cancelable like the action errors), so a screen handles it in its own code: `view.addEventListener('xo-error', (e) => { e.preventDefault(); ... e.detail ... })` keeps `<xo-toast>` quiet; `event.handled` is true when the view shows `$error` itself or a 401 goes to `onUnauthorized` (the toast skips those too). `view.error` is the latest read error. Without a `configure({ onError })` a server or network failure (status 0 or 5xx) is logged to the console with the operation and status; a format function that throws and an `<xo-chart data>` that is not JSON log once instead of failing silently. `docs/data-layer.md` has a table of where each kind of failure shows and a section on handling an error on your own screen. `@xoong/data` budget 19.4 KB.
* Added (table): `<xo-table column-picker>` draws a "Columns" dropdown at the right end of the search row: tick a column to show it, untick to hide it (the last visible column stays); `hidden-columns="email"` starts with some hidden, `columns-key="people"` remembers the choice in this browser, `xo-columns-change` reports `{ visible, hidden }`. A header without a label is now the field name in words (`createdAt` is "Created at", `name` is "Name"), which is also the default search placeholder. The pager's Previous and Next are icon buttons (named by `aria-label` and `title`), because word buttons looked like the table's own actions. Elements put inside `<xo-form>` (for example a Cancel button) are drawn beside the submit button in one `div.xo-form-actions` row. `@xoong/ui` budget 12.5 KB.
* Fixed (cli): `xoong new` asks for the version of the CLI for every `@xoong` package instead of `*` (npm reads that as `latest`, which is older than `next`).
* Site: Tools pages (Command line, MCP server, Editor support, Error codes) generated from the code (`usage.js`, the MCP tool list and explanations), the closing call to action is inverted so it stands out, Delete buttons are `danger`, the demo dialog keeps Add and Cancel in one row.
* Fixed (core): one update that ran more than 10,000 effects in total (a table of 2,000 rows by 4 cells where every record changes, select-all over 10,000 rows) threw "effect loop did not settle" and left cells stale; only an effect that keeps re-triggering itself (200 runs) is stopped now, and the other queued effects still run.
* Fixed (controls): Enter, `,`, Escape and the arrow keys are ignored while an IME is composing (Vietnamese Telex/VNI, Japanese, Chinese) in combobox, tags, command, inline-edit, date, stepper and popover. Combobox and command search ignore accents and case (`nguyen` finds "Nguyễn", `dong` finds "Đồng"). Tabs, segmented, otp and date follow the visual direction under `dir="rtl"`.
* Fixed (i18n): two quick `setLocale()` calls end on the last one, not on whichever catalog arrived last.
* Fixed (router): a route without a `title` restores the title the page came with instead of keeping the previous route's.
* Fixed (CSS): an `<xo-view>` that is not defined yet (the script is still loading) is hidden instead of showing raw `{name}` text; a prerendered view (`@xoong/ssr`) stays visible.
* Added: `<xo-form op>` hands `xo-then`, `xo-notice`, `xo-confirm` (and its `xo-confirm-*` details), `xo-guard`, `xo-keep` and `xo-with` to the form it draws, so `<xo-form op="createPerson" xo-notice="Saved" xo-then="/people">` works.
* Tooling: `xoong check` gains XO270–XO276 (modifiers without an action, bad values of `xo-confirm-kind` and `<xo-dialog size>`, malformed `xo-with` and `xo-param`, `xo-open` with no dialog, `xo-guard` and route attributes in the wrong place), the pager is checked, and `xoong sync` checks hints (XO171, XO172); every command now refuses unknown options and bad values, and has `--version`; `xoong new` writes the editor data. The MCP server gains `explain_syntax`, explains every XO1xx and XO2xx code, and bundles `llms.txt` and the docs into the package (`get_spec` and `search_docs` used to fail when installed from npm). The language server completes and explains the attributes of an element and their values, offers quick fixes and reports the real version. Drift tests fail when an element or attribute lacks an html-data description, an MCP explanation, an editor completion, an llms.txt or a docs mention.
* Site: ten animated figures (How it works and the Architecture pages) with a Pause button, still when reduced motion is set; a Recipes page with what xoong leaves to you (load more, polling, token refresh, uploads, wizard, autosave, routes, deployment).
* Added in `@xoong/ui`: built-in dialogs beside `confirm()`: `alert()`, `prompt()` (native field: `type`, `required`, `pattern`) and `ask()` (any set of named choices). All take `kind` (`info`, `success`, `warning`, `danger`: an icon and the matching colour), `title` and `detail`; `confirm()` takes them too, and `xo-confirm` reads `xo-confirm-title`, `xo-confirm-ok`, `xo-confirm-cancel` and `xo-confirm-kind` from the button.
* Added: `<xo-dialog heading="...">` is a titled modal (header with Close, body, `slot="footer"` footer); `size="sm|wide|full"` and `dismiss` (a click outside closes it). Without `heading` it is the plain wrapper it was.
* Changed: `packages/ui/src/confirm.js` is now `dialogs.js` (the exports of `@xoong/ui` are unchanged and grew). New texts `xoong.dialog.ok` and `xoong.dialog.close` (Vietnamese included). The `@xoong/ui` size budget is 11.5 KB (was 10).
* Site: the sidebar is regrouped (Start, Guides, Overlays, Controls, Design, Extend, Architecture, Live demos) with group labels that cannot be mistaken for pages; a "Dialogs and modals" page; the Demo page picks between the admin app, the landing site and the People admin, and the full-page demos have a bar back to the docs.

## 0.0.45 (modulepreload, controls drawn once, no page jumps)

breaking: none.

* Fixed: `<xo-combobox>` and `<xo-tags>` on a page that already holds the drawn control (a prerendered page, a copied snapshot) drew a second box next to it; the old box and list are now replaced, so it is drawn once.
* Fixed: a copy of a built `<xo-menu>` (a cloned row) took its drawn panel for a menu item and built a second, empty panel; the items are now taken back out of the old panel first.
* Added: `xoong build` writes `<link rel="modulepreload">` on every page for the modules its scripts import, so the browser fetches the whole chain at once (`--no-preload` or `"build": { "preload": false }` turns it off). Measured on the site's own pages over HTTP/2 with 100 ms latency: the last script arrives 17% sooner on the home page (847 to 703 ms) and 34% sooner on the controls page (758 to 497 ms). Tests: `build-preload.test.mjs`; `redraw.spec.mjs` checks that every control on the site's pages is drawn once after being moved or copied.
* Mist (kit ux/preupgrade): `:not(:defined)` guards so the page does not jump while the elements upgrade (tabs, carousel, combobox, richtext and the script-drawn controls reserve their size).

## 0.0.44 (menu trigger in a form, toast z-index, no flash of the header)

breaking: none.

* Fixed: the `xo-menu` trigger inside a `<form>` stayed a submit button (the code tested the `type` property, which is never empty, instead of the attribute): opening the menu submitted the form and could swallow the click on an item. The trigger is now `type="button"` unless you set a type.
* Fixed: `.xo-toast` has a z-index (`--xo-z-toast`, 60) so a sticky bar at the bottom of the page does not cover its Undo button.
* Mist (kit ux/palette-flash): the header's Palette menu and theme toggle no longer jump while the page loads (the menu items are hidden and the toggle keeps its 40px until the elements are defined).
* Live demo pages: `live-admin.html` and `live-landing.html` are published on the site.

## 0.0.43 (nested views, template rows, boolean attributes)

breaking: none.

* Mist kit ux/more-controls: stat, spinner animation, indeterminate progress, inline edit.
* CI: one job at a time with capped workers (the shared home server was overloaded).
* Fixed: an `<xo-view>` inside another `<xo-view>` bound its children against the outer data (the inner view stayed on `$loading`); it now binds its own children against its own data, and `p-id="{id}"` on a nested view in an `xo-each` row takes the row's id.
* Added: `<xo-pager page-size="12">` (Previous, Next and "1–12 of 48") for lists that are not tables; `<xo-table>` uses the same markup.
* Dev diagnostics: a view with no value for a path parameter logs a warning naming it (`add p-id="..."`); an effect that keeps triggering itself stops with an error that names it instead of hanging the tab.
* Added: `<template xo-each>` repeats its children without a wrapper element; boolean attributes bind (`hidden="{flag}"`, `disabled`, `checked`, ...: present when true, absent when false); `xoong check` XO243 for an `<img src="{path}">` inside a view.
* Docs: `docs/scope-and-lifecycle.md`, the rules of scopes, nested views, view start and `p-*` vs `url-params` vs `?param`.

## 0.0.42 (the rest of the Mist controls, types, docs)

breaking: none.

* Fixed: `<xo-stepper>` and `<xo-slider>` read an absent `min`/`max` as 0: a stepper without limits clamped everything to 0 and a slider without `max` stopped at 0. An absent limit is now no limit (slider: 0 to 100), and a `value` attribute becomes a number. `<xo-date>` puts `aria-expanded` on its button (a text input may not carry it).
* Added in `@xoong/controls` (one entry point each): `<xo-range-slider>`, `<xo-segmented>`, `<xo-split-button>`, `<xo-textarea>` (counter), `<xo-stat>`, `<xo-otp>`, `<xo-avatar>` and `<xo-avatars>`, `<xo-progress>`, `<xo-spinner>`, `<xo-steps>`, `<xo-inline-edit>`; `<xo-switch>` shows its text. Reference in `docs/controls.md`; a live page "More controls" on the site, covered by the axe, focus and 390px gates.
* Added: type declarations for `@xoong/core`, `@xoong/controls` and `@xoong/richtext` (every element and event typed, tag map for `querySelector`).
* Fixed: `client.mutate` no longer disguises a programming error (a thrown TypeError) as a network error; a 2xx response with invalid JSON is a `XoongError`; the MCP server reports the real package version.
* Docs: `docs/data-layer.md`, `docs/architecture.md` and ADR-0009 now describe what the code does; the Install page and README use `npm install @xoong/xoong@next`; packages link to the site as homepage.

## 0.0.41 (exclude, viewport fit, switch text)

breaking: none.

* CI and Pages run on the maintainer's home server runners; the CI jobs run one run per branch at a time.
* `<xo-switch>`: text inside the element is the visible label (`label.xo-switch-row > button + span.xo-switch-text`, a click on the text toggles it and it names the switch).
* `xoong build --exclude <glob>` (repeatable) and `"build": { "exclude": [...] }` in `xoong.config.json` keep HTML that is not a page (partials, fixtures, drafts) out of the start list; `xoong check` has `--exclude` and `"check": { "exclude": [...] }` too. Popups (menu, combobox, date, popover) stay inside the viewport; carousel `<article>` slides no longer carry `role="group"`; styles of the six new controls (kit ux/polish).

## 0.0.40 (theme toggle, six more controls)

breaking: none.

* Added: `<xo-theme-toggle>` in `@xoong/controls` (`@xoong/controls/theme-toggle`): a button that sets `data-theme` light or dark on `<html>`, saves the choice, follows the system until chosen, fires `xo-theme-change`.
* The documentation site has the toggle in its header (light/dark, remembered, the logo follows).
* Added in `@xoong/controls` (one entry point each): `<xo-accordion>`, `<xo-popover>`, `<xo-consent>` (+ `xo-consent-open`), `<xo-file>` (drop zone, type and size checks, thumbnails, progress), `<xo-command>` (Ctrl/Cmd+K palette), `<xo-chart>` (bar/line with a table fallback). Reference table in `docs/controls.md`.
* Fixed: `xoong build` and the dev server treat `@xoong/xoong` (and `/view`, `/ui`) as an installed xoong package (it was still looking for the unscoped `xoong`).
* Budgets: controls 22.5 KB, core 5.8, i18n 5.6 (the English catalog of the new controls), llms.txt ~3,150 tokens, each for the new controls.
* Kit ux/live-demos taken (two live demo pages, `demo-pages.css`, icons; not part of the site or `mist.css`).

## 0.0.39 (xo-image style)

breaking: none.

* Mist (kit ux/image): the look of `<xo-image>` (shimmer while loading, image icon and note for empty and error).

## 0.0.38 (xo-image)

breaking: none.

* Added: `<xo-image>` in `@xoong/controls` (`@xoong/controls/image`): lazy and async by default, space reserved from `width`/`height` or `ratio`, `fit`, `position`, `srcset`/`sizes`, `priority` for the image above the fold, a loading state, a one-time `fallback` and an error state with the alt text (`data-state`). `xoong check` rule XO242: an `<xo-image>` needs `alt` (an empty alt is allowed).

## 0.0.37 (fixes from the admin screens)

breaking: none.

* Fixed: content inserted by a reactive binding (`html`) is no longer tracked: a child element that read or wrote state while it connected (an `XoControl` registering with a form) subscribed the parent binding and could redraw all controls in a loop.
* Fixed: a `PUT`/`PATCH` form inside a view with data is an edit form even when the path has no parameter (a singleton such as site settings): it starts from the record without `xo-body="."`.
* Added: `xo-then="/articles/{id}"` on xo-click/xo-submit: go to a path after success; `{id}` from the result, then from the item acted on. `<xo-router>` navigates (event `xo-go`).

## 0.0.36 (publishing through Trusted Publishing)

breaking: none.

* The publish workflow uses npm Trusted Publishing (OIDC) instead of a stored token; the 14 packages trust `fpt-duongtx/xoong` and `publish.yml`.

## 0.0.35 (first npm release: the umbrella is @xoong/xoong)

breaking: the umbrella package is now `@xoong/xoong` (npm refused the bare name `xoong`, "too similar to long"). Import from `@xoong/xoong`, `@xoong/xoong/view`, `@xoong/xoong/ui`; the `xoong` command is unchanged. codemod: none (before 0.0.50, the oldest the codemods go back to).

* The `@xoong/*` packages are on npm under the tag `next` (0.0.34 was published without the umbrella; 0.0.35 is the first complete set).
* Mist (kit ux/four-controls): styles for `<xo-slider>`, `<xo-stepper>`, `<xo-password>` (eye-off icon), `<xo-copy>`.

## 0.0.34 (slider, stepper, password, copy)

breaking: none.

* Added in `@xoong/controls`, each with its own entry point: `<xo-slider>` (native range, fill, stop labels), `<xo-stepper>` (spinbutton semantics, clamping, keys), `<xo-password>` (show/hide button, `aria-pressed`), `<xo-copy>` (read-only value, Copy then Copied, `copied` event). Controls budget raised to 15.8 KB for them.
* Mist (kit ux/time-style): the layout of `<xo-time>`.

## 0.0.33 (xo-time, date picker style)

breaking: none.

* Added: `<xo-time>` in `@xoong/controls` (`@xoong/controls/time`): a time of day as two native selects (Hour, Minute), `HH:mm` value, `step`, `min`/`max`.
* Mist (kit ux/date-style): the look of `<xo-date>` (field button, calendar panel, header, day states).

## 0.0.32 (xo-date, check XO222)

breaking: none.

* Added: `<xo-date>` in `@xoong/controls` (`@xoong/controls/date`): a date field with a calendar popover; ISO value, locale text that also accepts typing, `min`/`max`, `week-start`, arrow/PageUp/Home/End keys, `range` with Clear and Apply. Controls budget raised to 13.5 KB for it.
* Added: `xoong check` rule XO222, a `<form xo-submit>` outside `<xo-view>` never binds.
* Mist (kit ux/mist-4): admin shell box-sizing reset, the content width cap is opt-in (`.xo-content--readable`), `aria-current` styled in `.xo-seg`, `summary.button`, mobile drawer menu.

## 0.0.31 (xo-switch, admin shell)

breaking: none.

* Added: `<xo-switch>` in `@xoong/controls` (`@xoong/controls/switch`): one setting on or off, ARIA switch, boolean `value`/`checked`, `change` and `input`, `busy`, `size="sm"`, `disabled`, `readonly`, form value "on" or nothing. Controls budget raised to 10 KB for it.
* Added to `@xoong/ui/mist.css`: the admin app shell (`.xo-app`, `.xo-side`, `.xo-nav`, `.xo-topbar`, `.xo-page-head`, ...), `a.button` (a link that looks like a button) and the kit's other small fixes.

## 0.0.30 (Mist as a package file)

breaking: none.

* Added: `@xoong/ui/mist.css` (`src/mist.css`): the Mist look (the Rainlet design system) as one self-sufficient stylesheet for an app: the tokens and a dark scheme, the `--xo-*` mapping straight from them, the component skin and the controls of the Mist spec, in the layer `xoong-mist`, without the documentation site's chrome. Generated from the design kit by `tools/build-mist.mjs`; `test/mist.test.mjs` checks it is up to date, self-contained and draws 40px controls and the Mist primary in a page with only the four framework files.

## 0.0.52 (the router and the built-in dialogs load on demand)

breaking: none (the exports are unchanged; `router.current` is `null` until the router module has loaded, `guard()` and `beforeNavigate()` register when it loads).

* Changed (ui): `router.js` loads only when a `<xo-router>` is on the page (at start or added later) or when `router` is first used; `dialogs.js` (confirm, alert, prompt, ask) loads on the first question. A page without them no longer fetches them: the people screen loads 10.7% less JavaScript (about 9 KB gzip). `xoong build` follows the lazy `import()` targets (also under `--base`) and preloads `router.js` only on pages that have `<xo-router>`; `@xoong/ssr` imports the router for prerendering. The schema form engine stays eager (prefill order, the leave guard and the first paint of a prerendered form depend on it). `@xoong/ui` budget 12.8 KB (the eager part is 7.65 KB gzip).
* Internal: `benchmarks/perf/` holds the profile of where time and bytes go (layout and style are 53% of creating 10,000 rows and are shared by every stack; xoong's own JavaScript is 18%); two allocation trims (−6% per row).

## 0.0.51 (build --minify, rows keep their identity, a memory leak in lists, pager step)

breaking: none.

* Added (cli): `xoong build --minify` (or `"build": { "minify": true }`) minifies the scripts, stylesheets and JSON with the esbuild your project has installed (no bundling; strict-CSP output; the readable output stays the default). Without esbuild it warns and writes the files as they are. `@xoong/cli` gets no dependency. Names are mangled, so code that relies on `Function.name` or class names should not use it.

## 0.0.50 (rows keep their identity, a memory leak in lists, pager step)

breaking: none.

* Fixed (data): a list no longer rewrites every row when one record changes or a refetch brings the same data: reused rows keep their element, item and `$index`, so disabling one of 1,000 people runs 18 effects instead of 5,018, deleting one moves 15 nodes instead of 13,959, ticking one row runs 3 effects instead of 1,003, and a refetch with identical data touches nothing. Rows of an earlier list were also kept in memory after a sort or a search (a closure made inside the list effect held them); they are released now. Reading attributes with `getAttributeNames()` stops the browser from creating an `Attr` node per attribute per row (about 23 of 37 nodes per row). New rows are inserted in one fragment, and the interpolation parse is cached per template string. `@xoong/data` budget 19.8 KB.
* Fixed (ui): after choosing a rows-per-page value the pager's Next and Previous step by the current page size, not the size written in the markup.

## 0.0.49 (benchmarks with Angular, a React written by a specialist; kit fixes for the new controls)

breaking: none.

* Benchmarks: the same people screen in xoong, React (rewritten the way a specialist would: five files, 213 lines), Vue and Angular 22 (standalone components, signals, no UI library); every library a stack needs counts in full. xoong is smaller than React and has no third-party packages in the browser, but Angular and Vue are smaller and Angular is faster at 1,000 and 10,000 rows: the page says so. All stacks ran in one session on Node 26 (Angular's CLI needs it).
* Mist (kit ux/controls-0048-fix): breadcrumb and tree marks no longer stack, the plain table on the home page and the benchmarks page is styled; alerts are as wide as their container.

## 0.0.48 (admin essentials: drawer, breadcrumb, alert, skeleton, tree, colour picker, rating; benchmarks)

breaking: none.

* Added in `@xoong/controls`: `<xo-drawer>` (a side sheet on a native dialog, `side`, `size`, `heading`, `dismiss`, pinned header and footer), `<xo-breadcrumb>` (collapses the middle into a menu), `<xo-alert>` (info, success, warning, danger; `dismissible`; `xo-dismiss`), `<xo-skeleton>` (text, circle, rect; still under reduced motion), `<xo-tree>` (the WAI-ARIA tree: arrows, type-ahead, single or multiple selection with tri-state checks, lazy children through `xo-tree-load`), `<xo-color>` (a form control: swatch, hex field, presets, optional alpha) and `<xo-rating>` (stars, half steps, clearable, a radio group underneath). Reference, docs and a section of the More controls page for each. Budgets: `@xoong/controls` 37 KB (was 30), `@xoong/i18n` 5.7 KB.
* Benchmarks: `benchmarks/` (scripts, pinned competitor screens, raw results), a Benchmarks page generated from the results, a table on the home page and in the READMEs: the same people screen in xoong, React and Vue (bytes, time to usable on a slow profile, rows, lines, packages), and the speed of the CLI and the MCP server. Not measured, and said so: learning time, real devices, other browsers.

## 0.0.47 (reference and search, tools pages, table column picker, dialogs that scroll, errors a screen can handle)

breaking: the table's Previous and Next are icon buttons (named by `aria-label`, no text); a table header without a label is the field name in words ("Name", not "name"); `xo-error` is cancelable and the toast skips a prevented or handled one. codemod: none (before 0.0.50, the oldest the codemods go back to; the change is in rendering).

* Site: a Reference page (every element, directive, event, JavaScript API and template syntax, generated from the code: `reference.json`), a header menu with groups and entries, and a universal search (Ctrl or Cmd + K, or `/`) over pages, sections and reference entries (`search-index.json`); the docs sidebar has no lines; animated figures have a code window, the screen and a draggable step bar.
* Publishing to npm is prepared, not done: every package has a LICENSE, a README, `publishConfig`, `engines` and exact lockstep dependencies (`node tools/set-version.mjs`, `node tools/package-files.mjs`); `@xoong/forms` and `@xoong/i18n` now ship the type declarations their `exports` already promised; `test/publish.test.mjs` checks the tarballs; the manual workflow `publish.yml` (dry run by default) and the runbook `docs/publishing.md` are in.
* Docs site: Architecture section (data flow, forms, rendering, router, build, tooling) with diagrams; the theme builder preview sets every palette variable of its region.

## 0.0.29 (Mist, table cards)

breaking: none.

* Fixed: sorting, paging or filtering a table (any change of a view's parameters) no longer empties it while the next result loads, which made the page collapse and jump. The previous result stays on screen, dimmed (`xo-view[data-refreshing]`), until the new one arrives; an error clears it. New variable `$refreshing` (a request runs and the old result is shown); `$loading` now means "a request runs and there is nothing to show yet", so a skeleton shows only on the first load.
* Added: `<xo-table cards>`: rows become cards in a narrow pane (a theme draws them: the table gets `xo-cards`). Every cell now carries `data-label` (its column's label); the first column, or `title="field"`, is the card title (`data-title`); `status="field"` marks the status cell (`data-status`).
* Docs site and design kit: the Mist look (the Rainlet design system: tokens verbatim, a derived dark, Be Vietnam Pro, the xoong lockup), the Mist/Calm/Ember palette menu with a link to the theme builder page, the kit's component standard in one cascade layer (`xoong-standard`). The kit is in `design/brand-kit` (see `MIST.md` there for the token map, the load order and what the Rainlet admin can drop).
* Tests: the carousel peek test no longer depends on how a browser re-snaps after a layout change.

## 0.0.28 (options from the API)

breaking: none.

* Added: `options-op`, `option-value` and `option-label` on `<xo-combobox>` and `<xo-tags>`: the options come from a list operation through the shared cache (`p-<name>` parameters, paths for value and label, `items` or `data` unwrapped); a mutation of the list refreshes them. Needs `@xoong/data/view`.
* Fixed: setting `el.options` after a value was already there did not redraw the chips, so a saved record showed raw ids as labels.

## 0.0.27 (menu divider)

breaking: none.

* Added: an `<hr>` inside `<xo-menu>` is a divider (`role="separator"`), not an item; the keys skip it.

## 0.0.26 (focus indicators)

breaking: none.

* Fixed (found by tabbing through the docs site): items of `<xo-menu>` and the rich text More menu showed focus with a background change only (1.3:1); they now draw a 2px ring inside the item (`--xo-focus-thin`).
* Added: `--xo-focus-thin` and `--xo-focus-inverse` (a ring in `--xo-color-inverse-text` for buttons on an inverse surface such as a toast action, where the accent ring can fall under 3:1).
* Tests: `tools/focus.mjs` tabs through pages and measures every focus indicator against what surrounds it (3:1, WCAG 1.4.11); it runs on five pages in Calm light and Ember dark next to axe. Docs: the focus audit page from the design kit.

## 0.0.25 (table cells, required marker, docs polish)

breaking: none.

* Fixed: the actions cell of `<xo-table>` was `display: flex`, so it stopped being a table cell (its row border was missing, rows misaligned); it is a cell again.
* Fixed: `.xo-table` is positioned, so a visually hidden label in a header cell cannot widen the page.
* Added: a generated field that must be filled in shows a `*` after its label (`.xo-field` with a `required` control).
* Docs site: the design kit's polish round 1 (no sideways scroll on a phone, slim mobile header, print styles, fluid home), the Standard, All controls and Icons pages generated from the kit, placeholders from `xoong.hints.json`, topics as badges, an icon on the Save button; tests: no page scrolls sideways at 390px.

## 0.0.24 (nullable fields, base-relative links)

breaking: none (`base-links` is opt-in; the nullable change only affects schemas that list a nullable property as required or set `emptyAs: "null"`).

* Fixed: a field the person never touched is empty like any other: with `emptyAs: "null"` it is sent as `null` instead of being left out (an object that was never created still sends nothing).
* Fixed: a nullable property that the schema lists as required (zod `.nullable()`) may be left empty: the control is not `required`, the form does not block, and the request carries `null` for it (the key must be there).
* Added: `<xo-router base-links>`: a root-relative link inside the router (`href="/users"`) is relative to the base, so the same screens mount under any base; the `href` is rewritten after each navigation (hover and "open in a new tab" show the real address) and a link added later is resolved on click. `rel="external"` or a `target` leave the app.

## 0.0.23 (control scale, brand shell)

breaking: none.

* Added: control scale and state tokens with neutral defaults in `xoong.css`: `--xo-control-height` (-sm, -lg), `--xo-control-padding`, `--xo-control-gap`, `--xo-touch`, `--xo-field-gap`, `--xo-icon`, `--xo-shadow-pop`, `--xo-color-accent-soft`, `--xo-color-subtle`, `--xo-color-success`, `--xo-color-warning`, `--xo-color-inverse`, `--xo-color-inverse-text`; buttons, fields and selects use the height scale; the focus ring is 3px. See docs/styling.md.
* Added: `data-state="playing|paused"` on the carousel's pause button, for themes that draw icons.
* Docs site: the design kit's fluid shell (navigation, content, "On this page" rail generated from the h2 headings), one Copy icon button per example, the standard component look (`components.css`, `standard.css`, `icons.css` as CSS masks), code blocks reachable by keyboard.

## 0.0.22 (states, refresh, control border)

breaking: none.

* Added: `xo-refresh` on a button inside an `<xo-view>` fetches the view's data again ("Try again" after an error, a refresh button).
* Added: `--xo-color-control-border` (3:1 against the page, WCAG 1.4.11) for the edge of buttons, fields, the combobox box and the rich text box; `--xo-color-border` stays the soft divider colour.
* Fixed: `<xo-table>`'s empty content no longer shows after a failed request.
* Docs site: loading, empty and error states, the mobile Menu disclosure, a 404 page, a social card per section, the focus ring and selected tab on Ember Deep (3:1), and the carousel in the brand (arrows at the sides, a pill for the current dot, thumbnails).

## 0.0.21 (accessibility checks with axe-core)

breaking: none.

* Added: axe-core (dev dependency, `tools/axe.mjs`) runs over every docs page in Calm and Ember, light and dark, and over open states (menus, dialogs, confirm, the rich text More menu, a form with validation errors and a toast) under the strict CSP. Zero violations are required.
* Fixed (found by axe): the rich text More menu gave toggles `aria-pressed` on `menuitem`s; they are now `menuitemcheckbox` with `aria-checked`. Toolbar symbols (`1.`, `B`) are drawn by CSS from `data-face`, so the accessible name is the caption alone (WCAG 2.5.3).
* Fixed: the rich text box showed an outline when a toolbar button had the focus as well as the button's own; the box ring now shows only while the editor has the focus.
* Docs site: Controls is a group with a page each (overview, tabs, menu and tooltip, combobox and tags, carousel, your own control); contrast of muted text and code comments raised to 4.5:1.

## 0.0.20 (one cache key per query)

breaking: none.

* Fixed: query params are keyed by their text in the URL, so `{ offset: 1 }` and `{ offset: '1' }` (a number from code, a string from the page URL) are one query: `client.seed`, `query()` and views find the same entry.

## 0.0.19 (carousel)

breaking: none.

* Added: `<xo-carousel>` in `@xoong/controls` (also `@xoong/controls/carousel`; each control now has its own entry point). Slides in a scroll container with CSS scroll snap, the WAI-ARIA carousel pattern, `items` (several at a time, fractional to peek, `--xo-carousel-items` in CSS), `dots` (or thumbnails from `data-thumb`), `counter`, `no-arrows`, `loop`, `autoplay` (pause button, pause on hover and focus, off under reduced motion), slides out of view are `inert`, slides from `xo-each` in an `xo-view`. Covers cards, banners, testimonials, peek sliders and galleries; crossfade, 3D, cloned endless loops and logo tickers are not included on purpose.
* Controls size budget raised 7 to 9.5 KB for it.

## 0.0.18 (building blocks for widget packages)

breaking: none.

* Added: `style:--x=${...}` / `style:width=${...}` in `html` templates (CSS object model, strict-CSP safe; null removes).
* Added: `await dialog.open()` on `<xo-dialog>` resolves with the `returnValue`; `xo-close value="..."` and `close(value)` set it.
* Added: `this.ready()` on `XoElement` (children can be read) and the `xo-form-ready` event (`detail: { model }`).
* Docs: "Building elements for your own package" in `docs/controls.md` (props are attribute to property, package texts with `addMessages`, tooling).

## 0.0.17 (cache seeding)

breaking: none.

* Added: `client.seed(operation, params, data)` puts data the server already has into the cache as if the GET had run (entities shared, no request until stale), for a page whose server embeds its first data.
* Docs: "One client, one place for paths and settings" in `docs/data-layer.md`.

## 0.0.16 (brand site, choice menu)

breaking: none.

* Added: a choice menu. `<xo-menu value="calm">` with items that have a `value` makes them `menuitemradio` with `aria-checked` (a check mark in the default style); choosing one sets the menu's `value` attribute and fires `xo-menu-select` with `{ value }`.
* Docs site: rebuilt in the xoong brand (Calm and Ember palettes as token overrides on the `--xo-*` tokens, the mark as inline SVG that follows the palette, a Home page, a Brand page with downloads in `site/brand/`, a palette menu made with `<xo-menu>`). The site uses xoong's own elements for tabs, menu, tooltip, tables, dialog and toast.

## 0.0.15 (docs site, array change event)

breaking: none.

* Added: a bubbling `xo-array-change` event on the form with `detail: { path, op: 'add' | 'remove' | 'move', from, to }`, fired for the add, remove and move buttons, a drag reorder and code (`model.append`, `removeAt`, `moveItem`); `model.onArrayChange(fn)` is the same for code. For UIs that keep a selected row.

* Docs site: nine pages (overview, install, how it works, data and tables, forms, controls, rich text, styling, live demo) with side navigation, code tabs (made with `<xo-tabs>`, highlighted when the pages are generated, Copy buttons) and live examples that run on an in-page fake API (`configure({ fetch })`). Pages are generated by `npm run site` from `tools/site/pages.mjs`; a test fails when they drift.
* Fixed: `<xo-tabs>` inside an `<xo-view>` got two tab lists when the view cloned already-built tabs; the build now starts over on a copy.
* Fixed: a generated form's submit button lost its accent style after a form-level error was shown (styled by `:last-child`); it is now `.xo-submit`.
* Fixed: after a successful create the emptied form showed its required errors again, and the summary of an earlier failed attempt stayed under it; the form starts clean and the summary goes with the next attempt (`data-xo-summary`).

## 0.0.14 (richtext image insert under strict CSP)

breaking: none.

* Fixed: inserting an image no longer goes through `execCommand`, so Chromium does not copy a `style=""` attribute that a strict CSP reports (`style-src-attr`). The image is inserted with a Range; with the caret in a heading it lands in a paragraph of its own after the heading.

## 0.0.13 (control baseline)

breaking: none.

* Fixed: a custom control prefilled by the form binder (a record on open, a live refresh, a saved value) now counts the value as its baseline: `control.dirty` and `data-dirty` stay false until the person edits, in step with `$form.dirty`.

## 0.0.12 (form width token, richtext toolbar sizes)

breaking: none for markup. The default `@xoong/richtext` toolbar changed (new tools and order: `undo redo style bold italic underline ul ol quote link image`); set `tools` to keep a previous set.

* `--xo-form-max-width` (default 28rem) replaces the fixed `max-width` of `.xo-form`; `none` lifts it. Nothing else in `xoong.css` fixes the width of the content area.
* `<xo-richtext>`: two toolbar sizes chosen by the editor's own width (Full from 580px, Compact with a More menu below; `toolbar="full|compact"` forces one, never wraps or scrolls sideways), new Underline (`u` is allowed in the output) and Text style (Paragraph, Heading 2, Heading 3, Mixed) tools, and `expand()`/`collapse()` with `xo-richtext-expand` and `xo-richtext-done` to edit in a 960px dialog (the whole screen under 768px). The default tool order is now `undo redo style bold italic underline ul ol quote link image`. The `@xoong/richtext` size budget is raised from 6 to 8.5 KB for this.

## 0.0.11 (late-defined controls, reordering)

breaking: none.

* Array editors in forms: after Move up/down the focus stays on the moved row's button; after Remove it goes to the neighbouring row or the add button; `xo-drag="blocks[{$index}]"` on a handle drags a row onto another row of the same list (the generated form draws a handle). The `@xoong/data` size budget is raised from 15.5 to 16.5 KB for this.

* Fixed: a custom control used before its element is defined (a route rendered before a lazy widget loaded). The form binder now binds it once the browser upgrades it, a `value` set before the upgrade becomes the start value instead of hiding the accessor, and `<xo-combobox>` keeps `options` and `schema` set early.

## 0.0.10 (@xoong/richtext)

breaking: none. New package `@xoong/richtext` (add its tarball and override from consume.json).

* New package `@xoong/richtext` (zero dependencies besides core): `<xo-richtext>`, a sanitised-HTML rich text control (accessible toolbar, bold, italic, h2, lists, quote, links limited to http, https, mailto and tel, undo and redo, sanitised paste and drop, the cancelable `xo-pick-media` hook for images) and the exported `sanitizeHtml()` for the server side. Docs: docs/richtext.md. Tested in happy-dom and in Chromium, Firefox and WebKit.

## 0.0.9 (@xoong/controls)

breaking: none. New package `@xoong/controls` (add its tarball and override from consume.json).

* New package `@xoong/controls` (zero dependencies besides core): `<xo-tabs>` (ARIA tabs, keyboard, `xo-reveal` selects the tab of an invalid field, `data-invalid` marker), `<xo-menu>` (menu button pattern, Popover API top layer, type-ahead), `xo-tooltip` (hover and focus, dismissible, hoverable), `<xo-combobox>` (filterable single or multiple choice with chips, `creatable`, `remote`, options from `<option>`, JavaScript or the schema enum) and `<xo-tags>`; optional `controls.css`. Docs: docs/controls.md.
* `<xo-form>`: a `widget` hint that is a tag name now replaces the editor of an array, object or union node too (a custom control owns the whole value). Tested in happy-dom and in Chromium, Firefox and WebKit.
* `xoong dev` and `xoong build` find `@xoong/i18n` and `@xoong/controls` without configuration.

## 0.0.8 (binder revert on edit forms)

breaking: none.

* Fixed: on an edit form (record with a stored value) typing in a custom `XoControl` was still reverted: the binder's first write set the control inside its effect, which subscribed the effect to the control's own signals. The whole write and the error display now run untracked.

* `site/`: the end-user documentation site (home, install, how it works, a live demo table), built with `xoong build`; `.github/workflows/pages.yml` deploys it to GitHub Pages (manual run until Pages is enabled).
* Fixed: `xoong build` read `href="src/app.css"` (a relative URL without `./`) in HTML and `url(img.png)` in CSS as a package name and left it unresolved.

* `npm run lint` (oxlint, rule `no-shadow`) runs in CI; nine shadowed names renamed.

## 0.0.7 (confirm regression, symlinked packages)

breaking: none.

### Fixed
* `@xoong/ui`: `confirm()` threw `text is not a function` (a local variable hid the imported `text`), so `xo-confirm` and the dirty-form leave question never opened. Real-browser test added; a source test now fails when a declaration reuses the name of an import (`no-shadow` class).
* `xoong build`: an app inside the package it consumes (`"rainlet": "file:.."`, workspaces) keeps its pages at the site root instead of under `/@pkg/...`; the root and output folder are compared by real path.

## 0.0.6 (custom controls, inline unions, config packages)

breaking: none.

* `xoong.config.json` `"packages": [...]`: dev server and `xoong build` serve and resolve installed packages beyond xoong's own (exports maps with wildcards and subpaths, `./server` skipped).
* Unions whose members are inline objects are told apart by the fixed value of the tag; a union that cannot be told apart is reported at sync as `XO161` (was silently free-form).
* Fixed: `userInput()` of a custom `XoControl` in a form never reached the form model (the binder reverted the control before the `input` event). Docs for widget authors in docs/admin.md.
* Generated array rows have a numbered title (`.xo-row-title`) with the variant; two-letter child names are drawn as language codes (`EN`, `VI`).

## 0.0.5 (arrays, unions, generated forms, i18n)

breaking: none for markup. `xoong build` and `xoong check` are stricter: unknown `build` options are refused, `filters` accept `name:Label`.

### Added
* Forms: arrays and unions (`xo-add`, `xo-remove`, `xo-move`, `xo-if="path=value"`), nested objects, `<xo-form op="...">` draws every field from the request schema with hints (`order`, `group`, `widget`, `hidden`, `emptyAs`, `pruneEmpty`; OpenAPI `x-xoong-widget`, `x-xoong-prune-empty`, `x-xoong-empty-as`, other `x-*` keys reach widgets in `schema.hints`).
* `@xoong/i18n`: ICU-subset catalogs, `xo-t`, `locale` signal, Intl formats, Vietnamese for built-in strings; `xoong i18n extract|check`.
* `setConfirm(fn(message, context))` replaces the confirm and leave dialogs; `confirm()` and `toast.show()` exported from `@xoong/ui`.
* Tests and CI run in Firefox and WebKit as well (`npm run test:browsers`).

### Fixed
* `xoong build` ignores its own output folder and validates its options; `xoong --help` exits before any work.

## 0.0.4 (forms, list state, build)

### Added
* `@xoong/forms`: the schema-driven form model (draft, baseline, per-path state, rules by path incl. async, server errors, payload normalisation) and the
  DOM binder every `<form xo-submit>` with a request schema now uses (ADR-0009). `xoong sync` writes `bodySchema` (request schemas) and hint fields.
* `<xo-view url-params>`, `aria-current` on matching `xo-param` buttons, `xo-selected="ids"` (one request), `xo-with`, `xo-confirm` (native dialog),
  `xo-notice` toasts with actions, dirty-form leave guard (`xo-guard`), `{value | format}` formats and `localized`, table empty state, labels, range, page size.
* `xoong build`: static output for strict-CSP hosting (docs/security.md), tested under `default-src 'none'; script-src 'self'; style-src 'self'`.
* ADR-0010 (internationalization) accepted; implementation follows.

### Changed
* The shell (`xo-admin`) works through the router's wrapper elements; `xo-toast` has an error region (`role="alert"`) and a notice region (`role="status"`).
* Filter boxes in `<xo-table>`: the label is the placeholder and the accessible name (was "Filter by x").

## 0.0.3 (router)

### Fixed (after the tag, in the next drop)
* A route view (`p-id=":id"`) in prerendered content no longer starts before the router; prerendered router pages take over without duplicating content; the router no longer needs browser globals (works in `@xoong/ssr`); `xoong render --url`; route `description`.

### Added
* `@xoong/ui`: `<xo-router>`, a declarative History-API router (routes, nested layouts, `p-id=":id"`, link interception, `aria-current`, guards, leave veto, 404, base path) and the `router` object. ADR-0008. New attributes: `xo-route`, `xo-layout`, `xo-outlet`. `xoong check` rules XO260-XO263. Nothing shipped earlier changed.

## 0.0.2 (first drop for other projects, private)

Everything below, as of this version. All packages carry the same version. Install by tarball (see docs/consuming.md); nothing is published to npm.

### Added
* `@xoong/core`: signals, `html` templates, Light DOM custom elements.
* `@xoong/data`: OpenAPI-driven client, auto cache and invalidation, entity store with replace/merge rules, eviction and
  cancellation, `derived`, server-sent events, `<xo-view>` with `xo-each`, `xo-if`, `xo-click`, `xo-submit`, `xo-param`;
  hints for `unwrap`, idempotency keys, composite ids; multipart bodies, event streams and untagged unions detected;
  typed client `createClient<Operations>()`.
* `@xoong/cli`: `sync`, `doctor`, `check` (HTML, JavaScript, TypeScript), `new` (`--link` for unpublished packages), `dev`;
  editor data `xoong.html-data.json`.
* `@xoong/server`: portable `(Request) => Response` dev handler (static files, proxy, TypeScript stripping, import map).
* `@xoong/test`: `mount`, `mockApi`, live-event delivery on Vitest.
* `@xoong/ui`: `xoong.css`, `<xo-table>`, `<xo-form>`, `<xo-dialog>`, `<xo-toast>`.
* `@xoong/core`: `XoControl`, a base class for form-associated custom controls (value in FormData, constraint validation, reset, fieldset,
  `dirty` / `touched` / `pristine` / `valid` signals). `xoong browser-support` matrix documented in docs/browser-support.md.
* `tools/pack.mjs`: tarballs of every package and a `consume.json`, so another project can use a checkout without npm publishing.
* `xoong`: the umbrella package: one install and import name for core, data, the admin set and the `xoong` command.
* `@xoong/mcp`: MCP server (`get_spec`, `list_operations`, `check`, `explain_error`, `search_docs`).
