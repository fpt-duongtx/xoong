# ADR-0029: Deploy adapters: the one handler on each host

Status: Accepted (implemented; the differences are listed below). Follows [ADR-0019](0019-request-time-rendering.md) (request-time rendering) and [ADR-0020](0020-cache-from-the-contract.md) (the page cache).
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

## Differences from the first proposal (as built)

- **Default target.** `xoong build` with no `--target` and no `deploy` object writes nothing more than before, instead of `_headers` and `_redirects`: those files would appear in every existing output. A `deploy` object without a target means `static`.
- **`static` writes inside `dist/`.** The host reads `_headers` and `_redirects` from the folder it publishes, so they cannot sit next to `dist/` like the other entries. They are not in `build-report.json`, and so not in the offline shell.
- **"Hashed assets".** The build does not hash file names, so the immutable rule applies to a name that carries a content hash (`app.3f9a1c7e.js`; 8 or more letters and digits with both kinds, before the extension). Everything else is `no-cache`. `_headers` and `vercel.json` list the files of the build one by one, because neither format has a pattern for it; Cloudflare Pages reads 100 rules at most and the build warns when a site has more.
- **The CSP is written into the entry** (`worker.js`, `server.mjs`, ...) at build time instead of read from `build-report.json` at run time: a Worker cannot read the file. It is regenerated on every build with `--target`.
- **`render` is a `deploy.render` object** (the options of `nodeRender`), not a boolean. `static` refuses it too (a static host serves files only). The operations come from `dist/operations.json` and the revalidation secret from `XOONG_REVALIDATE_SECRET`; a `secret` written in the file is refused.
- **Additions.** `deploy.allowedHosts` (the Host names of the Node server, default any), `deploy.name` (the project name in `wrangler.toml`), `deployHandler` exported from `@xoong/server`, and a warning when `static` has a proxy (Cloudflare Pages does not proxy to another origin).
- **`base`.** The adapters use the `--base` the build used, not the `base` key of `xoong.config.json` (the build never read that key).
- **Not verified.** Bun and Deno run the real binary only where it is installed (neither is in this repository's CI image, so those two tests show as skipped there). That Vercel gives the function the original path of a rewritten request is assumed from its documentation and not tested.
