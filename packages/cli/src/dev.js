// @ts-check
import { readFile } from 'node:fs/promises';
import { watch } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { excluder } from './exclude.js';

/**
 * Read `xoong.config.json` from `dir` (all fields optional):
 *   { "root": ".", "port": 5173, "base": "/admin", "proxy": { "/api": "http://localhost:8080" }, "spa": false, "allowedHosts": [], "packages": ["rainlet"], "model": "model.json", "backendPort": 8787, "spec": "openapi.json", "observe": "/api/observe", "hints": "xoong.hints.json", "reload": { "ignore": ["data/**"] } }
 * `spec`: the API document (OpenAPI, or any description `xoong sync` reads; a folder too): it is synced again when it changes; `hints` is its hints file.
 * `observe`: where `xoong dev` accepts the batches of @xoong/observe when the backend does not (`/api/observe`; false turns it off).
 * `packages`: installed packages (besides xoong's own) whose browser code the app imports; served at /@name and listed in the import map.
 * `reload`: `false` turns live reload off; `{ "ignore": ["data/**"] }` keeps it on and skips those globs (a JSON file store the backend writes).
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

/** Folders and files whose changes never reload a page: tooling, dependencies, build output, generated files, the development database, atomic-write temporaries. */
const QUIET_DIRS = new Set(['node_modules', 'dist', 'generated']);
const quiet = (/** @type {string} */ file) => {
  const parts = file.split('/');
  const name = /** @type {string} */ (parts.pop());
  return parts.some((d) => QUIET_DIRS.has(d) || (d.startsWith('.') && d !== '.xoong')) || /\.db(-journal|-wal|-shm)?$|\.tmp$|~$|^\.DS_Store$|^\..*\.sw.$/.test(name) || (name.startsWith('.') && name !== '.xoong');
};

/** Live reload is on unless the flag or `"reload": false` turns it off. An object keeps it on and may list ignore globs. */
export function reloadIgnore(/** @type {unknown} */ reload) {
  return reload && typeof reload === 'object' && Array.isArray(/** @type {{ ignore?: unknown }} */ (reload).ignore)
    ? /** @type {string[]} */ (/** @type {{ ignore: unknown[] }} */ (reload).ignore).map(String)
    : [];
}

/**
 * Tell the open pages what changed under `root`: a changed .css file is swapped in place, anything else reloads the page.
 * Changes are gathered for 60 ms (one save is often several events). The model file is left to the model watcher, which sends
 * its own event once it has written the OpenAPI document and run sync (and an error when that fails).
 * @param {string} root
 * @param {{ send(event: object): void }} hub
 * @param {string | null} model
 * @param {() => string[]} [also]  more files that are followed by something else (the API document of `spec`)
 * @param {string[]} [ignore]  globs from `"reload": { "ignore": [...] }` that never reload (a file store the backend writes)
 * @returns {() => void} stop
 */
export function watchProject(root, hub, model, also = () => [], ignore = []) {
  const ignored = excluder(ignore);
  /** @type {Set<string>} */ let pending = new Set();
  /** @type {ReturnType<typeof setTimeout> | undefined} */ let timer;
  const flush = () => {
    const changed = [...pending];
    pending = new Set();
    if (!changed.length) return;
    if (changed.every((f) => f.endsWith('.css'))) for (const f of changed) hub.send({ type: 'css', path: `/${f}` });
    else hub.send({ type: 'reload' });
  };
  let watcher;
  try {
    watcher = watch(root, { recursive: true }, (_event, name) => {
      if (!name) return;
      const file = String(name).split(sep).join('/');
      if (quiet(file) || ignored(file) || (model && resolve(root, file) === model) || also().includes(resolve(root, file))) return;
      pending.add(file);
      clearTimeout(timer);
      timer = setTimeout(flush, 60);
    });
    watcher.on('error', () => {}); // the folder went away: nothing to follow
  } catch { return () => {}; } // a platform without recursive watching: no live reload, the server still works
  return () => { clearTimeout(timer); watcher.close(); };
}

/**
 * Start the dev server.
 * @param {{ root?: string, port?: number, host?: string, base?: string, allowedHosts?: string[], proxy?: Record<string,string>, spa?: boolean, resolveFrom?: string, quiet?: boolean, packages?: string[], model?: string, backendPort?: number, db?: string, reset?: boolean, reload?: boolean, observe?: string | false, spec?: string, hints?: string, mock?: boolean }} [options]
 */
export async function startDev(options = {}) {
  const config = await loadConfig(options.root ?? '.');
  const root = resolve(options.root ?? config.root ?? '.');
  const proxy = { ...(config.proxy ?? {}), ...(options.proxy ?? {}) };
  const { createDevHandler, serve, createReloadHub } = await import('@xoong/server/node');
  const reloadSetting = options.reload ?? config.reload ?? true;
  const hub = reloadSetting === false ? undefined : createReloadHub();
  // A project that starts from a data model: write what the model makes, run the development backend, follow the model file.
  const modelFile = options.model ?? config.model;
  /** @type {Awaited<ReturnType<typeof import('./dev-model.js').startModelDev>> | undefined} */ let modelDev;
  if (modelFile) {
    const { startModelDev } = await import('./dev-model.js');
    modelDev = await startModelDev({ root, model: modelFile, port: options.backendPort ?? config.backendPort ?? 8787, db: options.db, reset: options.reset, quiet: options.quiet,
      onApplied: (problem) => hub?.send(problem === null ? { type: 'reload' } : { type: 'error', message: problem }) });
    if (!proxy['/api']) proxy['/api'] = modelDev.url;
  }
  // The API document that "spec" names is followed: synced again when it changes, and with --mock the backend of xoong mock runs on it (ADR-0018, ADR-0026).
  /** @type {Awaited<ReturnType<typeof import('./dev-spec.js').startSpecDev>> | undefined} */ let specDev;
  const specFile = options.spec ?? config.spec;
  if (specFile && !modelFile) {
    const { startSpecDev } = await import('./dev-spec.js');
    specDev = await startSpecDev({ root, spec: specFile, hints: options.hints ?? config.hints, quiet: options.quiet,
      mock: options.mock ? { port: options.backendPort ?? config.backendPort ?? 8787, db: options.db ?? join(root, '.xoong', 'mock.db'), reset: options.reset } : undefined,
      onApplied: (problem) => hub?.send(problem === null ? { type: 'reload' } : { type: 'error', message: problem }) });
    if (specDev.url && !proxy['/api']) proxy['/api'] = specDev.url;
  } else if (options.mock) throw new Error('xoong dev: --mock needs "spec" in xoong.config.json (the API document the mock is made from), and cannot be used with --model');
  let handler = await createDevHandler({
    root, resolveFrom: options.resolveFrom ?? root, proxy, packages: options.packages ?? config.packages ?? [], spa: options.spa ?? config.spa ?? false,
    base: options.base ?? config.base ?? '', reload: hub,
    onError: (error, request) => console.error(`xoong dev: ${request.method} ${new URL(request.url).pathname}: ${/** @type {Error} */ (error)?.message ?? error}`),
  });
  const observePath = options.observe ?? config.observe ?? '/api/observe'; // ADR-0030: batches of @xoong/observe, when the backend has no operation for them (false: off)
  if (observePath) { const { withObserve } = await import('./dev-observe.js'); handler = withObserve(handler, { path: observePath, log: options.quiet ? () => {} : undefined }); }
  const running = await serve(handler, { port: options.port ?? config.port ?? 5173, host: options.host ?? '127.0.0.1', allowedHosts: options.allowedHosts ?? config.allowedHosts ?? [] });
  const stopWatching = hub ? watchProject(root, hub, modelFile ? resolve(root, modelFile) : null, () => specDev?.files() ?? [], reloadIgnore(config.reload)) : () => {};
  if (modelDev) {
    const closeServer = running.close.bind(running);
    running.close = async () => { await modelDev.close(); await closeServer(); };
  }
  const closeAll = running.close.bind(running);
  running.close = async () => { stopWatching(); await specDev?.close(); await closeAll(); };
  if (!options.quiet) {
    console.log(`xoong dev  ${running.url}   (root: ${root}${hub ? '' : '; live reload off'})`);
    for (const [prefix, target] of Object.entries(proxy)) console.log(`  proxy ${prefix} -> ${target}`);
  }
  return running;
}
