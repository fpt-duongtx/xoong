# Deploying

Status: **implemented** ([ADR-0029](decisions/0029-deploy-adapters.md)). Packages: `@xoong/cli` (`xoong build --target`) and `@xoong/server` (one subpath per host).

`xoong build` writes a complete static site into `dist/`. Most apps can stop there: upload the folder to any static host.
`--target` also writes what a **host** needs to run the build with the right headers, so the first deploy is one command of xoong and one command of the host.

```bash
npx xoong build --target cloudflare     # dist/, worker.js and wrangler.toml
npx wrangler deploy
```

xoong never calls a host, never needs an account and never depends on a host's tools. It writes files; the host's own command does the deploy.

## What every target does

* Sends the **Content-Security-Policy** of `dist/build-report.json` (the build runs under it, so the host must send it).
* `Cache-Control: no-cache` for HTML pages and `sw.js`, so a new build is used on the next load.
* `Cache-Control: public, max-age=31536000, immutable` for files whose name carries a content hash (`app.3f9a1c7e.js`). The build does not hash names by itself, so
  this applies to files you or your bundler named that way; everything else is revalidated with `no-cache`.
* Starts from the same `spa` key of `xoong.config.json` as `xoong dev`, and from the `--base` of the build.

## The `deploy` settings

All targets read one object in `xoong.config.json`:

```json
{
  "spa": true,
  "deploy": {
    "target": "cloudflare",
    "proxy": { "/api": "https://api.example.com" },
    "headers": { "X-Frame-Options": "DENY" },
    "render": { "pages": ["/account"], "forward": ["cookie"], "baseUrl": "https://api.example.com" },
    "allowedHosts": ["app.example.com"],
    "name": "my-app"
  }
}
```

| Key | Meaning |
|---|---|
| `target` | `static`, `node`, `bun`, `deno`, `cloudflare` or `vercel`. The `--target` option wins. Without either, `xoong build` writes no host files. A `deploy` object with no target means `static`. |
| `proxy` | Prefix to backend, as the `proxy` key of the dev server, but for production. It is a separate key on purpose: a `localhost` address is refused, because only your own machine can reach it. |
| `headers` | More headers for every answer (a policy of your own, `X-Frame-Options`). |
| `render` | Request-time rendering ([ADR-0019](decisions/0019-request-time-rendering.md)); the options of `nodeRender` (`pages`, `forward`, `baseUrl`, `workers`, `timeoutMs`, `cache`, `invalidate`). Only `node` and `bun`. The operations come from the build, and the secret of the revalidation endpoint is read from the `XOONG_REVALIDATE_SECRET` environment variable, never from this file. |
| `allowedHosts` | `node` only: the `Host` names the server answers to. The default `["*"]` answers to any; name your domains to turn the check on. |
| `name` | The name of the project on the host (`wrangler.toml`). The default is the folder's name. |

The build refuses, before it writes anything, a `localhost` proxy target, `render` on a host that cannot run it (and says which can), a secret written in the file and a setting of the wrong shape.

## static

```bash
npx xoong build --target static
```

Writes `_headers` (the policy and the cache rules, one rule per page and hashed file) and `_redirects` (the SPA fallback, and the proxy) **inside `dist/`**, where Cloudflare Pages and Netlify look for them.
Upload `dist/` the way the host says (`npx wrangler pages deploy dist`, `npx netlify deploy --dir dist --prod`).

* Cloudflare Pages reads at most 100 rules from `_headers`; a site with more files gets the first 100 and a warning.
* Cloudflare Pages ignores a proxy line in `_redirects` (Netlify follows it). To proxy on Cloudflare, use the `cloudflare` target.
* The files are for a site served at `/`. Under a base path, put the rules in the host's own settings.

## node

```bash
npx xoong build --target node
npm install @xoong/server            # and @xoong/ssr when deploy.render is set
node server.mjs                      # PORT and HOST come from the environment (3000, 0.0.0.0)
```

`server.mjs` is written next to `dist/`. It reads the files from `dist/`, proxies, sends the headers and, with `deploy.render`, renders at request time with the worker pool of `@xoong/ssr`.

## bun

```bash
npx xoong build --target bun
bun server.mjs
```

The same file with `@xoong/server/bun` (`Bun.serve`, `Bun.file`). Request-time rendering uses the same worker pool as Node. The adapter is tested with a fake of `Bun.file` everywhere and with the real binary where Bun is installed.

## deno

```bash
npx xoong build --target deno
deno run --allow-net --allow-read --allow-env server.ts
deno deploy                          # or the way your Deno Deploy project is set up
```

`server.ts` imports `npm:@xoong/server` at the version of the build, and reads `dist/` with `Deno.readFile`. No request-time rendering in this version.

## cloudflare

```bash
npx xoong build --target cloudflare
npm install @xoong/server
npx wrangler deploy
```

Writes `worker.js` and `wrangler.toml`. The built files are Workers static assets (the `ASSETS` binding) and **the worker runs first** (`run_worker_first = true`), so every answer carries the policy and the cache headers; `html_handling = "none"` keeps Cloudflare from rewriting the paths the handler already knows. The `compatibility_date` is the day of the build. No request-time rendering: Workers has no DOM.

## vercel

```bash
npx xoong build --target vercel
npm install @xoong/server
npx vercel deploy
```

Writes `vercel.json` (serve `dist/`, the headers, the SPA fallback, and a rewrite of each proxy prefix) and `api/xoong.js`, a function that answers the proxy routes only. Vercel serves the files, so the policy and cache rules are in `vercel.json`. No request-time rendering: that is `vercelSSR`, below, written by hand.
Without a `deploy.proxy` the function has nothing to do and the build says so: delete `api/xoong.js`.

### vercel with rendering on request

For a site whose pages are one template over many records (`/ngay/:date`), rendering each page on request needs no thousands of files. The function renders, answers `/api/...` to the browser, redirects, serves the sitemap, and the Vercel CDN caches the answers ([ADR-0032](decisions/0032-render-on-vercel-and-in-process-data.md), [ADR-0033](decisions/0033-cdn-cache-headers-and-purge.md)). The complete, tested example is [examples/vercel-days](../examples/vercel-days).

```js
// api/xoong.js
import { vercelSSR, vercelPurge } from '@xoong/server/vercel';
import { dataApi } from '@xoong/ssr';

const api = dataApi({ '/days/:date': async ({ params }) => (await loadDays())[params.date] ?? null }, { base: '/api' });
export default vercelSSR({
  dir: 'dist', operations, baseUrl: '/api', api, proxy: { '/api': api },
  pages: [{ file: '/ngay.html' }],                      // its URL is the page's <meta name="xo-pattern">
  redirects: (url) => canonical(url),                   // 301
  cache: { sMaxAge: 300, staleWhileRevalidate: 86400, store: false },
  purge: vercelPurge(), secret: process.env.XOONG_REVALIDATE_SECRET,
  sitemap: { origin: 'https://example.com', urls: listUrls }, robots: {},
});
```

```json
{
  "buildCommand": "xoong sync openapi.json --out .xoong && xoong build --out dist",
  "outputDirectory": "dist",
  "functions": { "api/xoong.js": { "includeFiles": "{dist/**,data/**}", "maxDuration": 10 } },
  "rewrites": [
    { "source": "/ngay/:date", "destination": "/api/xoong" },
    { "source": "/api/days/:date", "destination": "/api/xoong" },
    { "source": "/sitemap.xml", "destination": "/api/xoong" },
    { "source": "/robots.txt", "destination": "/api/xoong" }
  ]
}
```

`vercelSSR` returns `{ fetch(request) }`, the Web-standard handler of a Node function (`export default { fetch }`); it needs `@xoong/ssr` and runs one render worker by default (`workers`). Status codes: 200, 404 when the data provider answers `null` (a parameter that is not a record), 301 from `redirects`. The data can be a JSON file read once per instance, a database query (Neon) or an HTTP API: only the `dataApi` functions change. **Not verified without an account**: that the rewrite gives the function the original path, that `includeFiles` takes the braces form, the cold-start time of loading happy-dom (measure it on your plan), and the CDN tag purge.

## In your own code

Each adapter is a few lines over `createHandler`, so a host that is not listed can use the same pieces:

```js
import { deployHandler } from '@xoong/server';
import { bunFiles, bunServe } from '@xoong/server/bun';   // or deno: denoFiles, denoServe
bunServe(deployHandler({ files: bunFiles('./dist'), csp, proxy: { '/api': 'https://api.example.com' }, spa: true }), { port: 3000 });
```

`@xoong/server/cloudflare` exports `cloudflareWorker(options)` (an object with `fetch(request, env)`) and `cloudflareFiles(env.ASSETS)`; `@xoong/server/vercel` exports `vercelFunction(options)`.

## What is not done

Provisioning (accounts, domains, secrets), a `xoong deploy` command that calls the hosts, rendering at the edge and AWS Lambda.
The Vercel rewrite assumes the function sees the original path of the request; this is the one behaviour no test here can check without an account. The adapters are tested with fakes of each host's API, so a change on a host shows up as an issue, not in our CI.
