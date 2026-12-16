# ADR-0029: Deploy adapters: the one handler on each host

Status: Proposed. Follows [ADR-0019](0019-request-time-rendering.md) (request-time rendering) and [ADR-0020](0020-cache-from-the-contract.md) (the page cache).
Serves the "Next" list of the roadmap (first item).

## Context

`@xoong/server` is one `(Request) => Response` handler with file access injected (`createHandler({ files, proxy, render, ... })`), and
`docs/server.md` says it runs on Node, Deno, Bun and Cloudflare Workers. Only the Node side exists: `@xoong/server/node` has `nodeFiles`,
`serve` and `nodeRender`. On every other host a project writes the glue itself: where the built files come from, how the CSP of
`build-report.json` reaches the response headers, what the SPA fallback is, and which features the host cannot run (request-time rendering
needs `worker_threads` and happy-dom). Each project writes it differently, and the first deploy is where a new user gives up.

`xoong build` already writes a complete static site (`dist/`, `build-report.json` with the CSP, `sw.js` with `--offline`). A static host is
enough for most apps; the handler is needed only for the proxy (no CORS on the backend) and for request-time rendering.

## Decision

**One subpath of `@xoong/server` per host, each a few dozen lines that turn the host's file access and entry signature into `createHandler`.
`xoong build --target <host>` writes the entry file and the host's config next to `dist/`. No dependency on any host's SDK or CLI.**

1. **Targets.**

   | Target | Entry written | Files come from | Rendering at request time |
   |---|---|---|---|
   | `static` (default) | none; `_headers` and `_redirects` (read by Cloudflare Pages and Netlify) | the host | no |
   | `node` | `server.mjs` using `@xoong/server/node` | the disk | yes (`nodeRender`) |
   | `bun` | `server.mjs` using `@xoong/server/bun` (`Bun.serve`, `Bun.file`) | the disk | yes (same worker pool; tested only when Bun is installed) |
   | `deno` | `server.ts` using `@xoong/server/deno` (`Deno.serve`, `Deno.readFile`) | the disk | no (first version) |
   | `cloudflare` | `worker.js` and `wrangler.toml` using `@xoong/server/cloudflare` | the `ASSETS` binding (`env.ASSETS.fetch`) | no |
   | `vercel` | `api/xoong.js` and `vercel.json` using `@xoong/server/vercel` | the platform serves `dist/`; the function handles proxy routes only | no |

2. **The same config for every host.** `xoong.config.json` gets a `deploy` object: `{ "target": "cloudflare", "proxy": { "/api": "https://api.example.com" }, "headers": { ... } }`.
   `spa` and `base` are read from the existing keys. The proxy target of production is not the dev proxy: it is a separate key, and
   `xoong build --target` refuses a `localhost` target.
3. **Headers from the build.** Every target sends the CSP of `build-report.json`, `Cache-Control: no-cache` for HTML and `sw.js`, and long-lived
   immutable caching for hashed assets. The `static` target writes them into `_headers`; the others set them in the handler.
4. **What a host cannot run is refused, not degraded silently.** A `render` option on `cloudflare`, `vercel` or `deno` is an error at build time
   that names the reason and the targets that can do it. (Rendering on Workers needs a DOM that runs there; revisit when one exists without a
   dependency.) The page cache of ADR-0020 works wherever rendering does.
5. **Tests without accounts.** Each adapter is tested with a fake of the host's API (an `ASSETS` object, a `Bun.file` stand-in) through the real
   `createHandler`. Deno and Bun run the same test files in CI only when the binary is installed; a skipped run is visible in the report.
6. **Docs.** `docs/deploying.md`: one section per host with the exact commands of the host's own CLI (`wrangler deploy`, `vercel deploy`,
   `deno deploy`), and a page on the site.

## Consequences

- The first deploy is `xoong build --target cloudflare` and the host's own deploy command.
- Six small files to keep working against hosts that change. The fakes pin what each adapter relies on; a host change that breaks one shows up
  as an issue, not in our CI.
- Not in scope: provisioning (accounts, domains, secrets), a `xoong deploy` command that calls the hosts, edge rendering, AWS Lambda
  (a later target if asked for: the Vercel adapter's shape fits it).
