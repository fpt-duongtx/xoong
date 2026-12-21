// @ts-check
/**
 * Vercel adapter (ADR-0029). The platform serves `dist/` itself (headers come from vercel.json, written by `xoong build --target vercel`);
 * this function answers only the proxy routes, which `vercel.json` rewrites to it. Anything else it is asked for is a 404.
 *
 *   // api/xoong.js
 *   import { vercelFunction } from '@xoong/server/vercel';
 *   export default vercelFunction({ proxy: { '/api': 'https://api.example.com' } });
 */
import { deployHandler } from './deploy.js';

/**
 * @param {Omit<Parameters<typeof deployHandler>[0], 'files' | 'render' | 'transform' | 'packages' | 'spa'>} options  `proxy`, `base`, `headers`, `csp`, `fetch`, `onError`
 * @returns {{ fetch: (request: Request) => Promise<Response> }}
 */
export function vercelFunction(options = {}) {
  const handler = deployHandler({ ...options, files: async () => null });
  return { fetch: (request) => handler(request) };
}

/**
 * Request-time rendering in a Vercel Function (Node runtime), ADR-0032. The function answers the pages that need rendering, the proxy routes and
 * the files of the build (`includeFiles` puts `dist/` next to it); `vercel.json` rewrites those paths to it. Everything it needs is lazy, so
 * importing this file costs nothing on a host that only serves static files.
 *
 *   // api/xoong.js
 *   import { vercelSSR } from '@xoong/server/vercel';
 *   import { dataApi } from '@xoong/ssr';
 *   export default vercelSSR({
 *     dir: 'dist',
 *     operations: JSON.parse(await readFile('dist/.xoong/operations.json', 'utf8')),
 *     api: dataApi({ '/days/:date': async ({ params }) => days[params.date] ?? null }),   // or baseUrl: 'https://api.example.com'
 *     pages: ['/ngay/:date'],
 *     redirects: [{ from: '/hom-nay', to: '/ngay/today' }],
 *     cache: { sMaxAge: 300, staleWhileRevalidate: 86400 },
 *   });
 *
 * The result has `fetch(request)`, the Web-standard handler Vercel runs for `export default { fetch }`.
 *
 * @param {Parameters<typeof deployHandler>[0] & { dir?: string, operations: any, baseUrl?: string, api?: (request: Request) => Response | Promise<Response>, pages?: any, forward?: string[], cache?: any, workers?: number, timeoutMs?: number, purge?: any, secret?: string, invalidate?: Record<string, string[]> }} options
 *   `dir`: the build output, relative to the process folder (default `dist`). The other options are those of `deployHandler` and `nodeRender`.
 * @returns {{ fetch: (request: Request) => Promise<Response> }}
 */
export function vercelSSR({ dir = 'dist', operations, baseUrl, api, pages, forward, cache, workers, timeoutMs, purge, secret, invalidate, store, ...options }) {
  /** @type {Promise<(request: Request) => Promise<Response>> | null} */
  let ready = null;
  const build = async () => {
    const { nodeFiles, nodeRender } = await import('./node.js');
    const { resolve } = await import('node:path');
    const render = await nodeRender({ operations, baseUrl, api, pages, forward, cache, workers: workers ?? 1, timeoutMs, purge, secret, invalidate, store });
    return deployHandler({ ...options, files: nodeFiles(resolve(process.cwd(), dir)), render, spa: false });
  };
  return { fetch: async (request) => { ready ??= build().catch((e) => { ready = null; throw e; }); return (await ready)(request); } };
}
