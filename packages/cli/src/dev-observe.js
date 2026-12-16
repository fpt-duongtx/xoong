// @ts-check
/**
 * `xoong dev` and @xoong/observe (ADR-0030): the batches of the page arrive at the configured endpoint (default /api/observe) and each event is
 * printed as one line, so the setup can be seen working before the backend has the operation. A backend that handles the endpoint (the proxy
 * answers it with anything but 404, 405 or 501, or is not running) keeps it: this only fills the gap.
 */

const KINDS = { vital: ['name', 'value'], error: ['message'], api: ['operation', 'status'] };

/** What is wrong with a batch, or null. A small check of the batch schema of @xoong/observe/schema (the endpoint of a real backend validates the whole schema). */
export function checkBatch(/** @type {any} */ batch) {
  if (!Array.isArray(batch) || !batch.length) return 'a batch is a JSON array with at least one event';
  if (batch.length > 100) return 'a batch has at most 100 events';
  for (const [i, e] of batch.entries()) {
    const need = e && typeof e === 'object' ? KINDS[/** @type {keyof typeof KINDS} */ (e.type)] : undefined;
    if (!need) return `event ${i}: "type" must be vital, error or api`;
    for (const key of ['view', 't', ...need]) if (e[key] === undefined) return `event ${i} (${e.type}): "${key}" is missing`;
  }
  return null;
}

/** One line for one event. */
export function describe(/** @type {any} */ e) {
  const where = `${e.route ?? '-'} ${String(e.view).slice(0, 8)}`;
  if (e.type === 'vital') return `${e.name} ${e.value}${e.name === 'CLS' ? '' : ' ms'}  ${where}`;
  if (e.type === 'error') return `error "${String(e.message).slice(0, 80)}"  ${where}`;
  return `${['api', e.operation, e.method, e.path].filter(Boolean).join(' ')} -> ${e.status || 'no answer'}${e.code ? ` ${e.code}` : ''}  ${where}`;
}

/**
 * Wrap the dev handler: a POST to `path` that the backend does not handle is answered here (204) and printed.
 * @param {(request: Request) => Promise<Response>} handler
 * @param {{ path: string, log?: (line: string) => void }} options
 */
export function withObserve(handler, { path, log = (line) => console.log(line) }) {
  return async (/** @type {Request} */ request) => {
    if (request.method !== 'POST' || new URL(request.url).pathname !== path) return handler(request);
    const copy = request.clone();
    const answer = await handler(request);
    if (![404, 405, 501, 502].includes(answer.status)) return answer;
    let batch;
    try { batch = JSON.parse(await copy.text()); } catch { batch = null; }
    const problem = checkBatch(batch);
    if (problem) return new Response(JSON.stringify({ title: 'Not an observe batch', detail: problem, status: 400 }), { status: 400, headers: { 'content-type': 'application/problem+json' } });
    for (const e of batch) log(`observe  ${describe(e)}`);
    return new Response(null, { status: 204 });
  };
}
