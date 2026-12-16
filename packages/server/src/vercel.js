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
