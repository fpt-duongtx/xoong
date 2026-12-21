// @ts-check
/** Node adapters for @xoong/server: a file reader rooted at a folder, TypeScript stripping, and an http server. */
import { readFile, readdir, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join, normalize, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { createHandler } from './handler.js';

/**
 * Read files under `root` only. Paths that escape the root (via .., symlink-free check) are refused.
 * @param {string} root
 */
export function nodeFiles(root) {
  const base = resolve(root);
  return async (/** @type {string} */ path) => {
    const file = resolve(join(base, normalize('.' + path)));
    if (file !== base && !file.startsWith(base + sep)) return null;
    try {
      if (!(await stat(file)).isFile()) return null;
      return { body: await readFile(file) };
    } catch { return null; }
  };
}

/** Strip TypeScript types (erasable syntax only: no enum, namespace or parameter properties). */
export async function stripTypes(/** @type {string} */ code, /** @type {string} */ path) {
  const { transformSync } = await import('amaro');
  try { return transformSync(code, { mode: 'strip-only' }).code; } catch (error) {
    throw new Error(`${path}: ${/** @type {Error} */ (error).message}\nxoong only strips types; use erasable TypeScript (no enum/namespace/parameter properties)`);
  }
}

/** Walk up from a resolved entry file to the package.json of the package called `name`. */
async function packageDirOf(entry, name) {
  for (let dir = dirname(entry); dir !== dirname(dir); dir = dirname(dir)) {
    try {
      const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
      if (pkg.name === name) return { dir, pkg };
    } catch { /* keep walking */ }
  }
  return null;
}

/**
 * Find installed @xoong/* packages from `from` and describe how to serve them to the browser.
 * URL prefixes: @xoong/core -> /@xoong/core; the umbrella @xoong/xoong -> /@xoong/xoong, like every scoped package.
 * @param {string} from  a folder inside the project
 * @param {string[]} names
 */
export async function findPackages(from, names = ['@xoong/core', '@xoong/data', '@xoong/forms', '@xoong/auth', '@xoong/i18n', '@xoong/icons', '@xoong/controls', '@xoong/richtext', '@xoong/ui', '@xoong/xoong', '@xoong/offline', '@xoong/observe'], extra = []) {
  const require = createRequire(join(resolve(from), 'noop.js'));
  const xoong = new Set(names);
  names = [...names, ...extra.filter((n) => !xoong.has(n))];
  /** @type {Record<string, { prefix: string, exports: any, dir: string }>} */
  const out = {};
  for (const name of names) {
    let found = null;
    try { found = await packageDirOf(require.resolve(name), name); } catch { /* not installed */ }
    if (!found) continue;
    const own = !xoong.has(name); // a package named in the project's config: its exports map is expanded (wildcards) so an import map can list every entry
    out[name] = { prefix: name.startsWith('@') ? `/${name}` : own ? `/@${name}` : `/vendor/${name}`, exports: own ? await expandExports(found.dir, found.pkg.exports ?? found.pkg.main ?? './src/index.js') : found.pkg.exports ?? found.pkg.main ?? './src/index.js', dir: found.dir };
  }
  return out;
}

/** Entries that only Node can use: never given to the browser. */
const NODE_ONLY = /^\.\/server(\/|$)/;

/**
 * An `exports` map as a flat { "./sub": "./file" }: conditions resolved (browser, import, default), wildcards ("./widgets/*": "./src/widgets/*.js")
 * expanded against the files of the package, and Node-only entries ("./server") left out.
 */
export async function expandExports(dir, exports) {
  const map = typeof exports === 'string' ? { '.': exports } : exports;
  const pick = (t) => typeof t === 'string' ? t : t && typeof t === 'object' ? pick(t.browser ?? t.import ?? t.default) : undefined;
  /** @type {Record<string, string>} */ const out = {};
  for (const [key, target] of Object.entries(map)) {
    const file = pick(target);
    if (typeof file !== 'string' || NODE_ONLY.test(key)) continue;
    if (!key.includes('*')) { out[key] = file; continue; }
    const [keyHead, keyTail] = key.split('*');
    const [fileHead, fileTail] = file.split('*');
    const head = fileHead.replace(/^\.\//, '');
    const folder = head.slice(0, head.lastIndexOf('/') + 1); // the part of the pattern that is a folder
    const base = join(dir, folder);
    let names;
    try { names = await readdir(base, { recursive: true }); } catch { continue; }
    for (const n of names.map((x) => x.split(sep).join('/'))) {
      const rel = folder + n;
      if (!rel.startsWith(head) || !rel.endsWith(fileTail) || rel.length < head.length + fileTail.length) continue;
      const star = rel.slice(head.length, rel.length - fileTail.length);
      if (star) out[`${keyHead}${star}${keyTail}`] = `${fileHead}${star}${fileTail}`;
    }
  }
  return out;
}

/** The file a URL under a package prefix stands for: an exports subpath ("/theme.css") maps to its target, anything else is the path itself. */
export const packagePath = (exports, rest) => (typeof exports === 'object' && exports && typeof exports[`.${rest}`] === 'string' ? exports[`.${rest}`].replace(/^\./, '') : rest);

/**
 * The live reload channel of `xoong dev`: pages listen with server-sent events, the dev server sends what changed.
 * Events: `{ type: 'css', path }`, `{ type: 'reload' }`, `{ type: 'error', message }` and `{ type: 'ok' }`. A page that connects while an error is
 * showing is told about it again.
 */
export function createReloadHub() {
  /** @type {Set<(data: string) => void>} */ const clients = new Set();
  /** @type {string | null} */ let failing = null;
  const frame = (/** @type {object} */ event) => `data: ${JSON.stringify(event)}\n\n`;
  return {
    get clients() { return clients.size; },
    /** @param {{ type: string, [key: string]: any }} event */
    send(event) {
      if (event.type === 'error') failing = event.message; else if (event.type === 'reload' || event.type === 'ok') failing = null;
      for (const push of clients) push(frame(event));
    },
    /** The event stream for one page. */
    connect() {
      const encoder = new TextEncoder();
      /** @type {(data: string) => void} */ let push = () => {};
      /** @type {ReturnType<typeof setInterval> | undefined} */ let beat;
      const stream = new ReadableStream({
        start(controller) {
          push = (data) => { try { controller.enqueue(encoder.encode(data)); } catch { /* closed */ } };
          clients.add(push);
          push(': xoong dev\n\n');
          if (failing) push(frame({ type: 'error', message: failing }));
          beat = setInterval(() => push(': ping\n\n'), 15000);
          beat.unref?.();
        },
        cancel() { clients.delete(push); clearInterval(beat); },
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' } });
    },
  };
}

/** The module `xoong dev` adds to HTML pages. */
let reloadClient;
const reloadClientSource = async () => (reloadClient ??= await readFile(new URL('./dev-reload-client.js', import.meta.url), 'utf8'));

/**
 * Add the reload module to an HTML page: before </body>, else before </head>, else at the end. Last, not first: the import map goes before the page's first
 * script, and a module that started loading ahead of it would make the browser refuse the map.
 */
export function injectReload(/** @type {string} */ html, base = '') {
  const tag = `<script type="module" src="${base}/_xoong/reload.js"></script>`;
  for (const close of [/<\/body\s*>/i, /<\/head\s*>/i]) {
    const at = html.search(close);
    if (at >= 0) return `${html.slice(0, at)}${tag}\n${html.slice(at)}`;
  }
  return `${html}\n${tag}\n`;
}

/**
 * Dev handler: serves `root`, the installed @xoong packages (with an import map), strips .ts on the fly and proxies APIs.
 * @param {{ root?: string, resolveFrom?: string, proxy?: Record<string,string>, spa?: boolean, base?: string, packages?: string[], reload?: ReturnType<typeof createReloadHub>, onError?: (e: unknown, r: Request) => void }} [options]
 *   `reload`: when given, `/_xoong/reload` streams its events and every HTML page (not a proxied one) gets the module that listens.
 *   `resolveFrom`: folder to look for installed @xoong packages from (default: `root`).
 */
/** Dot-folders a page may read: generated tables and the standard well-known folder. Everything else (.env, .git, ...) is refused. */
const ALLOWED_DOT = new Set(['.xoong', '.well-known']);
export const isHidden = (/** @type {string} */ path) => path.split('/').some((seg) => seg.startsWith('.') && !ALLOWED_DOT.has(seg) && seg !== '');

export async function createDevHandler({ root = '.', resolveFrom = root, proxy = {}, spa = false, onError, packages: extraPackages = [], base = '', reload } = {}) {
  const pkgs = await findPackages(resolveFrom, undefined, extraPackages);
  const projectFiles = nodeFiles(root);
  const exportsOf = Object.fromEntries(Object.values(pkgs).map((p) => [p.prefix, p.exports]));
  const pkgFiles = Object.fromEntries(Object.values(pkgs).map((p) => [p.prefix, nodeFiles(p.dir)]));
  const files = async (/** @type {string} */ path) => {
    if (isHidden(path)) return null;
    for (const [prefix, read] of Object.entries(pkgFiles)) if (path.startsWith(prefix + '/')) return read(packagePath(exportsOf[prefix], path.slice(prefix.length)));
    return projectFiles(path);
  };
  const packages = Object.fromEntries(Object.entries(pkgs).map(([name, p]) => [name, { prefix: p.prefix, exports: p.exports }]));
  const handler = createHandler({ files, packages, proxy, spa, base, onError, transform: { '.ts': stripTypes } });
  if (!reload) return handler;
  const proxied = Object.keys(proxy);
  return async (/** @type {Request} */ request) => {
    const path = new URL(request.url).pathname;
    if (request.method === 'GET' && path.endsWith('/_xoong/reload')) return reload.connect();
    if (request.method === 'GET' && path.endsWith('/_xoong/reload.js')) return new Response(await reloadClientSource(), { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' } });
    const response = await handler(request);
    const type = response.headers.get('content-type') ?? '';
    if (request.method !== 'GET' || response.status !== 200 || !/^text\/html/i.test(type) || proxied.some((p) => path === p || path.startsWith(`${p}/`))) return response;
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    return new Response(injectReload(await response.text(), base ? `/${base.replace(/^\/+|\/+$/g, '')}` : ''), { status: response.status, headers });
  };
}

/** The host name in a Host header: "[::1]:5173" -> "::1", "Localhost:80" -> "localhost". */
export function hostName(header) {
  const h = header.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(1, h.indexOf(']') > 0 ? h.indexOf(']') : undefined);
  return h.replace(/:\d+$/, '');
}

/**
 * Adapt a Fetch-API handler to node:http.
 * @param {(request: Request) => Promise<Response>} handler
 * @param {{ port?: number, host?: string, allowedHosts?: string[] }} [options]
 *   `allowedHosts`: Host header names accepted besides localhost, 127.0.0.1 and [::1] (blocks DNS-rebinding pages).
 */
export function serve(handler, { port = 5173, host = '127.0.0.1', allowedHosts = [] } = {}) {
  const trustAnyHost = allowedHosts.some((h) => String(h).trim() === '*'); // explicit opt-in: a LAN preview whose Host is not the bind address
  const allowed = new Set(['localhost', '127.0.0.1', '::1', host, ...allowedHosts].map((h) => h.toLowerCase()));
  const server = createServer(async (req, res) => {
    try {
      const name = hostName(String(req.headers.host ?? ''));
      // The Host header is what is checked. X-Forwarded-Host is not a substitute: a page could set it and rebind DNS at the machine.
      if (!trustAnyHost && !allowed.has(name)) {
        res.writeHead(403, { 'content-type': 'text/plain' });
        return res.end(`xoong server: host "${name}" is not allowed (add it to allowedHosts if this is intended)`);
      }
      const origin = `http://${req.headers.host ?? `${host}:${port}`}`;
      const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
      const request = new Request(new URL(req.url ?? '/', origin), {
        method: req.method,
        headers: /** @type {any} */ (req.headers),
        body: hasBody ? /** @type {any} */ (Readable.toWeb(req)) : undefined,
        ...(hasBody ? { duplex: 'half' } : {}),
      });
      const response = await handler(request);
      const out = {};
      for (const [k, v] of response.headers) if (k !== 'set-cookie') out[k] = v;
      const cookies = response.headers.getSetCookie();
      if (cookies.length) out['set-cookie'] = cookies; // several cookies must stay separate headers
      res.writeHead(response.status, out);
      if (!response.body) return res.end();
      const stream = Readable.fromWeb(/** @type {any} */ (response.body));
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy()); // a closed SSE connection must stop the upstream read
      stream.pipe(res);
    } catch (error) {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('xoong server: internal error');
      console.error(error);
    }
  });
  return new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const address = /** @type {import('node:net').AddressInfo} */ (server.address());
      resolveListen({ server, port: address.port, url: `http://${host}:${address.port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r(undefined)); }) });
    });
  });
}

/**
 * The `render` option of `createHandler` for Node: a pool of worker threads from @xoong/ssr (needs that package), each with its own DOM.
 *
 *   createHandler({ ..., render: await nodeRender({ operations, baseUrl: 'http://backend', pages: ['/account', '/products/:id'], forward: ['cookie'] }) })
 *
 * @param {{ operations: any, baseUrl?: string, api?: (request: Request) => Response | Promise<Response>, workers?: number, timeoutMs?: number, pages?: any, forward?: string[], cache?: { maxAge: number, staleWhileRevalidate?: number }, invalidate?: Record<string, string[]>, secret?: string, store?: any }} options
 */
export async function nodeRender({ operations, baseUrl, api, workers, timeoutMs, ...rest }) {
  let createRenderer;
  try { ({ createRenderer } = await import('@xoong/ssr')); } catch { throw new Error('xoong server: request-time rendering needs the @xoong/ssr package: npm install @xoong/ssr'); }
  return { operations, ...rest, renderer: createRenderer({ operations, baseUrl, api, workers, timeoutMs }) };
}

/**
 * Write the sitemap files (and `robots.txt` when `robots` is given) into a folder, for a build script: `sitemap.xml` alone, or an index and `sitemap-N.xml` files (ADR-0034).
 *
 *   await writeSitemaps('dist', { origin: 'https://hom-nay.example', urls: async () => days.map((d) => `/ngay/${d}`), robots: { disallow: ['/admin'] } });
 *
 * @param {string} dir @param {Parameters<typeof import('./sitemap.js').buildSitemaps>[0] & { robots?: Parameters<typeof import('./sitemap.js').robotsTxt>[0] }} options
 * @returns {Promise<string[]>} the file names written
 */
export async function writeSitemaps(dir, { robots, ...options }) {
  const { buildSitemaps, robotsTxt } = await import('./sitemap.js');
  const { writeFile, mkdir } = await import('node:fs/promises');
  const { join: joinPath } = await import('node:path');
  const files = await buildSitemaps(options);
  if (robots) files.push({ name: 'robots.txt', xml: robotsTxt({ ...robots, sitemaps: [...(robots.sitemaps ?? []), new URL(`/${files[0].name}`, options.origin).href] }) });
  await mkdir(dir, { recursive: true });
  for (const f of files) await writeFile(joinPath(dir, f.name), f.xml);
  return files.map((f) => f.name);
}
