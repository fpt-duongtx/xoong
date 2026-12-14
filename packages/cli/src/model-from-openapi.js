// @ts-check
/**
 * `modelFromOpenApi(document, hints)` (ADR-0026): a data model inferred from an OpenAPI document, the counterpart of `model-import.js` (which reads SQL).
 * An entity is a component schema with an identity that a collection `GET` returns and an item `GET` returns, on the paths `/things` and `/things/{id}`.
 * `POST`, `PATCH`/`PUT` and `DELETE` on those paths are its writes. What is not that (`POST /users/{id}/disable`, `GET /reports/sales`) is answered
 * from the document's examples; each such place is a finding (XO193 to XO196), never a silent guess.
 *
 * The mapping of JSON Schema to fields (types and formats, `$defs` next to `definitions`, a plain root schema as a source, unions reduced to their one
 * real member) follows what schema-tool (fpt-duongtx/schema-tool, `packages/parser/src/schema.ts`) does; this is a rewrite in plain JavaScript for xoong's model.
 */
import { validateModel, tableName, pluralName, ModelError } from './model.js';
import { sampleSchema } from './mock-sample.js';

/** @typedef {import('./model.js').Model} Model @typedef {import('./model.js').Field} Field */
/** @typedef {{ level: 'error' | 'warn', code: string, where: string, message: string, fix: string }} Finding */
/**
 * @typedef {object} MockEntity
 * @property {string} name  @property {string} path  the collection path as the document writes it  @property {string} itemPath
 * @property {string} table  @property {string[]} writes  which of create, update, delete the document has  @property {string} idField
 * @property {any[]} examples  the rows the document shows
 * @property {Record<string, any>} shapes  JSON Schema of each json field
 * @typedef {{ method: string, path: string, operationId?: string, status: number, body: any, from: 'example' | 'sample' | 'none' }} StaticOperation
 * @typedef {{ model: Model, entities: MockEntity[], statics: StaticOperation[], basePath: string, findings: Finding[] }} Inference
 */

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const ENTITY_NAME = /^[A-Z][A-Za-z0-9]*$/;
const FIELD_NAME = /^[a-z][A-Za-z0-9]*$/;
const TABLE_SEGMENT = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const LIST_KEYS = ['items', 'data', 'results', 'records', 'content', 'rows'];
const AUTO = new Set(['createdAt', 'updatedAt', 'deletedAt']);

const isObject = (/** @type {any} */ v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const pascal = (/** @type {string} */ s) => s.replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : '')).replace(/^./, (c) => c.toUpperCase());
const singular = (/** @type {string} */ s) => (/ies$/i.test(s) ? s.replace(/ies$/i, 'y') : /(ss|us)$/i.test(s) ? s : /(sses|xes|zes|ches|shes)$/i.test(s) ? s.replace(/es$/i, '') : s.replace(/s$/i, ''));
const find = (/** @type {string} */ code, /** @type {string} */ where, /** @type {string} */ message, /** @type {string} */ fix) => /** @type {Finding} */ ({ level: 'warn', code, where, message, fix });

/** A plain JSON Schema (`$defs`, `definitions`, or one root schema) as an OpenAPI document with a collection and an item path for every definition that has an identity. */
export function documentFromJsonSchema(/** @type {any} */ schema) {
  const defs = { ...(schema.definitions ?? {}), ...(schema.$defs ?? {}) };
  if (!Object.keys(defs).length && schema.properties) defs[schema.title && /^\w+$/.test(schema.title) ? schema.title : 'Item'] = schema;
  const rewrite = (/** @type {any} */ v) => JSON.parse(JSON.stringify(v).replace(/"#\/(\$defs|definitions)\//g, '"#/components/schemas/'));
  /** @type {Record<string, any>} */ const paths = {};
  for (const [name, def] of Object.entries(defs)) {
    if (!isObject(def) || !isObject(def.properties) || !('id' in def.properties)) continue;
    const base = `/${tableName(name).replace(/_/g, '-')}`;
    const ref = { $ref: `#/components/schemas/${name}` };
    const ok = (/** @type {any} */ s) => ({ 200: { description: 'ok', content: { 'application/json': { schema: s } } } });
    paths[base] = { get: { operationId: `list${pluralName(name)}`, responses: ok({ type: 'object', properties: { items: { type: 'array', items: ref } } }) }, post: { operationId: `create${name}`, responses: ok(ref) } };
    paths[`${base}/{id}`] = { get: { operationId: `get${name}`, responses: ok(ref) }, patch: { operationId: `update${name}`, responses: ok(ref) }, delete: { operationId: `delete${name}`, responses: { 204: { description: 'deleted' } } } };
  }
  return { openapi: '3.1.0', info: { title: schema.title ?? 'JSON Schema', version: '0.0.0' }, paths, components: { schemas: rewrite(defs) } };
}

/**
 * @param {any} document  an OpenAPI 3 document (a Swagger 2 or other description is converted first by `loadSource`)
 * @param {{ idNames?: string[], schemas?: Record<string, { id?: string, entity?: string }>, mock?: Record<string, any> }} [hints]  the hints file: `idNames`, `schemas` and `mock`
 * @returns {Inference}
 */
export function modelFromOpenApi(document, hints = {}) {
  if (document && !document.openapi && (document.$defs || document.definitions || document.properties)) document = documentFromJsonSchema(document);
  if (!document || !String(document.openapi ?? '').startsWith('3')) throw new ModelError('the document is not OpenAPI 3', 'Give an OpenAPI 3 document, or a Postman collection, a HAR file or a .proto file (converted first).');
  /** @type {Finding[]} */ const findings = [];
  const paths = isObject(document.paths) ? document.paths : {};

  /** The target of a local `$ref`, or the value itself. */
  const resolve = (/** @type {any} */ value, depth = 0) => {
    let v = value;
    for (let i = 0; i < 20 && isObject(v) && typeof v.$ref === 'string' && v.$ref.startsWith('#/'); i++) {
      let node = document;
      for (const raw of v.$ref.slice(2).split('/')) { node = node?.[decodeURIComponent(raw).replace(/~1/g, '/').replace(/~0/g, '~')]; if (node === undefined) break; }
      v = node;
    }
    return depth > 20 ? undefined : v;
  };
  const refName = (/** @type {any} */ s) => (typeof s?.$ref === 'string' ? decodeURIComponent(s.$ref.slice(s.$ref.lastIndexOf('/') + 1)) : undefined);

  /** A schema with its `allOf` merged and its union reduced to the one member that is not `null`: `{ properties, required, type, ... }`. */
  const flatten = (/** @type {any} */ schema, depth = 0) => {
    const s = resolve(schema);
    if (!isObject(s) || depth > 10) return {};
    /** @type {any} */ let out = { ...s };
    if (Array.isArray(s.allOf)) {
      for (const part of s.allOf) {
        const p = flatten(part, depth + 1);
        out = { ...p, ...out, properties: { ...(p.properties ?? {}), ...(out.properties ?? {}) }, required: [...new Set([...(p.required ?? []), ...(out.required ?? [])])] };
      }
    }
    const union = (s.oneOf ?? s.anyOf)?.filter((m) => resolve(m)?.type !== 'null');
    if (union?.length === 1) out = { ...flatten(union[0], depth + 1), ...out, };
    if ((s.oneOf ?? s.anyOf)?.some((m) => resolve(m)?.type === 'null')) out.nullable = true;
    return out;
  };
  const operationOf = (/** @type {string} */ path, /** @type {string} */ method) => resolve(paths[path])?.[method];
  /** The schema (and the raw response) of the first success response of an operation. */
  const success = (/** @type {any} */ op) => {
    const status = Object.keys(op?.responses ?? {}).filter((k) => /^2\d\d$/.test(k)).sort()[0] ?? (op?.responses?.default ? 'default' : undefined);
    const response = status ? resolve(op.responses[status]) : undefined;
    const content = response?.content ?? {};
    const media = content['application/json'] ?? content[Object.keys(content).find((k) => /json/.test(k)) ?? ''] ?? Object.values(content)[0];
    return { status: status && status !== 'default' ? Number(status) : 200, schema: media?.schema, media, response };
  };
  /** The element schema of a list response: an array, or an object with one array property. */
  const listItems = (/** @type {any} */ schema) => {
    const s = flatten(schema);
    if ([].concat(s.type ?? []).includes('array') || s.items) return { items: s.items, shape: /** @type {'array' | 'object'} */ ('array') };
    const props = s.properties ?? {};
    const key = LIST_KEYS.find((k) => props[k] && ([].concat(flatten(props[k]).type ?? []).includes('array') || flatten(props[k]).items)) ?? Object.keys(props).filter((k) => [].concat(flatten(props[k]).type ?? []).includes('array')).sort().find((_, __, all) => all.length === 1);
    return key ? { items: flatten(props[key]).items, shape: /** @type {'array' | 'object'} */ ('object'), key } : undefined;
  };

  // --- the identity of a schema, the rule `xoong sync` uses: x-xoong-id, a hint, `id`, or one of hints.idNames
  const identity = (/** @type {any} */ raw, /** @type {string | undefined} */ name, /** @type {Record<string, any>} */ props) => {
    const target = resolve(raw);
    const hinted = name ? hints.schemas?.[name]?.id : undefined;
    const explicit = hinted ?? target?.['x-xoong-id'];
    if (explicit) return Array.isArray(explicit) ? (explicit.length === 1 ? explicit[0] : explicit) : explicit;
    return ['id', ...(hints.idNames ?? [])].find((k) => props[k]);
  };

  // --- candidate pairs: /things (a list) and /things/{id} (one record)
  /** @type {{ path: string, itemPath: string, name: string, schema: any, raw: any }[]} */ const pairs = [];
  /** @type {Set<string>} */ const claimed = new Set();
  const notEntity = (/** @type {string} */ where, /** @type {string} */ message, /** @type {string} */ fix) => findings.push(find('XO193', where, message, fix));
  for (const path of Object.keys(paths)) {
    const list = operationOf(path, 'get');
    if (!list || /\{/.test(path)) continue;
    const items = listItems(success(list).schema);
    if (!items?.items) continue;
    const itemPath = Object.keys(paths).find((p) => p.startsWith(`${path}/{`) && /^\{[^/{}]+\}$/.test(p.slice(path.length + 1)));
    if (!itemPath || !operationOf(itemPath, 'get')) continue; // a list with no record behind it is not a table: it is answered like any other operation (XO195)
    const detail = success(operationOf(itemPath, 'get')).schema;
    const a = refName(items.items);
    const b = refName(detail);
    if (a && b && a !== b) findings.push(find('XO194', `GET ${itemPath}`, `${path} lists ${a} and ${itemPath} returns ${b}; the mock stores one of them, ${b}`, `Make both operations return the same schema, or ${a} will not match what the mock stores.`));
    const raw = detail && (b || !a) ? detail : items.items;
    const name = ENTITY_NAME.test(refName(raw) ?? '') ? /** @type {string} */ (refName(raw)) : pascal(singular(path.split('/').pop() ?? 'Item')) || 'Item';
    pairs.push({ path, itemPath, name, schema: flatten(raw), raw });
  }

  // --- one prefix for all of them: the backend answers `<basePath>/<table>`
  const prefixOf = (/** @type {string} */ p) => p.slice(0, p.lastIndexOf('/'));
  const counts = new Map();
  for (const p of pairs) counts.set(prefixOf(p.path), (counts.get(prefixOf(p.path)) ?? 0) + 1);
  const basePath = [...counts.entries()].sort((x, y) => y[1] - x[1] || x[0].length - y[0].length)[0]?.[0] ?? '';

  /** @type {Model} */ const model = { title: document.info?.title ?? 'Mock', entities: {} };
  /** @type {Map<string, MockEntity>} */ const meta = new Map();
  /** @type {Map<string, { idKind: string, rawKey?: string }>} */ const ids = new Map();
  const usedTables = new Set();
  for (const pair of pairs) {
    const where = `GET ${pair.path}`;
    const segment = pair.path.slice(basePath.length + 1);
    if (prefixOf(pair.path) !== basePath) { notEntity(where, `${pair.path} is not under ${basePath || '/'}, the one place the mock serves its tables from`, 'Serve every collection under one prefix, or accept the example for this one.'); continue; }
    if (!TABLE_SEGMENT.test(segment)) { notEntity(where, `"${segment}" cannot be the name of a table (lower-case words joined with "-")`, 'The mock serves /table-name. Rename the path in the document, or accept the example for this one.'); continue; }
    const props = pair.schema.properties ?? {};
    const key = identity(pair.raw, refName(pair.raw), props);
    if (!key) { notEntity(where, `${refName(pair.raw) ?? pair.name} has no identity (no "id", no x-xoong-id), so ${pair.path} is not a table`, 'Add an "id" property, name it with x-xoong-id, or list the name in hints.idNames.'); continue; }
    if (Array.isArray(key)) { notEntity(where, `${pair.name} has a composite identity (${key.join(', ')}), which the mock does not infer`, 'Keep it as a fixed example, or write the model by hand (xoong model).'); continue; }
    const table = segment.replace(/-/g, '_');
    let name = pair.name;
    for (let n = 2; model.entities[name]; n++) name = `${pair.name}${n}`;
    if (usedTables.has(table)) { notEntity(where, `${pair.path} would be the same table as another path`, 'Give the paths different last segments.'); continue; }
    usedTables.add(table);
    const idSchema = flatten(props[key]);
    const idType = [].concat(idSchema.type ?? 'string').find((t) => t !== 'null');
    /** @type {Record<string, Field>} */ const fields = {};
    /** @type {Record<string, any>} */ const shapes = {};
    const dropped = [];
    const required = new Set(pair.schema.required ?? []);
    /** @type {any} */ const entity = { fields };
    let idField = 'id';
    if (key === 'id') {
      if (idType === 'string' && flatten(props.id).format === 'uuid') entity.id = 'uuid';
      else if (idType === 'string') findings.push(find('XO194', `#/components/schemas/${name}/properties/id`, `${name}.id is text in the document; the mock makes whole numbers (1, 2, 3...)`, 'Use an integer or a uuid id, or give the entity its own key with x-xoong-id.'));
    } else {
      idField = key;
      entity.key = key;
    }
    for (const [fname, raw] of Object.entries(props)) {
      if (fname === 'id' && key === 'id') continue;
      const s = flatten(raw);
      if (s.readOnly === false) continue;
      if (AUTO.has(fname) && !(s.format === 'date-time' && [].concat(s.type ?? []).includes('string'))) continue;
      if (!FIELD_NAME.test(fname)) { dropped.push(fname); continue; }
      const field = fieldOf(s);
      if (fname === key) { field.required = true; delete field.enum; if (!['string', 'integer', 'uuid'].includes(field.type)) { field.type = 'string'; delete field.format; } }
      else if (required.has(fname) && !s.nullable && field.type !== 'json') field.required = true; // null is a value of a json field
      if (field.type === 'json') shapes[fname] = raw;
      fields[fname] = field;
    }
    if (dropped.length) findings.push(find('XO196', `#/components/schemas/${name}`, `${name} has ${dropped.length === 1 ? 'a field' : 'fields'} that the model cannot hold: ${dropped.join(', ')} (names are camelCase: letters and digits, starting with a small letter)`, 'Rename them in the document, or write the model by hand with the names you want.'));
    if (key !== 'id' && entity.key) findings.push(find('XO194', `#/components/schemas/${name}`, `${name} is identified by "${key}", so the client gives it when it creates a record`, 'That is how the document says it works; the mock follows it.'));
    if (tableName(name) !== table) entity.table = table;
    model.entities[name] = entity;
    ids.set(name, { idKind: entity.id === 'uuid' ? 'uuid' : key === 'id' ? 'integer' : idType === 'integer' ? 'integer' : 'string', rawKey: key });
    const writes = [];
    if (operationOf(pair.path, 'post')) writes.push('create');
    if (operationOf(pair.itemPath, 'patch') || operationOf(pair.itemPath, 'put')) writes.push('update');
    if (operationOf(pair.itemPath, 'delete')) writes.push('delete');
    for (const method of ['get', 'post']) claimed.add(`${method} ${pair.path}`);
    for (const method of ['get', 'put', 'patch', 'delete']) claimed.add(`${method} ${pair.itemPath}`);
    meta.set(name, { name, path: pair.path, itemPath: pair.itemPath, table, writes, idField, examples: examplesOf(pair, listItems, success, operationOf, resolve), shapes });
  }

  // --- references: `authorId` (or x-xoong-ref) whose type fits the id of another entity
  for (const [name, entity] of Object.entries(model.entities)) {
    for (const [fname, field] of Object.entries(entity.fields)) {
      const raw = pairs.find((p) => meta.get(name)?.path === p.path)?.schema.properties?.[fname];
      const explicit = typeof raw?.['x-xoong-ref'] === 'string' ? raw['x-xoong-ref'] : undefined;
      const base = /.Id$/.test(fname) ? fname.slice(0, -2).toLowerCase() : undefined;
      const targetName = explicit ?? Object.keys(model.entities).find((e) => base && (e.toLowerCase() === base || singular(e.toLowerCase()) === base));
      if (!targetName) continue;
      if (!model.entities[targetName]) { findings.push(find('XO196', `${name}.${fname}`, `x-xoong-ref names ${targetName}, which is not a table of the mock`, 'Name an entity that has a collection and an item path.')); continue; }
      const target = ids.get(targetName);
      const fits = target && ((target.idKind === 'integer' && field.type === 'integer') || (target.idKind === 'uuid' && (field.type === 'uuid' || field.type === 'string')) || (target.idKind === 'string' && field.type === 'string'));
      if (!fits || model.entities[targetName].key) { if (explicit) findings.push(find('XO196', `${name}.${fname}`, `${fname} cannot refer to ${targetName}: the types of the id and of the field differ`, 'Make the field the same type as the id of the target.')); continue; }
      entity.fields[fname] = { type: 'ref', to: targetName, ...(field.required ? { required: true } : {}) };
    }
  }

  // --- what the document says about the other operations: named writes from the hints, else the example
  /** @type {StaticOperation[]} */ const statics = [];
  const named = hints.mock ?? {};
  for (const [path, rawItem] of Object.entries(paths)) {
    const item = resolve(rawItem);
    for (const method of METHODS) {
      const op = item?.[method];
      if (!op || claimed.has(`${method} ${path}`)) continue;
      const hint = op.operationId ? named[op.operationId] : undefined;
      if (hint) {
        const entityName = method === 'post' ? [...meta.values()].find((m) => path.startsWith(`${m.itemPath}/`) && !path.slice(m.itemPath.length + 1).includes('/'))?.name : undefined;
        if (entityName) {
          const action = path.slice(path.lastIndexOf('/') + 1).replace(/-(.)/g, (_, c) => c.toUpperCase());
          (model.entities[entityName].actions ??= {})[action] = hint;
          claimed.add(`${method} ${path}`);
          continue;
        }
        findings.push(find('XO195', `${method.toUpperCase()} ${path}`, `the mock hint "${op.operationId}" does not apply: ${method.toUpperCase()} ${path} is not an action of a table (POST /things/{id}/name)`, 'Hints name a write of one record: a POST on the item path of a table and one more word.'));
      }
      const actionable = method === 'post' && [...meta.values()].some((m) => path.startsWith(`${m.itemPath}/`) && !path.slice(m.itemPath.length + 1).includes('/'));
      const { status, media, schema } = success(op);
      /** @type {any} */ let body; /** @type {StaticOperation['from']} */ let from = 'none';
      const example = media?.example ?? Object.values(media?.examples ?? {}).map((e) => resolve(e)?.value).find((v) => v !== undefined);
      if (example !== undefined) { body = example; from = 'example'; }
      else if (schema && status !== 204) { body = sampleSchema(schema, { resolve }); from = 'sample'; }
      statics.push({ method: method.toUpperCase(), path, operationId: op.operationId, status, body, from });
      findings.push(find('XO195', `${method.toUpperCase()} ${path}`, `${method.toUpperCase()} ${path} is not a read or a write of a table, so the mock answers ${from === 'example' ? "the document's example" : from === 'sample' ? 'a sample made from the response schema' : status === 204 ? 'with no body' : 'with an empty object'} and changes nothing`, !actionable ? 'Nothing to do: to change the answer, put an example in the response of the document.' : op.operationId ? `To make it a write of one record, add a hint: "mock": { "${op.operationId}": { "set": { "field": "value" } } }, or put an example in the response.` : 'Give the operation an operationId to name it in the hints file.'));
    }
  }

  // --- the model has to be one the backend accepts: an entity that makes it invalid is left out, with the reason
  for (let guard = 0; guard <= Object.keys(model.entities).length + 1; guard++) {
    const [first] = Object.keys(model.entities).length ? validateModel(model) : [];
    if (!first) break; // no table at all is not an error here: everything is answered from the document (the mock says so)
    const owner = first.where.split(/[.#/]/)[0];
    if (!model.entities[owner]) throw new ModelError(`the inferred model is not valid: ${first.where}: ${first.message}`, first.fix);
    notEntity(`${meta.get(owner)?.path ?? owner}`, `${owner} was left out: ${first.where}: ${first.message}`, first.fix);
    delete model.entities[owner];
    meta.delete(owner);
    for (const e of Object.values(model.entities)) for (const [k, f] of Object.entries(e.fields)) if (f.type === 'ref' && f.to === owner) e.fields[k] = { type: 'integer' };
  }
  const entities = [...meta.values()].filter((m) => model.entities[m.name]);
  return { model, entities, statics, basePath, findings };
}

/** The field a JSON Schema property gives. */
function fieldOf(/** @type {any} */ s) {
  const types = [].concat(s.type ?? []).filter((t) => t !== 'null');
  const type = types[0];
  /** @type {Field} */ let field;
  if (type === 'integer') field = { type: 'integer' };
  else if (type === 'number') field = { type: 'number' };
  else if (type === 'boolean') field = { type: 'boolean' };
  else if (type === 'string') {
    field = s.format === 'date' ? { type: 'date' } : s.format === 'date-time' ? { type: 'datetime' } : s.format === 'uuid' ? { type: 'uuid' } : { type: 'string' };
    if (field.type === 'string') {
      if (s.format === 'email' || s.format === 'uri') field.format = s.format;
      if (Number.isInteger(s.maxLength) && s.maxLength > 0) field.maxLength = s.maxLength;
    }
  } else field = { type: 'json' };
  if (Array.isArray(s.enum) && s.enum.length) {
    if (field.type === 'string' && s.enum.every((/** @type {any} */ v) => typeof v === 'string' && v.length > 0)) field.enum = s.enum;
    else if (field.type === 'integer' && s.enum.every((/** @type {any} */ v) => Number.isInteger(v))) field.enum = s.enum;
  }
  return field;
}

/** The rows a document shows for an entity: the examples of the list and of the record, and the example of the schema. */
function examplesOf(/** @type {any} */ pair, /** @type {any} */ listItems, /** @type {any} */ success, /** @type {any} */ operationOf, /** @type {(v: any) => any} */ resolve) {
  /** @type {any[]} */ const rows = [];
  const valuesOf = (/** @type {any} */ media) => [media?.example, ...Object.values(media?.examples ?? {}).map((e) => resolve(e)?.value)].filter((v) => v !== undefined);
  const list = success(operationOf(pair.path, 'get'));
  const shape = listItems(list.schema);
  for (const v of valuesOf(list.media)) {
    const array = Array.isArray(v) ? v : shape?.key && Array.isArray(v?.[shape.key]) ? v[shape.key] : Array.isArray(v?.items) ? v.items : [];
    rows.push(...array);
  }
  for (const v of valuesOf(success(operationOf(pair.itemPath, 'get')).media)) if (isObject(v)) rows.push(v);
  const own = resolve(pair.raw);
  for (const v of [own?.example, ...(Array.isArray(own?.examples) ? own.examples : [])]) if (isObject(v)) rows.push(v);
  const seen = new Set();
  return rows.filter((r) => { if (!isObject(r)) return false; const k = JSON.stringify(r); if (seen.has(k)) return false; seen.add(k); return true; });
}
