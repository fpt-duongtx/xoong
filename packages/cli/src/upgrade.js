// @ts-check
/**
 * `xoong upgrade` (ADR-0027): run the codemods between the project's version and the target on its files, show the diff and the notes
 * (what could not be changed), write only when asked. The same function is behind the MCP tool `upgrade_preview`.
 */
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, relative, sep } from 'node:path';
import { readFileSync } from 'node:fs';
import { codemodId, codemodsBetween, compareVersions, runCodemods } from './codemods/index.js';
import { checkHtml, checkScript } from './check.js';

/** The version of this CLI: where the project is going. */
export const CLI_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const SKIP = new Set(['node_modules', '.git', 'dist', '.xoong', '.claude', 'coverage', '.next', '.turbo']);

/**
 * The version of xoong that the project has installed: the lockfile (package-lock.json, then pnpm and yarn), then the range in package.json.
 * @param {string} root @returns {Promise<{ version: string, source: string } | null>}
 */
export async function installedVersion(root) {
  const read = (/** @type {string} */ f) => readFile(join(root, f), 'utf8').catch(() => null);
  const lock = await read('package-lock.json');
  if (lock) {
    try {
      const pk = JSON.parse(lock).packages ?? {};
      for (const name of ['@xoong/cli', '@xoong/xoong', '@xoong/core']) { const v = pk[`node_modules/${name}`]?.version; if (v) return { version: v, source: `package-lock.json (${name})` }; }
    } catch { /* an unreadable lockfile falls through to the next source */ }
  }
  for (const f of ['pnpm-lock.yaml', 'yarn.lock']) {
    const text = await read(f);
    const m = text && /['"]?@xoong\/(?:cli|xoong|core)@?['"]?[^\n]*?\n?\s*(?:version:?\s*["']?|\/?@?[^\n]*?@)(\d+\.\d+\.\d+)/.exec(text);
    if (m) return { version: m[1], source: f };
  }
  const pkg = await read('package.json');
  if (pkg) {
    try {
      const p = JSON.parse(pkg);
      for (const name of ['@xoong/cli', '@xoong/xoong', '@xoong/core']) {
        const range = { ...p.devDependencies, ...p.dependencies }[name];
        const m = typeof range === 'string' && /(\d+\.\d+\.\d+)/.exec(range);
        if (m) return { version: m[1], source: `package.json (${name} ${range})` };
      }
    } catch { /* not JSON */ }
  }
  return null;
}

/** @param {string} root @param {string} dir @param {string[]} out */
async function walk(root, dir, out) {
  for (const e of await readdir(join(root, dir), { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP.has(e.name)) await walk(root, join(dir, e.name), out); } else out.push(join(dir, e.name).split(sep).join('/'));
  }
}

/** A unified diff of two texts (three lines of context): the common start and end are cut, the middle is compared by lines. @param {string} path @param {string} a @param {string} b */
export function unifiedDiff(path, a, b) {
  if (a === b) return '';
  const x = a.split('\n'), y = b.split('\n');
  let s = 0;
  while (s < x.length && s < y.length && x[s] === y[s]) s++;
  let e = 0;
  while (e < x.length - s && e < y.length - s && x[x.length - 1 - e] === y[y.length - 1 - e]) e++;
  const mx = x.slice(s, x.length - e), my = y.slice(s, y.length - e);
  // longest common subsequence of the changed middle (codemods change few lines, so this is small)
  const n = mx.length, m = my.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = mx[i] === my[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  /** @type {{ t: ' ' | '-' | '+', s: string }[]} */ const ops = [];
  for (let i = 0; i < s; i++) ops.push({ t: ' ', s: x[i] });
  for (let i = 0, j = 0; i < n || j < m;) {
    if (i < n && j < m && mx[i] === my[j]) { ops.push({ t: ' ', s: mx[i] }); i++; j++; } else if (i < n && (j >= m || lcs[i + 1][j] >= lcs[i][j + 1])) ops.push({ t: '-', s: mx[i++] });
    else ops.push({ t: '+', s: my[j++] });
  }
  for (let i = x.length - e; i < x.length; i++) ops.push({ t: ' ', s: x[i] });
  const context = 3;
  const keep = ops.map((o, i) => o.t !== ' ' || ops.slice(Math.max(0, i - context), i + context + 1).some((q) => q.t !== ' '));
  const lines = [`--- a/${path}`, `+++ b/${path}`];
  let oldAt = 1, newAt = 1;
  for (let i = 0; i < ops.length;) {
    if (!keep[i]) { if (ops[i].t !== '+') oldAt++; if (ops[i].t !== '-') newAt++; i++; continue; }
    let j = i, oldN = 0, newN = 0;
    while (j < ops.length && keep[j]) { if (ops[j].t !== '+') oldN++; if (ops[j].t !== '-') newN++; j++; }
    lines.push(`@@ -${oldAt},${oldN} +${newAt},${newN} @@`);
    for (let k = i; k < j; k++) lines.push(ops[k].t + ops[k].s);
    oldAt += oldN; newAt += newN; i = j;
  }
  return lines.join('\n');
}

/** @param {string} root */
function dirtyTree(root) {
  try { return execFileSync('git', ['status', '--porcelain'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().length > 0; } catch { return false; } // not a git repository: nothing to protect
}

/**
 * @typedef {{ path: string, applied: string[], diff: string, before: string, after: string }} FileChange
 * @typedef {{ from: string, to: string, fromSource: string, codemods: { id: string, title: string }[], files: FileChange[], notes: { path?: string, codemod: string, text: string }[], check: { run: boolean, errors: number, findings: any[] }, written: boolean }} UpgradeResult
 */

/**
 * @param {{ root?: string, from?: string, to?: string, write?: boolean, force?: boolean, operations?: any, only?: Record<string, string> }} [options]
 *   `only`: files given as text (path to source) instead of read from the folder (the MCP tool); nothing is written then.
 * @returns {Promise<UpgradeResult>}
 */
export async function upgrade({ root = '.', from, to = CLI_VERSION, write = false, force = false, operations, only } = {}) {
  let fromSource = '--from';
  if (!from) {
    const found = await installedVersion(root);
    if (!found) throw new Error('xoong upgrade: cannot tell which version the project is on (no lockfile or @xoong dependency found). Pass --from <version>, the one you upgrade from.');
    from = found.version; fromSource = found.source;
  }
  if (compareVersions(from, to) > 0) throw new Error(`xoong upgrade: the project is on ${from}, newer than this CLI (${to}). Run it from the newer @xoong/cli, or pass --to.`);
  const list = codemodsBetween(from, to);
  if (write && !only && !force && dirtyTree(root)) throw new Error('xoong upgrade: the git tree has uncommitted changes. Commit or stash them first so the upgrade is one diff you can review, or pass --force.');
  /** @type {string[]} */ let paths;
  if (only) paths = Object.keys(only);
  else { paths = []; if (list.length) await walk(root, '', paths); paths.sort(); }
  /** @type {FileChange[]} */ const files = [];
  /** @type {UpgradeResult['notes']} */ const notes = [];
  for (const path of paths) {
    const before = only ? only[path] : await readFile(join(root, path), 'utf8').catch(() => null);
    if (before === null || before === undefined || before.includes('\u0000')) continue;
    const r = runCodemods(list, before, path);
    for (const n of r.notes) notes.push({ path, ...n });
    if (r.source !== before) files.push({ path, applied: r.applied, diff: unifiedDiff(path, before, r.source), before, after: r.source });
  }
  // The loop of ADR-0027: the upgrade is done when `xoong check` is clean on the result (when there is an operations table to check against).
  const check = { run: false, errors: 0, findings: /** @type {any[]} */ ([]) };
  if (operations) {
    check.run = true;
    for (const f of files) {
      const found = /\.html?$/.test(f.path) ? checkHtml(f.after, operations, f.path) : /\.(?:m?[jt]s)$/.test(f.path) ? checkScript(f.after, operations, f.path) : [];
      check.findings.push(...found);
    }
    check.errors = check.findings.filter((x) => x.level === 'error').length;
  }
  if (write && !only) for (const f of files) await writeFile(join(root, f.path), f.after);
  return { from, to, fromSource, codemods: list.map((c) => ({ id: codemodId(c), title: c.title })), files, notes, check, written: write && !only && files.length > 0 };
}

/** The text of `xoong upgrade`. @param {UpgradeResult} r @param {{ write?: boolean }} [o] */
export function formatUpgrade(r, { write = false } = {}) {
  const out = [`xoong upgrade ${r.from} -> ${r.to} (version from ${r.fromSource})`];
  if (!r.codemods.length) { out.push(`No codemod between ${r.from} and ${r.to}: nothing to rewrite. The breaking changes without a codemod are in CHANGELOG.md.`); return out.join('\n'); }
  out.push(`${r.codemods.length} codemod${r.codemods.length === 1 ? '' : 's'}: ${r.codemods.map((c) => c.id).join(', ')}`, '');
  for (const f of r.files) out.push(f.diff, '');
  out.push(r.files.length ? `${r.files.length} file${r.files.length === 1 ? '' : 's'} ${r.written ? 'changed' : 'would change'}.` : 'No file needs a change.');
  if (r.notes.length) {
    out.push('', 'By hand (what a codemod could not change, or what changed meaning):');
    for (const n of r.notes) out.push(`  [${n.codemod}] ${n.text}`);
  }
  if (r.check.run) out.push('', r.check.errors ? `xoong check on the result: ${r.check.errors} error${r.check.errors === 1 ? '' : 's'} in the changed files; run it for the details.` : 'xoong check on the changed files: clean.');
  if (r.files.length && !r.written) out.push('', write ? '' : 'Nothing was written. Review the diff, then run again with --write.');
  return out.join('\n').trimEnd();
}
