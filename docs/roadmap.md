# Roadmap

The version stays `0.x` until at least three real projects run xoong in
production. Dates are intentionally absent; milestones are done when their exit
criteria pass.

| Milestone | Scope | Exit criteria |
|---|---|---|
| **0.1 Core** | Signals, base element, declarative attributes, template, `xoong.css` tokens | A small site runs with no build step; bundle of `core` stays within the size budget |
| **0.2 Data basics** (+ multipart uploads, `unwrap` hint) | `xoong sync`, typed client, auto cache, mutations, error normalization, `xoong dev` with proxy and `.ts` type stripping, `@xoong/test` + Vitest | A full CRUD screen exists with zero hand-written HTTP code, and has a passing screen test |
| **0.3 Shared data** | Entity store, `derived`, router, union/expandable entities (**done** for tagged and `X | deleted_X` unions; untagged unions need hints), composite ids | Two screens share data with one request, verified by test; `XO160` findings on the real corpus drop to zero for supported shapes |
| **0.4 Live** | Streaming (SSE), stream gateway | Two browser tabs update each other in real time |
| **0.5 Admin** | `xo-table`, schema-driven `xo-form`, `xo-dialog`, admin layout | A complete admin area built from declarations only |
| **0.6 AI & types** | `llms.txt`, `xoong check` (operations, params, interpolation checked against `api.d.ts`), `createClient<Operations>()`, MCP server | First-attempt correctness measured and published |
| **0.6.x Editor & lint** | HTML custom data for `xo-*`, language server, VS Code extension, ESLint and Stylelint presets (see [editor-integration.md](editor-integration.md)) | Typos in operations and params are underlined in the editor with the same message `xoong check` prints |
| **0.7 SSR & perf** | SSR for public pages, per-tag lazy loading, benchmarks | Published benchmark on a large example site |
| **0.8 Upgrades** | Codemod framework, deprecation policy in tooling | A breaking change ships with an automated migration |
| **1.0** | Three production projects, API frozen | Stability promise published |

## Recent decisions (implemented; each Status line says what differs)

| Decision | Scope | Milestone it serves |
|---|---|---|
| [ADR-0018](decisions/0018-other-api-descriptions.md) | Postman, HAR and annotated Protobuf converted to OpenAPI before sync; `xoong convert`; MCP `convert_api` | 0.2 Data basics (a start without OpenAPI) |
| [ADR-0019](decisions/0019-request-time-rendering.md) | Request-time rendering in workers, path params, data in `<title>`/`<meta>`, streamed answers | 0.7 SSR |
| [ADR-0020](decisions/0020-cache-from-the-contract.md) | Page cache tagged by API paths, invalidated by the client cache's rule; `Cache-Control`, `ETag`, stale-while-revalidate | 0.7 SSR |
| [ADR-0021](decisions/0021-navigation-from-the-platform.md) | Speculation rules in builds, view transitions in `<xo-router>`, live reload in `xoong dev` | 0.7 perf |
| [ADR-0022](decisions/0022-runtime-primitives-and-widgets.md) | `this.signal`, responsive settings from CSS custom properties, `xo-inview`, one frame loop, `--xo-scrollbar-width`, the widgets recipe | 0.7 perf (per-tag lazy loading) |
| [ADR-0023](decisions/0023-auth-from-security-schemes.md) | `@xoong/auth`: cookie, bearer and OAuth PKCE sign-in from the security schemes, one shared refresh, `auth` on routes | Real apps |
| [ADR-0024](decisions/0024-xo-can.md) | `xo-can`: show an action only when the person may call its operation (scopes or a permissions operation) | Real apps |
| [ADR-0025](decisions/0025-offline.md) | `@xoong/offline`: service worker from the build, cached safe reads, a queue of idempotent writes | Real apps |
| [ADR-0026](decisions/0026-mock-backend-from-any-document.md) | `xoong mock`: a model inferred from any document, seeded, on the dev backend's SQLite; multi-file `load()` | 0.2 Data basics (a start without a backend) |
| [ADR-0027](decisions/0027-codemods.md) | Codemods per breaking change, `xoong upgrade`, the changelog rule | 0.8 Upgrades |
| [ADR-0028](decisions/0028-generate-screens.md) | `xoong generate`: list, detail, new and edit screens per resource; `xoong new` uses it | 0.5 Admin (a whole app from the document) |
| [ADR-0029](decisions/0029-deploy-adapters.md) | Deploy adapters: `xoong build --target` (static, node, bun, deno, cloudflare, vercel), one subpath of `@xoong/server` per host | Real apps (a first deploy) |
| [ADR-0030](decisions/0030-observe.md) | `@xoong/observe`: Web Vitals, JavaScript errors and API problems sent to one endpoint of the app, no dependency | Real apps (knowing when it is slow or broken) |
| [ADR-0031](decisions/0031-table-export.md) | CSV export from `<xo-table export>`: all pages with the current filters and sort, or the ticked rows; a server export when hinted | 0.5 Admin (export to a spreadsheet) |
| [ADR-0032](decisions/0032-render-on-vercel-and-in-process-data.md) | Rendering on Vercel Functions with the app's own data in-process (`dataApi`, `vercelSSR`, `redirects`) | Real apps (a public content site) |
| [ADR-0033](decisions/0033-cdn-cache-headers-and-purge.md) | `s-maxage`, cache tags and a purge hook for CDNs | Real apps |
| [ADR-0034](decisions/0034-sitemap-and-robots.md) | `sitemap.xml` with an index past 50,000 URLs, `robots.txt`, at build time and as routes | Real apps |
| [ADR-0035](decisions/0035-page-url-pattern.md) | `<meta name="xo-pattern">`: a page names its own URL for check, render and the browser | Real apps |

## Next (no decision written yet)

Ordered by what a real app needs first. Each gets an ADR when it is picked up.

| Item | What | Where it would live |
|---|---|---|
| Resumable uploads | tus protocol, client-side image resizing, progress | `@xoong/data` (multipart exists) |
| `@xoong/content` | Markdown pages and collections for marketing pages, blogs and docs, prerendered | New package (build time only) |
| Stream gateway | Already planned in server.md section 4 | `@xoong/server` |
| `xoong mock --chaos` | Latency and failure injection | `@xoong/cli` |
| HAR recording in `xoong dev` | The proxy writes the HAR that ADR-0018 converts | `@xoong/cli` |
| CDN purge on invalidation | ADR-0020 tags sent to a CDN's purge API | `@xoong/server` |
| Theme presets | More presets in the brand kit for the theme builder | `design/brand-kit` |
| App studio | A visual start for a whole app (phase 2 runs `xoong generate`); see [research/app-studio.md](research/app-studio.md) | `@xoong/cli` (`xoong studio`) |

Low priority, recipes rather than packages: charts beyond `xo-chart`, maps, text and scroll effects (the widgets recipe of ADR-0022), Excel and PDF export, GraphQL (needs its own ADR first).

## Backlog (no milestone yet)

* Swagger 2.0: built-in basic conversion is done (`packages/cli/src/swagger2.js`); `swagger2openapi` remains the answer for exotic documents.
* WebSocket transport, optimistic updates.
* **Documentation site for end users** (before going public, see issue "Documentation site"): install, how it works, live demo pages. Built with xoong itself (static pages through `xoong build`, prerendered with `@xoong/ssr`), so the site is the first public proof of the framework.

## Where we are

| Milestone | State |
|---|---|
| 0.1 Core | Done (`xoong.css` tokens ship in `@xoong/ui`) |
| 0.2 Data basics | Done (sync, cache, mutations, errors, `xoong dev` with proxy and `.ts`, `@xoong/test`); `unwrap` hint, idempotency keys, multipart and declarative POST streaming done (data-layer.md section 12) |
| 0.3 Shared data | Entity store, `derived`, unions, composite ids and untagged unions (by a unique required property) done; router open |
| 0.4 Live | SSE client done and tested end to end; stream gateway open |
| 0.5 Admin | Done in `@xoong/ui`, `@xoong/forms`, `@xoong/i18n` and `examples/admin` ([admin.md](admin.md)): `xoong.css`, `xo-table` (sort, paging, filters, selection, bulk actions, empty state), schema-driven `xo-form` (nested objects, arrays, unions, hints), `xo-dialog`, toasts, confirm, router, i18n. Open: custom table cells, editable cells |
| 0.5.x Controls | Done: `@xoong/controls` (`xo-tabs`, `xo-menu`, `xo-tooltip`, `xo-combobox`, `xo-tags`, [controls.md](controls.md)) and `@xoong/richtext` ([richtext.md](richtext.md)), tested in Chromium, Firefox and WebKit. Open: axe-core accessibility checks (needs a dev dependency) |
| 0.6 AI & types | `llms.txt`, `xoong check` (HTML), `xoong doctor`, MCP server (first version), typed client and JS/TS checks and the benchmark harness (first small measurement) done |
| 0.6.x Editor & lint | HTML custom data and a first language server (`@xoong/lsp`) done; VS Code extension, lint presets designed only |
| 0.7 SSR & perf | Prerendering done in `@xoong/ssr` (docs/server.md section 3); per-tag lazy loading and benchmarks open |
| 0.8+ | Not started |

The router (`<xo-router>`) shipped with the 0.5 Admin work (ADR-0008), together with `XoControl`, the schema-driven form model (ADR-0009) and i18n (ADR-0010). The business parts of an admin (media library, block editor, shell theme) belong to the application on top of these pieces.

## Dogfooding

Each milestone is exercised first on the author's own projects. Public
announcement happens only after 0.5 so that feedback is about a usable product.

## Size and quality budgets (to be set in 0.1)

* `core` + `data` gzip budget (target: single-digit KB).
* Zero runtime dependencies (enforced in CI).
* No unexplained public API additions: every addition updates `llms.txt` and
  needs a justification against the design principles.
