// @ts-check
/**
 * Postman collection (v2.0 and v2.1) to OpenAPI 3.1. Folders are tags (the top-level folder), each request is an operation, `:id` and
 * `{{id}}` path parts are parameters, and the saved responses are the examples the schemas are made from (see infer.js).
 * Scripts and auth helpers are dropped with a finding (XO184); headers are never copied.
 */
import { schemaOfText } from './infer.js';
import { buildDocument } from './build.js';

const parseJson = (/** @type {string} */ text) => { try { return JSON.parse(text); } catch { return undefined; } };

/** The text of Postman's string-or-{value} path parts, as a template segment: `:id` and `{{id}}` become `{id}`. */
const segment = (/** @type {any} */ s) => String(typeof s === 'object' && s ? s.value ?? '' : s ?? '').replace(/^:(\w+)$/, '{$1}').replace(/\{\{\s*([^}\s]+)\s*\}\}/g, '{$1}');

function parseUrl(/** @type {any} */ url) {
  const raw = typeof url === 'string' ? url : url?.raw ?? '';
  let parts;
  if (url && typeof url === 'object' && Array.isArray(url.path)) parts = url.path.map(segment);
  else if (url && typeof url === 'object' && typeof url.path === 'string') parts = url.path.split('/').map(segment);
  else {
    let rest = raw.split('#')[0].split('?')[0].replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '').replace(/^\{\{[^}]*\}\}/, '');
    if (!rest.startsWith('/') && !/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !raw.startsWith('{{')) rest = rest.replace(/^[^/]*/, ''); // "localhost:3000/users": the first part is the host
    parts = rest.split('/').map(segment);
  }
  parts = parts.filter(Boolean);
  if (parts.length && /^\{[^}]*(url|host|server|base)[^}]*\}$/i.test(parts[0])) parts.shift(); // {{baseUrl}} written as a path part
  let query = Array.isArray(url?.query) ? url.query : [];
  if (!query.length && raw.includes('?')) query = raw.split('#')[0].split('?')[1].split('&').filter(Boolean).map((kv) => { const [key, ...v] = kv.split('='); return { key: decodeURIComponent(key), value: v.join('=') }; });
  const variables = Object.fromEntries((Array.isArray(url?.variable) ? url.variable : []).filter((v) => v?.key).map((v) => [v.key, v.value]));
  return { path: '/' + parts.join('/'), query, variables };
}

/** The JSON of a raw body that may hold {{placeholders}}; undefined when it is not JSON. */
function jsonBody(/** @type {string} */ raw) {
  const direct = parseJson(raw);
  if (direct !== undefined) return direct;
  return parseJson(raw.replace(/(?<!")\{\{[^}]*\}\}(?!")/g, 'null'));
}

const hasScript = (/** @type {any} */ events) => (events ?? []).some((e) => e?.script && [].concat(e.script.exec ?? []).join('').trim());

export const postman = {
  name: 'postman',
  detect(/** @type {string} */ text, /** @type {string} */ filename = '') {
    if (text.trimStart()[0] === '{') {
      const doc = parseJson(text);
      if (doc?.info && Array.isArray(doc.item) && !doc.paths && !doc.openapi) return /getpostman\.com\/json\/collection\/v2\./.test(String(doc.info.schema ?? '')) || !doc.info.schema;
    }
    return /\.postman_collection\.json$/i.test(filename) && !!parseJson(text);
  },
  convert(/** @type {string} */ text, /** @type {any} */ options = {}) {
    const collection = parseJson(text);
    if (!collection?.info || !Array.isArray(collection.item)) throw new Error('not a Postman collection (no "info" and "item")');
    /** @type {any[]} */ const problems = [];
    /** @type {any[]} */ const operations = [];
    let scripts = false;
    const variables = Object.fromEntries((collection.variable ?? []).filter((v) => v?.key).map((v) => [v.key, v.value]));
    if (collection.auth) problems.push({ level: 'warn', code: 'XO184', where: 'collection auth', message: 'the collection sets an authentication helper, which is not converted', fix: 'Send credentials with configure({ headers: () => ({ Authorization: ... }) }) in the app' });
    if (hasScript(collection.event)) scripts = true;

    const walk = (/** @type {any[]} */ items, /** @type {string | undefined} */ tag) => {
      for (const item of items) {
        if (Array.isArray(item.item)) { walk(item.item, tag ?? item.name); continue; }
        const request = typeof item.request === 'string' ? { method: 'GET', url: item.request } : item.request;
        if (!request) continue;
        const method = String(request.method ?? 'GET').toUpperCase();
        const { path, query, variables: pathVars } = parseUrl(request.url);
        const where = `${method} ${path}`;
        if (hasScript(item.event)) scripts = true;
        if (request.auth && request.auth.type !== 'noauth') problems.push({ level: 'warn', code: 'XO184', where, message: `the request "${item.name}" sets authentication, which is not converted`, fix: 'Send credentials with configure({ headers: () => ({ Authorization: ... }) }) in the app' });
        const pathTypes = {};
        for (const m of path.matchAll(/\{([^}]+)\}/g)) pathTypes[m[1]] = schemaOfText([String(pathVars[m[1]] ?? variables[m[1]] ?? '')].filter(Boolean));
        /** @type {any} */ let body;
        const b = request.body;
        if (b?.mode === 'raw' && String(b.raw ?? '').trim()) {
          const json = jsonBody(b.raw);
          if (json !== undefined) body = { json: [json] };
          else problems.push({ level: 'warn', code: 'XO184', where, message: `the body of "${item.name}" is not JSON, so it is left out of the request`, fix: 'Describe the body in the OpenAPI document by hand (xoong convert, then edit)' });
        } else if (b?.mode === 'urlencoded' || b?.mode === 'formdata') {
          const fields = (b[b.mode] ?? []).filter((f) => f?.key && !f.disabled);
          body = { form: Object.fromEntries(fields.map((f) => [f.key, f.type === 'file' ? { type: 'string', format: 'binary' } : schemaOfText([String(f.value ?? '')].filter((v) => v && !v.includes('{{')))])), multipart: b.mode === 'formdata' };
        } else if (b?.mode === 'graphql') problems.push({ level: 'warn', code: 'XO184', where, message: `the GraphQL body of "${item.name}" is not converted`, fix: 'xoong does not talk GraphQL; see ADR-0018 (not in this decision)' });
        const responses = {};
        for (const r of item.response ?? []) {
          const status = String(r.code ?? 200);
          const entry = responses[status] ?? (responses[status] = { description: r.status ?? '', examples: [] });
          const json = typeof r.body === 'string' && r.body.trim() ? parseJson(r.body) : undefined;
          if (json !== undefined) entry.examples.push(json);
        }
        operations.push({
          method, path, name: item.name, tags: tag ? [tag] : [], pathTypes, body, responses,
          query: query.filter((q) => q?.key && !q.disabled).map((q) => ({ name: q.key, schema: schemaOfText([String(q.value ?? '')].filter((v) => v && !v.includes('{{'))), required: false, ...(q.description ? { description: String(q.description) } : {}) })),
        });
      }
    };
    walk(collection.item, undefined);
    if (scripts) problems.push({ level: 'warn', code: 'XO184', where: 'scripts', message: 'pre-request or test scripts in the collection are not converted', fix: 'Nothing is lost for the API shape; move any logic that matters into the app' });
    const built = buildDocument({ title: collection.info.name ?? 'API', description: typeof collection.info.description === 'string' ? collection.info.description : undefined, operations, hints: options.hints, keepExamples: options.keepExamples });
    return { document: built.document, problems: [...problems, ...built.problems] };
  },
};
