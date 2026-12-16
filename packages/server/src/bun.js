// @ts-check
/**
 * Bun adapter (ADR-0029): files from `Bun.file`, a server from `Bun.serve`. Request-time rendering works through `nodeRender` of
 * `@xoong/server/node` (worker threads exist in Bun); this file has no Node import so it also loads where that is not wanted.
 *
 *   import { deployHandler } from '@xoong/server';
 *   import { bunFiles, bunServe } from '@xoong/server/bun';
 *   bunServe(deployHandler({ files: bunFiles('./dist'), csp, proxy }), { port: 3000 });
 */
import { rootedPath } from './deploy.js';

/** @typedef {{ file: (path: string) => { arrayBuffer: () => Promise<ArrayBuffer>, exists?: () => Promise<boolean> }, serve: (options: any) => any }} BunApi */

/**
 * @param {string} root  the folder with the built files
 * @param {{ Bun?: BunApi }} [host]
 */
export function bunFiles(root, { Bun = /** @type {any} */ (globalThis).Bun } = {}) {
  if (!Bun) throw new Error('xoong server: @xoong/server/bun runs on Bun; this is not Bun (use @xoong/server/node on Node)');
  return async (/** @type {string} */ path) => {
    const file = rootedPath(root, path);
    if (file === null) return null;
    try {
      const handle = Bun.file(file);
      if (handle.exists && !(await handle.exists())) return null;
      return { body: new Uint8Array(await handle.arrayBuffer()) };
    } catch { return null; } // a folder, or unreadable
  };
}

/**
 * @param {(request: Request) => Promise<Response>} handler
 * @param {{ port?: number, host?: string, Bun?: BunApi }} [options]
 */
export function bunServe(handler, { port = 3000, host = '0.0.0.0', Bun = /** @type {any} */ (globalThis).Bun } = {}) {
  if (!Bun) throw new Error('xoong server: @xoong/server/bun runs on Bun; this is not Bun (use @xoong/server/node on Node)');
  return Bun.serve({ port, hostname: host, fetch: handler });
}
