// @ts-check
/** The values a field of the model takes: one check, shared by `validateModel` (defaults) and the backend rules (requests). */

/** @typedef {import('./model.js').Field} Field @typedef {{ pointer: string, detail: string }} ProblemError */

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isPlainObject = (/** @type {any} */ v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** A calendar date that exists: `2026-02-31` is not one, although `Date.parse` accepts it. */
export const isDate = (/** @type {any} */ v) => {
  const m = typeof v === 'string' ? DATE.exec(v) : null;
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
};
export const isDateTime = (/** @type {any} */ v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && isDate(v.slice(0, 10)) && !Number.isNaN(Date.parse(v));

/** The message for one scalar value, or '' when it fits. `target` is the id field a reference holds. */
function scalarProblem(/** @type {Field} */ f, /** @type {any} */ v, /** @type {Field} */ target) {
  switch (f.type) {
    case 'string':
      if (typeof v !== 'string') return 'must be a string';
      if (f.maxLength !== undefined && v.length > f.maxLength) return `must be at most ${f.maxLength} characters`;
      if (f.enum && !(/** @type {any[]} */ (f.enum)).includes(v)) return `must be one of ${f.enum.join(', ')}`;
      if (f.format === 'email' && !EMAIL.test(v)) return 'must be an email address';
      if (f.format === 'uri') { try { new URL(v); } catch { return 'must be a URL'; } }
      return '';
    case 'json': return '';
    case 'uuid': return typeof v === 'string' && UUID.test(v) ? '' : 'must be a uuid';
    case 'ref':
      return target.type === 'uuid'
        ? (typeof v === 'string' && UUID.test(v) ? '' : 'must be the uuid of a record')
        : target.type === 'integer'
          ? (Number.isInteger(v) && v > 0 ? '' : 'must be the id of a record (a whole number)')
          : scalarProblem(target, v, target);
    case 'integer':
      if (!Number.isInteger(v)) return 'must be a whole number';
      return f.enum && !(/** @type {any[]} */ (f.enum)).includes(v) ? `must be one of ${f.enum.join(', ')}` : '';
    case 'number': return typeof v === 'number' && Number.isFinite(v) ? '' : 'must be a number';
    case 'boolean': return typeof v === 'boolean' ? '' : 'must be true or false';
    case 'date': return isDate(v) ? '' : 'must be a date as YYYY-MM-DD';
    case 'datetime': return isDateTime(v) ? '' : 'must be a date and time as ISO 8601';
    default: return '';
  }
}

/**
 * Every problem of one value of a field, also inside an `object` (its `fields`) and a `list` (its `items`), as RFC 9457 pointers (`#/title/en`).
 * @param {Field} f @param {any} v @param {string} pointer @param {ProblemError[]} errors
 * @param {Field} [target]  for a reference: the field of the id it holds
 */
export function fieldProblems(f, v, pointer, errors, target = { type: 'integer' }) {
  if (v === null || v === undefined) {
    if (f.required) errors.push({ pointer, detail: 'is required' });
    return errors;
  }
  if (f.type === 'object') {
    if (!isPlainObject(v)) { errors.push({ pointer, detail: 'must be an object' }); return errors; }
    if (!f.fields) return errors;
    for (const k of Object.keys(v)) if (!Object.hasOwn(f.fields, k)) errors.push({ pointer: `${pointer}/${k}`, detail: 'is not a field of this object' });
    for (const [k, sub] of Object.entries(f.fields)) {
      if (k in v) fieldProblems(sub, v[k], `${pointer}/${k}`, errors);
      else if (sub.required && sub.default === undefined) errors.push({ pointer: `${pointer}/${k}`, detail: 'is required' });
    }
    return errors;
  }
  if (f.type === 'list') {
    if (!Array.isArray(v)) { errors.push({ pointer, detail: 'must be a list' }); return errors; }
    if (f.items) v.forEach((item, i) => fieldProblems(/** @type {Field} */ (f.items), item, `${pointer}/${i}`, errors));
    return errors;
  }
  const message = scalarProblem(f, v, target);
  if (message) errors.push({ pointer, detail: message });
  return errors;
}
