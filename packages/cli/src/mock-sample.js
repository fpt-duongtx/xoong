// @ts-check
/**
 * Sample values for `xoong mock` (ADR-0026): the same input always gives the same value, so a screenshot or a test of a seeded app is stable.
 *
 * The approach comes from schema-tool (fpt-duongtx/schema-tool, `packages/codegen/src/sample.ts`): an example in the document wins over anything made up,
 * then a table of string formats, then the name of the field (`email`, `name`, `slug`, `*Id`), then the type; arrays hold three items; a schema that
 * contains itself ends at a depth. This file is a rewrite of that behaviour in plain JavaScript over the fields of xoong's data model and over JSON
 * Schema, with word lists of its own (short and neutral). It shares no code with schema-tool and does not depend on it.
 */

/** A number generator from a seed (mulberry32): returns numbers in [0, 1). */
export function rng(/** @type {number} */ seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 32-bit number from a text (FNV-1a), to make the seed of one value from the seed of the run and where the value goes. */
export function hash(/** @type {string} */ text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

const PEOPLE = ['Alex Nguyen', 'Sam Rivera', 'Jordan Lee', 'Maria Santos', 'Chen Wei', 'Priya Patel', 'Omar Haddad', 'Lena Fischer', 'Tomás Silva', 'Aiko Tanaka'];
const WORDS = ['amber', 'birch', 'cedar', 'delta', 'ember', 'fjord', 'grove', 'harbor', 'iris', 'juniper', 'kestrel', 'lumen', 'meadow', 'nimbus', 'opal', 'pine'];
const CITIES = ['Lisbon', 'Osaka', 'Nairobi', 'Toronto', 'Hanoi', 'Berlin', 'Lima', 'Oslo'];
const COUNTRIES = ['Portugal', 'Japan', 'Kenya', 'Canada', 'Vietnam', 'Germany', 'Peru', 'Norway'];
const SENTENCES = ['A short note that is only here to fill the space.', 'Added while the real data was not there yet.', 'Replace this with what you want to see on the screen.', 'Sample text, made the same way every time.'];
const PERSON_ENTITY = /^(user|customer|author|member|person|employee|owner|account|contact|student|patient|client|guest|player|profile)/i;
const FIRST_DAY = Date.UTC(2025, 0, 1);

const slug = (/** @type {string} */ s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const pick = (/** @type {any[]} */ list, /** @type {() => number} */ next) => list[Math.floor(next() * list.length)];
const uuid = (/** @type {() => number} */ next) => {
  const h = Array.from({ length: 32 }, () => Math.floor(next() * 16).toString(16)).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[Math.floor(next() * 4)]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

/**
 * The value of one field of a row. `index` is the number of the row (from 0), `seed` the seed of the run. A unique field gets the number of the row in its value.
 * @param {import('./model.js').Field} field
 * @param {{ entity: string, name: string, index: number, seed: number, shape?: any }} where  `shape` is the JSON Schema of a json field, when the document has one
 */
export function fieldValue(field, { entity, name, index, seed, shape }) {
  const next = rng(hash(`${seed}/${entity}/${name}/${index}`));
  const n = index + 1;
  const lower = name.toLowerCase();
  if (field.enum?.length) return field.enum[index % field.enum.length];
  switch (field.type) {
    case 'boolean': return next() < 0.5;
    case 'integer': {
      if (/age$/.test(lower)) return 18 + Math.floor(next() * 60);
      if (/year$/.test(lower)) return 2000 + Math.floor(next() * 26);
      if (/(quantity|count|stock|qty)$/.test(lower)) return 1 + Math.floor(next() * 20);
      return 1 + Math.floor(next() * 1000);
    }
    case 'number': return Math.round(next() * 100000) / 100;
    case 'date': return new Date(FIRST_DAY + Math.floor(next() * 700) * 86400000).toISOString().slice(0, 10);
    case 'datetime': return new Date(FIRST_DAY + Math.floor(next() * 700 * 86400) * 1000).toISOString();
    case 'uuid': return uuid(next);
    case 'list': return field.items ? [0, 1, 2].map((i) => fieldValue(field.items, { entity, name, index: index * 3 + i, seed })) : [];
    case 'object': return Object.fromEntries(Object.entries(field.fields ?? {}).map(([k, f]) => [k, fieldValue(f, { entity, name: k, index, seed })]));
    case 'json': return shape ? sampleSchema(shape, { next, index, name }) : null;
    case 'ref': return null; // a reference is filled in with the id of a row that exists, by the seeder
    default: break;
  }
  let text;
  if (field.format === 'email' || /email/.test(lower)) text = `${slug(name === 'email' ? entity : name)}${n}@example.com`;
  else if (field.format === 'uri' || /(url|website|link|href)$/.test(lower)) text = `https://example.com/${slug(entity)}/${n}`;
  else if (/(^|[a-z])name$/.test(lower) && PERSON_ENTITY.test(entity)) text = PEOPLE[index % PEOPLE.length] + (index >= PEOPLE.length ? ` ${Math.floor(index / PEOPLE.length) + 1}` : '');
  else if (/^(name|title|label)$/.test(lower) || /name$/.test(lower)) text = `${entity} ${n}`;
  else if (/slug$/.test(lower)) text = `${slug(entity)}-${n}`;
  else if (/(code|sku|reference|number)$/.test(lower)) text = `${slug(name).toUpperCase().slice(0, 3)}-${String(1000 + n)}`;
  else if (/phone$/.test(lower)) text = `+1 555 01${String(n % 100).padStart(2, '0')}`;
  else if (/city$/.test(lower)) text = pick(CITIES, next);
  else if (/country$/.test(lower)) text = pick(COUNTRIES, next);
  else if (/(description|body|summary|note|comment|text|content|bio)$/.test(lower)) text = pick(SENTENCES, next);
  else text = `${pick(WORDS, next)} ${n}`;
  if (field.unique && !text.includes(String(n))) text = `${text} ${n}`;
  if (field.maxLength !== undefined && text.length > field.maxLength) {
    const tail = field.unique ? String(n) : '';
    text = text.slice(0, Math.max(0, field.maxLength - tail.length)) + tail;
  }
  return text;
}

/**
 * A value for a JSON Schema: the example when there is one, else the first enum value, else made from the format and the type. Arrays hold three items.
 * @param {any} schema  already resolved: `resolve` follows a `$ref` it meets
 * @param {{ next?: () => number, index?: number, resolve?: (s: any) => any, depth?: number, name?: string }} [options]
 * @returns {any}
 */
export function sampleSchema(schema, { next = rng(1), index = 0, resolve = (s) => s, depth = 0, name = '' } = {}) {
  const s = resolve(schema);
  if (!s || typeof s !== 'object' || depth > 5) return null;
  if (s.example !== undefined) return structuredClone(s.example);
  if (Array.isArray(s.examples) && s.examples.length) return structuredClone(s.examples[0]);
  if (s.const !== undefined) return s.const;
  if (s.default !== undefined) return structuredClone(s.default);
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
  if (Array.isArray(s.allOf)) return Object.assign({}, ...s.allOf.map((p) => { const v = sampleSchema(p, { next, index, resolve, depth: depth + 1, name }); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }));
  for (const key of ['oneOf', 'anyOf']) {
    const first = (s[key] ?? []).find((m) => resolve(m)?.type !== 'null');
    if (first) return sampleSchema(first, { next, index, resolve, depth: depth + 1, name });
  }
  const type = [].concat(s.type ?? (s.properties ? 'object' : s.items ? 'array' : [])).find((t) => t !== 'null');
  switch (type) {
    case 'object': {
      /** @type {Record<string, any>} */ const out = {};
      for (const [k, v] of Object.entries(s.properties ?? {})) out[k] = sampleSchema(v, { next, index, resolve, depth: depth + 1, name: k });
      return out;
    }
    case 'array': return [0, 1, 2].map((i) => sampleSchema(s.items ?? {}, { next, index: index * 3 + i, resolve, depth: depth + 1, name }));
    case 'boolean': return true;
    case 'integer': return Math.max(s.minimum ?? 1, 1 + (index % 100));
    case 'number': return Math.max(s.minimum ?? 1, 1 + (index % 100)) + 0.5;
    case 'string': {
      /** @type {import('./model.js').Field} */ const field = { type: s.format === 'date' ? 'date' : s.format === 'date-time' ? 'datetime' : s.format === 'uuid' ? 'uuid' : 'string', ...(s.format === 'email' ? { format: 'email' } : s.format === 'uri' ? { format: 'uri' } : {}), ...(s.maxLength !== undefined ? { maxLength: s.maxLength } : {}) };
      return fieldValue(field, { entity: 'Item', name: name || 'text', index, seed: 1 });
    }
    default: return null;
  }
}
