// @ts-check
import { lineOf, splice } from './scan.js';

/**
 * 0.0.53: `xoong build` removes an inline JavaScript `<script>`; `--inline-scripts` and `build({ inlineScripts })` accept only `remove` or `error`.
 * A value that asked to keep the script (`warn`, `copy`, `keep`, `allow`, `ignore`, `off`) is refused now: it becomes `remove`.
 */
const VALUE = '(?!remove\\b|error\\b)[\\w-]+';
const OPTION = new RegExp(`(--inline-scripts[ =]+)(["']?)(${VALUE})\\2`, 'g');
const KEY = new RegExp(`(["']?inlineScripts["']?\\s*:\\s*)(["'])(${VALUE})\\2`, 'g');

/** @type {import('./index.js').Codemod} */
export default {
  version: '0.0.53',
  slug: 'inline-scripts',
  title: '`--inline-scripts` and `inlineScripts` accept only remove or error',
  changelog: '`xoong build` removes an inline JavaScript `<script>` instead of copying it and warning.',
  files: ['**/package.json', '**/xoong.config.json', '**/*.{js,mjs,cjs,ts,mts}', '**/*.{yml,yaml,sh}'],
  transform(source, { path }) {
    if (!source.includes('nline')) return { source, notes: [] };
    /** @type {{ start: number, end: number, text: string }[]} */ const edits = [];
    /** @type {string[]} */ const notes = [];
    for (const [re, rebuild] of /** @type {[RegExp, (m: RegExpExecArray) => string][]} */ ([
      [OPTION, (m) => `${m[1]}${m[2]}remove${m[2]}`],
      [KEY, (m) => `${m[1]}${m[2]}remove${m[2]}`],
    ])) {
      for (const m of source.matchAll(re)) {
        edits.push({ start: /** @type {number} */ (m.index), end: /** @type {number} */ (m.index) + m[0].length, text: rebuild(m) });
        notes.push(`${path}:${lineOf(source, /** @type {number} */ (m.index))}: "${m[3]}" is now "remove": the build drops the inline script, so move it to a file with src= if the page needs it`);
      }
    }
    return { source: splice(source, edits), notes };
  },
};
