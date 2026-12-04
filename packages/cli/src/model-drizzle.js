// @ts-check
/**
 * The Drizzle schema of a model (ADR-0016): `xoong model --drizzle` writes it, `xoong add drizzle` points drizzle-kit at it.
 * The model leads the schema and Drizzle owns the migrations: the person runs `drizzle-kit generate` and `drizzle-kit migrate`, which write
 * versioned SQL that keeps the rows of a database that already has data. This file only prints text; it imports nothing from Drizzle.
 */
import { snake, tableOf, validateModel, entityOrder, idKind, keyOf, targetField, ModelError } from './model.js';

/** @typedef {import('./model.js').Model} Model @typedef {import('./model.js').Field} Field */

/** The dialects that have a Drizzle core: the module, the table function and the type for a column of the same table. */
const CORES = {
  postgres: { module: 'drizzle-orm/pg-core', table: 'pgTable', any: 'AnyPgColumn' },
  mysql: { module: 'drizzle-orm/mysql-core', table: 'mysqlTable', any: 'AnyMySqlColumn' },
  sqlite: { module: 'drizzle-orm/sqlite-core', table: 'sqliteTable', any: 'AnySQLiteColumn' },
};

const str = (/** @type {string} */ s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const lit = (/** @type {string|number|boolean} */ v) => (typeof v === 'string' ? str(v) : String(v));
/** The SQL expression of the default "now", as the SQL of `xoong model` writes it. */
const nowSql = (/** @type {string} */ dialect, /** @type {string} */ type) => (dialect === 'postgres' ? (type === 'date' ? 'CURRENT_DATE' : 'now()') : dialect === 'mysql' ? (type === 'date' ? '(CURDATE())' : 'CURRENT_TIMESTAMP') : type === 'date' ? "(date('now'))" : "(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))");
const camel = (/** @type {string} */ s) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());

/**
 * The text of the schema file.
 * @param {Model} model
 * @param {{ dialect?: 'postgres' | 'mysql' | 'sqlite', ts?: boolean }} [options]  `ts` writes the type of a reference to a column of the same table
 */
export function generateDrizzle(model, { dialect = 'postgres', ts = true } = {}) {
  const core = CORES[dialect];
  if (!core) throw new ModelError(`unknown dialect "${dialect}"`, `Use one of ${Object.keys(CORES).join(', ')}.`);
  const problems = validateModel(model);
  if (problems.length) throw new ModelError(`${problems[0].where}: ${problems[0].message}`, problems[0].fix);
  const imports = new Set([core.table]);
  /** @type {Set<string>} */ const typeImports = new Set();
  let needsSql = false;
  const use = (/** @type {string} */ name) => { imports.add(name); return name; };

  /** The column of an id of a kind, with its default. @param {'integer'|'uuid'} kind */
  const idColumn = (kind) => {
    if (dialect === 'postgres') return kind === 'uuid' ? `${use('uuid')}('id').primaryKey().defaultRandom()` : `${use('integer')}('id').primaryKey().generatedByDefaultAsIdentity()`;
    if (dialect === 'mysql') { if (kind === 'uuid') needsSql = true; return kind === 'uuid' ? `${use('char')}('id', { length: 36 }).primaryKey().default(sql\`(UUID())\`)` : `${use('int')}('id').primaryKey().autoincrement()`; }
    return kind === 'uuid' ? `${use('text')}('id').primaryKey().$defaultFn(() => crypto.randomUUID())` : `${use('integer')}('id').primaryKey({ autoIncrement: true })`;
  };
  /** @param {string} col @param {Field} f */
  const typeOf = (col, f) => {
    const c = str(col);
    switch (f.type) {
      case 'string': {
        const length = f.maxLength ?? (dialect === 'mysql' && f.enum ? Math.max(...f.enum.map((v) => String(v).length), 1) : undefined);
        return length && dialect !== 'sqlite' ? `${use('varchar')}(${c}, { length: ${length} })` : `${use('text')}(${c})`;
      }
      case 'integer': return `${use(dialect === 'mysql' ? 'int' : 'integer')}(${c})`;
      case 'number': return `${use(dialect === 'postgres' ? 'doublePrecision' : dialect === 'mysql' ? 'double' : 'real')}(${c})`;
      case 'boolean': return dialect === 'sqlite' ? `${use('integer')}(${c}, { mode: 'boolean' })` : `${use('boolean')}(${c})`;
      case 'date': return dialect === 'sqlite' ? `${use('text')}(${c})` : `${use('date')}(${c}, { mode: 'string' })`;
      case 'datetime':
        if (dialect === 'sqlite') return `${use('text')}(${c})`;
        return dialect === 'postgres' ? `${use('timestamp')}(${c}, { withTimezone: true, mode: 'string' })` : `${use('datetime')}(${c}, { mode: 'string' })`;
      case 'uuid': return dialect === 'postgres' ? `${use('uuid')}(${c})` : dialect === 'mysql' ? `${use('char')}(${c}, { length: 36 })` : `${use('text')}(${c})`;
      case 'json':
      case 'object':
      case 'list': return dialect === 'sqlite' ? `${use('text')}(${c}, { mode: 'json' })` : `${use(dialect === 'postgres' ? 'jsonb' : 'json')}(${c})`;
      default: return `${use('text')}(${c})`;
    }
  };

  const tables = entityOrder(model).map((name) => {
    const entity = model.entities[name];
    const table = tableOf(model, name);
    const variable = camel(table);
    const key = keyOf(entity);
    const lines = key ? [] : [`  id: ${idColumn(idKind(entity))},`];
    /** @type {string[]} */ const checks = [];
    for (const [fname, f] of Object.entries(entity.fields)) {
      const col = snake(fname);
      let line;
      if (f.type === 'ref' && f.to) {
        const target = f.to;
        const self = target === name;
        const targetVar = camel(tableOf(model, target));
        if (ts && self) typeImports.add(core.any);
        const anyType = ts && self ? `(): ${core.any} => ` : '() => ';
        const targetKey = keyOf(model.entities[target]);
        line = `${typeOf(col, /** @type {Field} */ (targetField(model, target)))}${f.required ? '.notNull()' : ''}${f.unique && !(key?.length === 1 && key[0] === fname) ? '.unique()' : ''}.references(${anyType}${targetVar}.${targetKey ? targetKey[0] : 'id'}, { onDelete: ${str(f.onDelete ?? 'restrict')} })`;
      } else {
        line = typeOf(col, f);
        if (f.required) line += '.notNull()';
        if (key?.includes(fname) && dialect === 'mysql' && f.type === 'string' && !f.maxLength && !f.enum) throw new ModelError(`${name}.${fname}: mysql cannot use a text with no length as a key`, 'Add "maxLength" to the field (for example 255) to use mysql; the other databases do not need it.');
        if (f.unique && !(key?.length === 1 && key[0] === fname)) {
          if (dialect === 'mysql' && f.type === 'string' && !f.maxLength && !f.enum) throw new ModelError(`${name}.${fname}: mysql cannot keep a unique constraint on a text with no length`, 'Add "maxLength" to the field (for example 255) to use mysql; the other databases do not need it.');
          line += '.unique()';
        }
        if (f.default === 'now') { needsSql = true; line += `.default(sql\`${nowSql(dialect, f.type)}\`)`; } else if ((f.type === 'json' || f.type === 'object' || f.type === 'list') && f.default !== undefined) line += `.default(${JSON.stringify(f.default)})`;
        else if (f.default !== undefined) line += `.default(${lit(f.default)})`;
        if (f.enum) { needsSql = true; use('check'); checks.push(`check(${str(`${table}_${col}_check`)}, sql\`\${t.${fname}} IN (${f.enum.map((v) => (typeof v === 'number' ? String(v) : str(v))).join(', ')})\`)`); }
      }
      if (key?.length === 1 && key[0] === fname) line += '.primaryKey()';
      else if (key?.includes(fname) && !line.includes('.notNull()')) line += '.notNull()';
      lines.push(`  ${fname}: ${line},`);
    }
    if (entity.softDelete && !entity.fields.deletedAt) {
      lines.push(`  deletedAt: ${typeOf('deleted_at', { type: 'datetime' })},`);
    }
    for (const list of entity.unique ?? []) {
      const loose = list.find((n) => { const x = entity.fields[n]; return x.type === 'string' && !x.maxLength && !x.enum; });
      if (loose && dialect === 'mysql') throw new ModelError(`${name}.${loose}: mysql cannot keep a unique constraint on a text with no length`, 'Add "maxLength" to the field (for example 255) to use mysql; the other databases do not need it.');
      use('unique');
      checks.push(`unique(${str(`${table}_${list.map(snake).join('_')}_unique`)}).on(${list.map((n) => `t.${n}`).join(', ')})`);
    }
    if (key && key.length > 1) { use('primaryKey'); checks.unshift(`primaryKey({ columns: [${key.map((k) => `t.${k}`).join(', ')}] })`); }
    const extra = checks.length ? `, (t) => [\n  ${checks.join(',\n  ')},\n]` : '';
    return `export const ${variable} = ${core.table}(${str(table)}, {\n${lines.join('\n')}\n}${extra});`;
  });
  if (needsSql) imports.add('sql');
  const fromCore = [...imports].filter((i) => i !== 'sql').sort();
  const typeLine = typeImports.size ? `import type { ${[...typeImports].join(', ')} } from '${core.module}';\n` : '';
  const head = [`// Made by xoong model --drizzle (dialect: ${dialect}). Change the model, not this file.`, '// Migrations: drizzle-kit generate, then drizzle-kit migrate (docs/database.md).'];
  return `${head.join('\n')}\n${needsSql ? "import { sql } from 'drizzle-orm';\n" : ''}import { ${fromCore.join(', ')} } from '${core.module}';\n${typeLine}\n${tables.join('\n\n')}\n`;
}
