// @ts-check
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

/**
 * Read `xoong.config.json` from `dir` (all fields optional):
 *   { "root": ".", "port": 5173, "base": "/admin", "proxy": { "/api": "http://localhost:8080" }, "spa": false, "allowedHosts": [], "packages": ["rainlet"], "model": "model.json", "backendPort": 8787 }
 * `packages`: installed packages (besides xoong's own) whose browser code the app imports; served at /@name and listed in the import map.
 */
export async function loadConfig(dir = '.') {
  try { return JSON.parse(await readFile(join(dir, 'xoong.config.json'), 'utf8')); } catch (error) {
    if (/** @type {any} */ (error)?.code === 'ENOENT') return {};
    throw new Error(`xoong: could not read xoong.config.json: ${/** @type {Error} */ (error).message}`);
  }
}

/** Parse repeated `--proxy /api=http://host:port` flags into a map. */
export function parseProxyFlags(values) {
  /** @type {Record<string, string>} */
  const proxy = {};
  for (const v of values) {
    const i = v.indexOf('=');
    if (i <= 0) throw new Error(`xoong: --proxy expects /prefix=http://target, got "${v}"`);
    proxy[v.slice(0, i)] = v.slice(i + 1);
  }
  return proxy;
}

/**
 * Start the dev server.
 * @param {{ root?: string, port?: number, host?: string, base?: string, allowedHosts?: string[], proxy?: Record<string,string>, spa?: boolean, resolveFrom?: string, quiet?: boolean, packages?: string[], model?: string, backendPort?: number, db?: string, reset?: boolean }} [options]
 */
export async function startDev(options = {}) {
  const config = await loadConfig(options.root ?? '.');
  const root = resolve(options.root ?? config.root ?? '.');
  const proxy = { ...(config.proxy ?? {}), ...(options.proxy ?? {}) };
  // A project that starts from a data model: write what the model makes, run the development backend, follow the model file.
  const modelFile = options.model ?? config.model;
  /** @type {Awaited<ReturnType<typeof import('./dev-model.js').startModelDev>> | undefined} */ let modelDev;
  if (modelFile) {
    const { startModelDev } = await import('./dev-model.js');
    modelDev = await startModelDev({ root, model: modelFile, port: options.backendPort ?? config.backendPort ?? 8787, db: options.db, reset: options.reset, quiet: options.quiet });
    if (!proxy['/api']) proxy['/api'] = modelDev.url;
  }
  const { createDevHandler, serve } = await import('@xoong/server/node');
  const handler = await createDevHandler({
    root, resolveFrom: options.resolveFrom ?? root, proxy, packages: options.packages ?? config.packages ?? [], spa: options.spa ?? config.spa ?? false,
    base: options.base ?? config.base ?? '',
    onError: (error, request) => console.error(`xoong dev: ${request.method} ${new URL(request.url).pathname}: ${/** @type {Error} */ (error)?.message ?? error}`),
  });
  const running = await serve(handler, { port: options.port ?? config.port ?? 5173, host: options.host ?? '127.0.0.1', allowedHosts: options.allowedHosts ?? config.allowedHosts ?? [] });
  if (modelDev) {
    const closeServer = running.close.bind(running);
    running.close = async () => { await modelDev.close(); await closeServer(); };
  }
  if (!options.quiet) {
    console.log(`xoong dev  ${running.url}   (root: ${root})`);
    for (const [prefix, target] of Object.entries(proxy)) console.log(`  proxy ${prefix} -> ${target}`);
  }
  return running;
}
