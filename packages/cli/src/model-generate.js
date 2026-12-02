// @ts-check
/**
 * What `xoong model` writes from a model (ADR-0015): the OpenAPI document and the SQL for one database.
 * The document follows docs/backend-contract.md, so `xoong sync` and every screen work on it without hints, and the same
 * document is written whatever the database is. The SQL is the only part that depends on the dialect.
 */
import { snake, tableName, tableOf, pluralName, validateModel, entityOrder, keyOf, targetField, targetColumn, ModelError } from './model.js';

/** @typedef {import('./model.js').Model} Model @typedef {import('./model.js').Field} Field */

/** The path of an entity: `UserGroup` is `/user-groups`. */
export const pathOf = (/** @type {string} */ entity, /** @type {Model | undefined} */ model = undefined) => `/${(model ? tableOf(model, entity) : tableName(entity)).replace(/_/g, '-')}`;

/** The schema of the id of an entity, or of the field a reference to it holds: an integer, a uuid string, or its key field. */
const idSchema = (/** @type {Model} */ model, /** @type {string} */ entity) => { const t = targetField(model, entity); return t ? schemaOf(t, model) : { type: 'string' }; };

/** @param {Field} f @param {Model} [model] */
function schemaOf(f, model) {
  /** @type {Record<string, any>} */ const s = {};
  if (f.type === 'ref' && model && f.to) return idSchema(model, f.to);
  if (f.type === 'json') return { description: 'any JSON value', ...(f.default !== undefined ? { default: f.default } : {}) };
  if (f.type === 'uuid') return { type: 'string', format: 'uuid' };
  if (f.type === 'date') Object.assign(s, { type: 'string', format: 'date' });
  else if (f.type === 'datetime') Object.assign(s, { type: 'string', format: 'date-time' });
  else s.type = f.type;
  if (f.format) s.format = f.format;
  if (f.maxLength !== undefined) s.maxLength = f.maxLength;
  if (f.enum) s.enum = [...f.enum];
  if (f.default !== undefined && f.default !== 'now') s.default = f.default;
  return s;
}

const ref = (/** @type {string} */ name) => ({ $ref: `#/components/schemas/${name}` });
const json = (/** @type {any} */ schema) => ({ 'application/json': { schema } });
/** The path parameters that name one record: `id`, or one per key field. */
const idParamsOf = (/** @type {Model} */ model, /** @type {string} */ entity) => (keyOf(model.entities[entity]) ?? []).map((k) => ({ name: k, in: 'path', required: true, schema: schemaOf(model.entities[entity].fields[k], model) })).concat(keyOf(model.entities[entity]) ? [] : [{ name: 'id', in: 'path', required: true, schema: idSchema(model, entity) }]);
const errors = { default: { $ref: '#/components/responses/Error' } };

/**
 * The OpenAPI 3.0 document of a model: for every entity a list (`{ items, total }`, with `limit`, `offset`, `sort` and a filter for
 * every enum and boolean field), create, get, update (PATCH) and delete, and the shared error response of the contract.
 * @param {Model} model
 */
export function generateOpenApi(model) {
  const problems = validateModel(model);
  if (problems.length) throw new ModelError(`${problems[0].where}: ${problems[0].message}`, problems[0].fix);
  /** @type {Record<string, any>} */ const paths = {};
  /** @type {Record<string, any>} */ const schemas = {};
  for (const [name, entity] of Object.entries(model.entities)) {
    const plural = pluralName(name);
    const base = pathOf(name, model);
    const fieldsOf = Object.entries(entity.fields);
    const props = Object.fromEntries(fieldsOf.map(([k, f]) => [k, schemaOf(f, model)]));
    const key = keyOf(entity);
    const required = fieldsOf.filter(([k, f]) => f.required || key?.includes(k)).map(([k]) => k);
    const mustSend = fieldsOf.filter(([k, f]) => (f.required && f.default === undefined) || key?.includes(k)).map(([k]) => k); // a field with a default may be left out of a create; a key is always given
    const changeable = Object.fromEntries(Object.entries(props).filter(([k]) => !key?.includes(k))); // a key does not change
    schemas[name] = { type: 'object', required: key ? required : ['id', ...required], properties: key ? props : { id: idSchema(model, name), ...props }, ...(key ? { 'x-xoong-id': key.length === 1 ? key[0] : key } : {}) };
    schemas[`New${name}`] = { type: 'object', ...(mustSend.length ? { required: mustSend } : {}), properties: props };
    schemas[`Update${name}`] = { type: 'object', properties: changeable };
    schemas[`${name}Page`] = { type: 'object', required: ['items', 'total'], properties: { items: { type: 'array', items: ref(name) }, total: { type: 'integer' } } };
    const filters = fieldsOf.filter(([, f]) => f.enum || f.type === 'boolean' || f.type === 'ref').map(([k, f]) => ({ name: k, in: 'query', schema: schemaOf({ type: f.type, enum: f.enum, to: f.to }, model) }));
    paths[base] = {
      get: {
        operationId: `list${plural}`,
        parameters: [
          ...filters,
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200 } },
          { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0 } },
          { name: 'sort', in: 'query', schema: { type: 'string' }, description: 'Field name; prefix with - for descending' },
        ],
        responses: { 200: { description: 'ok', content: json(ref(`${name}Page`)) }, ...errors },
      },
      post: {
        operationId: `create${name}`,
        requestBody: { required: true, content: json(ref(`New${name}`)) },
        responses: { 201: { description: 'created', content: json(ref(name)) }, ...errors },
      },
    };
    paths[`${base}${(key ?? ['id']).map((k) => `/{${k}}`).join('')}`] = {
      parameters: idParamsOf(model, name),
      get: { operationId: `get${name}`, responses: { 200: { description: 'ok', content: json(ref(name)) }, ...errors } },
      patch: {
        operationId: `update${name}`,
        requestBody: { required: true, content: json(ref(`Update${name}`)) },
        responses: { 200: { description: 'ok', content: json(ref(name)) }, ...errors },
      },
      delete: { operationId: `delete${name}`, responses: { 204: { description: 'deleted' }, ...errors } },
    };
  }
  schemas.ErrorResponse = {
    type: 'object', required: ['error'],
    properties: { error: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string' }, message: { type: 'string' }, fields: { type: 'object', additionalProperties: { type: 'string' } } } } },
  };
  return {
    openapi: '3.0.3',
    info: { title: model.title ?? 'My app', version: '1.0.0', description: 'Made by xoong model from the model file. Change the model, not this file.' },
    paths,
    components: { responses: { Error: { description: 'error', content: json(ref('ErrorResponse')) } }, schemas },
  };
}

/**
 * A database: how a name is quoted, how the id column is written, and the column type of every field type.
 * A library built on xoong adds a database by passing an object of this shape to `generateSql`.
 * @typedef {object} Dialect
 * @property {string} name
 * @property {(identifier: string) => string} quote
 * @property {string} id                                the whole definition of the id column after its name (an integer id)
 * @property {string} [uuid]                            the same for an entity with a uuid id; a dialect without it refuses such an entity
 * @property {(f: Field) => string} type                the column type of a field
 * @property {(column: string, f: Field) => string[]} checks  extra CHECK constraints for the column (the enum, the length, a boolean)
 * @property {(value: string|number|boolean) => string} literal  a default value
 * @property {(type: 'date'|'datetime') => string} [now]   the default "now" of a date or a datetime; a dialect without it refuses that default
 * @property {(jsonText: string) => string} [json]       a default of a json field, from the text of the JSON value
 * @property {boolean} [indexUnbounded]                   false when a unique constraint on a text with no length is refused by the database (MySQL)
 */

const sqlString = (/** @type {string} */ s) => `'${s.replace(/'/g, "''")}'`;
const enumCheck = (/** @type {Dialect} */ d, /** @type {string} */ col, /** @type {Field} */ f) => (f.enum ? [`CHECK (${d.quote(col)} IN (${f.enum.map((v) => (typeof v === 'number' ? String(v) : sqlString(v))).join(', ')}))`] : []);

/** @type {Record<string, Dialect>} */
export const DIALECTS = {
  sqlite: {
    name: 'sqlite',
    quote: (s) => `"${s}"`,
    id: 'INTEGER PRIMARY KEY AUTOINCREMENT',
    uuid: 'TEXT PRIMARY KEY', // the development backend makes the uuid
    type: (f) => ({ string: 'TEXT', integer: 'INTEGER', number: 'REAL', boolean: 'INTEGER', date: 'TEXT', datetime: 'TEXT', json: 'TEXT', uuid: 'TEXT' })[f.type],
    checks(col, f) {
      const q = this.quote(col);
      return [...enumCheck(this, col, f), ...(f.maxLength ? [`CHECK (length(${q}) <= ${f.maxLength})`] : []), ...(f.type === 'boolean' ? [`CHECK (${q} IN (0, 1))`] : []), ...(f.type === 'json' ? [`CHECK (json_valid(${q}))`] : [])];
    },
    literal: (v) => (typeof v === 'string' ? sqlString(v) : typeof v === 'boolean' ? (v ? '1' : '0') : String(v)),
    now: (t) => (t === 'date' ? "(date('now'))" : "(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))"),
    json: (text) => sqlString(text),
  },
  postgres: {
    name: 'postgres',
    quote: (s) => `"${s}"`,
    id: 'INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY',
    uuid: 'UUID PRIMARY KEY DEFAULT gen_random_uuid()',
    type: (f) => ({ string: f.maxLength ? `VARCHAR(${f.maxLength})` : 'TEXT', integer: 'INTEGER', number: 'DOUBLE PRECISION', boolean: 'BOOLEAN', date: 'DATE', datetime: 'TIMESTAMPTZ', json: 'JSONB', uuid: 'UUID' })[f.type],
    checks(col, f) { return enumCheck(this, col, f); },
    literal: (v) => (typeof v === 'string' ? sqlString(v) : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v)),
    now: (t) => (t === 'date' ? 'CURRENT_DATE' : 'now()'),
    json: (text) => `${sqlString(text)}::jsonb`,
  },
  mysql: {
    name: 'mysql',
    quote: (s) => `\`${s}\``,
    id: 'INT AUTO_INCREMENT PRIMARY KEY',
    uuid: 'CHAR(36) PRIMARY KEY DEFAULT (UUID())',
    type: (f) => ({ string: f.maxLength ? `VARCHAR(${f.maxLength})` : f.enum ? `VARCHAR(${Math.max(...f.enum.map((v) => String(v).length), 1)})` : 'TEXT', integer: 'INT', number: 'DOUBLE', boolean: 'BOOLEAN', date: 'DATE', datetime: 'DATETIME', json: 'JSON', uuid: 'CHAR(36)' })[f.type],
    checks(col, f) { return enumCheck(this, col, f); }, // MySQL enforces CHECK from 8.0.16
    literal: (v) => (typeof v === 'string' ? sqlString(v) : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v)),
    now: (t) => (t === 'date' ? '(CURDATE())' : 'CURRENT_TIMESTAMP'),
    json: (text) => `(${sqlString(text)})`,
    indexUnbounded: false,
  },
};

/** The SQL of a default: a plain value, "now" for a date or datetime, or a JSON value. */
export function defaultSql(/** @type {Dialect} */ d, /** @type {Field} */ f, /** @type {string} */ where) {
  if (f.type === 'date' || f.type === 'datetime') {
    if (!d.now) throw new ModelError(`${where}: the dialect ${d.name} has no definition for the default "now"`, 'Add a "now" function to the dialect object, or remove the default.');
    return d.now(f.type);
  }
  if (f.type === 'json') {
    if (!d.json) throw new ModelError(`${where}: the dialect ${d.name} has no definition for the default of a json field`, 'Add a "json" function to the dialect object, or remove the default.');
    return d.json(JSON.stringify(f.default));
  }
  return d.literal(f.default);
}

/**
 * The `CREATE TABLE` statements of a model for one database.
 * @param {Model} model
 * @param {{ dialect?: string | Dialect }} [options]  a name of DIALECTS, or a dialect object
 */
export function generateSql(model, { dialect = 'sqlite' } = {}) {
  const d = typeof dialect === 'string' ? DIALECTS[dialect] : dialect;
  if (!d) throw new ModelError(`unknown dialect "${dialect}"`, `Use one of ${Object.keys(DIALECTS).join(', ')}.`);
  const problems = validateModel(model);
  if (problems.length) throw new ModelError(`${problems[0].where}: ${problems[0].message}`, problems[0].fix);
  const out = [`-- Made by xoong model (dialect: ${d.name}). Change the model, not this file.`];
  for (const name of entityOrder(model)) {
    const entity = model.entities[name];
    const key = keyOf(entity);
    /** @type {string[]} */ const lines = [];
    if (!key) {
      const idDefinition = entity.id === 'uuid' ? d.uuid : d.id;
      if (!idDefinition) throw new ModelError(`${name} has a uuid id and the dialect ${d.name} has no definition for it`, 'Add a "uuid" definition to the dialect object, or use an integer id.');
      lines.push(`  ${d.quote('id')} ${idDefinition}`);
    }
    /** @type {string[]} */ const keys = key ? [`  PRIMARY KEY (${key.map((k) => d.quote(snake(k))).join(', ')})`] : [];
    for (const list of entity.unique ?? []) {
      const loose = list.find((n) => { const x = entity.fields[n]; return x.type === 'string' && !x.maxLength && !x.enum; });
      if (loose && d.indexUnbounded === false) throw new ModelError(`${name}.${loose}: ${d.name} cannot keep a unique constraint on a text with no length`, `Add "maxLength" to the field (for example 255) to use ${d.name}; the other databases do not need it.`);
      keys.push(`  UNIQUE (${list.map((n) => d.quote(snake(n))).join(', ')})`);
    }
    for (const [fname, f] of Object.entries(entity.fields)) {
      const col = snake(fname);
      const isKey = !!key?.includes(fname);
      const target = f.type === 'ref' && f.to ? targetField(model, f.to) : undefined;
      if (isKey && f.type === 'string' && !f.maxLength && !f.enum && d.indexUnbounded === false) throw new ModelError(`${name}.${fname}: ${d.name} cannot use a text with no length as a key`, `Add "maxLength" to the field (for example 255) to use ${d.name}; the other databases do not need it.`);
      const parts = [d.quote(col), d.type(target ?? f)];
      if (f.required || isKey) parts.push('NOT NULL');
      if (f.unique && !(isKey && key?.length === 1)) {
        if (d.indexUnbounded === false && f.type === 'string' && !f.maxLength && !f.enum) throw new ModelError(`${name}.${fname}: ${d.name} cannot keep a unique constraint on a text with no length`, `Add "maxLength" to the field (for example 255) to use ${d.name}; the other databases do not need it.`);
        parts.push('UNIQUE');
      }
      if (f.default !== undefined) parts.push(`DEFAULT ${defaultSql(d, f, `${name}.${fname}`)}`);
      parts.push(...d.checks(col, f));
      lines.push(`  ${parts.join(' ')}`);
      if (f.type === 'ref' && f.to) keys.push(`  FOREIGN KEY (${d.quote(col)}) REFERENCES ${d.quote(tableOf(model, f.to))} (${d.quote(targetColumn(model, f.to))}) ON DELETE ${(f.onDelete ?? 'restrict').toUpperCase()}`);
    }
    out.push('', `CREATE TABLE ${d.quote(tableOf(model, name))} (\n${[...lines, ...keys].join(',\n')}\n);`);
  }
  return out.join('\n') + '\n';
}
