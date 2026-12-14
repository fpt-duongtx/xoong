// @ts-check
/**
 * The codemods of ADR-0027: one module per breaking change, keyed by the version that shipped it. A codemod is a pure function on text
 * (`transform(source, { path }) => { source, notes }`); it edits by splicing, so what it does not touch stays byte for byte.
 * `upgrade.js` runs the ones between two versions on a project. Adding one: write the module, add it to CODEMODS, name it in the
 * `breaking:` line of CHANGELOG.md (`codemod: 0.0.66-slug`), and add a before/after fixture (packages/cli/test/codemods/).
 *
 * @typedef {{ source: string, notes: string[] }} CodemodResult
 * @typedef {{ version: string, slug: string, title: string, changelog: string, files: string[], transform: (source: string, context: { path: string }) => CodemodResult }} Codemod
 */
import inlineScripts from './0.0.53-inline-scripts.js';
import backendHandlerStore from './0.0.65-backend-handler-store.js';
import problemDetails from './0.0.65-problem-details.js';

/** In the order they run: by version, then as listed. */
export const CODEMODS = /** @type {Codemod[]} */ ([inlineScripts, backendHandlerStore, problemDetails]);

/** The name a changelog line uses: `0.0.65-backend-handler-store`. @param {Codemod} c */
export const codemodId = (c) => `${c.version}-${c.slug}`;

/** @param {string} v @returns {number[]} */
const parts = (v) => v.replace(/^[^\d]*/, '').split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0);

/** Compare two versions (`0.0.9` < `0.0.10`; a pre-release suffix is ignored). @param {string} a @param {string} b */
export function compareVersions(a, b) {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** The codemods newer than `from`, up to and including `to`, in order. @param {string} from @param {string} to */
export function codemodsBetween(from, to) {
  return CODEMODS.filter((c) => compareVersions(c.version, from) > 0 && compareVersions(c.version, to) <= 0)
    .sort((a, b) => compareVersions(a.version, b.version));
}

/** A glob of a codemod's `files`: `*` and `**`, and one `{a,b}` group. Paths are relative with `/`. @param {string} glob @returns {RegExp} */
function globRegex(glob) {
  const source = glob.replace(/[.+^$()|[\]]/g, '\\$&').replace(/\{([^}]*)\}/g, (_, g) => `(?:${g.split(',').join('|')})`)
    .replace(/\*\*\//g, '\u0000').replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*').replace(/\u0000/g, '(?:.*/)?');
  return new RegExp(`^${source}$`);
}

/** Does the codemod want this file? @param {Codemod} c @param {string} path relative, `/` separators */
export const wants = (c, path) => c.files.some((g) => globRegex(g).test(path));

/**
 * Run codemods on one file, in order; each sees what the one before wrote.
 * @param {Codemod[]} list @param {string} source @param {string} path
 * @returns {{ source: string, notes: { codemod: string, text: string }[], applied: string[] }}
 */
export function runCodemods(list, source, path) {
  /** @type {{ codemod: string, text: string }[]} */ const notes = [];
  /** @type {string[]} */ const applied = [];
  for (const c of list) {
    if (!wants(c, path)) continue;
    const r = c.transform(source, { path });
    if (r.source !== source) applied.push(codemodId(c));
    source = r.source;
    for (const text of r.notes) notes.push({ codemod: codemodId(c), text });
  }
  return { source, notes, applied };
}

/**
 * The changelog rule: every `breaking:` line says `none` (nothing broke), names a codemod that exists (`codemod: 0.0.66-slug`), or says
 * `codemod: none` with a reason. Every codemod must also be named by some line.
 * @param {string} changelog
 * @param {Codemod[]} [list]
 * @returns {string[]} the problems, each with the line number
 */
export function checkChangelog(changelog, list = CODEMODS) {
  const ids = new Set(list.map(codemodId));
  /** @type {string[]} */ const problems = [];
  const named = new Set();
  changelog.split('\n').forEach((line, i) => {
    if (!line.startsWith('breaking:')) return;
    const at = `CHANGELOG.md:${i + 1}`;
    for (const m of line.matchAll(/codemod:\s*([0-9][\w.-]*\w)/g)) { named.add(m[1]); if (!ids.has(m[1])) problems.push(`${at}: names the codemod ${m[1]}, which does not exist in packages/cli/src/codemods`); }
    if (/^breaking:\s*none\b/.test(line) || /codemod:\s*[0-9]/.test(line)) return;
    const none = /codemod:\s*none\b[\s:(,;—-]*([^)]*)/.exec(line);
    if (!none) problems.push(`${at}: a breaking change needs \`codemod: <version>-<slug>\` or \`codemod: none (the reason)\``);
    else if (none[1].replace(/[\s.)]/g, '').length < 8) problems.push(`${at}: \`codemod: none\` needs the reason (what there is nothing to rewrite)`);
  });
  for (const id of ids) if (!named.has(id)) problems.push(`the codemod ${id} is not named in any \`breaking:\` line of CHANGELOG.md`);
  return problems;
}
