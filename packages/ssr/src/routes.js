// @ts-check
/** Many URLs for one page pattern: `xoong render --routes` and `--from-operation`. */

/** Fill `/products/:id` with values. Throws when one is missing. @param {string} pattern @param {Record<string, any>} values */
export function routeUrl(pattern, values) {
  return pattern.replace(/:([A-Za-z_]\w*)/g, (_, name) => {
    const v = values[name];
    if (v === undefined || v === null || v === '') throw new Error(`xoong: the route "${pattern}" needs a value for :${name}`);
    return encodeURIComponent(String(v));
  });
}

/**
 * Ask the API for the values of a route's parameters: call a list operation and take `param` from each row, so a catalogue is
 * prerendered without a hand-written list. Pages of the list are followed with `limit` and `offset` when the operation takes them.
 * @param {{ operations: any, operation: string, param: string, pattern: string, baseUrl?: string, fetch?: typeof fetch, headers?: Record<string, string>, field?: string, pageSize?: number }} o
 * @returns {Promise<string[]>} URL paths
 */
export async function routesFromOperation({ operations, operation, param, pattern, baseUrl = '', fetch: f = globalThis.fetch, headers = {}, field = param, pageSize = 100 }) {
  const op = operations.operations?.[operation];
  if (!op) throw new Error(`xoong: no operation "${operation}" in the operations file`);
  if (String(op.method).toUpperCase() !== 'GET' || /\{/.test(op.path)) throw new Error(`xoong: --from-operation needs a list (GET with no path parameter); "${operation}" is ${op.method} ${op.path}`);
  const paged = (op.query ?? []).includes('limit') && (op.query ?? []).includes('offset');
  const urls = [];
  for (let offset = 0; ; offset += pageSize) {
    const url = baseUrl + op.path + (paged ? `?limit=${pageSize}&offset=${offset}` : '');
    const res = await f(url, { headers });
    if (!res.ok) throw new Error(`xoong: ${operation} answered ${res.status}`);
    const body = await res.json();
    const rows = Array.isArray(body) ? body : body?.items;
    if (!Array.isArray(rows)) throw new Error(`xoong: ${operation} did not answer a list (an array or { items })`);
    for (const row of rows) urls.push(routeUrl(pattern, { [param]: row?.[field] }));
    if (!paged || rows.length < pageSize || (typeof body?.total === 'number' && offset + pageSize >= body.total)) break;
  }
  return urls;
}
