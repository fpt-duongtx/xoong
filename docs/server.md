# Server (optional)

Status: **static, proxy, TypeScript stripping, import map and `xoong dev` are implemented** (tested,
including a real-browser end-to-end test). **Prerendering and request-time rendering (`@xoong/ssr`) with a page cache are implemented; the stream gateway is planned.** Package: `@xoong/server`.

A xoong app can run with **no server at all** (static files, direct calls to
your backend). The server package adds four opt-in capabilities.

## Design constraints

* One handler with the web-standard signature `(Request) => Response`.
  It runs on Node, Deno, Bun, Cloudflare Workers, or behind Express/Nginx.
  No dependency on a specific Node version.
* No API routes and no business logic. The backend stays yours.
* Each capability is enabled separately.

```js
// Portable core: no Node imports. File access is injected.
import { createHandler } from '@xoong/server'

const handler = createHandler({
  files: async (path) => /* { body, type? } | null */ null,   // where files come from
  proxy: { '/api': 'https://backend.internal' },              // prefix -> upstream origin
  packages: { '@xoong/core': { prefix: '/@xoong/core', exports: { '.': './src/index.js' } } }, // import map
  transform: { '.ts': (code, path) => stripTypes(code) },     // by extension
})
```

**Other hosts.** `@xoong/server/cloudflare`, `/bun`, `/deno` and `/vercel` do the same for their host, and `xoong build --target` writes the entry and configuration ([docs/deploying.md](deploying.md)).

On Node, `@xoong/server/node` provides the adapters (`nodeFiles(root)`, `stripTypes`, `createDevHandler`,
`serve(handler, { port })`). `xoong dev` wires them together and reads `xoong.config.json`:

```json
{ "port": 5173, "proxy": { "/api": "http://localhost:8080" }, "spa": false }
```

## 1. Static and dev

`xoong dev` serves the project folder, the installed `@xoong/*` packages (with an import map injected
into HTML pages that have none) and strips TypeScript types from `.ts` files on request (erasable syntax
only; the transform keeps line and column positions). Import local TypeScript with the `.ts` extension.
Not done yet: SCSS compilation.

**Live reload.** Every HTML page the dev server sends gets one small module (before `</head>`) that listens on `/_xoong/reload` (server-sent events). Save a
`.css` file and the `<link>` is swapped in place, with no reload; save anything else in the project and the page reloads. With `--model`, a change of the model file runs
the generator and `sync` first, then reloads; a model that does not apply is shown as an overlay with the doctor message (it closes by itself at the next change that works),
and the last good model keeps running. It is not HMR: module state is not kept (the light DOM and the URL hold the state worth keeping). `node_modules`, `dist`,
`generated`, dot-folders other than `.xoong`, database files and `.tmp` files never trigger it. A JSON file store the backend writes is a source change unless it is listed: `"reload": { "ignore": ["data/**"] }` in `xoong.config.json` (same globs as `--exclude`). A proxied path is not touched. `--no-reload` (or `"reload": false` in `xoong.config.json`)
turns it off; `xoong build` never writes the module ([ADR-0021](decisions/0021-navigation-from-the-platform.md)).

`--base /admin` (or `"base": "/admin"` in `xoong.config.json`) is the same prefix as `xoong build --base`. The injected import map, root-absolute `script`/`link` URLs, root-absolute CSS `url()` and `@import`, and root-absolute import specifiers are prefixed with it. A request whose path still starts with the prefix is served from the project root, so it works both when the dev server is opened at `/admin/...` and when a reverse proxy has already stripped the prefix. `X-Forwarded-Prefix` overrides `--base` for that request when the header is a safe path (`/admin`, not a scheme, `..` or `//`). `<a href>` is not rewritten.

`allowedHosts` accepts a host name, or `"*"` to turn the host check off (a LAN preview whose `Host` is not the bind address). `X-Forwarded-Host` is not trusted in place of `Host`. `"*"` also removes the protection against DNS rebinding, so use it only on a trusted network, never on a machine that holds anything private. `X-Forwarded-Prefix` is honoured when it is a safe path; run the dev server behind a proxy you trust, because any client that can reach it can set the header.

**Your own packages.** A package that ships browser code (a component library, a theme) is named in `xoong.config.json`:
`{ "packages": ["rainlet"] }`. `xoong dev` and `xoong build` then serve it under `/@rainlet/...` (scoped names keep their scope: `/@acme/ui/...`)
and resolve `import 'rainlet'` and `import 'rainlet/widgets/slug'` through its `exports` map the way Node does: conditions (`browser`, `import`, `default`),
subpaths such as `"./theme.css"` (usable as `<link href="/@rainlet/theme.css">`), and wildcards (`"./widgets/*": "./src/widgets/*.js"`, so import `rainlet/widgets/slug`
without the extension). Entries under `./server` are Node-only and never served. The package must be installed (`node_modules`) and import only relative files or xoong packages.

The installed `@xoong/*` packages (core, data, forms, i18n, icons, controls, richtext, ui, xoong) need no entry: they are served under `/@xoong/<name>/...` and the build copies only the files a page reaches. A `<link rel="stylesheet" href="/@xoong/icons/icons.css">` is enough to ship the icon stylesheet; a package nothing imports or links (for example `@xoong/i18n` in an app that never imports it) is not in `dist`, which is as it should be. When a page uses `xi` classes and the build contains no stylesheet that defines `.xi`, it warns and names the `<link>` to add.

## 2. Proxy

* Removes CORS pain in development and production.
* Matches whole path segments (`/api` does not match `/apix`), longest prefix first; redirects are not followed.
* Streams bodies both ways, so server-sent events pass through unbuffered, and closing the browser tab
  stops the upstream read.
* Drops hop-by-hop headers and adds `x-forwarded-host/proto`; an unreachable upstream answers 502 with the reason.
* Planned: credential injection and refresh, retry and timeout policy.

## 3. SSR: prerendering and request-time rendering

`@xoong/ssr` renders a page with its data by running **the same `<xo-view>` runtime** on a DOM from happy-dom, so the syntax has
one implementation. Because the output is Light DOM, there is **no hydration step** and no mismatch class of bugs: every
top-level `<xo-view>` keeps its original markup in a `<template data-xo-template>`, and when the browser starts the view it
renders again from that template. The rendered rows are only the first paint (and what crawlers and no-JavaScript visitors see).

There are two modes with one renderer: **at build time** (`xoong render`, public pages) and **at request time** (`@xoong/server`, pages that depend on the visitor or on a URL parameter, [ADR-0019](decisions/0019-request-time-rendering.md)).

### Build time

```bash
xoong render index.html --api http://localhost:8080 --out dist/index.html     # needs @xoong/ssr
xoong render product.html --api http://localhost:8080 --pattern '/products/:id' --routes routes.json --out dist
xoong render product.html --api http://localhost:8080 --pattern '/products/:id' --from-operation listProducts --param id --out dist
```

`--routes` is a JSON list of URLs (`["/products/1", "/products/2"]`); `--from-operation` asks the API for them (a list operation: every row's `--param` field fills `:id`, pages of `limit`/`offset` are followed). `--out` is then a folder, and `/products/7` is written to `products/7/index.html`.

```js
import { renderPage } from '@xoong/ssr';
const html = await renderPage(pageHtml, { operations, baseUrl: 'http://backend', headers: () => ({}), url: 'http://site/products/7', pattern: '/products/:id' });
```

* **Path parameters:** `p-id=":id"` takes its value from the URL when you pass the page's `pattern` (and `url`), in both modes, with or without an `<xo-router>` (a router's own routes work as before).
* **Routers and SEO:** `--url` / `url` renders the route of that URL when the page has an `<xo-router>`; see docs/admin.md ("SEO and prerendering").
* **Title and meta from data:** `<title xo-from="product">{name} · Shop</title>` and `<meta name="description" xo-from="product" content="{summary}">` use the data of the view with `id="product"` (a top-level view of the page; not inside a router route). The renderer resolves them after the views loaded and keeps the source in `data-xo-source`. If the view failed, the placeholders are dropped. The router does not update them on navigation yet.
* The first call of `renderPage` installs `window`, `document` and friends on `globalThis` for the rest of the process: use it in a build script or a dedicated process. A server uses `createRenderer` (below), which keeps the DOM in worker threads.
* A page whose API calls fail still renders (its `$error` branches show). Pass `failOnError: true` to make that an error (it carries
  `.errors`), or `onError` to observe the failures.
* Pages of one process render one after another. A page whose data does not load within `timeoutMs` (default 10 s) fails with a clear error instead of rendering half.
* Scripts and stylesheets of the page are neither run nor fetched during rendering.
* Not done: rendering `live` views' first stream state, and updating `xo-from` metadata in the router.
* Verified in real Chromium: the prerendered admin page shows its rows with JavaScript disabled, and with JavaScript the view takes
  over without duplicated rows, with working actions and no errors.

### Request time

```js
import { createHandler } from '@xoong/server';
import { nodeRender, serve } from '@xoong/server/node';

const handler = createHandler({
  files, proxy: { '/api': 'http://backend' },
  render: await nodeRender({
    operations,                       // .xoong/operations.json
    baseUrl: 'http://backend',        // where the server reaches the API
    pages: ['/account', '/products/:id'],
    forward: ['cookie'],              // the only request headers the API sees; none when empty
    workers: 2, timeoutMs: 3000,
  }),
});
```

* **Isolation.** `createRenderer({ operations, baseUrl, workers, timeoutMs })` (from `@xoong/ssr`) owns a pool of `worker_threads`, each with its own happy-dom window, one render at a time. DOM globals never touch the server's process, and two visitors never share a DOM or credentials. The default is the number of CPUs minus one workers. The handler itself stays a Web `(Request) => Response`; the renderer is injected (`render.renderer`), and `nodeRender` is the Node way to make it.
* **Which pages.** `pages` is a list of path patterns (`'/products/:id'`), page objects `{ path, file, cache, stream }`, or a function `(request) => boolean | { file, cache, stream }`. The page's HTML is `file`, else `<path>.html`, `<path>/index.html`, then `/index.html` (a router page). Any other request is a static file as before.
* **Credentials are a list.** `forward` names the request headers passed to the API (`['cookie', 'authorization']`). Nothing else is sent. See [security.md](security.md#rendering-with-the-visitors-credentials).
* **Status.** The page answers 404 or 401 when its primary view (`xo-primary`, or the only view) does; other failures render the `$error` branch with 200.
* **Timeout and failure.** A render that exceeds `timeoutMs` (default 3 s) or fails is replaced by the client-rendered page, with `Server-Timing: xo-render;desc="timeout"` (or `"error"`) and `Cache-Control: no-store`. The page always works, only later.
* **Streaming.** A page with `stream: true` sends `<head>` as soon as the document is read and the body when the data is in, so the browser loads CSS and modules while the API answers. The status is then always 200 (the headers are gone), so use it for pages that do not need to answer 404 or 401. A head that needs data (`xo-from`) or a router page is sent whole. A failure after the head sends the client-rendered body.

### Your own data in the process, redirects, sitemaps

[ADR-0032](decisions/0032-render-on-vercel-and-in-process-data.md), [ADR-0034](decisions/0034-sitemap-and-robots.md), [ADR-0035](decisions/0035-page-url-pattern.md).

```js
import { dataApi } from '@xoong/ssr';
const api = dataApi({ '/days/:date': async ({ params }) => days[params.date] ?? null }, { base: '/api' }); // null: 404

createHandler({
  render: await nodeRender({ operations, baseUrl: '/api', api, pages: [{ file: '/ngay.html' }] }), // the URL comes from <meta name="xo-pattern">
  proxy: { '/api': api },                      // the browser asks the same data: a proxy target may be a function
  redirects: [{ from: '/hom-nay', to: '/ngay/today' }],  // or (url, request) => '/path' | { location, status } | null; 301 by default
  sitemap: { origin: 'https://hom-nay.example', urls: async () => [{ loc: '/ngay/2026-01-05', lastmod: '2026-01-05' }] },
  robots: { disallow: ['/admin'] },
});
```

* **`api`** answers the page's API calls inside the process instead of over HTTP. It is the app's `(Request) => Response`; `dataApi` builds one from `{ '/path/:param': async (ctx) => value }` (`null` is 404, a `Response` is used as it is, a thrown error is a 500 without its message). The functions run on the main thread, the renders in the workers, so keep them to lookups. The contract stays the OpenAPI operations; this is a transport, not a backend inside xoong.
* **`proxy`** takes a function as a target. The request goes to it as it came (prefix included).
* **`redirects`** run first, for GET and HEAD. A location must be a path or an http(s) URL; the query string is kept.
* **`sitemap`** and **`robots`** answer `/sitemap.xml`, `/sitemap-N.xml` (past `maxUrls`, default 50,000) and `/robots.txt`. `urls` is a function returning an array or (async) iterable, or `{ count(), page({ offset, limit }) }`. At build time use `writeSitemaps(dir, options)` from `@xoong/server/node`, or `buildSitemaps` and `robotsTxt` from `@xoong/server`.
* **Concurrency.** `createRenderer` is the isolated mode: one DOM per worker, one render at a time per worker, nothing on the server's `globalThis`; 50 requests at once with different data are tested (`packages/ssr/test/concurrent.test.mjs`). `renderPage` is for build scripts: it installs DOM globals on `globalThis` and queues calls.
* **A page names its URL** with `<meta name="xo-pattern" content="/ngay/:date">`; `pages: [{ file }]` needs no `path`.
* **Head data**: `<title>`, `<meta>`, `<link rel="canonical" href>` and `<script type="application/ld+json">` take `{fields}` of the view named by `xo-from`; the values of a JSON-LD block are JSON-escaped, a canonical, og:* or robots that cannot be filled is left out, `og:url`/`og:image` and the canonical are made absolute with the request's origin, and an error page gets `noindex,follow`.

## 3b. The page cache

[ADR-0020](decisions/0020-cache-from-the-contract.md). Pages are cached by URL, and each entry is tagged with the **API paths its views read**, so nobody writes a tag.

```js
render: await nodeRender({
  operations, baseUrl, pages: ['/products/:id', { path: '/catalogue', cache: { maxAge: 5, staleWhileRevalidate: 60 } }],
  cache: { maxAge: 30, staleWhileRevalidate: 300 },   // the default for pages that do not say
  invalidate: { runImport: ['listProducts'] },        // the same overrides as the browser's `configure({ invalidate })`
  secret: process.env.REVALIDATE_SECRET,
})
```

* **HTTP.** A cacheable page answers `Cache-Control: public, max-age=…, stale-while-revalidate=…` and an `ETag`; `If-None-Match` answers 304. A CDN in front sees ordinary HTTP. `X-Xoong-Cache` says `HIT`, `STALE` or `MISS`.
* **Tags.** While rendering, every GET a view makes is recorded with its path (relative to `baseUrl`) and operationId.
* **Invalidation.** A write that goes through the proxy and gets a 2xx answer makes the entries stale when `pathsOverlap(tag, mutation path)` (`@xoong/data/invalidate`, the browser cache's rule) or when `invalidate` names the tag's operationId. `PATCH /api/products/7` drops the pages that read `/products/7` and `/products`, and keeps `/products/8`.
* **Stale while revalidate.** A stale entry is answered at once and one render per URL runs in the background. A first request, or one past the stale window, waits for the render; concurrent requests share it. A failed background render keeps the old page.
* **Writes that do not pass the proxy** call `POST /_xoong/revalidate` with `Authorization: Bearer <secret>` and `{ "tags": ["/products"] }`, `{ "operation": "updateProduct", "params": { "id": 7 } }` or `{ "all": true }`. Without `secret` the route does not exist.
* **Private pages are never stored.** When `forward` is not empty a page is `Cache-Control: private` (with `Vary` on the forwarded headers) and bypasses the store, whatever its policy says. To cache a page, render it without credentials.
* **The store is a port.** `store` has `get(key)`, `set(key, entry)`, `delete(key)` and `entries()` (each may be async); the default is `memoryStore({ max: 200 })`, a least-recently-used map. Give your own (Redis, a KV store) when several processes serve the site: each process otherwise keeps its own pages and sees only the mutations that pass through it. Entries are `{ html, status, etag, tags, storedAt, stale }`.
* **For a CDN** ([ADR-0033](decisions/0033-cdn-cache-headers-and-purge.md)). `cache: { sMaxAge: 300, staleWhileRevalidate: 86400, store: false }` answers `Cache-Control: public, max-age=0, s-maxage=300, stale-while-revalidate=86400` and keeps nothing in the process (`store: false`): the CDN is the cache. A public page also sends `Cache-Tag` and `Vercel-Cache-Tag` (`route:/ngay/:date` and the API paths it read, at most 64; `tags: false` turns them off). A 404 is shared for 60 seconds at most. `purge: async ({ tags, all }) => {}` is called after a write through the proxy and after `/_xoong/revalidate`; `vercelPurge()` from `@xoong/server/vercel` calls `invalidateByTag` of `@vercel/functions` (install it; not verified without an account). With `store: false` a write names only the path it wrote and the lists above it, not paths below it.
* Not done: the live-stream subscription (`revalidate: { stream }`) and `dist/_xoong/tags.json` from `xoong build`.

## 4. Stream gateway

For backends that cannot emit xoong stream events (the format a backend can emit itself is in [backend-contract.md](backend-contract.md#6-live-updates-optional)):

```mermaid
flowchart LR
  BE["backend<br/>(webhook / queue / DB change)"] --> G["stream gateway"]
  G -- "SSE: patch / upsert / delete" --> C1["client 1"]
  G -- "SSE" --> C2["client 2"]
```

The gateway authenticates clients, filters events by what each client may see,
assigns `version`s and supports `Last-Event-ID` replay. It targets small and
medium deployments; very large fan-out needs dedicated infrastructure.

## Operating it

* Treat the proxy and gateway as security-sensitive: they hold credentials and
  decide visibility.
* All server behaviour is described by one small config file validated by
  `xoong check`.
