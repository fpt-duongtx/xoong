// @ts-check
/**
 * Builds the OpenAPI 3.1 document from the operations that the Postman and HAR converters found (one place, so both give the same shape).
 * An intermediate operation:
 *   { method, path, name?, tags?, summary?, pathTypes?: {name: schema}, query: [{ name, schema, required?, description? }],
 *     body?: { json: any[] } | { form: {name: schema}, multipart?: boolean }, responses: { [status]: { description?, examples: any[] } } }
 * Several entries with the same method and path are one operation. Findings: XO181 (inferred shapes), XO183 (an operationId that was made up).
 */
import { schemaFromExamples, mergeSchemas, pascal, camel, singular } from './infer.js';

const STATUS_TEXT = { 200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 422: 'Unprocessable Entity', 500: 'Internal Server Error' };
const GENERIC = new Set(['items', 'data', 'results', 'records', 'list', 'rows', 'content', 'entries']);

/** `getUsers`, `getUsersById`, `postUsersByIdPosts`: the method and the path, when nothing better exists. */
export function operationIdFrom(/** @type {string} */ method, /** @type {string} */ path) {
  const parts = path.split('/').filter(Boolean).map((s) => (/^\{.*\}$/.test(s) ? 'By' + pascal(s.slice(1, -1)) : pascal(s)));
  return method.toLowerCase() + (parts.join('') || 'Root');
}

const paramNames = (/** @type {string} */ path) => [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
/** The name of the resource a path is about: its last segment that is not a parameter, singular and in PascalCase (`/users/{id}` is User). */
const resourceOf = (/** @type {string} */ path) => pascal(singular([...path.split('/').filter((s) => s && !/\{/.test(s))].pop() ?? 'Item'));

/**
 * @param {{ title: string, description?: string, operations: any[], hints?: any }} input
 * @returns {{ document: any, problems: any[] }}
 */
export function buildDocument({ title, description, operations, hints, keepExamples = false }) {
  /** @type {any[]} */
  const problems = [];
  /** @type {Map<string, any>} */
  const merged = new Map();
  for (const op of operations) {
    const key = `${op.method} ${op.path}`;
    const into = merged.get(key);
    if (!into) { merged.set(key, { ...op, tags: [...(op.tags ?? [])], query: [...op.query], responses: Object.fromEntries(Object.entries(op.responses).map(([s, r]) => [s, { ...r, examples: [...r.examples] }])), body: op.body && 'json' in op.body ? { json: [...op.body.json] } : op.body, count: 1 }); continue; }
    into.count++;
    for (const t of op.tags ?? []) if (!into.tags.includes(t)) into.tags.push(t);
    for (const q of op.query) {
      const have = into.query.find((x) => x.name === q.name);
      if (have) { have.schema = mergeSchemas(have.schema, q.schema); have.required = have.required && q.required; } else into.query.push({ ...q, required: false });
    }
    for (const q of into.query) if (!op.query.some((x) => x.name === q.name)) q.required = false;
    for (const [s, r] of Object.entries(op.responses)) {
      if (into.responses[s]) into.responses[s].examples.push(...r.examples); else into.responses[s] = { ...r, examples: [...r.examples] };
    }
    if (op.body && into.body && 'json' in op.body && 'json' in into.body) into.body.json.push(...op.body.json);
    else if (op.body && !into.body) into.body = op.body;
    into.pathTypes = { ...(op.pathTypes ?? {}), ...(into.pathTypes ?? {}) };
  }

  // operation ids: the request's own name when it has one, else the method and the path; never twice
  const used = new Set();
  const idOf = new Map();
  for (const [key, op] of merged) {
    const fromName = op.name ? camel(op.name) : '';
    const inferred = fromName && fromName.length <= 60 ? fromName : operationIdFrom(op.method, op.path);
    let id = inferred;
    for (let n = 2; used.has(id); n++) id = inferred + n;
    const rename = hints?.operationIds?.[key] ?? hints?.operationIds?.[id]; // by "METHOD /path" or by the id that was made
    const hinted = typeof rename === 'string' && rename !== id;
    if (hinted) { id = rename; for (let n = 2; used.has(id); n++) id = rename + n; }
    used.add(id);
    idOf.set(key, id);
    if (!hinted) problems.push({ level: 'warn', code: 'XO183', where: key, message: `the source has no operationId for ${key}; "${id}" was made from the ${fromName && fromName === inferred ? 'request name' : 'method and path'}`, fix: `Rename it with "operationIds": { "${id}": "newName" } in the hints file, or keep it` });
  }

  const schemas = /** @type {Record<string, any>} */ ({});
  const lift = (/** @type {string} */ name, /** @type {any} */ schema) => { schemas[name] = mergeSchemas(schemas[name], schema); return { $ref: `#/components/schemas/${name}` }; };
  const isObject = (/** @type {any} */ s) => s?.type === 'object' && s.properties;
  /** An object becomes a named schema; an array of objects an array of one; an envelope also lifts its arrays of objects. */
  const liftResponse = (/** @type {any} */ schema, /** @type {any} */ op, /** @type {string} */ id) => {
    const resource = resourceOf(op.path);
    if (isObject(schema)) {
      const properties = Object.fromEntries(Object.entries(schema.properties).map(([k, p]) => {
        const s = /** @type {any} */ (p);
        return [k, s.type === 'array' && isObject(s.items) ? { ...s, items: lift(GENERIC.has(k) ? resource : pascal(singular(k)), s.items) } : s];
      }));
      const envelope = Object.values(properties).some((p) => /** @type {any} */ (p).type === 'array' && /** @type {any} */ (p).items?.$ref);
      const whole = { ...schema, properties };
      return envelope ? lift(`${pascal(id)}Response`, whole) : lift(resource, whole);
    }
    if (schema?.type === 'array' && isObject(schema.items)) return { type: 'array', items: lift(resource, schema.items) };
    return schema;
  };

  /** @type {Record<string, any>} */
  const paths = {};
  for (const [key, op] of merged) {
    const id = /** @type {string} */ (idOf.get(key));
    const item = paths[op.path] ?? (paths[op.path] = {});
    const o = /** @type {any} */ ({ operationId: id });
    if (op.summary) o.summary = op.summary;
    if (op.tags?.length) o.tags = op.tags;
    const parameters = [
      ...paramNames(op.path).map((name) => ({ name, in: 'path', required: true, schema: op.pathTypes?.[name] ?? { type: 'string' } })),
      ...op.query.map((q) => ({ name: q.name, in: 'query', ...(q.required ? { required: true } : {}), ...(q.description ? { description: q.description } : {}), schema: q.schema })),
    ];
    if (parameters.length) o.parameters = parameters;
    if (op.body && 'json' in op.body && op.body.json.length) {
      const schema = schemaFromExamples(op.body.json);
      o.requestBody = { required: true, content: { 'application/json': { schema: isObject(schema) ? lift(`${pascal(id)}Request`, schema) : schema } } };
      if (op.body.json.length === 1 && isObject(schema)) problems.push({ level: 'warn', code: 'XO181', where: key, message: `the request body of ${key} was inferred from one example, so every field is required`, fix: `Add a second example body to the request in the source, or loosen the fields in the converted document (xoong convert, then edit)` });
    } else if (op.body && 'form' in op.body) {
      o.requestBody = { content: { [op.body.multipart ? 'multipart/form-data' : 'application/x-www-form-urlencoded']: { schema: { type: 'object', properties: op.body.form } } } };
    }
    o.responses = {};
    let success = false;
    for (const [status, r] of Object.entries(op.responses).sort(([a], [b]) => a.localeCompare(b))) {
      const res = /** @type {any} */ ({ description: r.description || STATUS_TEXT[status] || 'Response' });
      if (r.examples.length) {
        const schema = schemaFromExamples(r.examples);
        res.content = { 'application/json': { schema: /^2/.test(status) ? liftResponse(schema, op, id) : schema } };
        // The recorded bodies are only kept on request (`xoong mock` seeds its data from them); a converted document never holds them otherwise.
        if (keepExamples && /^2/.test(status)) res.content['application/json'].examples = Object.fromEntries(r.examples.map((e, i) => [`recorded${i + 1}`, { value: e }]));
        if (/^2/.test(status) && r.examples.reduce((n, e) => n + (Array.isArray(e) ? e.length : 1), 0) === 1 && (isObject(schema) || schema?.type === 'array')) problems.push({ level: 'warn', code: 'XO181', where: key, message: `the ${status} response of ${key} was inferred from one example, so every field is required`, fix: `Save a second example response to the request in the source, or loosen the fields in the converted document (xoong convert, then edit)` });
      }
      if (/^2/.test(status)) { success = true; if (!r.examples.length && status !== '204') problems.push({ level: 'warn', code: 'XO181', where: key, message: `no example JSON response is saved for the ${status} response of ${key}, so its shape is unknown`, fix: 'Save an example response for this request in the source, then convert again' }); }
      o.responses[status] = res;
    }
    if (!success) {
      o.responses['200'] = { description: 'OK' };
      problems.push({ level: 'warn', code: 'XO181', where: key, message: `no response is saved for ${key}, so its shape is unknown`, fix: 'Save an example response for this request in the source, then convert again' });
    }
    item[op.method.toLowerCase()] = o;
  }

  const document = {
    openapi: '3.1.0',
    info: { title, version: '0.0.0', ...(description ? { description } : {}) },
    paths,
    ...(Object.keys(schemas).length ? { components: { schemas } } : {}),
  };
  return { document, problems };
}
