// @ts-check
/**
 * `dataApi`: the app's own data, answered in this process, for request-time rendering (`createRenderer({ api })`).
 * It is a stand-in for the backend's HTTP API, not a second one: the page reads the same OpenAPI operations as in the browser, only the answer
 * does not cross the network. Each route is a path pattern of the API and an async function of that route's data:
 *
 *   const api = dataApi({
 *     '/days/:date': async ({ params }) => bundle.days[params.date] ?? null,   // null or undefined: 404
 *   });
 *
 * A route function gets `{ params, query, headers, request }` and returns the value (answered as JSON), `null`/`undefined` (404), or a `Response`
 * (used as it is). A thrown error answers 500 and goes to `onError`; its message is not sent. A path no route matches answers 404.
 */
import { matchPath } from './render.js';

const problem = (status, title) => new Response(JSON.stringify({ title, status }), { status, headers: { 'content-type': 'application/problem+json' } });

/**
 * @param {Record<string, (ctx: { params: Record<string, string>, query: URLSearchParams, headers: Headers, request: Request }) => any>} routes
 * @param {{ base?: string, cache?: string, onError?: (error: unknown, request: Request) => void }} [options]
 *   `base`: a path prefix the API is reached under (`/api`). `cache`: the `Cache-Control` of a 200 answer, for when browsers (or a CDN) reach this function too.
 * @returns {(request: Request) => Promise<Response>}
 */
export function dataApi(routes, { base = '', cache, onError } = {}) {
  const prefix = base.replace(/\/+$/, '');
  const list = Object.entries(routes);
  return async (request) => {
    const url = new URL(request.url);
    if (request.method !== 'GET' && request.method !== 'HEAD') return problem(405, 'Method not allowed');
    if (prefix && !(url.pathname === prefix || url.pathname.startsWith(prefix + '/'))) return problem(404, 'Not found');
    const path = prefix ? url.pathname.slice(prefix.length) || '/' : url.pathname;
    for (const [pattern, fn] of list) {
      const params = matchPath(pattern, path);
      if (!params) continue;
      try {
        const value = await fn({ params, query: url.searchParams, headers: request.headers, request });
        if (value instanceof Response) return value;
        if (value === null || value === undefined) return problem(404, 'Not found');
        return new Response(request.method === 'HEAD' ? null : JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json', ...(cache ? { 'cache-control': cache } : {}) } });
      } catch (error) {
        onError?.(error, request);
        return problem(500, 'Internal error');
      }
    }
    return problem(404, 'Not found');
  };
}
