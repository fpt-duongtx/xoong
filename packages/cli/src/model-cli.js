// @ts-check
/**
 * The command line of the model editing commands (`xoong model add-field` and the others): what the words and options mean.
 * It only turns them into an action and an input for `applyModelEdit` (model.js), which does the work for every caller.
 */
import { ModelError } from './model.js';

/** `User.email` to `{ entity: 'User', field: 'email' }`. */
function target(/** @type {string} */ text) {
  const [entity, field, ...rest] = text.split('.');
  if (!entity || !field || rest.length) throw new ModelError(`"${text}" is not Entity.field`, 'Write the entity and the field with a dot: User.email.');
  return { entity, field };
}

/** A value from the command line: JSON when it is JSON (5, true, ["a"]), the text otherwise. */
const loose = (/** @type {string} */ v) => { try { return JSON.parse(v); } catch { return v; } };

/** A default, read as the type of the field says: "5" is a number for an integer field and text for a string field. */
function defaultOf(/** @type {string} */ type, /** @type {string} */ v) {
  if (type === 'integer' || type === 'number') { const n = Number(v); if (v.trim() === '' || Number.isNaN(n)) throw new ModelError(`the default "${v}" is not a number`, `A ${type} field takes a number.`); return n; }
  if (type === 'boolean') { if (v !== 'true' && v !== 'false') throw new ModelError(`the default "${v}" is not true or false`, 'A boolean field takes true or false.'); return v === 'true'; }
  return v;
}

/**
 * @param {string} sub  `add-field`, `rename-entity`, ...
 * @param {string[]} args  the positional arguments after the model file
 * @param {{ value: (o: string) => string | undefined, all: (o: string) => string[], has: (f: string) => boolean }} a
 * @returns {{ action: string, input: Record<string, any> }}
 */
export function editFromArgs(sub, args, a) {
  switch (sub) {
    case 'add-entity': {
      const fields = Object.fromEntries(a.all('--field').map((f) => {
        const [n, t, to, ...r] = f.split(':');
        if (!n || !t || r.length || (to !== undefined && t !== 'ref')) throw new ModelError(`--field "${f}" is not name:type`, 'Write --field name:string (types: string, integer, number, boolean, date, datetime, json) or --field authorId:ref:User for a reference. Refine a field afterwards with add-field or change-field.');
        return [n, t === 'ref' ? { type: 'ref', ...(to ? { to } : {}) } : t];
      }));
      if (!Object.keys(fields).length) throw new ModelError('add-entity needs at least one --field', 'Write --field name:string.');
      return { action: 'add_entity', input: { entity: args[0], fields, ...(a.value('--id') ? { id: a.value('--id') } : {}), ...(a.value('--table') ? { table: a.value('--table') } : {}), ...(a.all('--unique').length ? { unique: a.all('--unique').map((l) => l.split(',').map((k) => k.trim())) } : {}), ...(a.value('--key') ? { key: (() => { const parts = /** @type {string} */ (a.value('--key')).split(',').map((k) => k.trim()); return parts.length === 1 ? parts[0] : parts; })() } : {}) } };
    }
    case 'rename-entity': return { action: 'rename_entity', input: { entity: args[0], to: args[1] } };
    case 'remove-entity': return { action: 'remove_entity', input: { entity: args[0] } };
    case 'add-field': {
      const type = /** @type {string} */ (a.value('--type'));
      /** @type {Record<string, any>} */ const definition = { type };
      if (a.has('--required')) definition.required = true;
      if (a.has('--unique')) definition.unique = true;
      const max = a.value('--max-length'); if (max !== undefined) definition.maxLength = Number(max);
      const en = a.value('--enum'); if (en !== undefined) definition.enum = en.split(',').map((s) => s.trim());
      const fmt = a.value('--format'); if (fmt !== undefined) definition.format = fmt;
      const to = a.value('--to'); if (to !== undefined) definition.to = to;
      const onDelete = a.value('--on-delete'); if (onDelete !== undefined) definition.onDelete = onDelete;
      const def = a.value('--default'); if (def !== undefined) definition.default = defaultOf(type, def);
      return { action: 'add_field', input: { ...target(args[0]), definition } };
    }
    case 'change-field': {
      const set = Object.fromEntries(a.all('--set').map((s) => { const i = s.indexOf('='); if (i < 1) throw new ModelError(`--set "${s}" is not key=value`, 'Write --set maxLength=80 (values are JSON when they can be: true, 5, ["a","b"]).'); return [s.slice(0, i), loose(s.slice(i + 1))]; }));
      return { action: 'change_field', input: { ...target(args[0]), set, unset: a.all('--unset') } };
    }
    case 'rename-field': return { action: 'rename_field', input: { ...target(args[0]), to: args[1] } };
    case 'remove-field': return { action: 'remove_field', input: target(args[0]) };
    default: throw new ModelError(`"${sub}" is not a model command`, 'See xoong --help.');
  }
}
