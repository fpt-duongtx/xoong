// @ts-check
/**
 * `xoong build --target <host>` (ADR-0029): the entry file and the host's configuration for the built site.
 *
 *   static       _headers and _redirects, inside the output folder (Cloudflare Pages and Netlify read them)
 *   node, bun    server.mjs next to the output folder, with @xoong/server/node or /bun
 *   deno         server.ts, with @xoong/server/deno
 *   cloudflare   worker.js and wrangler.toml, with @xoong/server/cloudflare
 *   vercel       api/xoong.js and vercel.json, with @xoong/server/vercel
 *
 * The settings come from the `deploy` object of xoong.config.json (`target`, `proxy`, `headers`, `render`, `allowedHosts`, `name`);
 * `spa` is the existing key and `base` is the one the build used. Nothing here calls a host: it only writes files.
 */
import { readFileSync } from 'node:fs';
import { isHashedAsset } from '@xoong/server';

export const TARGETS = ['static', 'node', 'bun', 'deno', 'cloudflare', 'vercel'];
/** Hosts that can run request-time rendering (a DOM in worker threads, ADR-0019). */
const CAN_RENDER = ['node', 'bun'];
const WHY_NOT_RENDER = {
  static: 'a static host only serves files',
  deno: 'rendering needs worker threads and a DOM that the Deno adapter does not have yet',
  cloudflare: 'Workers has no DOM to render into',
  vercel: 'the Vercel function answers proxy routes only, and it has no DOM to render into',
};
const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const isLocalHost = (/** @type {string} */ host) => {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '0.0.0.0' || h === '::' || /^127\.\d+\.\d+\.\d+$/.test(h) || h === '::ffff:127.0.0.1';
};

/**
 * Read and check the settings of one deploy.
 * @param {{ target?: string, config: any, spa?: boolean, basePath: string }} input  `target` is the `--target` option; it wins over `deploy.target`
 * @returns {{ target: string, proxy: Record<string, string>, headers: Record<string, string>, render: any, allowedHosts: string[], spa: boolean, base: string, name?: string } | null}  null when nothing asks for a target
 */
export function resolveDeploy({ target, config, spa, basePath }) {
  const deploy = config.deploy;
  if (deploy !== undefined && (typeof deploy !== 'object' || deploy === null || Array.isArray(deploy))) throw new Error('xoong build: "deploy" in xoong.config.json must be an object');
  const chosen = target ?? deploy?.target ?? (deploy ? 'static' : undefined);
  if (chosen === undefined) return null;
  if (!TARGETS.includes(chosen)) throw new Error(`xoong build: --target must be one of ${TARGETS.join(', ')}, not "${chosen}"`);
  const proxy = deploy?.proxy ?? {};
  if (typeof proxy !== 'object' || proxy === null || Array.isArray(proxy)) throw new Error('xoong build: deploy.proxy must be an object like { "/api": "https://api.example.com" }');
  for (const [prefix, to] of Object.entries(proxy)) {
    if (!prefix.startsWith('/') || /[\s*]/.test(prefix) || prefix.length > 1 && prefix.endsWith('/')) throw new Error(`xoong build: deploy.proxy prefix "${prefix}" must be a path like /api`);
    let url;
    try { url = new URL(String(to)); } catch { throw new Error(`xoong build: deploy.proxy["${prefix}"] is not a URL: ${to}`); }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`xoong build: deploy.proxy["${prefix}"] must be an http or https URL, not ${url.protocol}`);
    if (isLocalHost(url.hostname)) throw new Error(`xoong build: deploy.proxy["${prefix}"] points at ${url.host}, which only your own machine can reach. The dev "proxy" key may name localhost; the proxy of a deployed site needs the address of the real backend`);
  }
  const headers = deploy?.headers ?? {};
  if (typeof headers !== 'object' || headers === null || Array.isArray(headers) || Object.values(headers).some((v) => typeof v !== 'string')) throw new Error('xoong build: deploy.headers must be an object of header names and string values');
  for (const [name, value] of Object.entries(headers)) if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name) || /[\r\n]/.test(value)) throw new Error(`xoong build: deploy.headers has an invalid header "${name}"`);
  const render = deploy?.render;
  if (render !== undefined && render !== false) {
    if (!CAN_RENDER.includes(chosen)) throw new Error(`xoong build: deploy.render cannot run on ${chosen}: ${WHY_NOT_RENDER[/** @type {keyof typeof WHY_NOT_RENDER} */ (chosen)]}. Use --target ${CAN_RENDER.join(' or --target ')} for request-time rendering, or remove deploy.render`);
    if (typeof render !== 'object' || render === null || Array.isArray(render)) throw new Error('xoong build: deploy.render must be an object like { "pages": ["/account"], "forward": ["cookie"] }');
    if ('secret' in render) throw new Error('xoong build: deploy.render.secret must not be written in a file; set the XOONG_REVALIDATE_SECRET environment variable on the server');
    if ('operations' in render) throw new Error('xoong build: deploy.render.operations is read from the build (operations.json); remove it');
  }
  const allowedHosts = deploy?.allowedHosts ?? ['*'];
  if (!Array.isArray(allowedHosts) || allowedHosts.some((h) => typeof h !== 'string')) throw new Error('xoong build: deploy.allowedHosts must be a list of host names');
  return { target: chosen, proxy, headers, render: render || undefined, allowedHosts, spa: spa === true, base: basePath, name: typeof deploy?.name === 'string' ? deploy.name : undefined };
}

const json = (/** @type {unknown} */ v) => JSON.stringify(v, null, 2);
const q = (/** @type {string} */ s) => JSON.stringify(s);

/** The pages (URL paths, with and without the extension) and the other files that need their own cache header. */
export function cacheRules(/** @type {string[]} */ paths) {
  /** @type {string[]} */ const revalidate = [];
  /** @type {string[]} */ const immutable = [];
  for (const p of paths) {
    if (p === '/index.html') revalidate.push('/', p);
    else if (/\/index\.html$/.test(p)) revalidate.push(p.slice(0, -'index.html'.length), p, p.slice(0, -'/index.html'.length));
    else if (/\.html$/.test(p)) revalidate.push(p, p.slice(0, -'.html'.length));
    else if (p === '/sw.js') revalidate.push(p);
    else if (isHashedAsset(p)) immutable.push(p);
  }
  return { revalidate: [...new Set(revalidate)].sort(), immutable: immutable.sort() };
}

const NO_CACHE = 'no-cache';
const IMMUTABLE = 'public, max-age=31536000, immutable';
/** Cloudflare Pages reads at most 100 rules from _headers. */
const MAX_HEADER_RULES = 100;

/**
 * The files of one target.
 * @param {ReturnType<typeof resolveDeploy> & {}} plan
 * @param {{ csp: string, paths: string[], outName: string, rootName: string, date?: string }} build  `paths`: every output file as a URL path; `outName`: the output folder's name; `rootName`: the project's name
 * @returns {{ files: { path: string, content: string, inOutput?: boolean }[], warnings: string[] }}
 */
export function deployFiles(plan, { csp, paths, outName, rootName, date = new Date().toISOString().slice(0, 10) }) {
  /** @type {string[]} */ const warnings = [];
  const { target, proxy, headers, spa, base } = plan;
  const config = { csp, proxy, spa, base, headers };
  const rules = cacheRules(paths);
  const name = (plan.name ?? rootName).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'xoong-app';
  const configLiteral = json(config);

  if (target === 'static') {
    const lines = ['/*', `  Content-Security-Policy: ${csp}`, ...Object.entries(headers).map(([k, v]) => `  ${k}: ${v}`), ''];
    let count = 1;
    for (const [list, value] of /** @type {const} */ ([[rules.revalidate, NO_CACHE], [rules.immutable, IMMUTABLE]])) {
      for (const p of list) {
        if (count >= MAX_HEADER_RULES) { warnings.push(`_headers: Cloudflare Pages reads ${MAX_HEADER_RULES} rules; ${p} and the files after it have no Cache-Control rule`); break; }
        lines.push(p, `  Cache-Control: ${value}`, ''); count++;
      }
    }
    const redirects = [...Object.entries(proxy).sort((a, b) => b[0].length - a[0].length).map(([prefix, to]) => `${prefix}/* ${to.replace(/\/$/, '')}/:splat 200`), ...(spa ? ['/* /index.html 200'] : [])];
    if (Object.keys(proxy).length) warnings.push('_redirects: Cloudflare Pages does not proxy to another origin (Netlify does). With a proxy on Cloudflare use --target cloudflare');
    return { files: [{ path: '_headers', content: lines.join('\n'), inOutput: true }, { path: '_redirects', content: redirects.join('\n') + (redirects.length ? '\n' : ''), inOutput: true }], warnings };
  }

  if (target === 'node' || target === 'bun') {
    const bun = target === 'bun';
    const render = plan.render;
    const entry = `// Written by \`xoong build --target ${target}\`. Run: ${bun ? 'bun' : 'node'} server.mjs   (PORT and HOST are read from the environment)
import { deployHandler } from '@xoong/server';
import { ${bun ? 'bunFiles, bunServe' : 'nodeFiles, serve'}${render ? ', nodeRender' : ''} } from '@xoong/server/${bun ? 'bun' : 'node'}';
${render ? `import { readFile } from 'node:fs/promises';\n` : ''}${bun ? '' : `import { fileURLToPath } from 'node:url';\n`}
const config = ${configLiteral};
const dist = ${bun ? `new URL('./${outName}/', import.meta.url).pathname` : `fileURLToPath(new URL('./${outName}/', import.meta.url))`};
${render ? `const render = await nodeRender({
  ...${json(render).replace(/\n/g, '\n  ')},
  operations: JSON.parse(await readFile(dist + 'operations.json', 'utf8')),
  ...(process.env.XOONG_REVALIDATE_SECRET ? { secret: process.env.XOONG_REVALIDATE_SECRET } : {}),
});
` : ''}const handler = deployHandler({ ...config, files: ${bun ? 'bunFiles(dist)' : 'nodeFiles(dist)'}${render ? ', render' : ''} });
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '0.0.0.0';
${bun ? `bunServe(handler, { port, host });\nconsole.log(\`xoong: http://\${host}:\${port}\`);\n` : `const server = await serve(handler, { port, host, allowedHosts: ${json(plan.allowedHosts)} });\nconsole.log(\`xoong: \${server.url}\`);\n`}`;
    return { files: [{ path: 'server.mjs', content: entry }], warnings };
  }

  if (target === 'deno') {
    const pkg = `npm:@xoong/server@${VERSION}`;
    const entry = `// Written by \`xoong build --target deno\`. Run: deno run --allow-net --allow-read --allow-env server.ts
import { deployHandler } from "${pkg}";
import { denoFiles, denoServe } from "${pkg}/deno";

const config = ${configLiteral};
const dist = decodeURIComponent(new URL("./${outName}/", import.meta.url).pathname);
const handler = deployHandler({ ...config, files: denoFiles(dist) });
denoServe(handler, { port: Number(Deno.env.get("PORT") ?? 3000), host: Deno.env.get("HOST") ?? "0.0.0.0" });
`;
    return { files: [{ path: 'server.ts', content: entry }], warnings };
  }

  if (target === 'cloudflare') {
    const entry = `// Written by \`xoong build --target cloudflare\`. Deploy: npx wrangler deploy
import { cloudflareWorker } from '@xoong/server/cloudflare';

export default cloudflareWorker(${configLiteral});
`;
    const toml = `# Written by \`xoong build --target cloudflare\`.
name = ${q(name)}
main = "worker.js"
compatibility_date = ${q(date)}

[assets]
directory = ${q(`./${outName}`)}
binding = "ASSETS"
html_handling = "none"
not_found_handling = "none"
run_worker_first = true
`;
    return { files: [{ path: 'worker.js', content: entry }, { path: 'wrangler.toml', content: toml }], warnings };
  }

  // vercel
  const esc = (/** @type {string} */ s) => s.replace(/[()*+?:{}\\]/g, '\\$&');
  const sources = (/** @type {string[]} */ list, /** @type {string} */ value) => list.map((p) => ({ source: esc(p), headers: [{ key: 'Cache-Control', value }] }));
  const vercel = {
    $schema: 'https://openapi.vercel.sh/vercel.json',
    outputDirectory: outName,
    rewrites: [
      ...Object.keys(proxy).sort((a, b) => b.length - a.length).map((prefix) => ({ source: `${prefix}/:path*`, destination: '/api/xoong' })),
      ...(spa ? [{ source: '/((?!api/).*)', destination: '/index.html' }] : []),
    ],
    headers: [
      { source: '/(.*)', headers: [{ key: 'Content-Security-Policy', value: csp }, ...Object.entries(headers).map(([key, value]) => ({ key, value }))] },
      ...sources(rules.revalidate.filter((p) => p !== '/'), NO_CACHE), { source: '/', headers: [{ key: 'Cache-Control', value: NO_CACHE }] },
      ...sources(rules.immutable, IMMUTABLE),
    ],
  };
  const entry = `// Written by \`xoong build --target vercel\`. Deploy: npx vercel deploy
// Vercel serves ${outName}/ itself; this function answers the proxy routes that vercel.json rewrites to it.
import { vercelFunction } from '@xoong/server/vercel';

export default vercelFunction(${json({ csp, proxy, base, headers })});
`;
  if (!Object.keys(proxy).length) warnings.push('vercel: deploy.proxy is empty, so api/xoong.js answers nothing; delete it or add a proxy');
  return { files: [{ path: 'api/xoong.js', content: entry }, { path: 'vercel.json', content: json(vercel) + '\n' }], warnings };
}
