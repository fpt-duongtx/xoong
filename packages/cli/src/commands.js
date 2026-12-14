// @ts-check
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { analyze, generateDts, runtimeTable } from './openapi.js';
import { convertDescription, detectFormat, resolveImports } from './convert/index.js';
import { htmlData } from './html-data.js';
import { readLocal } from './load-files.js';

/** The text of a description: a file or an http(s) URL. */
async function readSource(source) {
  if (/^https?:\/\//.test(source)) {
    const res = await fetch(source);
    if (!res.ok) throw new Error(`xoong: could not download ${source} (HTTP ${res.status})`);
    return res.text();
  }
  return readFile(source, 'utf8');
}

/**
 * Read a description of an API (OpenAPI, or any format the converters know: ADR-0018) and return it as an OpenAPI document.
 * `problems` holds what the conversion found (XO180 to XO184); `document` is undefined when the format was not recognised (XO180).
 * @param {string} source a file path or an http(s) URL
 * @param {{ format?: string, origin?: string, protoPath?: string[], hints?: any, keepExamples?: boolean }} [options]  `keepExamples`: a converted HAR or Postman source keeps its recorded responses as examples (for `xoong mock`)
 * @returns {Promise<{ document: any, problems: any[], format: string, files?: string[] }>}  `files`: every local file the document was read from
 */
export async function loadSource(source, { format, origin, protoPath = [], hints, keepExamples } = {}) {
  const remote = /^https?:\/\//.test(source);
  // A local OpenAPI document may be a folder, point to other files and use YAML merge keys (ADR-0026): it is read into one document first.
  const local = remote ? undefined : await readLocal(source);
  if (local && local.text === undefined) return { document: undefined, problems: local.problems, format: 'unknown', files: local.files };
  const text = local ? /** @type {string} */ (local.text) : await readSource(source);
  const filename = (local ? local.filename : source).replace(/[?#].*$/, '');
  const name = format ?? detectFormat(text, filename);
  const imports = name === 'proto' && !remote ? await resolveImports(text, filename, protoPath) : {};
  const done = convertDescription(text, { filename, source, format: name, origin, imports, hints, keepExamples });
  return { ...done, problems: [...(local?.problems ?? []), ...done.problems], files: local?.files ?? [] };
}

/** Read an OpenAPI 3 document from a file path or an http(s) URL; a description in another format is converted first. */
export async function load(source, options) {
  const { document, problems } = await loadSource(source, options);
  if (!document) {
    const p = problems.find((x) => x.level === 'error') ?? problems[0];
    throw new Error(`xoong: ${p?.message ?? `could not read ${source}`}. ${p?.fix ?? ''}`.trim());
  }
  return document;
}

export const readHints = async (hints) => (hints ? JSON.parse(await readFile(hints, 'utf8')) : undefined);

/**
 * What a description would give, without writing anything: the format, the operations (id and call) and the findings. For `convert_api` of the MCP server.
 * @returns {Promise<{ format: string, operations: { id: string, call: string }[], problems: any[] }>}
 */
export async function previewConversion(source, { hints, format, origin, protoPath } = {}) {
  const hintObject = await readHints(hints);
  const loaded = await loadSource(source, { format, origin, protoPath, hints: hintObject });
  if (!loaded.document) return { format: loaded.format, operations: [], problems: loaded.problems };
  const a = analyze(loaded.document, { hints: hintObject });
  return { format: loaded.format, operations: Object.values(a.operations).map((o) => ({ id: o.id, call: `${o.method} ${o.path}` })), problems: [...loaded.problems, ...a.problems] };
}

/** True when doctor would fail the command: an error-level finding. Warnings stay a zero exit. */
export const failed = (problems) => problems.some((p) => p.level === 'error');

/**
 * @returns the analysis (its `problems` include what the conversion found) and writes .xoong/operations.json, api.d.ts and the editor data;
 * for a description that was converted, also .xoong/openapi.json (generated, like api.d.ts: change the source or the hints, not this file).
 */
export async function sync(source, { out = '.xoong', hints, format, origin, protoPath } = {}) {
  const hintObject = await readHints(hints);
  const { document, problems, format: from } = await loadSource(source, { format, origin, protoPath, hints: hintObject });
  if (!document) throw new Error(`xoong: ${problems[0].message}. ${problems[0].fix}`);
  const a = analyze(document, { hints: hintObject });
  a.problems.unshift(...problems);
  await mkdir(out, { recursive: true });
  const table = runtimeTable(a);
  if (from !== 'openapi') await writeFile(join(out, 'openapi.json'), JSON.stringify(document, null, 2) + '\n');
  await writeFile(join(out, 'operations.json'), JSON.stringify(table, null, 2) + '\n');
  await writeFile(join(out, 'xoong.html-data.json'), JSON.stringify(htmlData(table), null, 2) + '\n'); // editor completion
  await writeFile(join(out, 'api.d.ts'), generateDts(a));
  return a;
}

/**
 * Format findings as `xoong doctor` output. Errors always print in full; each warning code shows
 * up to `limit` examples (use `all` to print everything) so a large API stays readable.
 * @returns {Promise<{ text: string, errors: number, problems: any[] }>}
 */
export async function doctor(source, { hints, all = false, limit = 5, format, origin, protoPath } = {}) {
  const hintObject = await readHints(hints);
  const loaded = await loadSource(source, { format, origin, protoPath, hints: hintObject });
  const analysis = loaded.document ? analyze(loaded.document, { hints: hintObject }) : { problems: [], operations: {}, entities: {} };
  const { operations, entities } = analysis;
  const problems = [...loaded.problems, ...analysis.problems];
  const shown = new Map();
  const hidden = new Map();
  const lines = [];
  for (const p of problems) {
    const n = shown.get(p.code) ?? 0;
    if (p.level === 'warn' && !all && n >= limit) { hidden.set(p.code, (hidden.get(p.code) ?? 0) + 1); continue; }
    shown.set(p.code, n + 1);
    lines.push(`${p.level} ${p.code} ${p.where}\n  ${p.message}\n  fix: ${p.fix}`);
  }
  for (const [code, n] of hidden) lines.push(`... and ${n} more ${code} (run with --all to list them)`);
  const errors = problems.filter((p) => p.level === 'error').length;
  lines.push(`\n${Object.keys(operations).length} operations, ${Object.keys(entities).length} entities, ${errors} errors, ${problems.length - errors} warnings`);
  return { text: lines.join('\n'), errors, problems };
}
