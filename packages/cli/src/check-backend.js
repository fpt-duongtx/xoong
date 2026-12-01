// @ts-check
/**
 * `xoong check-backend <url>`: asks a running backend whether it follows docs/backend-contract.md.
 *
 * It only ever sends GET requests (the contract says a read has no side effects), so it is safe to point at a development
 * server and never creates, changes or deletes a record. What it cannot know without writing (that a POST returns the changed
 * record, that a 422 carries field messages) it leaves to the contract page and says so in the summary.
 */

/**
 * @typedef {object} BackendFinding
 * @property {'error' | 'warning'} level
 * @property {string} code     XB01 ... : the backend contract, not the HTML syntax (XO...)
 * @property {string} where    the operation or the path the finding is about
 * @property {string} message
 * @property {string} fix
 */

/**
 * @typedef {object} Options
 * @property {Record<string, string>} [headers]  sent with every request (an Authorization header for a protected backend)
 * @property {string} [stream]                   the path of the live endpoint (what `configure({ streamUrl })` is set to)
 * @property {typeof fetch} [fetch]
 * @property {number} [timeout]                  milliseconds for one request (default 5000)
 */

/** Every code this check can report, with what it means. The documentation site prints this table; the test keeps it in step with the code. */
export const BACKEND_CODES = {
  XB01: ['warning', 'The operations table has no GET operation without a path parameter, so there is nothing to ask.'],
  XB02: ['error', 'The backend did not answer (wrong URL, not running, timeout).'],
  XB03: ['warning', 'A read answered 401 or 403 and was not checked: pass the credentials with --header.'],
  XB04: ['error', 'A read of a list with no parameters answered an error status.'],
  XB05: ['error', 'A read did not answer JSON.'],
  XB06: ['warning', 'A JSON body without a JSON content-type.'],
  XB07: ['warning', 'A read answered 400 or 422 and was not checked: it may need a query parameter the check cannot invent.'],
  XB10: ['error', 'A list has no `items` array (or the response is not an array).'],
  XB11: ['error', 'The operation takes limit or offset but the response has no numeric `total`.'],
  XB12: ['error', 'A row of an entity has no id.'],
  XB13: ['error', '`limit=1` returned more than one row.'],
  XB14: ['warning', 'Sorting by a field that does not exist answered 200 instead of 400.'],
  XB20: ['warning', 'A path that does not exist did not answer 404.'],
  XB21: ['warning', 'The 404 body is not JSON.'],
  XB30: ['error', 'The live endpoint did not answer 200 (or did not answer at all).'],
  XB31: ['error', 'The live endpoint is not `text/event-stream`.'],
  XB32: ['error', 'An event is not JSON.'],
  XB33: ['error', 'An event type is not patch, upsert, delete or resync.'],
  XB34: ['error', 'A patch, upsert or delete event has no `entity` or no `id`.'],
};

const EVENT_TYPES = ['patch', 'upsert', 'delete', 'resync'];

/** `/users/{id}` has a parameter that a check cannot invent, so only paths without one are asked. */
const hasPathParam = (/** @type {string} */ path) => path.includes('{');

/**
 * @param {string} base  the backend's base URL, `http://localhost:8080`
 * @param {{ operations: Record<string, any>, entities?: Record<string, any> }} table  what `xoong sync` wrote (operations.json)
 * @param {Options} [options]
 * @returns {Promise<{ findings: BackendFinding[], checked: number }>}
 */
export async function checkBackend(base, table, options = {}) {
  const doFetch = options.fetch ?? globalThis.fetch;
  const timeout = options.timeout ?? 5000;
  const root = base.replace(/\/+$/, '');
  /** @type {BackendFinding[]} */ const findings = [];
  const add = (/** @type {BackendFinding['level']} */ level, /** @type {string} */ code, /** @type {string} */ where, /** @type {string} */ message, /** @type {string} */ fix) => findings.push({ level, code, where, message, fix });

  /** One GET with a timeout. Never throws: a network failure is a result with status 0. */
  const get = async (/** @type {string} */ path, /** @type {Record<string, string>} */ extra = {}) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await doFetch(root + path, { headers: { accept: 'application/json', ...options.headers, ...extra }, signal: ctrl.signal });
      const type = res.headers.get('content-type') ?? '';
      const text = await res.text();
      /** @type {any} */ let json;
      let parsed = false;
      try { json = JSON.parse(text); parsed = true; } catch { /* not JSON */ }
      return { status: res.status, type, text, json, parsed };
    } catch (e) {
      return { status: 0, type: '', text: String(e instanceof Error ? e.message : e), json: undefined, parsed: false };
    } finally { clearTimeout(timer); }
  };

  let checked = 0;
  const ops = Object.values(table.operations ?? {});

  // The backend answers at all.
  const lists = ops.filter((o) => o.method === 'GET' && !hasPathParam(o.path));
  if (!lists.length) add('warning', 'XB01', root, 'the operations table has no GET operation without a path parameter, so there is nothing to ask', 'Run `xoong sync` on the OpenAPI document of this backend.');

  for (const op of lists) {
    const query = new Set(op.query ?? []);
    const itemsProp = op.response?.t === 'object' ? op.response.props?.items : undefined;
    const isList = itemsProp?.t === 'array' || op.response?.t === 'array';
    const where = `${op.id} (GET ${op.path})`;
    const res = await get(op.path);
    checked++;
    if (res.status === 0) { add('error', 'XB02', where, `no answer: ${res.text}`, 'Is the backend running at this URL? Pass the base URL that the API paths are relative to.'); continue; }
    if (res.status === 401 || res.status === 403) { add('warning', 'XB03', where, `answered ${res.status}, so it was not checked`, 'Pass the credentials the screens use: --header "Authorization: Bearer <token>".'); continue; }
    if (res.status === 400 || res.status === 422) { add('warning', 'XB07', where, `answered ${res.status}, so it was not checked`, 'If the operation needs a query parameter, this is expected; the check asks without parameters.'); continue; }
    if (res.status >= 400) { add('error', 'XB04', where, `answered ${res.status}`, 'A read of a list with no parameters should succeed. Check the path in the OpenAPI document against the backend.'); continue; }
    if (!res.parsed) { add('error', 'XB05', where, `the body is not JSON (content-type ${res.type || 'none'})`, 'Answer with JSON, and a JSON content-type.'); continue; }
    if (!/json/i.test(res.type)) add('warning', 'XB06', where, `content-type is "${res.type || 'none'}", not JSON`, 'Send Content-Type: application/json.');
    if (!isList) continue;

    const body = res.json;
    const rows = Array.isArray(body) ? body : body?.items;
    if (!Array.isArray(rows)) { add('error', 'XB10', where, 'the rows are not in an `items` array', 'Return { "items": [...], "total": n }, or put `of="field"` on the table.'); continue; }
    const paged = query.has('limit') || query.has('offset');
    if (paged && !Array.isArray(body) && typeof body.total !== 'number') add('error', 'XB11', where, 'the operation takes limit/offset but the response has no numeric `total`', 'Add `total` (the count of all rows): <xo-table page-size> shows Next only while offset + limit < total.');

    // Identity: every row of an entity has its id.
    const entity = itemsProp?.items?.t === 'entity' ? itemsProp.items.name : op.response?.items?.t === 'entity' ? op.response.items.name : undefined;
    const idKeys = entity ? [].concat(table.entities?.[entity]?.id ?? []) : [];
    if (entity && idKeys.length && rows.length) {
      const missing = rows.findIndex((r) => idKeys.some((k) => r?.[k] === undefined || r?.[k] === null));
      if (missing >= 0) add('error', 'XB12', where, `row ${missing} of ${entity} has no ${idKeys.join(' + ')}`, `Every ${entity} needs ${idKeys.join(' and ')}, or declare the identity with x-xoong-id / a hint. Without it, two screens do not share the record.`);
    }

    if (query.has('limit') && rows.length > 1) {
      const one = await get(`${op.path}?limit=1`);
      checked++;
      const n = Array.isArray(one.json) ? one.json.length : one.json?.items?.length;
      if (one.status === 200 && typeof n === 'number' && n > 1) add('error', 'XB13', where, `limit=1 returned ${n} rows`, 'Honour `limit`: the table asks for one page at a time.');
    }
    if (query.has('sort')) {
      const bad = await get(`${op.path}?sort=__xoong_no_such_field__`);
      checked++;
      if (bad.status === 200) add('warning', 'XB14', where, 'sorting by a field that does not exist answered 200', 'Answer 400 for an unknown sort field, so a wrong column name is not silent.');
    }
  }

  // An error is JSON, and a missing thing is a 404.
  const missing = await get('/__xoong_check_404__');
  checked++;
  if (missing.status !== 0) {
    if (missing.status !== 404) add('warning', 'XB20', 'GET /__xoong_check_404__', `a path that does not exist answered ${missing.status}, not 404`, 'Answer 404 for what is not there (a single-page app fallback in front of the API hides this).');
    else if (!missing.parsed || !/json/i.test(missing.type)) add('warning', 'XB21', 'GET /__xoong_check_404__', `the 404 body is ${missing.parsed ? 'JSON with the wrong content-type' : 'not JSON'} (content-type ${missing.type || 'none'})`, 'Answer errors as JSON (application/problem+json or { "error": { "code", "message" } }): a toast shows the message.');
  }

  if (options.stream) {
    checked++;
    findings.push(...await checkStream(root, options.stream, { headers: options.headers, fetch: doFetch, timeout }));
  }
  return { findings, checked };
}

/**
 * Opens the live endpoint, reads until the first event or the timeout, and checks what arrived. A quiet stream is fine: the
 * backend is not asked to send anything.
 * @returns {Promise<BackendFinding[]>}
 */
async function checkStream(/** @type {string} */ root, /** @type {string} */ path, /** @type {{ headers?: Record<string, string>, fetch: typeof fetch, timeout: number }} */ o) {
  /** @type {BackendFinding[]} */ const out = [];
  const where = `GET ${path} (live)`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), o.timeout);
  try {
    const res = await o.fetch(root + path, { headers: { accept: 'text/event-stream', ...o.headers }, signal: ctrl.signal });
    if (res.status !== 200) { out.push({ level: 'error', code: 'XB30', where, message: `answered ${res.status}`, fix: 'The stream endpoint must answer 200. Check the path (configure({ streamUrl })) and the credentials.' }); return out; }
    const type = res.headers.get('content-type') ?? '';
    if (!/text\/event-stream/i.test(type)) out.push({ level: 'error', code: 'XB31', where, message: `content-type is "${type || 'none'}"`, fix: 'Send Content-Type: text/event-stream; the browser EventSource refuses anything else.' });
    const reader = res.body?.getReader();
    if (!reader) return out;
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const data = buffer.split('\n').find((l) => l.startsWith('data:'));
      if (data !== undefined && buffer.includes('\n\n', buffer.indexOf(data))) {
        let event;
        try { event = JSON.parse(data.slice(5)); } catch { out.push({ level: 'error', code: 'XB32', where, message: 'an event is not JSON', fix: 'Each message is one JSON object on a data: line.' }); break; }
        if (!EVENT_TYPES.includes(event?.type)) out.push({ level: 'error', code: 'XB33', where, message: `event type "${event?.type}" is not one of ${EVENT_TYPES.join(', ')}`, fix: 'See the live updates section of docs/backend-contract.md.' });
        else if (event.type !== 'resync' && (typeof event.entity !== 'string' || event.id === undefined)) out.push({ level: 'error', code: 'XB34', where, message: `a ${event.type} event needs "entity" (the schema name) and "id"`, fix: 'Send { "type": "patch", "entity": "User", "id": "42", ... }.' });
        break;
      }
    }
    ctrl.abort();
  } catch (e) {
    if (!(e instanceof Error && e.name === 'AbortError')) out.push({ level: 'error', code: 'XB30', where, message: `no answer: ${e instanceof Error ? e.message : e}`, fix: 'Is the stream endpoint reachable at this URL?' });
  } finally { clearTimeout(timer); }
  return out;
}

/** Findings as text, one per line with its fix, and a summary that says what was not checked. */
export function formatBackendFindings(/** @type {BackendFinding[]} */ findings, /** @type {number} */ checked) {
  const lines = findings.map((f) => `${f.level} ${f.code}  ${f.where}\n  ${f.message}\n  fix: ${f.fix}`);
  const errors = findings.filter((f) => f.level === 'error').length;
  lines.push(`${checked} requests (GET only), ${errors} errors, ${findings.length - errors} warnings`);
  lines.push('Not checked, because it would need a write: that POST, PUT and PATCH return the changed record, and that 422 carries field messages. See docs/backend-contract.md.');
  return lines.join('\n');
}
