// @ts-check
/**
 * Reading an API document from disk (ADR-0026): a folder with an entry file, `$ref`s to other local files, and a bound on YAML merge keys.
 *
 * The approach comes from schema-tool (fpt-duongtx/schema-tool, `packages/parser/src`: `bundle.ts`, `load-input.ts`, `yaml-merge.ts`): look for
 * the entry by its usual names, follow a relative file `$ref` and put what it points at into the one document, never fetch a remote `$ref`, and
 * count what `<<` merge keys would create before letting the YAML library create it. This file is a rewrite of that behaviour in plain
 * JavaScript, not a copy of its code, and it takes no dependency on schema-tool.
 *
 * What a `$ref` to a file becomes: where a schema is expected, a named schema of `components.schemas` and a local `$ref` to it (so the same
 * target is one schema, and an entity keeps its name); anywhere else (a parameter, a response, a path item) a copy of what it points at.
 * A reference inside a file that starts with `#/` points into that file, as the specification says, and is followed the same way.
 * Only files below the folder of the entry are read: a document is never a way to read other files of the machine.
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep, isAbsolute, basename } from 'node:path';
import { parseDocument, isAlias, isMap, isScalar, isSeq, visit } from 'yaml';

/** The values that merge keys may add to a document. Past this the document is refused: a crafted one can make the YAML library build billions of values. */
export const MAX_YAML_MERGE_EXPANSION = 250_000;
/** The most files one document may be made of. */
export const MAX_FILES = 500;
/** The names an entry file has, in the order they are preferred. */
export const ENTRY_NAMES = ['openapi.yaml', 'openapi.yml', 'openapi.json', 'swagger.yaml', 'swagger.yml', 'swagger.json', 'api.yaml', 'api.yml', 'api.json'];

const isObject = (/** @type {any} */ v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const finding = (/** @type {string} */ code, /** @type {string} */ where, /** @type {string} */ message, /** @type {string} */ fix, level = 'error') => ({ level, code, where, message, fix });

/**
 * How many values `<<` merge keys add on top of the document, worked out from the syntax tree without building anything: the library builds the
 * source of every merge again each time it is used, so a chain of merges grows exponentially. Memoised per node, so the walk is linear.
 * A source that merges itself counts as infinite.
 * @param {import('yaml').Document} doc
 */
export function mergeExpansion(doc) {
  /** @type {Map<string, any>} */ const anchors = new Map();
  /** @type {Map<any, any>} */ const target = new Map();
  let nodes = 0;
  visit(doc, { Node(_key, node) {
    nodes++;
    if (isAlias(node)) { const t = anchors.get(node.source); if (t) target.set(node, t); }
    else if (node.anchor) anchors.set(node.anchor, node);
  } });
  const real = (/** @type {any} */ n) => (isAlias(n) ? target.get(n) : n);
  const isMerge = (/** @type {any} */ k) => isScalar(k) && (k.value === '<<' || (typeof k.value === 'symbol' && k.value.description === '<<'));
  /** @type {Map<any, number>} */ const memo = new Map();
  /** @type {Set<any>} */ const open = new Set();
  const cost = (/** @type {any} */ node) => {
    if (!node || typeof node !== 'object') return 0;
    if (isAlias(node) || isScalar(node)) return 1;
    if (memo.has(node)) return /** @type {number} */ (memo.get(node));
    if (open.has(node)) return Infinity;
    open.add(node);
    let total = 1;
    if (isSeq(node)) for (const item of node.items) total += cost(item);
    else if (isMap(node)) {
      for (const pair of node.items) {
        if (isMerge(pair.key)) {
          const source = real(pair.value);
          for (const s of isSeq(source) ? source.items.map(real) : [source]) total += cost(s);
        } else total += cost(pair.key) + cost(pair.value);
      }
    }
    open.delete(node);
    memo.set(node, total);
    return total;
  };
  try { return Math.max(0, cost(doc.contents) - nodes); } catch { return Infinity; }
}

/**
 * JSON or YAML text as a value. YAML merge keys (`<<: *base`) are expanded, within `MAX_YAML_MERGE_EXPANSION`.
 * @returns {{ value?: any, problem?: ReturnType<typeof finding> }}
 */
export function parseText(/** @type {string} */ text, /** @type {string} */ where) {
  const clean = text.replace(/^﻿/, '');
  if (/^\s*[{[]/.test(clean)) {
    try { return { value: JSON.parse(clean) }; } catch (e) { return { problem: finding('XO290', where, `${where} is not valid JSON: ${e instanceof Error ? e.message : e}`, 'Fix the syntax of the file.') }; }
  }
  const doc = parseDocument(clean, { merge: true });
  if (doc.errors.length) return { problem: finding('XO290', where, `${where} is not valid YAML: ${doc.errors[0].message.split('\n')[0]}`, 'Fix the syntax of the file.') };
  const added = mergeExpansion(doc);
  if (added > MAX_YAML_MERGE_EXPANSION) {
    return { problem: finding('XO291', where, `the merge keys (<<) of ${where} would create ${Number.isFinite(added) ? `${added} extra values` : 'values without end'}, more than the limit of ${MAX_YAML_MERGE_EXPANSION}`, 'Write the shared part once as a schema and point to it with $ref instead of merging it, or merge less.') };
  }
  return { value: doc.toJS() };
}

/** Candidate entry files of a folder: the usual names first, otherwise every JSON and YAML file. Several candidates is for the person to decide. */
export async function findEntry(/** @type {string} */ dir) {
  const names = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name);
  const named = ENTRY_NAMES.filter((n) => names.includes(n));
  const candidates = named.length ? named : names.filter((n) => /\.(json|ya?ml)$/i.test(n)).sort();
  return candidates.length === 1 ? { entry: join(dir, candidates[0]) } : { candidates, problem: finding('XO292', dir, candidates.length ? `${dir} has ${candidates.length} files that could be the entry of the document: ${candidates.join(', ')}` : `${dir} has no OpenAPI file (openapi.yaml, openapi.json, swagger.yaml, api.json ...)`, candidates.length ? 'Give the file itself, not the folder.' : 'Put the document in the folder, or give its path.') };
}

const SCHEMA_VALUE_KEYS = new Set(['schema', 'items', 'additionalProperties', 'not', 'if', 'then', 'else', 'contains', 'propertyNames']);
const SCHEMA_MAP_KEYS = new Set(['properties', 'schemas', 'patternProperties', '$defs', 'definitions', 'dependentSchemas']);
const SCHEMA_LIST_KEYS = new Set(['allOf', 'oneOf', 'anyOf', 'prefixItems']);
/** True when a `$ref` at this place of the document stands where a schema belongs, so what it points at can be a named schema. */
const inSchemaPlace = (/** @type {string[]} */ path) => {
  const key = path[path.length - 1];
  const parent = path[path.length - 2];
  return SCHEMA_VALUE_KEYS.has(key) || SCHEMA_MAP_KEYS.has(parent) || SCHEMA_LIST_KEYS.has(parent);
};

/** A JSON pointer ("/components/schemas/A~1B") followed in `value`; undefined when it leads nowhere. */
function followPointer(/** @type {any} */ value, /** @type {string} */ fragment) {
  const text = fragment.replace(/^#/, '');
  if (!text || text === '/') return value;
  let node = value;
  for (const raw of text.replace(/^\//, '').split('/')) {
    let part = raw;
    try { part = decodeURIComponent(raw); } catch { /* keep as written */ }
    part = part.replace(/~1/g, '/').replace(/~0/g, '~');
    if (node === null || typeof node !== 'object' || !Object.hasOwn(node, part)) return undefined;
    node = node[part];
  }
  return node;
}

const nameFrom = (/** @type {string} */ file, /** @type {string} */ fragment, /** @type {any} */ target) => {
  const last = fragment.replace(/^#/, '').split('/').filter(Boolean).pop();
  if (last && !['schemas', 'components', '$defs', 'definitions'].includes(last)) { try { return decodeURIComponent(last.replace(/~1/g, '/').replace(/~0/g, '~')); } catch { return last; } }
  if (typeof target?.title === 'string' && /^[A-Za-z_]\w*$/.test(target.title)) return target.title;
  return basename(file).replace(/\.(json|ya?ml)$/i, '').replace(/\W/g, '_').replace(/^(\d)/, '_$1') || 'Schema';
};

/**
 * Puts the files a document points at into the document. `entry` is the path of the file `root` was read from.
 * @param {any} root  the parsed entry document (changed in place)
 * @param {string} entry
 * @returns {Promise<{ problems: ReturnType<typeof finding>[], files: string[] }>}  `files` are the paths read besides the entry
 */
export async function bundleRefs(root, entry) {
  const base = dirname(resolve(entry));
  const entryPath = resolve(entry);
  /** @type {ReturnType<typeof finding>[]} */ const problems = [];
  /** @type {Map<string, any>} */ const parsed = new Map([[entryPath, root]]);
  /** @type {Map<string, string>} */ const named = new Map(); // "file#fragment" to the schema name
  /** @type {Set<string>} */ const reported = new Set();
  const report = (/** @type {string} */ where, /** @type {string} */ message, /** @type {string} */ fix) => {
    if (reported.has(`${where} ${message}`)) return;
    reported.add(`${where} ${message}`);
    problems.push(finding('XO290', where, message, fix, 'warn'));
  };
  const schemas = () => {
    root.components ??= {};
    root.components.schemas ??= {};
    return root.components.schemas;
  };
  const uniqueName = (/** @type {string} */ wanted) => {
    const taken = (/** @type {string} */ n) => Object.hasOwn(schemas(), n) || [...named.values()].includes(n);
    let name = wanted; let n = 2;
    while (taken(name)) name = `${wanted}${n++}`;
    return name;
  };

  const readParsed = async (/** @type {string} */ file, /** @type {string} */ where, /** @type {string} */ ref) => {
    if (parsed.has(file)) return parsed.get(file);
    const inside = relative(base, file);
    if (inside.startsWith('..') || isAbsolute(inside)) { report(where, `$ref "${ref}" points outside the folder of the document (${base})`, 'Move the file below the folder of the entry file; xoong reads no other files for a document.'); return undefined; }
    if (parsed.size > MAX_FILES) { report(where, `the document is made of more than ${MAX_FILES} files`, 'Bundle the document first (for example with redocly bundle).'); return undefined; }
    let text;
    try { text = await readFile(file, 'utf8'); } catch { report(where, `$ref "${ref}" points to a file that does not exist (${relative(base, file) || file})`, 'Fix the path of the reference, or add the file.'); return undefined; }
    const result = parseText(text, relative(base, file));
    if (result.problem) { problems.push({ ...result.problem, where }); return undefined; }
    parsed.set(file, result.value);
    return result.value;
  };

  /** @param {string} ref @param {string} fromFile @returns {{ file: string, fragment: string } | null} null for a reference that is not to be followed (local to the entry, or remote) */
  const split = (ref, fromFile) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) return null; // http:, https:, urn: ... never fetched
    const hash = ref.indexOf('#');
    const path = hash < 0 ? ref : ref.slice(0, hash);
    const fragment = hash < 0 || ref.slice(hash) === '#' || ref.slice(hash) === '#/' ? '' : ref.slice(hash);
    if (!path) return fromFile === entryPath ? null : { file: fromFile, fragment };
    let decoded = path;
    try { decoded = decodeURIComponent(path); } catch { /* keep */ }
    return { file: resolve(dirname(fromFile), decoded.split('/').join(sep)), fragment };
  };

  /**
   * The replacement of one `{ $ref }` object found in `file` at `path`, or undefined to leave it alone.
   * @returns {Promise<any>}
   */
  const follow = async (/** @type {any} */ holder, /** @type {string} */ fromFile, /** @type {string[]} */ path, /** @type {string[]} */ stack) => {
    const ref = holder.$ref;
    const at = `${relative(base, fromFile) || basename(fromFile)}#/${path.join('/')}`;
    const to = split(ref, fromFile);
    if (!to) return undefined;
    const doc = await readParsed(to.file, at, ref);
    if (doc === undefined) return undefined;
    const target = followPointer(doc, to.fragment);
    if (target === undefined) { report(at, `$ref "${ref}" points to a place that does not exist in ${relative(base, to.file) || basename(to.file)}`, 'Fix the fragment after "#", or add what it points to.'); return undefined; }
    if (!isObject(target)) { report(at, `$ref "${ref}" does not point to an object`, 'Point it at a schema, a parameter, a response or a path item.'); return undefined; }
    if (to.file === entryPath) return { $ref: to.fragment || '#' }; // a file that points back into the entry
    const key = `${to.file}${to.fragment}`;
    const stub = path[path.length - 2] === 'schemas' && path[path.length - 3] === 'components';
    if (inSchemaPlace(path) || stub) {
      const known = named.get(key);
      if (known) return stub && known === path[path.length - 1] ? undefined : { $ref: `#/components/schemas/${known}` };
      const name = stub ? path[path.length - 1] : uniqueName(nameFrom(to.file, to.fragment, target));
      named.set(key, name); // claimed before the body is read, so a schema that points at itself (or a cycle of files) ends here
      const body = structuredClone(target);
      await walk(body, to.file, [], [...stack, key]);
      if (stub) return body; // the slot under components.schemas takes the content itself
      schemas()[name] = body;
      return { $ref: `#/components/schemas/${name}` };
    }
    if (stack.includes(key)) { report(at, `$ref "${ref}" leads back to itself`, 'Break the cycle, or make the target a schema (a schema may refer to itself).'); return undefined; }
    const copy = structuredClone(target);
    await walk(copy, to.file, [], [...stack, key]);
    return copy;
  };

  /** Visits every `$ref` below `node`. Inside a file other than the entry, a reference that starts with "#" is a reference into that file. */
  async function walk(/** @type {any} */ node, /** @type {string} */ file, /** @type {string[]} */ path, /** @type {string[]} */ stack) {
    if (!node || typeof node !== 'object') return;
    const entries = Array.isArray(node) ? node.map((v, i) => /** @type {[any, any]} */ ([i, v])) : Object.entries(node);
    for (const [k, v] of entries) {
      if (!v || typeof v !== 'object') continue;
      const here = [...path, String(k)];
      if (typeof v.$ref === 'string') {
        const out = await follow(v, file, here, stack);
        if (out !== undefined) node[k] = out;
        continue;
      }
      await walk(v, file, here, stack);
    }
  }
  await walk(root, entryPath, [], [entryPath]);
  return { problems, files: [...parsed.keys()].filter((f) => f !== entryPath) };
}

const hasFileRef = (/** @type {string} */ text) => /["']?\$ref["']?\s*:\s*["']?(?!#)(?![a-z][a-z0-9+.-]*:)[^\s"']/i.test(text);
const looksLikeApi = (/** @type {string} */ text) => /["']?(openapi|swagger)["']?\s*:/.test(text);

/**
 * The text of a local description, ready for `convertDescription`: a folder is read through its entry file, and an OpenAPI document that points at
 * other files, or that has merge keys, becomes one JSON document. Anything else is returned as read.
 * @param {string} source a path
 * @returns {Promise<{ text?: string, filename: string, files: string[], problems: ReturnType<typeof finding>[] }>}  `files` is every file the text was made from (for a watcher)
 */
export async function readLocal(source) {
  let file = source;
  const info = await stat(source);
  if (info.isDirectory()) {
    const found = await findEntry(source);
    if (!found.entry) return { filename: source, files: [], problems: [/** @type {any} */ (found.problem)] };
    file = found.entry;
  }
  const text = await readFile(file, 'utf8');
  if (!looksLikeApi(text) || (!hasFileRef(text) && !/(^|\n)\s*<<\s*:/.test(text))) return { text, filename: file, files: [file], problems: [] };
  const first = parseText(text, basename(file));
  if (first.problem) return { filename: file, files: [file], problems: [first.problem] };
  if (!isObject(first.value) || !(first.value.openapi || first.value.swagger)) return { text, filename: file, files: [file], problems: [] };
  const { problems, files } = await bundleRefs(first.value, file);
  return { text: JSON.stringify(first.value), filename: file, files: [file, ...files], problems };
}
