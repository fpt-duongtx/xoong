// @ts-check
/**
 * Deno adapter (ADR-0029): files from `Deno.readFile`, a server from `Deno.serve`. No request-time rendering in this first version.
 * Run with `deno run --allow-net --allow-read server.ts`.
 *
 *   import { deployHandler } from '@xoong/server';
 *   import { denoFiles, denoServe } from '@xoong/server/deno';
 *   denoServe(deployHandler({ files: denoFiles('./dist'), csp, proxy }), { port: 3000 });
 */
import { rootedPath } from './deploy.js';

/** @typedef {{ readFile: (path: string) => Promise<Uint8Array>, serve: (options: any, handler: (request: Request) => Promise<Response> | Response) => any }} DenoApi */

/**
 * @param {string} root  the folder with the built files
 * @param {{ Deno?: DenoApi }} [host]
 */
export function denoFiles(root, { Deno = /** @type {any} */ (globalThis).Deno } = {}) {
  if (!Deno) throw new Error('xoong server: @xoong/server/deno runs on Deno; this is not Deno (use @xoong/server/node on Node)');
  return async (/** @type {string} */ path) => {
    const file = rootedPath(root, path);
    if (file === null) return null;
    try { return { body: await Deno.readFile(file) }; } catch { return null; } // missing, a folder, or not allowed
  };
}

/**
 * @param {(request: Request) => Promise<Response>} handler
 * @param {{ port?: number, host?: string, Deno?: DenoApi }} [options]
 */
export function denoServe(handler, { port = 3000, host = '0.0.0.0', Deno = /** @type {any} */ (globalThis).Deno } = {}) {
  if (!Deno) throw new Error('xoong server: @xoong/server/deno runs on Deno; this is not Deno (use @xoong/server/node on Node)');
  return Deno.serve({ port, hostname: host }, handler);
}
