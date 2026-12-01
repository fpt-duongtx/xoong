// @ts-check
/**
 * What `xoong model` writes from a model (ADR-0015): the OpenAPI document and the SQL for one database.
 * The document follows docs/backend-contract.md, so `xoong sync` and every screen work on it without hints, and the same
 * document is written whatever the database is. The SQL is the only part that depends on the dialect.
 */
import { snake, tableName, pluralName, validateModel, ModelError } from './model.js';

/** @typedef {import('./model.js').Model} Model @typedef {import('./model.js').Field} Field */

/** The path of an entity: `UserGroup` is `/user-groups`. */
export const pathOf = (/** @type {string} */ entity) => `/${tableName(entity).replace(/_/g, '-')}`;

/** @param {Field} f */
function schemaOf(f) {
  /** @type {Record<string, any>} */ const s = {};
  if (f.type === 'date') Object.assign(s, { type: 'string', format: 'date' });
  else if (f.type === 'datetime') Object.assign(s, { type: 'string', format: 'date-time' });
  else s.type = f.type;
  if (f.format) s.format = f.format;
  if (f.maxLength !== undefined) s.maxLength = f.maxLength;
  if (f.enum) s.enum = [...f.enum];
  if (f.default !== undefined) s.default = f.default;
  return s;
}

const ref = (/** @type {string} */ name) => ({ $ref: `#/components/schemas/${name}` });
const json = (/** @type {any} */ schema) => ({ 'application/json': { schema } });
const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'integer' } };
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
    const base = pathOf(name);
    const fieldsOf = Object.entries(entity.fields);
    const props = Object.fromEntries(fieldsOf.map(([k, f]) => [k, schemaOf(f)]));
    const required = fieldsOf.filter(([, f]) => f.required).map(([k]) => k);
    schemas[name] = { type: 'object', required: ['id', ...required], properties: { id: { type: 'integer' }, ...props } };
    schemas[`New${name}`] = { type: 'object', ...(required.length ? { required } : {}), properties: props };
    schemas[`Update${name}`] = { type: 'object', properties: props };
    schemas[`${name}Page`] = { type: 'object', required: ['items', 'total'], properties: { items: { type: 'array', items: ref(name) }, total: { type: 'integer' } } };
    const filters = fieldsOf.filter(([, f]) => f.enum || f.type === 'boolean').map(([k, f]) => ({ name: k, in: 'query', schema: schemaOf({ type: f.type, enum: f.enum }) }));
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
    paths[`${base}/{id}`] = {
      parameters: [idParam],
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
 * @property {string} id                                the whole definition of the id column after its name
 * @property {(f: Field) => string} type                the column type of a field
 * @property {(column: string, f: Field) => string[]} checks  extra CHECK constraints for the column (the enum, the length, a boolean)
 * @property {(value: string|number|boolean) => string} literal  a default value
 */

const sqlString = (/** @type {string} */ s) => `'${s.replace(/'/g, "''")}'`;
const enumCheck = (/** @type {Dialect} */ d, /** @type {string} */ col, /** @type {Field} */ f) => (f.enum ? [`CHECK (${d.quote(col)} IN (${f.enum.map(sqlString).join(', ')}))`] : []);

/** @type {Record<string, Dialect>} */
export const DIALECTS = {
  sqlite: {
    name: 'sqlite',
    quote: (s) => `"${s}"`,
    id: 'INTEGER PRIMARY KEY AUTOINCREMENT',
    type: (f) => ({ string: 'TEXT', integer: 'INTEGER', number: 'REAL', boolean: 'INTEGER', date: 'TEXT', datetime: 'TEXT' })[f.type],
    checks(col, f) {
      const q = this.quote(col);
      return [...enumCheck(this, col, f), ...(f.maxLength ? [`CHECK (length(${q}) <= ${f.maxLength})`] : []), ...(f.type === 'boolean' ? [`CHECK (${q} IN (0, 1))`] : [])];
    },
    literal: (v) => (typeof v === 'string' ? sqlString(v) : typeof v === 'boolean' ? (v ? '1' : '0') : String(v)),
  },
  postgres: {
    name: 'postgres',
    quote: (s) => `"${s}"`,
    id: 'INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY',
    type: (f) => ({ string: f.maxLength ? `VARCHAR(${f.maxLength})` : 'TEXT', integer: 'INTEGER', number: 'DOUBLE PRECISION', boolean: 'BOOLEAN', date: 'DATE', datetime: 'TIMESTAMPTZ' })[f.type],
    checks(col, f) { return enumCheck(this, col, f); },
    literal: (v) => (typeof v === 'string' ? sqlString(v) : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v)),
  },
  mysql: {
    name: 'mysql',
    quote: (s) => `\`${s}\``,
    id: 'INT AUTO_INCREMENT PRIMARY KEY',
    type: (f) => ({ string: f.maxLength ? `VARCHAR(${f.maxLength})` : f.enum ? `VARCHAR(${Math.max(...f.enum.map((v) => v.length), 1)})` : 'TEXT', integer: 'INT', number: 'DOUBLE', boolean: 'BOOLEAN', date: 'DATE', datetime: 'DATETIME' })[f.type],
    checks(col, f) { return enumCheck(this, col, f); }, // MySQL enforces CHECK from 8.0.16
    literal: (v) => (typeof v === 'string' ? sqlString(v) : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v)),
  },
};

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
  for (const [name, entity] of Object.entries(model.entities)) {
    const lines = [`  ${d.quote('id')} ${d.id}`];
    for (const [fname, f] of Object.entries(entity.fields)) {
      const col = snake(fname);
      const parts = [d.quote(col), d.type(f)];
      if (f.required) parts.push('NOT NULL');
      if (f.unique) parts.push('UNIQUE');
      if (f.default !== undefined) parts.push(`DEFAULT ${d.literal(f.default)}`);
      parts.push(...d.checks(col, f));
      lines.push(`  ${parts.join(' ')}`);
    }
    out.push('', `CREATE TABLE ${d.quote(tableName(name))} (\n${lines.join(',\n')}\n);`);
  }
  return out.join('\n') + '\n';
}
