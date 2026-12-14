// @ts-check
import { lineOf, splice } from './scan.js';

/**
 * 0.0.65: the errors of `xoong backend` are RFC 9457 `application/problem+json`, and the document's error schema is `ProblemDetails`
 * (was `ErrorResponse`). The type name is renamed where it is read from the generated types; code that read `error.fields` from a
 * response body is only reported, because what it does with the fields is the author's.
 */
const TYPE = /(\[\s*(["'])|\bschemas\.)ErrorResponse\b/g;

/** @type {import('./index.js').Codemod} */
export default {
  version: '0.0.65',
  slug: 'problem-details',
  title: 'the error schema `ErrorResponse` is `ProblemDetails`',
  changelog: 'the errors of `xoong backend` are RFC 9457 `application/problem+json`',
  files: ['**/*.{ts,mts,js,mjs}'],
  transform(source, { path }) {
    /** @type {{ start: number, end: number, text: string }[]} */ const edits = [];
    /** @type {string[]} */ const notes = [];
    for (const m of source.matchAll(TYPE)) {
      const at = /** @type {number} */ (m.index);
      edits.push({ start: at + m[0].length - 'ErrorResponse'.length, end: at + m[0].length, text: 'ProblemDetails' });
    }
    if (edits.length) notes.push(`${path}: ErrorResponse is ProblemDetails now: run \`xoong sync\` again so .xoong/api.d.ts has the new name`);
    for (const m of source.matchAll(/\berror\??\.fields\b/g)) notes.push(`${path}:${lineOf(source, /** @type {number} */ (m.index))}: the body of an error has \`errors: [{ pointer, detail }]\`, not \`error.fields\`; read \`errors\` (@xoong/data reads both)`);
    return { source: splice(source, edits), notes };
  },
};
