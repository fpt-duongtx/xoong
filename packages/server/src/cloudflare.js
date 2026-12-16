// @ts-check
/**
 * Cloudflare Workers adapter (ADR-0029). The built files come from the `ASSETS` binding; the worker answers every request
 * (`run_worker_first = true` in wrangler.toml) so the Content-Security-Policy and the cache headers are on each response.
 * No request-time rendering here: Workers has no DOM.
 *
 *   import { cloudflareWorker } from '@xoong/server/cloudflare';
 *   export default cloudflareWorker({ csp: '...', proxy: { '/api': 'https://api.example.com' }, spa: true });
 */
import { deployHandler } from './deploy.js';

/**
 * Files from an assets binding (`env.ASSETS`). A redirect or an error status is "not there", so the handler's own 404 and SPA fallback apply.
 * @param {{ fetch: (request: Request) => Promise<Response> }} assets
 */
export function cloudflareFiles(assets) {
  return async (/** @type {string} */ path) => {
    const res = await assets.fetch(new Request(`https://assets.invalid${path.split('/').map(encodeURIComponent).join('/')}`, { redirect: 'manual' }));
    if (res.status !== 200) return null;
    const type = res.headers.get('content-type');
    return { body: new Uint8Array(await res.arrayBuffer()), ...(type ? { type } : {}) };
  };
}

/**
 * @param {Omit<Parameters<typeof deployHandler>[0], 'files' | 'render' | 'transform' | 'packages'>} options  `csp`, `proxy`, `spa`, `base`, `headers`, `fetch`, `onError`
 * @returns {{ fetch: (request: Request, env: { ASSETS: { fetch: (request: Request) => Promise<Response> } }, ctx?: unknown) => Promise<Response> }}
 */
export function cloudflareWorker(options = {}) {
  /** @type {WeakMap<object, (request: Request) => Promise<Response>>} */
  const handlers = new WeakMap();
  return {
    async fetch(request, env) {
      if (!env?.ASSETS || typeof env.ASSETS.fetch !== 'function') return new Response('xoong: the ASSETS binding is missing; wrangler.toml needs [assets] binding = "ASSETS"', { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8' } });
      let handler = handlers.get(env.ASSETS);
      if (!handler) handlers.set(env.ASSETS, handler = deployHandler({ ...options, files: cloudflareFiles(env.ASSETS) }));
      return handler(request);
    },
  };
}
