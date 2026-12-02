// @ts-check
/**
 * `xoong model import <schema.sql>` (ADR-0016): the data model of a database that already exists, read from its SQL.
 * The input is a file (`pg_dump --schema-only`, the SQL of drizzle-kit, a MySQL or SQLite dump, the SQL `xoong model` writes). It never connects to a
 * database and never writes one. Whatever the model cannot say is left out and listed in `skipped` with the reason, so the person sees exactly what the
 * model does not cover instead of a model that looks complete.
 *
 * What is read: tables with a single `id` primary key (an integer or a uuid), columns of the types of the model, NOT NULL, UNIQUE, simple defaults,
 * `CHECK (col IN (...))` as an enum, and foreign keys (inline, in the table, or added with ALTER TABLE) as references with their ON DELETE.
 * What is not: indexes, composite keys (join tables), arrays and other types, defaults that are expressions, checks of other shapes, and tables
 * whose name is not the plural of an entity name (the model makes the table name from the entity).
 */
import { snake, plural, tableOf, validateModel, formatModel } from './model.js';

/** @typedef {import('./model.js').Model} Model @typedef {import('./model.js').Field} Field */
/** @typedef {{ where: string, why: string }} Skipped */

/** Comments out of the way, keeping quoted text as it is. */
function stripComments(/** @type {string} */ sql) {
  let out = '';
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (c === "'" || c === '"' || c === '`') {
      const end = quoteEnd(sql, i);
      out += sql.slice(i, end + 1);
      i = end;
    } else if (c === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end < 0 ? sql.length : end + 1;
      out += ' ';
    } else out += c;
  }
  return out;
}

/** The index of the quote that closes the one at `start` (a doubled quote is part of the text). */
function quoteEnd(/** @type {string} */ s, /** @type {number} */ start) {
  const q = s[start];
  for (let i = start + 1; i < s.length; i++) if (s[i] === q) { if (s[i + 1] === q) i++; else return i; }
  return s.length - 1;
}

/** Splits at `sep` outside quotes, parentheses, brackets and $$ bodies. */
function splitTop(/** @type {string} */ s, /** @type {string} */ sep) {
  /** @type {string[]} */ const out = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'" || c === '"' || c === '`') i = quoteEnd(s, i);
    else if (c === '$') {
      const m = /^\$[A-Za-z_]*\$/.exec(s.slice(i));
      if (m) { const end = s.indexOf(m[0], i + m[0].length); i = end < 0 ? s.length : end + m[0].length - 1; }
    } else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === sep && depth === 0) { out.push(s.slice(from, i)); from = i + 1; }
  }
  out.push(s.slice(from));
  return out.map((x) => x.trim()).filter(Boolean);
}

/** The text inside the parentheses that open at `open`. */
function inside(/** @type {string} */ s, /** @type {number} */ open) {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (c === "'" || c === '"' || c === '`') i = quoteEnd(s, i);
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return s.slice(open + 1, i);
  }
  return s.slice(open + 1);
}

/** `"public"."users"` or `public.users` to `users`; `"Users"` keeps its case, unquoted names are lower case. */
function nameOf(/** @type {string} */ raw) {
  const parts = raw.trim().match(/"(?:[^"]|"")*"|`[^`]*`|[^\s.]+/g) ?? [];
  const last = parts[parts.length - 1] ?? '';
  return /^["`]/.test(last) ? last.slice(1, -1).replace(/""/g, '"') : last.toLowerCase();
}

const IDENT = '(?:"(?:[^"]|"")*"|`[^`]*`|[A-Za-z_][\\w$]*)';
const QUALIFIED = `${IDENT}(?:\\s*\\.\\s*${IDENT})*`;

/** `["a", "b"]` out of `("a", "b")` text. */
const columnList = (/** @type {string} */ s) => splitTop(s, ',').map(nameOf);

/** Singular of a table name, the inverse of the plural the model makes: `user_groups` is `UserGroup`. */
function entityOf(/** @type {string} */ table) {
  const i = table.lastIndexOf('_');
  const w = table.slice(i + 1);
  const one = /ies$/.test(w) ? `${w.slice(0, -3)}y` : /(s|x|z|ch|sh)es$/.test(w) ? w.slice(0, -2) : /s$/.test(w) && !/ss$/.test(w) ? w.slice(0, -1) : w;
  return `${table.slice(0, i + 1)}${one}`.split('_').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
}

const camel = (/** @type {string} */ col) => col.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());

/**
 * What a column type is in the model.
 * @param {string} raw the type as written
 * @returns {{ type: Field['type'] | 'uuid', maxLength?: number } | null} null when the model has no such type
 */
function typeOf(/** @type {string} */ raw) {
  const t = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  if (/\[\s*\d*\s*\]$/.test(t) || t.startsWith('_')) return null;
  const length = Number(/\((\d+)\)/.exec(t)?.[1]);
  const base = t.replace(/\(.*?\)/g, '').replace(/^public\./, '').trim();
  if (base === 'uuid') return { type: 'uuid' };
  if (base === 'char' && length === 36) return { type: 'uuid' };
  if (/^(integer|int|int2|int4|int8|smallint|bigint|serial|serial4|serial8|bigserial|smallserial|mediumint)( unsigned)?$/.test(base)) return { type: 'integer' };
  if (base === 'tinyint' && length === 1) return { type: 'boolean' };
  if (/^(boolean|bool)$/.test(base)) return { type: 'boolean' };
  if (/^(real|float|float4|float8|double|double precision|numeric|decimal|number)$/.test(base)) return { type: 'number' };
  if (/^(text|tinytext|mediumtext|longtext|citext|string)$/.test(base)) return { type: 'string' };
  if (/^(varchar|character varying|char|character|nvarchar|bpchar)$/.test(base)) return { type: 'string', ...(length ? { maxLength: length } : {}) };
  if (base === 'date') return { type: 'date' };
  if (/^(timestamp|timestamptz|datetime|datetime2|timestamp with time zone|timestamp without time zone)$/.test(base)) return { type: 'datetime' };
  if (/^(json|jsonb)$/.test(base)) return { type: 'json' };
  return null;
}

/** A simple default as a value of the model, or undefined when it is an expression. */
function defaultOf(/** @type {string} */ raw, /** @type {string} */ type) {
  let v = raw.trim();
  while (v.startsWith('(') && v.endsWith(')') && inside(v, 0).length === v.length - 2) v = v.slice(1, -1).trim();
  v = v.replace(/::[\w\s".]+(?:\[\])?$/, '').trim();
  if ((type === 'date' || type === 'datetime') && /^(now\(\)|current_timestamp(\(\d*\))?|current_date|curdate\(\)|strftime\(.*'now'.*\)|date\('now'\))$/i.test(v)) return 'now';
  const str = /^'((?:[^']|'')*)'$/.exec(v);
  if (str && type === 'json') { try { const parsed = JSON.parse(str[1].replace(/''/g, "'")); return parsed === null ? undefined : parsed; } catch { return undefined; } }
  if (str) return type === 'string' ? str[1].replace(/''/g, "'") : undefined;
  if (/^(true|false)$/i.test(v)) return type === 'boolean' ? v.toLowerCase() === 'true' : undefined;
  if (/^-?\d+(\.\d+)?$/.test(v)) {
    if (type === 'boolean') return v === '1' ? true : v === '0' ? false : undefined;
    return (type === 'integer' && Number.isInteger(Number(v))) || type === 'number' ? Number(v) : undefined;
  }
  return undefined;
}

/** The values of `col IN ('a', 'b')` or `col = ANY (ARRAY['a'::text, 'b'::text])` (or the same with whole numbers), or null. */
function enumOf(/** @type {string} */ check, /** @type {string} */ col) {
  const c = `(?:"${col}"|\`${col}\`|${col})`;
  const list = new RegExp(`\\(*\\s*${c}(?:::\\w+)?\\s+IN\\s*\\(([^)]*)\\)`, 'i').exec(check) ?? new RegExp(`${c}(?:::\\w+)?\\s*=\\s*ANY\\s*\\(\\s*\\(?ARRAY\\[([^\\]]*)\\]`, 'i').exec(check);
  if (!list) return null;
  const values = [...list[1].matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'"));
  if (values.length) return values;
  const numbers = list[1].split(',').map((x) => x.trim().replace(/::\w+$/, '')).filter((x) => /^-?\d+$/.test(x)).map(Number);
  return numbers.length ? numbers : null;
}

/**
 * @typedef {object} Column
 * @property {string} name
 * @property {string} type
 * @property {boolean} notNull
 * @property {boolean} unique
 * @property {string} [def]
 * @property {string[]} checks
 * @property {{ table: string, column: string, onDelete?: string }} [ref]
 */

/**
 * @param {string} sql
 * @returns {{ model: Model, skipped: Skipped[], tables: number }}
 */
export function importSql(sql) {
  /** @type {Skipped[]} */ const skipped = [];
  const skip = (/** @type {string} */ where, /** @type {string} */ why) => skipped.push({ where, why });
  /** @type {Map<string, { columns: Column[], pk: string[], uniques: string[][], checks: string[] }>} */ const tables = new Map();
  let indexes = 0;

  const statements = splitTop(stripComments(sql), ';');
  const refOf = (/** @type {string} */ text) => {
    const m = new RegExp(`REFERENCES\\s+(${QUALIFIED})\\s*(?:\\(([^)]*)\\))?([^,]*)`, 'i').exec(text);
    if (!m) return undefined;
    const del = /ON\s+DELETE\s+(CASCADE|SET\s+NULL|SET\s+DEFAULT|RESTRICT|NO\s+ACTION)/i.exec(m[3])?.[1]?.toLowerCase().replace(/\s+/g, ' ');
    return { table: nameOf(m[1]), column: m[2] ? nameOf(m[2]) : 'id', onDelete: del };
  };

  /** Adds a constraint (from CREATE TABLE or ALTER TABLE) to a table. */
  const constraint = (/** @type {string} */ table, /** @type {string} */ text) => {
    const t = tables.get(table);
    if (!t) return;
    const body = text.replace(new RegExp(`^CONSTRAINT\\s+${IDENT}\\s+`, 'i'), '');
    const kind = /^(PRIMARY\s+KEY|UNIQUE|FOREIGN\s+KEY|CHECK)/i.exec(body)?.[1]?.toUpperCase().replace(/\s+/g, ' ');
    const open = body.indexOf('(');
    if (kind === 'PRIMARY KEY') t.pk = columnList(inside(body, open));
    else if (kind === 'UNIQUE') t.uniques.push(columnList(inside(body, open)));
    else if (kind === 'FOREIGN KEY') {
      const cols = columnList(inside(body, open));
      const ref = refOf(body);
      const col = t.columns.find((c) => c.name === cols[0]);
      if (col && ref && cols.length === 1) col.ref = ref;
      else skip(`${table}`, `the foreign key (${cols.join(', ')}) is on several columns or has no target`);
    } else if (kind === 'CHECK') t.checks.push(inside(body, open));
    else if (body) skip(table, `the constraint "${body.slice(0, 40)}" is not in the model`);
  };

  for (const st of statements) {
    const create = new RegExp(`^CREATE\\s+(?:(?:GLOBAL\\s+|LOCAL\\s+)?(?:TEMP|TEMPORARY|UNLOGGED)\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${QUALIFIED})\\s*\\(`, 'i').exec(st);
    if (create) {
      const name = nameOf(create[1]);
      const body = inside(st, create[0].length - 1);
      /** @type {{ columns: Column[], pk: string[], uniques: string[][], checks: string[] }} */
      const t = { columns: [], pk: [], uniques: [], checks: [] };
      tables.set(name, t);
      for (const element of splitTop(body, ',')) {
        if (/^(CONSTRAINT|PRIMARY\s+KEY|UNIQUE|FOREIGN\s+KEY|CHECK)\b/i.test(element)) { constraint(name, element); continue; }
        const first = new RegExp(`^(${IDENT})\\s+([\\s\\S]*)$`).exec(element);
        if (!first) continue;
        const rest = first[2];
        const stop = /\b(NOT\s+NULL|NULL|DEFAULT|PRIMARY\s+KEY|UNIQUE|REFERENCES|CHECK|GENERATED|CONSTRAINT|COLLATE|AUTO_INCREMENT|AUTOINCREMENT|COMMENT)\b/i.exec(rest);
        const type = (stop ? rest.slice(0, stop.index) : rest).trim();
        const mods = stop ? rest.slice(stop.index) : '';
        /** @type {Column} */ const col = { name: nameOf(first[1]), type, notNull: /\bNOT\s+NULL\b/i.test(mods), unique: /\bUNIQUE\b/i.test(mods), checks: [] };
        const def = /\bDEFAULT\s+((?:\((?:[^()]|\([^()]*\))*\)|'(?:[^']|'')*'(?:::[\w\s".]+)?|[^\s,]+(?:\([^)]*\))?))/i.exec(mods);
        if (def) col.def = def[1];
        const check = /\bCHECK\s*\(/i.exec(mods);
        if (check) col.checks.push(inside(mods, check.index + check[0].length - 1));
        const ref = refOf(mods);
        if (ref) col.ref = ref;
        if (/\bPRIMARY\s+KEY\b/i.test(mods)) t.pk = [col.name];
        if (/\bGENERATED\b|\bAUTO_INCREMENT\b|\bAUTOINCREMENT\b/i.test(mods)) col.def = undefined;
        t.columns.push(col);
      }
      continue;
    }
    const alter = new RegExp(`^ALTER\\s+TABLE\\s+(?:ONLY\\s+)?(?:IF\\s+EXISTS\\s+)?(${QUALIFIED})\\s+ADD\\s+(CONSTRAINT[\\s\\S]*|PRIMARY[\\s\\S]*|UNIQUE[\\s\\S]*|FOREIGN[\\s\\S]*|CHECK[\\s\\S]*)$`, 'i').exec(st);
    if (alter) { constraint(nameOf(alter[1]), alter[2].trim()); continue; }
    const uniqueIndex = new RegExp(`^CREATE\\s+UNIQUE\\s+INDEX\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${QUALIFIED}\\s+ON\\s+(?:ONLY\\s+)?(${QUALIFIED})(?:\\s+USING\\s+\\w+)?\\s*\\(([^)]*)\\)\\s*(WHERE[\\s\\S]*)?$`, 'i').exec(st);
    if (uniqueIndex && !uniqueIndex[3] && tables.has(nameOf(uniqueIndex[1]))) { tables.get(nameOf(uniqueIndex[1]))?.uniques.push(columnList(uniqueIndex[2])); continue; }
    if (/^CREATE\s+(UNIQUE\s+)?INDEX\b/i.test(st)) indexes++;
  }
  if (indexes) skip('indexes', `${indexes} index${indexes === 1 ? '' : 'es'} (the model has none; the database keeps its own)`);

  // Which tables become entities: a primary key (a single `id`, or the key of the model), and a name that is the plural of an entity name.
  /** @type {Map<string, { entity: string, idType: 'integer' | 'uuid', key?: string[], table?: string }>} */ const entities = new Map();
  for (const [name, t] of tables) {
    const id = t.columns.find((c) => c.name === 'id');
    if (!t.pk.length) { skip(name, 'no primary key'); continue; }
    /** @type {string[] | undefined} */ let key;
    /** @type {'integer' | 'uuid'} */ let idType = 'integer';
    if (t.pk.length === 1 && t.pk[0] === 'id' && id) {
      const idT = typeOf(id.type);
      if (!idT || (idT.type !== 'integer' && idT.type !== 'uuid' && idT.type !== 'string')) { skip(name, `the id has the type ${id.type}, and the model has integer and uuid ids`); continue; }
      if (idT.type === 'string') skip(`${name}.id`, 'a text id is read as a uuid (the model has integer and uuid ids): check that every id is one');
      idType = idT.type === 'integer' ? 'integer' : 'uuid';
    } else {
      // A natural key: one column that is not `id`, or several. Each must be a text, an integer, a uuid or a reference.
      const bad = t.pk.map((c) => t.columns.find((x) => x.name === c)).find((c) => !c || (!c.ref && !['string', 'integer', 'uuid'].includes(typeOf(c.type)?.type ?? '')));
      if (bad || t.pk.includes('id')) { skip(name, bad ? `the key column ${bad.name} has the type ${bad.type}, and a key is a text, an integer, a uuid or a reference` : 'its key has a column named id next to others, which the model cannot say'); continue; }
      key = t.pk;
    }
    const entity = entityOf(name);
    if (!/^[a-z][a-z0-9_]*$/.test(name)) { skip(name, 'the table name has capitals or other characters, which the model cannot say yet'); continue; }
    entities.set(name, { entity, idType, ...(key ? { key } : {}), ...(plural(snake(entity)) !== name ? { table: name } : {}) });
  }

  /** @type {Model} */ const model = { entities: {} };
  for (const [table, { entity, key: keyColumns, table: ownTable }] of entities) {
    const t = /** @type {NonNullable<ReturnType<typeof tables.get>>} */ (tables.get(table));
    /** @type {Record<string, Field>} */ const fields = {};
    for (const col of t.columns) {
      if (col.name === 'id' && !keyColumns) continue;
      const where = `${table}.${col.name}`;
      const key = camel(col.name);
      if (snake(key) !== col.name) { skip(where, `the field name "${key}" would be the column ${snake(key)}, not ${col.name}`); continue; }
      const checks = [...col.checks, ...t.checks.filter((c) => new RegExp(`(^|[^\\w])["\`]?${col.name}["\`]?([^\\w]|$)`).test(c))];
      /** @type {Field} */ let field;
      if (col.ref) {
        const target = entities.get(col.ref.table);
        if (!target || !(target.key ? target.key.length === 1 && target.key[0] === col.ref.column : col.ref.column === 'id')) { skip(where, `it points at ${col.ref.table}.${col.ref.column}, which is not an entity of the model`); continue; }
        const onDelete = col.ref.onDelete === 'cascade' ? 'cascade' : col.ref.onDelete === 'set null' ? 'set null' : undefined;
        if (col.ref.onDelete === 'set default') skip(where, 'ON DELETE SET DEFAULT is read as restrict');
        field = { type: 'ref', to: target.entity, ...(onDelete ? { onDelete } : {}) };
      } else {
        const ty = typeOf(col.type);
        if (!ty) { skip(where, `the type ${col.type.trim()} is not in the model`); continue; }
        field = { type: ty.type };
        if (ty.maxLength) field.maxLength = ty.maxLength;
        const checkedEnum = ty.type === 'string' && checks.some((c) => enumOf(c, col.name));
        if (checkedEnum) delete field.maxLength; // a database that writes the enum as VARCHAR(n) sets n from the longest value
        if (ty.type === 'integer' && checks.some((c) => new RegExp(`${col.name}["\`]?\\s+IN\\s*\\(\\s*0\\s*,\\s*1\\s*\\)`, 'i').test(c))) field.type = 'boolean';
        if (field.type === 'string') {
          const values = checks.map((c) => enumOf(c, col.name)).find(Boolean);
          if (values && values.every((v) => typeof v === 'string')) field.enum = /** @type {string[]} */ (values);
          const len = checks.map((c) => new RegExp(`length\\(["\`]?${col.name}["\`]?\\)\\s*<=\\s*(\\d+)`, 'i').exec(c)?.[1]).find(Boolean);
          if (len && !field.maxLength) field.maxLength = Number(len);
          if (checks.some((c) => new RegExp(`json_valid\\(["\`]?${col.name}["\`]?\\)`, 'i').test(c))) field = { type: 'json' };
        }
        if (field.type === 'integer') {
          const values = checks.map((c) => enumOf(c, col.name)).find(Boolean);
          if (values && values.every((v) => Number.isInteger(v))) field.enum = /** @type {number[]} */ (values);
        }
        if (col.def !== undefined && field.type !== 'uuid') {
          const value = defaultOf(col.def, field.type);
          if (value !== undefined && (!field.enum || field.enum.includes(/** @type {string} */ (value)))) field.default = value;
          else skip(where, `the default ${col.def.trim()} stays in the database: the model has plain defaults (a text, a number, true or false, a JSON value) and "now" for a date or datetime`);
        }
        const rest = checks.filter((c) => !enumOf(c, col.name) && !new RegExp(`${col.name}["\`]?\\s+IN\\s*\\(\\s*0\\s*,\\s*1\\s*\\)|length\\(|json_valid\\(`, 'i').test(c));
        if (rest.length) skip(where, `the check ${rest[0].trim().slice(0, 60)} is not in the model`);
      }
      const isKey = !!keyColumns?.includes(col.name);
      if (col.notNull && !isKey) field.required = true; // a key is never empty: the model says so itself
      if (isKey) delete field.default;
      const isUnique = !isKey && (col.unique || t.uniques.some((u) => u.length === 1 && u[0] === col.name));
      if (isUnique) {
        if (field.type === 'json') skip(where, 'unique on json is left out');
        else field.unique = true;
      }
      fields[key] = field;
    }
    /** @type {string[][]} */ const together = [];
    for (const u of t.uniques) {
      if (u.length < 2) continue;
      const names = u.map(camel);
      const sameAsKey = keyColumns && [...u].sort().join() === [...keyColumns].sort().join();
      if (sameAsKey) continue; // the key is unique already
      if (names.every((n, k) => fields[n] && snake(n) === u[k])) { if (!together.some((x) => [...x].sort().join() === [...names].sort().join())) together.push(names); } else skip(table, `the unique constraint on (${u.join(', ')}) names a column the model does not have: it stays in the database, not in the model`);
    }
    const keyNames = keyColumns?.map(camel);
    if (keyNames && !keyNames.every((k) => fields[k])) skip(table, 'a key column cannot be imported, so the table is left out');
    else if (Object.keys(fields).length) model.entities[entity] = { ...(entities.get(table)?.idType === 'uuid' && !keyNames ? { id: /** @type {'uuid'} */ ('uuid') } : {}), ...(keyNames ? { key: keyNames.length === 1 ? keyNames[0] : keyNames } : {}), ...(ownTable ? { table: ownTable } : {}), ...(together.length ? { unique: together } : {}), fields };
    else skip(table, 'it has no column the model can hold');
  }

  // Cut what makes a cycle between entities, then drop whatever the model still refuses, one thing at a time and with the reason.
  const mark = new Map();
  /** @param {string} n */
  const walk = (n) => {
    mark.set(n, 1);
    for (const [k, f] of Object.entries(model.entities[n]?.fields ?? {})) {
      if (f.type !== 'ref' || f.to === n || !f.to) continue;
      if (mark.get(f.to) === 1) { delete model.entities[n].fields[k]; skip(`${tableOf(model, n)}.${snake(k)}`, `it closes a reference cycle through ${f.to}, which the model cannot create in one order`); } else if (!mark.get(f.to)) walk(f.to);
    }
    mark.set(n, 2);
  };
  for (const n of Object.keys(model.entities)) if (!mark.get(n)) walk(n);
  for (let guard = 0; guard < 500; guard++) {
    const [p] = validateModel(model);
    if (!p) break;
    const [entity, field] = p.where.split('.');
    if (field && model.entities[entity]?.fields[field]) { delete model.entities[entity].fields[field]; skip(`${tableOf(model, entity)}.${snake(field)}`, `left out because the model refuses it: ${p.message}`); } else if (model.entities[entity]) { delete model.entities[entity]; skip(tableOf(model, entity), `left out because the model refuses it: ${p.message}`); } else break;
    if (!Object.keys(model.entities).length) break;
  }
  return { model, skipped, tables: tables.size };
}

/** The model as the file text, and the skipped list as lines for a person. */
export function formatImport(/** @type {ReturnType<typeof importSql>} */ result) {
  const lines = result.skipped.map((s) => `  ${s.where}: ${s.why}`);
  return { text: formatModel(result.model), report: `${Object.keys(result.model.entities).length} of ${result.tables} tables imported${lines.length ? `; not in the model:\n${lines.join('\n')}` : ''}` };
}
