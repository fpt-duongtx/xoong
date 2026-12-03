// @ts-check
/**
 * The data model (ADR-0015): one small description of the data, from which `xoong model` writes the OpenAPI document and the SQL.
 * This file is the model itself and the operations that change it. They are pure functions over a plain object: they return a new
 * model and a list of what the change touches, they never read or write files and never run another command. The command line,
 * the MCP server and libraries built on xoong all call these, so a model is changed the same way everywhere.
 *
 *   { "title": "Team admin",
 *     "entities": { "User": { "fields": {
 *       "name":  { "type": "string", "required": true, "maxLength": 60 },
 *       "email": { "type": "string", "required": true, "unique": true, "maxLength": 120, "format": "email" },
 *       "role":  { "type": "string", "required": true, "enum": ["admin", "member"] } } } } }
 *
 * Every entity also has an `id`, made by the database: an integer, or with "id": "uuid" a uuid. An entity with a natural key has none: "key": "slug"
 * (or a list of fields, "key": ["articleId", "categoryId"]) names the field or fields that are its primary key, and the API names them with x-xoong-id. A field of type "ref" holds the id of a
 * record of the entity named by "to" ("onDelete": restrict, cascade or set null). Draft: it may change in any 0.0.x release.
 */

/** The types a field may have. `uuid` is a uuid value that is not an id (a reference that is not a foreign key); `json` is any JSON value; `object` is a structured JSON object; `list` is a JSON array; `ref` is the id of a record of another entity (`to`). */
export const FIELD_TYPES = ['string', 'integer', 'number', 'boolean', 'date', 'datetime', 'uuid', 'json', 'object', 'list', 'ref'];
const FIELD_KEYS = ['type', 'to', 'onDelete', 'required', 'unique', 'maxLength', 'enum', 'default', 'format', 'fields', 'items'];
const ENTITY_KEYS = ['id', 'key', 'singleton', 'softDelete', 'unique', 'table', 'search', 'counts', 'upload', 'fields', 'actions', 'bulk'];
const ACTION_KEYS = ['set', 'copy', 'delete', 'also', 'entity', 'match', 'except'];
const ALSO_KEYS = ['entity', 'match', 'set'];
const BULK_KEYS = ['set', 'delete'];
/** What happens to a record that points at a deleted one. */
export const ON_DELETE = ['restrict', 'cascade', 'set null'];
/** The types a key field may have. */
const KEY_TYPES = ['string', 'integer', 'uuid', 'ref'];
/** The kinds of id an entity may have (the default is integer). */
export const ID_KINDS = ['integer', 'uuid'];
const FORMATS = ['email', 'uri'];
const ENTITY_NAME = /^[A-Z][A-Za-z0-9]*$/;
const TABLE_NAME = /^[a-z][a-z0-9_]*$/;
const FIELD_NAME = /^[a-z][A-Za-z0-9]*$/;
const OBJECT_KEY = /^[a-zA-Z][a-zA-Z0-9_-]*$/;
const SYSTEM_FIELDS = new Set(['id', 'createdAt', 'updatedAt']);
const NON_INDEXABLE_TYPES = new Set(['json', 'object', 'list']);
const isPlainObject = (/** @type {any} */ v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
/** PostgreSQL has the shortest identifier limit of the supported databases. */
export const MAX_IDENTIFIER = 63;
/** Words that are reserved in at least one of the supported databases, as a table or column name (lower case, checked after snake_case). */
const RESERVED = new Set(['all', 'alter', 'and', 'as', 'asc', 'between', 'by', 'case', 'check', 'column', 'constraint', 'create', 'default', 'delete', 'desc', 'distinct', 'drop', 'else', 'end', 'exists', 'false', 'for', 'foreign', 'from', 'grant', 'group', 'groups', 'having', 'in', 'index', 'insert', 'into', 'is', 'join', 'key', 'like', 'limit', 'not', 'null', 'offset', 'on', 'or', 'order', 'primary', 'references', 'select', 'set', 'table', 'then', 'to', 'true', 'union', 'unique', 'update', 'user', 'using', 'values', 'when', 'where', 'with']);

/** An error that says what to do. */
export class ModelError extends Error {
  /** @param {string} message @param {string} fix */
  constructor(message, fix) { super(`${message}. ${fix}`); this.name = 'ModelError'; this.fix = fix; }
}

/** `UserGroup` to `user_group`. */
export const snake = (/** @type {string} */ name) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

/** The plural of the last word of a snake_case name, by the plain English rules (a model that needs another plural names the entity so). */
export function plural(/** @type {string} */ name) {
  const i = name.lastIndexOf('_');
  const head = name.slice(0, i + 1);
  const w = name.slice(i + 1);
  if (/[^aeiou]y$/.test(w)) return `${head}${w.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/.test(w)) return `${head}${w}es`;
  return `${head}${w}s`;
}

/** The plural of an entity name, for operation names: `User` is `Users`, `Category` is `Categories`. */
export const pluralName = (/** @type {string} */ name) => (/[^aeiou]y$/i.test(name) ? `${name.slice(0, -1)}ies` : /(s|x|z|ch|sh)$/i.test(name) ? `${name}es` : `${name}s`);

/** The table name an entity gets when the model does not say: `UserGroup` is `user_groups`. */
export const tableName = (/** @type {string} */ entity) => plural(snake(entity));

/** The table of an entity of the model: its own `table`, or the name made from the entity (singular for a singleton). */
export const tableOf = (/** @type {Model} */ model, /** @type {string} */ entity) => model.entities?.[entity]?.table ?? (model.entities?.[entity]?.singleton ? snake(entity) : tableName(entity));

/** Resolves an entity name from exact name, lower-case singular/plural, snake_case or kebab-case (used by action `also.entity`). */
export function resolveEntityName(/** @type {Model} */ model, /** @type {string} */ raw) {
  const entities = model.entities ?? {};
  if (entities[raw]) return raw;
  const norm = raw.toLowerCase().replace(/-/g, '_');
  for (const name of Object.keys(entities)) {
    const s = snake(name);
    if (name.toLowerCase() === norm || s === norm || plural(s) === norm || tableOf(model, name) === norm) return name;
  }
  return null;
}

/** The key fields of an entity (its `key` as a list), or null when it has the `id` that the database makes. */
export const keyOf = (/** @type {{ key?: string | string[] } | undefined} */ entity) => (entity?.key === undefined ? null : [].concat(/** @type {any} */ (entity.key)));

/**
 * The field that a reference to an entity points at, as a field of the model (its type, and the length of a text): the id of the entity, or the field
 * of its single key (through references). Null for an entity with a composite key, which a reference cannot point at yet.
 * @param {Model} model @param {string} name @param {string[]} [seen] @returns {Field | null}
 */
export function targetField(model, name, seen = []) {
  const entity = model.entities[name];
  const key = keyOf(entity);
  if (!key) return /** @type {Field} */ ({ type: idKind(entity) === 'uuid' ? 'uuid' : 'integer' });
  if (key.length !== 1 || seen.includes(name)) return null;
  const f = entity.fields[key[0]];
  if (!f) return null;
  return f.type === 'ref' && f.to ? targetField(model, f.to, [...seen, name]) : f;
}

/** The column a reference to an entity points at: `id`, or the snake_case name of its single key field. */
export const targetColumn = (/** @type {Model} */ model, /** @type {string} */ name) => { const key = keyOf(model.entities[name]); return key && key.length === 1 ? snake(key[0]) : 'id'; };

/** The id kind of an entity of the model. */
export const idKind = (/** @type {{ id?: string } | undefined} */ entity) => (entity?.id === 'uuid' ? 'uuid' : 'integer');

/**
 * The entities in an order a database can create them in: every entity after the ones it points at (a reference to itself is fine).
 * @param {Model} model @returns {string[]}
 */
export function entityOrder(model) {
  /** @type {string[]} */ const out = [];
  const state = new Map();
  const visit = (/** @type {string} */ name) => {
    if (state.get(name)) return;
    state.set(name, 1);
    for (const f of Object.values(model.entities[name]?.fields ?? {})) if (f.type === 'ref' && f.to && f.to !== name && model.entities[f.to]) visit(f.to);
    out.push(name);
  };
  for (const name of Object.keys(model.entities)) visit(name);
  return out;
}

/** The names of the entities that have a reference to `target`, as `Entity.field`. */
const referencedBy = (/** @type {Model} */ m, /** @type {string} */ target) => Object.entries(m.entities).flatMap(([n, e]) => (n === target ? [] : Object.entries(e.fields).filter(([, f]) => f.type === 'ref' && f.to === target).map(([k]) => `${n}.${k}`)));

/**
 * @typedef {object} Field
 * @property {'string'|'integer'|'number'|'boolean'|'date'|'datetime'|'uuid'|'json'|'object'|'list'|'ref'} type
 * @property {string} [to]            ref only: the entity it points at
 * @property {'restrict'|'cascade'|'set null'} [onDelete]  ref only (default restrict)
 * @property {boolean} [required]
 * @property {boolean} [unique]
 * @property {number} [maxLength]   string only
 * @property {string[]|number[]} [enum]  string or integer only (the only values the field takes)
 * @property {any} [default]   a text, number or true/false; "now" for a date or datetime (the database fills it); any JSON value for json, object or list
 * @property {'email'|'uri'} [format]  string only
 * @property {Record<string, Field>} [fields]  object only: the fields inside the object
 * @property {Field} [items]  list only: the shape of each item in the list
 *
 * @typedef {{ entity: string, match: Record<string, any>, set: Record<string, any> }} AlsoAction
 * @typedef {{ set?: Record<string, any>, copy?: Record<string, any>, delete?: boolean, also?: AlsoAction, entity?: string, match?: Record<string, any>, except?: Record<string, any> }} ActionDef
 * @typedef {{ set?: Record<string, any>, delete?: boolean }} BulkActionDef
 * @typedef {{ id?: 'integer'|'uuid', key?: string | string[], singleton?: boolean, softDelete?: boolean, unique?: string[][], table?: string, search?: string[], counts?: string, upload?: boolean, fields: Record<string, Field>, actions?: Record<string, ActionDef>, bulk?: Record<string, BulkActionDef> }} Entity
 * @typedef {{ title?: string, entities: Record<string, Entity> }} Model
 * @typedef {{ where: string, message: string, fix: string }} ModelProblem
 * @typedef {{ model: Model, touches: string[] }} Change  the new model, and what the change reaches (tables, operations, screens)
 */

/** Validates one field definition (top-level entity field or nested inside object/list). */
function validateFieldDef(/** @type {string} */ at, /** @type {any} */ f, /** @type {Record<string, any>} */ entities, /** @type {boolean} */ nested, /** @type {(where: string, message: string, fix: string) => void} */ add) {
  if (!isPlainObject(f)) { add(at, 'the field is not an object', 'Write { "type": "string" }.'); return; }
  for (const key of Object.keys(f)) if (!FIELD_KEYS.includes(key)) add(at, `"${key}" is not a field property`, `Known: ${FIELD_KEYS.join(', ')}.`);
  if (!FIELD_TYPES.includes(f.type)) { add(at, `"${f.type}" is not a field type`, `Use one of ${FIELD_TYPES.join(', ')}.`); return; }
  if (f.type === 'ref') {
    if (nested) { add(at, 'a nested field cannot be a reference (type "ref")', 'Use "string", "integer", or "uuid" inside an object or list.'); return; }
    if (typeof f.to !== 'string' || !entities[f.to]) add(at, `"to" must name an entity of the model (${f.to === undefined ? 'it is missing' : `"${f.to}" is not one`})`, `Write "to": one of ${Object.keys(entities).join(', ')}.`);
    else if (entities[f.to]?.singleton) add(at, `${f.to} is a singleton and cannot be referenced`, 'Point "to" at an entity with records.');
    if (f.onDelete !== undefined && !ON_DELETE.includes(f.onDelete)) add(at, `"onDelete" is one of ${ON_DELETE.join(', ')}`, 'Write "onDelete": "cascade", or leave it out for restrict.');
    if (f.onDelete === 'set null' && f.required) add(at, 'a required reference cannot be set to null when the record it points at is deleted', 'Remove "required", or use "cascade" or "restrict".');
    if (typeof f.to === 'string' && Array.isArray(entities[f.to]?.key) && entities[f.to].key.length > 1) add(at, `${f.to} has a composite key, and a reference to it is not supported yet`, 'Store its key parts in separate fields, or give it a single key.');
    for (const key of ['maxLength', 'enum', 'format', 'default', 'fields', 'items']) if (f[key] !== undefined) add(at, `"${key}" does not apply to a reference`, `Remove "${key}".`);
    if (f.unique !== undefined && typeof f.unique !== 'boolean') add(at, '"unique" must be true or false', 'Write "unique": true.');
    if (f.required !== undefined && typeof f.required !== 'boolean') add(at, '"required" must be true or false', 'Write "required": true.');
    return;
  }
  for (const key of ['to', 'onDelete']) if (f[key] !== undefined) add(at, `"${key}" is for references (type "ref")`, `Remove "${key}", or make the type "ref".`);
  if (f.fields !== undefined && f.type !== 'object') add(at, '"fields" is only for type "object"', 'Remove "fields", or change the type to "object".');
  if (f.items !== undefined && f.type !== 'list') add(at, '"items" is only for type "list"', 'Remove "items", or change the type to "list".');
  if (nested && f.unique !== undefined) add(at, '"unique" only applies to top-level entity fields', 'Remove "unique" from nested fields.');
  if (NON_INDEXABLE_TYPES.has(f.type)) {
    for (const key of ['unique', 'maxLength', 'enum', 'format']) if (f[key] !== undefined) add(at, `"${key}" does not apply to ${f.type}`, `Remove "${key}".`);
  }
  if (f.type === 'uuid') for (const key of ['maxLength', 'enum', 'format', 'default']) if (f[key] !== undefined) add(at, `"${key}" does not apply to a uuid`, `Remove "${key}".`);
  for (const flag of ['required', 'unique']) if (f[flag] !== undefined && typeof f[flag] !== 'boolean') add(at, `"${flag}" must be true or false`, `Write "${flag}": true.`);
  const isString = f.type === 'string';
  if (f.maxLength !== undefined && (!isString || !Number.isInteger(f.maxLength) || f.maxLength < 1 || f.maxLength > 65535)) add(at, '"maxLength" is for strings and is a whole number from 1 to 65535', 'Remove it, or use it on a string field.');
  if (f.format !== undefined && (!isString || !FORMATS.includes(f.format))) add(at, `"format" is for strings and is one of ${FORMATS.join(', ')}`, 'Remove it, or use it on a string field.');
  if (f.enum !== undefined) {
    const list = Array.isArray(f.enum) ? f.enum : [];
    const fits = f.type === 'integer' ? list.every((v) => Number.isInteger(v)) : f.type === 'string' ? list.every((v) => typeof v === 'string' && v) : false;
    if (!Array.isArray(f.enum) || !list.length || !fits || new Set(list).size !== list.length) add(at, '"enum" is for strings or integers: a list of different, non-empty values of the type of the field', 'Write "enum": ["admin", "member"], or "enum": [301, 302] on an integer field.');
  }
  if (f.type === 'object' && f.fields !== undefined) {
    if (!isPlainObject(f.fields) || !Object.keys(f.fields).length) add(at, '"fields" of an object must be a non-empty object of field definitions', 'Write "fields": { "en": { "type": "string" } }, or leave "fields" out for any object.');
    else {
      for (const [subName, subField] of Object.entries(f.fields)) {
        if (!OBJECT_KEY.test(subName)) add(`${at}.${subName}`, `"${subName}" is not a valid object field name`, 'Use letters, digits, underscores or hyphens, starting with a letter.');
        validateFieldDef(`${at}.${subName}`, subField, entities, true, add);
      }
    }
  }
  if (f.type === 'list' && f.items !== undefined) {
    validateFieldDef(`${at}[]`, f.items, entities, true, add);
  }
  if (f.default !== undefined && f.type !== 'uuid') {
    if (f.type === 'json') { try { if (JSON.stringify(f.default) === undefined) throw new Error('x'); } catch { add(at, 'the default is not a JSON value', 'Give a value JSON can hold, or remove it.'); } }
    else if (f.type === 'object') {
      if (!isPlainObject(f.default)) add(at, 'the default of an object field must be a plain object', 'Write "default": { ... }, or remove it.');
      else { try { if (JSON.stringify(f.default) === undefined) throw new Error('x'); } catch { add(at, 'the default is not a JSON value', 'Give a value JSON can hold, or remove it.'); } }
    } else if (f.type === 'list') {
      if (!Array.isArray(f.default)) add(at, 'the default of a list field must be an array', 'Write "default": [], or remove it.');
      else { try { if (JSON.stringify(f.default) === undefined) throw new Error('x'); } catch { add(at, 'the default is not a JSON value', 'Give a value JSON can hold, or remove it.'); } }
    } else if (f.type === 'date' || f.type === 'datetime') { if (f.default !== 'now') add(at, `the default of a ${f.type} is "now" (the database fills it), or none`, 'Write "default": "now", or remove it.'); }
    else {
      const okType = { string: 'string', integer: 'number', number: 'number', boolean: 'boolean' }[/** @type {string} */ (f.type)];
      if (!okType || typeof f.default !== okType || (f.type === 'integer' && !Number.isInteger(f.default))) add(at, `the default does not fit the type ${f.type}`, 'Give a default of the field\'s own type, or remove it.');
      else if (f.enum && !f.enum.includes(f.default)) add(at, 'the default is not one of the enum values', 'Use one of the values of "enum".');
    }
  }
}

/** Every problem of a model, with where it is and the fix. An empty list is a valid model. @returns {ModelProblem[]} */
export function validateModel(/** @type {any} */ model) {
  /** @type {ModelProblem[]} */ const out = [];
  const add = (/** @type {string} */ where, /** @type {string} */ message, /** @type {string} */ fix) => out.push({ where, message, fix });
  if (!model || typeof model !== 'object' || Array.isArray(model)) return [{ where: 'model', message: 'the model is not an object', fix: 'Write { "entities": { "User": { "fields": { ... } } } }.' }];
  const entities = model.entities;
  if (!entities || typeof entities !== 'object' || Array.isArray(entities) || !Object.keys(entities).length) { add('entities', 'the model has no entities', 'Add one: { "entities": { "User": { "fields": { "name": { "type": "string" } } } } }.'); return out; }
  const tables = new Map();
  for (const [name, entity] of Object.entries(entities)) {
    const where = name;
    if (!ENTITY_NAME.test(name)) add(where, `"${name}" is not a valid entity name`, 'Use PascalCase letters and digits, starting with a capital: User, OrderLine.');
    const own = entity && typeof entity === 'object' ? entity.table : undefined;
    if (own !== undefined && (typeof own !== 'string' || !TABLE_NAME.test(own))) add(where, '"table" is a name in lower case letters, digits and underscores, starting with a letter', 'Write "table": "site_theme". A table with capitals or other characters in its name cannot be described yet.');
    const isSingleton = entity && typeof entity === 'object' && entity.singleton === true;
    const table = ENTITY_NAME.test(name) ? (typeof own === 'string' && TABLE_NAME.test(own) ? own : own === undefined ? (isSingleton ? snake(name) : tableName(name)) : '') : '';
    if (table) {
      if (table.length > MAX_IDENTIFIER) add(where, `the table name "${table}" is longer than ${MAX_IDENTIFIER} characters`, 'PostgreSQL cuts longer names; use a shorter name.');
      if (RESERVED.has(table) && own === undefined) add(where, `the table name "${table}" is a reserved word in some databases`, 'Rename the entity (for example Account instead of Group).');
      if (tables.has(table)) add(where, `"${name}" and "${tables.get(table)}" are both the table "${table}"`, 'Rename one of them.');
      tables.set(table, name);
    }
    if (entity && typeof entity === 'object') {
      for (const key of Object.keys(entity)) if (!ENTITY_KEYS.includes(key)) add(where, `"${key}" is not an entity property`, `Known: ${ENTITY_KEYS.join(', ')}.`);
      if (entity.id !== undefined && !ID_KINDS.includes(entity.id)) add(where, `"id" is one of ${ID_KINDS.join(', ')}`, 'Write "id": "uuid", or leave it out for an integer id.');
      for (const flag of ['singleton', 'softDelete', 'upload']) if (entity[flag] !== undefined && typeof entity[flag] !== 'boolean') add(where, `"${flag}" must be true or false`, `Write "${flag}": true.`);
      if (entity.singleton) {
        for (const prop of ['id', 'key', 'unique', 'softDelete', 'search', 'counts', 'bulk']) {
          if (entity[prop] !== undefined && entity[prop] !== false) add(where, `a singleton entity cannot have "${prop}"`, `Remove "${prop}" from ${name}, or set "singleton": false.`);
        }
      }
    }
    const fields = entity?.fields;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields) || !Object.keys(fields).length) { add(where, 'the entity has no fields', 'Give it at least one: "fields": { "name": { "type": "string" } }.'); continue; }
    const columns = new Set();
    for (const [fname, f] of Object.entries(fields)) {
      const at = `${name}.${fname}`;
      if (!FIELD_NAME.test(fname)) add(at, `"${fname}" is not a valid field name`, 'Use camelCase letters and digits, starting with a small letter: email, createdAt.');
      if (fname === 'id') add(at, '"id" is made by the database', 'Remove it from the model: every entity has an id (an integer, or a uuid with "id": "uuid" on the entity).');
      const col = snake(fname);
      if (columns.has(col)) add(at, `two fields are the column "${col}"`, 'Rename one of them.');
      columns.add(col);
      if (col.length > MAX_IDENTIFIER) add(at, `the column name "${col}" is longer than ${MAX_IDENTIFIER} characters`, 'Use a shorter field name.');
      if (RESERVED.has(col)) add(at, `the column name "${col}" is a reserved word in some databases`, `Rename the field (for example ${fname}Value or a more exact word).`);
      validateFieldDef(at, f, entities, false, add);
    }
    if (entity.softDelete && fields.deletedAt) {
      if (fields.deletedAt.type !== 'datetime') add(`${name}.deletedAt`, '"deletedAt" on a softDelete entity must have type "datetime"', 'Change "deletedAt" to { "type": "datetime" }, or remove it (softDelete adds it automatically).');
      if (fields.deletedAt.required) add(`${name}.deletedAt`, '"deletedAt" on a softDelete entity cannot be required', 'Remove "required" from "deletedAt".');
    }
    if (entity.search !== undefined) {
      if (!Array.isArray(entity.search) || !entity.search.length || entity.search.some((s) => typeof s !== 'string' || !s) || new Set(entity.search).size !== entity.search.length) {
        add(where, '"search" must be a non-empty list of different field names', 'Write "search": ["title", "slug"].');
      } else {
        for (const s of entity.search) if (!fields[s]) add(where, `"search" names "${s}", which is not a field of ${name}`, `Fields: ${Object.keys(fields).join(', ')}.`);
      }
    }
    if (entity.counts !== undefined) {
      if (typeof entity.counts !== 'string' || !fields[entity.counts]) add(where, `"counts" must name a field of ${name}`, `Fields: ${Object.keys(fields).join(', ')}.`);
      else if (!fields[entity.counts].enum) add(where, `"counts" names "${entity.counts}", which does not have an "enum"`, 'Give that field an "enum", or point "counts" at an enum field.');
    }
    if (entity.unique !== undefined) {
      const lists = entity.unique;
      if (!Array.isArray(lists) || lists.some((l) => !Array.isArray(l) || l.length < 2 || new Set(l).size !== l.length || l.some((n) => typeof n !== 'string'))) add(where, '"unique" is a list of lists of two or more different field names', 'Write "unique": [["module", "slug"]]. One field is "unique": true on the field.');
      else {
        const seen = new Set();
        for (const l of lists) {
          const absent = l.find((n) => !fields[n]);
          const nonIndexable = l.find((n) => NON_INDEXABLE_TYPES.has(fields[n]?.type));
          if (absent) add(where, `"unique" names "${absent}", which is not a field of ${name}`, `Fields: ${Object.keys(fields).join(', ')}.`);
          else if (nonIndexable) add(`${name}.${nonIndexable}`, `a ${fields[nonIndexable].type} field cannot be part of a unique constraint`, 'Remove it from "unique".');
          else if (seen.has([...l].sort().join())) add(where, `"unique" lists ${l.join(' + ')} twice`, 'Remove the duplicate.');
          else if (entity.key !== undefined && [...l].sort().join() === [].concat(entity.key).sort().join()) add(where, `${l.join(' + ')} is the key already: it is unique`, 'Remove it from "unique".');
          seen.add([...l].sort().join());
        }
      }
    }
    const key = entity.key;
    if (key !== undefined) {
      const names = Array.isArray(key) ? key : [key];
      if (entity.id !== undefined) add(where, '"key" and "id" cannot both be set', 'An entity with a key has no id column: remove "id".');
      if (!names.length || names.some((k) => typeof k !== 'string') || new Set(names).size !== names.length) add(where, '"key" is a field name, or a list of different field names', 'Write "key": "slug", or "key": ["articleId", "categoryId"].');
      else {
        for (const k of names) {
          const kf = fields[k];
          if (!kf) add(where, `the key "${k}" is not a field of ${name}`, `Fields: ${Object.keys(fields).join(', ')}.`);
          else if (!KEY_TYPES.includes(kf.type)) add(`${name}.${k}`, `a key is a string, integer, uuid or reference, not ${kf.type}`, 'Use another field as the key.');
          else if (kf.default !== undefined) add(`${name}.${k}`, 'a key has no default', 'Remove "default": the client gives the key.');
        }
      }
    }
    const keyList = keyOf(entity) ?? [];
    const hasField = (/** @type {Entity} */ ent, /** @type {string} */ k) => Boolean(ent.fields?.[k]) || (Boolean(ent.softDelete) && k === 'deletedAt');
    if (entity.actions !== undefined) {
      if (!isPlainObject(entity.actions)) add(where, '"actions" must be an object mapping action names to definitions', 'Write "actions": { "publish": { "set": { "status": "published" } } }.');
      else {
        for (const [aname, action] of Object.entries(entity.actions)) {
          const at = `${name}.actions.${aname}`;
          if (!FIELD_NAME.test(aname)) add(at, `"${aname}" is not a valid action name`, 'Use camelCase letters and digits, starting with a small letter: publish, requestChanges.');
          if (!isPlainObject(action)) { add(at, 'the action is not an object', 'Write { "set": { ... } }, { "copy": { ... } }, or { "delete": true }.'); continue; }
          for (const k of Object.keys(action)) if (!ACTION_KEYS.includes(k)) add(at, `"${k}" is not an action property`, `Known: ${ACTION_KEYS.join(', ')}.`);
          const kinds = [action.set !== undefined && 'set', action.copy !== undefined && 'copy', action.delete !== undefined && 'delete'].filter(Boolean);
          if (kinds.length !== 1) { add(at, 'an action must have exactly one of "set", "copy", or "delete"', 'Keep one of "set", "copy", or "delete".'); continue; }
          if (action.set !== undefined) {
            if (!isPlainObject(action.set) || !Object.keys(action.set).length) add(at, '"set" must be a non-empty object of field values', 'Write "set": { "status": "published" }.');
            else {
              for (const k of Object.keys(action.set)) {
                if (SYSTEM_FIELDS.has(k)) add(at, `"${k}" is managed automatically and cannot be set by an action`, `Remove "${k}" from "set".`);
                else if (keyList.includes(k)) add(at, `"${k}" is part of the key and cannot be changed by "set"`, `Remove "${k}" from "set".`);
                else if (!hasField(entity, k)) add(at, `"set" names "${k}", which is not a field of ${name}`, `Fields: ${Object.keys(fields).join(', ')}.`);
              }
            }
          }
          if (action.copy !== undefined) {
            if (entity.singleton) add(at, 'a singleton entity cannot have a "copy" action', 'Use "set" on a singleton.');
            if (!isPlainObject(action.copy)) add(at, '"copy" must be an object of field overrides', 'Write "copy": { "slug": "{slug}-copy" }.');
            else {
              for (const k of Object.keys(action.copy)) {
                if (SYSTEM_FIELDS.has(k)) add(at, `"${k}" is managed automatically and cannot be set in "copy"`, `Remove "${k}" from "copy".`);
                else if (!hasField(entity, k)) add(at, `"copy" names "${k}", which is not a field of ${name}`, `Fields: ${Object.keys(fields).join(', ')}.`);
              }
            }
          }
          if (action.delete !== undefined) {
            if (action.delete !== true) add(at, '"delete" must be true', 'Write "delete": true.');
            if (entity.singleton && (!action.entity || !action.match)) add(at, 'a "delete" action on a singleton must name another "entity" and "match"', 'Write { "delete": true, "entity": "Session", "match": { ... } }.');
          }
          if (action.also !== undefined) {
            if (action.set === undefined) add(at, '"also" can only be used with a "set" action', 'Remove "also", or use "set".');
            else if (!isPlainObject(action.also)) add(at, '"also" must be an object with "entity", "match", and "set"', 'Write "also": { "entity": "Article", "match": { "slug": "{pathSlug}" }, "set": { "status": "published" } }.');
            else {
              for (const k of Object.keys(action.also)) if (!ALSO_KEYS.includes(k)) add(`${at}.also`, `"${k}" is not a property of "also"`, `Known: ${ALSO_KEYS.join(', ')}.`);
              if (typeof action.also.entity !== 'string' || !action.also.entity) add(`${at}.also`, '"entity" must be a non-empty string', 'Write "entity": "Article" or "entity": "{kind}".');
              if (!isPlainObject(action.also.match) || !Object.keys(action.also.match).length) add(`${at}.also`, '"match" must be a non-empty object', 'Write "match": { "slug": "{pathSlug}" }.');
              if (!isPlainObject(action.also.set) || !Object.keys(action.also.set).length) add(`${at}.also`, '"set" must be a non-empty object', 'Write "set": { "status": "published" }.');
              if (typeof action.also.entity === 'string' && action.also.entity && !action.also.entity.includes('{')) {
                const resolved = resolveEntityName(model, action.also.entity);
                if (!resolved) add(`${at}.also`, `"${action.also.entity}" is not an entity of the model`, `Entities: ${Object.keys(entities).join(', ')}.`);
                else if (isPlainObject(action.also.set)) {
                  const targetEntity = entities[resolved];
                  for (const k of Object.keys(action.also.set)) {
                    if (!hasField(targetEntity, k)) add(`${at}.also`, `"set" names "${k}", which is not a field of ${resolved}`, `Fields: ${Object.keys(targetEntity.fields ?? {}).join(', ')}.`);
                  }
                }
              }
            }
          }
          for (const prop of ['entity', 'match', 'except']) {
            if (action[prop] !== undefined && action.delete !== true) add(at, `"${prop}" is only for "delete": true actions`, `Remove "${prop}".`);
          }
          if (action.delete === true) {
            if (action.match !== undefined && (!isPlainObject(action.match) || !Object.keys(action.match).length)) add(at, '"match" must be a non-empty object', 'Write "match": { "userId": "{context.userId}" }.');
            if (action.except !== undefined) {
              if (!action.match) add(at, '"except" requires "match"', 'Add "match" to filter which rows to delete.');
              if (!isPlainObject(action.except) || !Object.keys(action.except).length) add(at, '"except" must be a non-empty object', 'Write "except": { "id": "{context.sessionId}" }.');
            }
            if (action.entity !== undefined) {
              if (!action.match) add(at, '"entity" on a delete action requires "match"', 'Add "match" to filter which rows of that entity to delete.');
              if (typeof action.entity !== 'string' || !resolveEntityName(model, action.entity)) add(at, `"${action.entity}" is not an entity of the model`, `Entities: ${Object.keys(entities).join(', ')}.`);
            }
          }
        }
      }
    }
    if (entity.bulk !== undefined) {
      if (!isPlainObject(entity.bulk)) add(where, '"bulk" must be an object mapping action names to definitions', 'Write "bulk": { "status": { "set": { "status": "{body.status}" } } }.');
      else {
        for (const [bname, bulkAction] of Object.entries(entity.bulk)) {
          const at = `${name}.bulk.${bname}`;
          if (!FIELD_NAME.test(bname)) add(at, `"${bname}" is not a valid bulk action name`, 'Use camelCase letters and digits, starting with a small letter: status, archive.');
          if (!isPlainObject(bulkAction)) { add(at, 'the bulk action is not an object', 'Write { "set": { "status": "{body.status}" } }.'); continue; }
          for (const k of Object.keys(bulkAction)) if (!BULK_KEYS.includes(k)) add(at, `"${k}" is not a bulk action property`, `Known: ${BULK_KEYS.join(', ')}.`);
          const kinds = [bulkAction.set !== undefined && 'set', bulkAction.delete !== undefined && 'delete'].filter(Boolean);
          if (kinds.length !== 1) { add(at, 'a bulk action must have either "set" or "delete": true', 'Write { "set": { ... } } or { "delete": true }.'); continue; }
          if (bulkAction.set !== undefined) {
            if (!isPlainObject(bulkAction.set) || !Object.keys(bulkAction.set).length) add(at, '"set" must be a non-empty object', 'Write "set": { "status": "{body.status}" }.');
            else {
              for (const k of Object.keys(bulkAction.set)) {
                if (SYSTEM_FIELDS.has(k)) add(at, `"${k}" is managed automatically and cannot be set by a bulk action`, `Remove "${k}" from "set".`);
                else if (keyList.includes(k)) add(at, `"${k}" is part of the key and cannot be changed by a bulk action`, `Remove "${k}" from "set".`);
                else if (!hasField(entity, k)) add(at, `"set" names "${k}", which is not a field of ${name}`, `Fields: ${Object.keys(fields).join(', ')}.`);
              }
            }
          }
          if (bulkAction.delete !== undefined && bulkAction.delete !== true) add(at, '"delete" must be true', 'Write "delete": true.');
        }
      }
    }
  }
  if (!out.length) {
    // A reference cycle between two or more entities cannot be created in one order; a reference to itself can.
    const mark = new Map();
    /** @param {string} n @param {string[]} path */
    const walk = (n, path) => {
      if (mark.get(n) === 2) return;
      if (mark.get(n) === 1) { add(n, `references form a cycle: ${[...path.slice(path.indexOf(n)), n].join(' -> ')}`, 'Break it: a cycle cannot be created in one order. Remove one reference or point it the other way.'); return; }
      mark.set(n, 1);
      for (const f of Object.values(entities[n].fields)) if (f.type === 'ref' && f.to !== n) walk(f.to, [...path, n]);
      mark.set(n, 2);
    };
    for (const n of Object.keys(entities)) { walk(n, []); if (out.length) break; }
  }
  return out;
}

/** Throws the first problem of the model as a ModelError. */
function assertValid(/** @type {any} */ model) {
  const [p] = validateModel(model);
  if (p) throw new ModelError(`${p.where}: ${p.message}`, p.fix);
}

const same = (/** @type {any} */ a, /** @type {any} */ b) => JSON.stringify(a) === JSON.stringify(b);
const clone = (/** @type {Model} */ m) => /** @type {Model} */ (structuredClone(m));
function entityOf(/** @type {Model} */ m, /** @type {string} */ name) {
  const e = m.entities?.[name];
  if (!e) throw new ModelError(`there is no entity "${name}"`, `Entities: ${Object.keys(m.entities ?? {}).join(', ') || 'none'}.`);
  return e;
}

/** A model with no entity yet. */
export const emptyModel = (/** @type {string} */ title = 'My app') => /** @type {Model} */ ({ title, entities: {} });

/** Adds an entity with its first fields. Adding one that is already there, with the same fields, changes nothing. @returns {Change} */
export function addEntity(/** @type {Model} */ model, /** @type {string} */ name, /** @type {Record<string, Field>} */ fields, /** @type {'integer'|'uuid'} */ id = 'integer', /** @type {string | string[] | undefined} */ key = undefined, /** @type {string[][] | undefined} */ unique = undefined, /** @type {string | undefined} */ table = undefined) {
  const m = clone(model);
  if (m.entities[name]) {
    if (same(m.entities[name].fields, fields) && idKind(m.entities[name]) === id && same(m.entities[name].key, key)) return { model: m, touches: [] };
    throw new ModelError(`the entity "${name}" already exists with other fields`, 'Change its fields with addField / changeField, or choose another name.');
  }
  m.entities[name] = { ...(id === 'uuid' && key === undefined ? { id } : {}), ...(key !== undefined ? { key } : {}), ...(unique?.length ? { unique } : {}), ...(table !== undefined ? { table } : {}), fields: structuredClone(fields) };
  assertValid(m);
  return { model: m, touches: [`table ${tableOf(m, name)} (new)`, `operations list${pluralName(name)}, create${name}, get${name}, update${name}, delete${name} (new)`, 'screens: none yet (run xoong generate, or write them)'] };
}

/** @returns {Change} */
export function removeEntity(/** @type {Model} */ model, /** @type {string} */ name) {
  entityOf(model, name);
  const by = referencedBy(model, name);
  if (by.length) throw new ModelError(`${name} is pointed at by ${by.join(', ')}`, 'Remove those reference fields first (removeField), or point them at another entity.');
  const m = clone(model);
  delete m.entities[name];
  assertValid(m);
  return { model: m, touches: [`table ${tableOf(model, name)} is dropped (its data too, in the development backend)`, `the operations of ${name} are removed: run xoong check for screens that use them`] };
}

/** @returns {Change} */
export function renameEntity(/** @type {Model} */ model, /** @type {string} */ from, /** @type {string} */ to) {
  entityOf(model, from);
  const m = clone(model);
  if (from === to) return { model: m, touches: [] };
  if (m.entities[to]) throw new ModelError(`the entity "${to}" already exists`, 'Choose a name that is not used.');
  m.entities = Object.fromEntries(Object.entries(m.entities).map(([k, v]) => [k === from ? to : k, v]));
  const pointing = [];
  for (const [n, e] of Object.entries(m.entities)) for (const [k, f] of Object.entries(e.fields)) if (f.type === 'ref' && f.to === from) { f.to = to; pointing.push(`${n}.${k}`); }
  assertValid(m);
  return { model: m, touches: [...(pointing.length ? [`references follow: ${pointing.join(', ')} now point at ${to}`] : []), `table ${tableOf(model, from)}${model.entities[from].table === undefined ? ` becomes ${tableOf(m, to)}` : ' keeps its name (the model says so)'}`, `operations and schema names of ${from} become ${to} (and the paths, ${'/' + tableName(from).replace(/_/g, '-')} to ${'/' + tableName(to).replace(/_/g, '-')}): run xoong sync, then xoong check`] };
}

/** Adds a field. Adding one that is already there with the same definition changes nothing. @returns {Change} */
export function addField(/** @type {Model} */ model, /** @type {string} */ entity, /** @type {string} */ name, /** @type {Field} */ field) {
  entityOf(model, entity);
  const m = clone(model);
  const fields = m.entities[entity].fields;
  if (fields[name]) {
    if (same(fields[name], field)) return { model: m, touches: [] };
    throw new ModelError(`${entity}.${name} already exists with another definition`, 'Use changeField to change it.');
  }
  fields[name] = structuredClone(field);
  assertValid(m);
  const t = tableOf(m, entity);
  return { model: m, touches: [`table ${t}: column ${snake(name)} (new${field.required && field.default === undefined ? '; a required column with no default cannot be added to a table that has rows: give it a default' : ''})`, `schemas ${entity}, New${entity}, Update${entity}: property ${name}`, `screens: a table or form that should show ${name} needs the column or the field (xoong generate, or edit it)`] };
}

/** Changes properties of a field (a property set to null is removed). @returns {Change} */
export function changeField(/** @type {Model} */ model, /** @type {string} */ entity, /** @type {string} */ name, /** @type {Record<string, any>} */ patch) {
  const e = entityOf(model, entity);
  if (!e.fields[name]) throw new ModelError(`there is no field ${entity}.${name}`, `Fields: ${Object.keys(e.fields).join(', ')}.`);
  const m = clone(model);
  const next = { ...m.entities[entity].fields[name] };
  for (const [k, v] of Object.entries(patch)) { if (v === null) delete next[/** @type {keyof Field} */ (k)]; else /** @type {any} */ (next)[k] = v; }
  m.entities[entity].fields[name] = /** @type {Field} */ (next);
  assertValid(m);
  if (same(model.entities[entity].fields[name], next)) return { model: m, touches: [] };
  return { model: m, touches: [`table ${tableOf(m, entity)}: column ${snake(name)} changes (the development backend recreates its tables)`, `schemas of ${entity}: property ${name}`, 'run xoong check: screens, forms and tests that depend on the old definition'] };
}

/** Renames a field in place (its position stays). @returns {Change} */
export function renameField(/** @type {Model} */ model, /** @type {string} */ entity, /** @type {string} */ from, /** @type {string} */ to) {
  const e = entityOf(model, entity);
  if (!e.fields[from]) throw new ModelError(`there is no field ${entity}.${from}`, `Fields: ${Object.keys(e.fields).join(', ')}.`);
  const m = clone(model);
  if (from === to) return { model: m, touches: [] };
  if (m.entities[entity].fields[to]) throw new ModelError(`${entity}.${to} already exists`, 'Choose a name that is not used.');
  m.entities[entity].fields = Object.fromEntries(Object.entries(m.entities[entity].fields).map(([k, v]) => [k === from ? to : k, v]));
  if (m.entities[entity].unique) m.entities[entity].unique = m.entities[entity].unique.map((l) => l.map((k) => (k === from ? to : k)));
  if (m.entities[entity].key !== undefined) m.entities[entity].key = Array.isArray(m.entities[entity].key) ? m.entities[entity].key.map((k) => (k === from ? to : k)) : (m.entities[entity].key === from ? to : m.entities[entity].key);
  if (m.entities[entity].search) m.entities[entity].search = m.entities[entity].search.map((k) => (k === from ? to : k));
  if (m.entities[entity].counts === from) m.entities[entity].counts = to;
  assertValid(m);
  return { model: m, touches: [`table ${tableOf(m, entity)}: column ${snake(from)} becomes ${snake(to)}`, `schemas of ${entity}: property ${from} becomes ${to}`, `screens that name ${from} must change: run xoong sync, then xoong check`] };
}

/** @returns {Change} */
export function removeField(/** @type {Model} */ model, /** @type {string} */ entity, /** @type {string} */ name) {
  const e = entityOf(model, entity);
  if (!e.fields[name]) throw new ModelError(`there is no field ${entity}.${name}`, `Fields: ${Object.keys(e.fields).join(', ')}.`);
  if (e.unique?.some((l) => l.includes(name))) throw new ModelError(`${entity}.${name} is part of a unique constraint of ${entity} (${e.unique.find((l) => l.includes(name))?.join(' + ')})`, 'Remove the constraint first: change the entity, or remove it and add it again without it.');
  if (keyOf(e)?.includes(name)) throw new ModelError(`${entity}.${name} is part of the key of ${entity}`, 'The key of an entity cannot change here: remove the entity and add it again with another key.');
  if (e.counts === name) throw new ModelError(`${entity}.${name} is used by "counts" of ${entity}`, 'Change or remove "counts" first.');
  if (e.search?.includes(name)) throw new ModelError(`${entity}.${name} is listed in "search" of ${entity}`, 'Remove it from "search" first.');
  if (Object.keys(e.fields).length === 1) throw new ModelError(`${name} is the only field of ${entity}`, 'Remove the entity with removeEntity, or add another field first.');
  const m = clone(model);
  delete m.entities[entity].fields[name];
  assertValid(m);
  return { model: m, touches: [`table ${tableOf(m, entity)}: column ${snake(name)} is dropped (its data too, in the development backend)`, `schemas of ${entity}: property ${name} is removed`, `screens that name ${name}: run xoong check`] };
}

/** The model as the text of the file: a fixed order of keys, two spaces, a final newline, so a change is a small diff. */
export function formatModel(/** @type {Model} */ model) {
  /** @param {Field} f @returns {Record<string, any>} */
  const field = (f) => Object.fromEntries(FIELD_KEYS.filter((k) => /** @type {any} */ (f)[k] !== undefined).map((k) => {
    const val = /** @type {any} */ (f)[k];
    if (k === 'fields' && isPlainObject(val)) return [k, Object.fromEntries(Object.entries(val).map(([sk, sf]) => [sk, field(sf)]))];
    if (k === 'items' && isPlainObject(val)) return [k, field(val)];
    return [k, val];
  }));
  const out = {
    ...(model.title !== undefined ? { title: model.title } : {}),
    entities: Object.fromEntries(Object.entries(model.entities).map(([n, e]) => [n, {
      ...(e.id !== undefined ? { id: e.id } : {}),
      ...(e.key !== undefined ? { key: e.key } : {}),
      ...(e.singleton !== undefined ? { singleton: e.singleton } : {}),
      ...(e.softDelete !== undefined ? { softDelete: e.softDelete } : {}),
      ...(e.unique?.length ? { unique: e.unique } : {}),
      ...(e.table !== undefined ? { table: e.table } : {}),
      ...(e.search?.length ? { search: e.search } : {}),
      ...(e.counts !== undefined ? { counts: e.counts } : {}),
      ...(e.upload !== undefined ? { upload: e.upload } : {}),
      fields: Object.fromEntries(Object.entries(e.fields).map(([k, f]) => [k, field(f)])),
      ...(e.actions && Object.keys(e.actions).length ? { actions: e.actions } : {}),
      ...(e.bulk && Object.keys(e.bulk).length ? { bulk: e.bulk } : {}),
    }])),
  };
  return JSON.stringify(out, null, 2) + '\n';
}

/** Parses the text of a model file and checks it. Throws a ModelError that names the first problem. */
export function parseModel(/** @type {string} */ text, source = 'the model') {
  /** @type {any} */ let model;
  try { model = JSON.parse(text); } catch (e) { throw new ModelError(`${source} is not valid JSON (${/** @type {Error} */ (e).message})`, 'Fix the syntax.'); }
  assertValid(model);
  return /** @type {Model} */ (model);
}

/** The names of the edit actions: the same for the command line (add-field), the MCP tool (add_field) and libraries (addField). */
export const MODEL_ACTIONS = ['add_entity', 'rename_entity', 'remove_entity', 'add_field', 'change_field', 'rename_field', 'remove_field'];

/**
 * One entry point for every change, so the command line and the MCP server need no logic of their own.
 * `input` has `entity` and, by action: `fields` (add_entity: name to a Field, or to a type name) `id` (add_entity: integer or uuid) and `key` (add_entity: a field name or a list of them, instead of an id), `to` (the two renames), `field` (the field actions),
 * `definition` (add_field), `set` and `unset` (change_field: an object of properties to set, a list of property names to remove).
 * @param {Model} model
 * @param {string} action one of MODEL_ACTIONS
 * @param {Record<string, any>} input
 * @returns {Change}
 */
export function applyModelEdit(model, action, input) {
  const need = (/** @type {string} */ key) => {
    if (input[key] === undefined || input[key] === '') throw new ModelError(`${action} needs "${key}"`, `Give ${key}.`);
    return input[key];
  };
  switch (action) {
    case 'add_entity': {
      const fields = /** @type {Record<string, Field>} */ ({});
      for (const [k, v] of Object.entries(need('fields'))) fields[k] = typeof v === 'string' ? /** @type {Field} */ ({ type: v }) : v;
      return addEntity(model, need('entity'), fields, input.id, input.key, input.unique, input.table);
    }
    case 'rename_entity': return renameEntity(model, need('entity'), need('to'));
    case 'remove_entity': return removeEntity(model, need('entity'));
    case 'add_field': return addField(model, need('entity'), need('field'), typeof input.definition === 'string' ? /** @type {Field} */ ({ type: input.definition }) : need('definition'));
    case 'change_field': {
      /** @type {Record<string, any>} */ const patch = { ...(input.set ?? {}) };
      for (const k of input.unset ?? []) patch[k] = null;
      if (!Object.keys(patch).length) throw new ModelError('change_field changes nothing', 'Give "set" (properties and values) or "unset" (property names).');
      return changeField(model, need('entity'), need('field'), patch);
    }
    case 'rename_field': return renameField(model, need('entity'), need('field'), need('to'));
    case 'remove_field': return removeField(model, need('entity'), need('field'));
    default: throw new ModelError(`"${action}" is not a model action`, `Use one of ${MODEL_ACTIONS.join(', ')}.`);
  }
}
