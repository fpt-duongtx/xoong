// @ts-check
/**
 * The converter layer (ADR-0018): a description of an API in another format becomes an OpenAPI 3.1 document before `sync` reads it.
 * Each converter is `{ name, detect(text, filename), convert(text, options) }` and `convert` is pure: `{ document, problems }`, no files, no requests.
 */
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { postman } from './postman.js';
import { har } from './har.js';
import { proto, parseProto } from './proto.js';
import { swagger2 } from './swagger2.js';

export { postman, har, proto, swagger2 };
export const CONVERTERS = [postman, har, proto, swagger2];
export const FORMAT_NAMES = CONVERTERS.map((c) => c.name);

/** The name of the format of a description, or undefined for OpenAPI 3 (and for anything unknown). Content first, the file name second. */
export function detectFormat(/** @type {string} */ text, /** @type {string} */ filename = '') {
  return CONVERTERS.find((c) => c.detect(text, filename))?.name;
}

const parseAny = (/** @type {string} */ text) => { try { return JSON.parse(text); } catch { try { return parseYaml(text); } catch { return undefined; } } };

/**
 * @param {string} text the description
 * @param {{ filename?: string, format?: string, origin?: string, imports?: Record<string, string>, hints?: any, source?: string, keepExamples?: boolean }} [options]
 * @returns {{ document: any, problems: any[], format: string }} `format` is "openapi" when the text already was an OpenAPI 3 document (nothing converted)
 */
export function convertDescription(text, options = {}) {
  const filename = options.filename ?? '';
  const unknown = (/** @type {string} */ message) => ({ document: undefined, format: 'unknown', problems: [{ level: 'error', code: 'XO180', where: filename || 'description', message, fix: `Name the format with --format (${FORMAT_NAMES.join(', ')}), or give an OpenAPI 3 document` }] });
  let converter;
  if (options.format) {
    converter = CONVERTERS.find((c) => c.name === options.format);
    if (!converter) return unknown(`"${options.format}" is not a format xoong converts`);
  } else {
    converter = CONVERTERS.find((c) => c.detect(text, filename));
    if (!converter) {
      const doc = parseAny(text);
      if (doc && typeof doc === 'object' && String(doc.openapi ?? '').startsWith('3')) return { document: doc, problems: [], format: 'openapi' };
      return unknown('the format of the description was not recognised (not OpenAPI 3, Swagger 2, a Postman collection, a HAR file or a .proto file)');
    }
  }
  try {
    const { document, problems } = converter.convert(text, options);
    return { document: { ...document, 'x-xoong-converted-from': { format: converter.name, source: options.source ?? filename } }, problems, format: converter.name };
  } catch (e) {
    return unknown(`the description looks like ${converter.name} but could not be converted: ${e instanceof Error ? e.message : e}`);
  }
}

/**
 * The imported .proto files of a description, read from the folder of the file and the `--proto-path` folders, for `convertDescription`'s `imports`.
 * The google/api and google/protobuf ones are built in and are not read. A file that is not found is left out (the converter reports the types it misses).
 * @returns {Promise<Record<string, string>>}
 */
export async function resolveImports(/** @type {string} */ text, /** @type {string} */ filename, /** @type {string[]} */ protoPaths = []) {
  const roots = [dirname(filename), ...protoPaths];
  /** @type {Record<string, string>} */ const found = {};
  const queue = [...parseProto(text).imports];
  while (queue.length) {
    const name = /** @type {string} */ (queue.shift());
    if (name in found || /^google\/(api|protobuf)\//.test(name)) continue;
    for (const root of roots) {
      try { found[name] = await readFile(join(root, name), 'utf8'); queue.push(...parseProto(found[name], name).imports); break; } catch { /* try the next folder */ }
    }
  }
  return found;
}
