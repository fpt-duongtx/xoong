// @ts-check
/**
 * The schema-from-examples merge, shared by the Postman and HAR converters so that both agree (ADR-0018):
 * a type per field, `null` in the type list when some example has `null`, `required` only where every example has the field,
 * `enum` never inferred, and a string format only for date-time, date, uuid and email. Pure functions; no example value is kept.
 */

const STRING_FORMATS = /** @type {[string, RegExp][]} */ ([
  ['date-time', /^\d{4}-\d\d-\d\d[Tt]\d\d:\d\d:\d\d(\.\d+)?([Zz]|[+-]\d\d:?\d\d)$/],
  ['date', /^\d{4}-\d\d-\d\d$/],
  ['uuid', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i],
  ['email', /^[^\s@]+@[^\s@]+\.[^\s@]+$/],
]);

/** The schema of one JSON value. */
export function schemaOfValue(/** @type {any} */ v) {
  if (v === null) return { type: 'null' };
  if (typeof v === 'boolean') return { type: 'boolean' };
  if (typeof v === 'number') return { type: Number.isInteger(v) ? 'integer' : 'number' };
  if (typeof v === 'string') {
    const format = STRING_FORMATS.find(([, re]) => re.test(v))?.[0];
    return { type: 'string', ...(format ? { format } : {}) };
  }
  if (Array.isArray(v)) {
    const items = v.map(schemaOfValue).reduce((a, b) => mergeSchemas(a, b), undefined);
    return { type: 'array', ...(items ? { items } : {}) };
  }
  if (typeof v === 'object') {
    const properties = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, schemaOfValue(x)]));
    const required = Object.keys(properties);
    return { type: 'object', properties, ...(required.length ? { required } : {}) };
  }
  return {};
}

const typesOf = (/** @type {any} */ s) => (s.type === undefined ? [] : Array.isArray(s.type) ? s.type : [s.type]);

/** Merge two inferred schemas into one that describes both. Different types that are not integer/number and null give `{}` (any). */
export function mergeSchemas(/** @type {any} */ a, /** @type {any} */ b) {
  if (!a) return b;
  if (!b) return a;
  const ta = typesOf(a);
  const tb = typesOf(b);
  if (!ta.length || !tb.length) return {};
  let types = [...new Set([...ta, ...tb])];
  if (types.includes('integer') && types.includes('number')) types = types.filter((t) => t !== 'integer');
  const real = types.filter((t) => t !== 'null');
  if (real.length > 1) return {};
  const kind = real[0] ?? 'null';
  const out = /** @type {any} */ ({ type: types.length > 1 ? [kind, 'null'] : kind });
  if (kind === 'string') {
    const fa = ta.includes('string') ? a.format : undefined;
    const fb = tb.includes('string') ? b.format : undefined;
    const sa = ta.includes('string');
    const sb = tb.includes('string');
    const format = sa && sb ? (fa === fb ? fa : undefined) : sa ? fa : fb;
    if (format) out.format = format;
  }
  if (kind === 'array') {
    const items = mergeSchemas(ta.includes('array') ? a.items : undefined, tb.includes('array') ? b.items : undefined);
    if (items) out.items = items;
  }
  if (kind === 'object') {
    const oa = ta.includes('object');
    const ob = tb.includes('object');
    const pa = oa ? a.properties ?? {} : {};
    const pb = ob ? b.properties ?? {} : {};
    const properties = {};
    for (const k of new Set([...Object.keys(pa), ...Object.keys(pb)])) properties[k] = mergeSchemas(pa[k], pb[k]);
    const ra = a.required ?? [];
    const rb = b.required ?? [];
    const required = oa && ob ? ra.filter((k) => rb.includes(k)) : oa ? ra : rb;
    out.properties = properties;
    if (required.length) out.required = required;
  }
  return out;
}

/** The schema that describes every example, or undefined when there is none. */
export function schemaFromExamples(/** @type {any[]} */ examples) {
  return unknownNulls(examples.map(schemaOfValue).reduce((a, b) => mergeSchemas(a, b), undefined));
}

/** A value that was only ever `null` says nothing about its type: it becomes `{}` (any value). */
function unknownNulls(/** @type {any} */ s) {
  if (!s || typeof s !== 'object') return s;
  if (s.type === 'null') return {};
  const out = { ...s };
  if (s.properties) out.properties = Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, unknownNulls(v)]));
  if (s.items) out.items = unknownNulls(s.items);
  return out;
}

/** The schema of a text taken from a path or a query string: integer, number, boolean or string (uuid and date formats as in JSON). */
export function schemaOfText(/** @type {string[]} */ values) {
  const kinds = values.map((v) => (/^-?\d+$/.test(v) ? 'integer' : /^-?\d*\.\d+$/.test(v) ? 'number' : /^(true|false)$/.test(v) ? 'boolean' : 'string'));
  if (kinds.length && kinds.every((k) => k === kinds[0])) {
    if (kinds[0] !== 'string') return { type: kinds[0] };
    const format = STRING_FORMATS.slice(1).find(([, re]) => values.every((v) => re.test(v)))?.[0];
    return { type: 'string', ...(format ? { format } : {}) };
  }
  if (kinds.every((k) => k === 'integer' || k === 'number')) return { type: 'number' };
  return { type: 'string' };
}

const words = (/** @type {string} */ s) => String(s).replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean);
export const pascal = (/** @type {string} */ s) => words(s).map((w) => w[0].toUpperCase() + w.slice(1)).join('');
export const camel = (/** @type {string} */ s) => { const p = pascal(s); return p ? p[0].toLowerCase() + p.slice(1) : ''; };
export const singular = (/** @type {string} */ s) => (/ies$/i.test(s) ? s.replace(/ies$/i, 'y') : /(ss|us)$/i.test(s) ? s : /s$/i.test(s) ? s.replace(/s$/i, '') : s);
