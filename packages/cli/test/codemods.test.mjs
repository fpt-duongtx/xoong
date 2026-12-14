import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, existsSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { CODEMODS, codemodId, codemodsBetween, compareVersions, runCodemods, checkChangelog } from '../src/codemods/index.js';
import { findCalls } from '../src/codemods/scan.js';
import { upgrade, formatUpgrade, installedVersion, unifiedDiff } from '../src/upgrade.js';

const FIXTURES = new URL('./codemods/', import.meta.url).pathname;
const files = (dir) => readdirSync(dir, { recursive: true }).filter((f) => !readdirSync(join(dir), { withFileTypes: true }).some((e) => e.name === f && e.isDirectory()));

describe('every codemod has before/after fixtures (ADR-0027, point 4)', () => {
  for (const c of CODEMODS) {
    describe(codemodId(c), () => {
      const dir = join(FIXTURES, codemodId(c));
      it('has a fixture folder', () => expect(existsSync(join(dir, 'before'))).toBe(true));
      for (const f of existsSync(join(dir, 'before')) ? files(join(dir, 'before')) : []) {
        const before = readFileSync(join(dir, 'before', f), 'utf8'), after = readFileSync(join(dir, 'after', f), 'utf8');
        it(`${f}: before becomes after, and running it again changes nothing`, () => {
          const once = c.transform(before, { path: f });
          expect(once.source).toBe(after);
          expect(c.transform(once.source, { path: f }).source).toBe(after);
        });
      }
    });
  }
  it('the fixtures of every codemod change at least one file', () => {
    for (const c of CODEMODS) expect(files(join(FIXTURES, codemodId(c), 'before')).some((f) => readFileSync(join(FIXTURES, codemodId(c), 'before', f), 'utf8') !== readFileSync(join(FIXTURES, codemodId(c), 'after', f), 'utf8')), codemodId(c)).toBe(true);
  });
  it('the registry lists every module of the folder, by version and in order', () => {
    const modules = readdirSync(new URL('../src/codemods/', import.meta.url)).filter((f) => /^\d/.test(f)).map((f) => f.replace(/\.js$/, '')).sort();
    expect(CODEMODS.map(codemodId).sort()).toEqual(modules);
    const versions = CODEMODS.map((c) => c.version);
    expect(versions).toEqual([...versions].sort(compareVersions));
  });
});

describe('what the codemods report', () => {
  it('a database that is not recognised is a note, not a guess', () => {
    const c = CODEMODS.find((x) => x.slug === 'backend-handler-store');
    const r = c.transform('createBackendHandler(model, somethingElse());', { path: 'a.js' });
    expect(r.source).toBe('createBackendHandler(model, somethingElse());');
    expect(r.notes[0]).toMatch(/^a\.js:1: .*not recognised as a node:sqlite database/);
  });
  it('a file without the import gets a note to add it', () => {
    const c = CODEMODS.find((x) => x.slug === 'backend-handler-store');
    const r = c.transform('const h = createBackendHandler(model, db);', { path: 'a.js' });
    expect(r.source).toContain('createSqliteStore(model, db)');
    expect(r.notes.join('\n')).toMatch(/add `import \{ createSqliteStore \}/);
  });
  it('error.fields is reported with its line', () => {
    const c = CODEMODS.find((x) => x.slug === 'problem-details');
    expect(c.transform('a\nconst f = error.fields;', { path: 'a.ts' }).notes[0]).toMatch(/^a\.ts:2: .*errors/);
  });
  it('inline-scripts tells what to do with the script', () => {
    const c = CODEMODS.find((x) => x.slug === 'inline-scripts');
    expect(c.transform('xoong build --inline-scripts warn', { path: 'package.json' }).notes[0]).toMatch(/package\.json:1: "warn" is now "remove"/);
  });
});

describe('findCalls', () => {
  it('splits arguments by their brackets, and skips strings, templates and comments', () => {
    const src = 'f(a, {b, c}, [d, e], "x,y", `t${g(1, 2)}`); // f(no)\nx.f(no); f ( ) ;';
    const calls = findCalls(src, 'f');
    expect(calls.map((c) => c.args.map((a) => a.text))).toEqual([['a', '{b, c}', '[d, e]', '"x,y"', '`t${g(1, 2)}`'], []]);
  });
});

describe('versions', () => {
  it('compares numbers, not text', () => {
    expect(compareVersions('0.0.9', '0.0.10')).toBeLessThan(0);
    expect(compareVersions('0.0.65', '0.0.65-next.1')).toBe(0);
    expect(compareVersions('0.1.0', '0.0.99')).toBeGreaterThan(0);
  });
  it('runs the codemods after the project version, up to and including the target', () => {
    expect(codemodsBetween('0.0.52', '0.0.65').map(codemodId)).toEqual(CODEMODS.map(codemodId));
    expect(codemodsBetween('0.0.53', '0.0.64')).toEqual([]);
    expect(codemodsBetween('0.0.64', '0.0.65').map((c) => c.slug)).toEqual(['backend-handler-store', 'problem-details']);
  });
  it('runs them in order on one file, each on what the one before wrote', () => {
    const r = runCodemods(CODEMODS, 'build --inline-scripts warn', 'package.json');
    expect(r.source).toBe('build --inline-scripts remove');
    expect(r.applied).toEqual(['0.0.53-inline-scripts']);
    expect(runCodemods(CODEMODS, 'x', 'readme.md').source).toBe('x');
  });
});

describe('the changelog rule (ADR-0027, point 3)', () => {
  it('every breaking: line of CHANGELOG.md says none, names a codemod that exists, or says codemod: none with the reason', () => {
    expect(checkChangelog(readFileSync(new URL('../../../CHANGELOG.md', import.meta.url), 'utf8'))).toEqual([]);
  });
  it('fails for a line with neither, for a codemod that does not exist, and for a bare "codemod: none"', () => {
    const p = checkChangelog('breaking: a thing changed\nbreaking: a thing changed (codemod: 9.9.9-nope)\nbreaking: a thing (codemod: none)\nbreaking: none\nbreaking: a thing; codemod: none, a behaviour change with nothing to rewrite\n', []);
    expect(p).toHaveLength(3);
    expect(p[0]).toMatch(/CHANGELOG\.md:1: .*codemod: <version>-<slug>/);
    expect(p[1]).toMatch(/CHANGELOG\.md:2: .*does not exist/);
    expect(p[2]).toMatch(/CHANGELOG\.md:3: .*needs the reason/);
  });
  it('a codemod that no line names is a problem', () => {
    expect(checkChangelog('breaking: none\n', CODEMODS).join('\n')).toMatch(/0\.0\.65-backend-handler-store is not named/);
  });
});

describe('xoong upgrade', () => {
  const project = (extra = {}) => {
    const root = mkdtempSync(join(tmpdir(), 'xoong-upgrade-'));
    mkdirSync(join(root, 'node_modules/x'), { recursive: true });
    const all = { 'package.json': '{ "scripts": { "build": "xoong build --inline-scripts warn" } }\n', 'node_modules/x/ignored.json': '--inline-scripts warn', 'notes.md': 'untouched', ...extra };
    for (const [f, text] of Object.entries(all)) writeFileSync(join(root, f), text);
    return root;
  };
  it('is a dry run: it returns the diff and writes nothing', async () => {
    const root = project();
    const r = await upgrade({ root, from: '0.0.50', to: '0.0.65' });
    expect(r.files.map((f) => f.path)).toEqual(['package.json']);
    expect(r.files[0].diff).toMatch(/^-.*--inline-scripts warn.*\n\+.*--inline-scripts remove/m);
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toContain('warn');
    expect(formatUpgrade(r)).toMatch(/Nothing was written/);
  });
  it('writes with --write, and a second run finds nothing to change', async () => {
    const root = project();
    const r = await upgrade({ root, from: '0.0.50', to: '0.0.65', write: true });
    expect(r.written).toBe(true);
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toContain('--inline-scripts remove');
    expect((await upgrade({ root, from: '0.0.50', to: '0.0.65' })).files).toEqual([]);
  });
  it('does nothing when no codemod lies between the versions', async () => {
    const r = await upgrade({ root: project(), from: '0.0.66', to: '0.0.70' });
    expect(r.codemods).toEqual([]);
    expect(formatUpgrade(r)).toMatch(/No codemod between 0\.0\.66 and 0\.0\.70/);
  });
  it('reads the version from the lockfile, then from package.json, and asks for --from when it cannot tell', async () => {
    const lock = project({ 'package-lock.json': JSON.stringify({ packages: { 'node_modules/@xoong/cli': { version: '0.0.52' } } }) });
    expect((await installedVersion(lock)).version).toBe('0.0.52');
    const pkg = project({ 'package.json': '{ "dependencies": { "@xoong/core": "^0.0.60" } }' });
    expect((await installedVersion(pkg)).version).toBe('0.0.60');
    await expect(upgrade({ root: project() })).rejects.toThrow(/Pass --from/);
  });
  it('refuses a version newer than the CLI', async () => {
    await expect(upgrade({ root: project(), from: '0.9.0', to: '0.0.65' })).rejects.toThrow(/newer than this CLI/);
  });
  it('refuses --write on a git tree with uncommitted changes, unless --force', async () => {
    const root = project();
    const git = (...a) => execFileSync('git', a, { cwd: root, stdio: 'ignore' });
    git('init', '-q'); git('add', '.');
    await expect(upgrade({ root, from: '0.0.50', to: '0.0.65', write: true })).rejects.toThrow(/uncommitted changes/);
    expect((await upgrade({ root, from: '0.0.50', to: '0.0.65', write: true, force: true })).written).toBe(true);
  });
  it('works on text given by the caller (the MCP tool) and writes nothing; checks the result when there is an operations table', async () => {
    const r = await upgrade({ from: '0.0.60', to: '0.0.65', only: { 'src/api.ts': "type E = components['schemas']['ErrorResponse'];" }, operations: { operations: {} } });
    expect(r.files[0].after).toContain('ProblemDetails');
    expect(r.check.run).toBe(true);
    expect(r.written).toBe(false);
  });
  it('diffs only the changed lines, with context', () => {
    const a = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n'), b = a.replace('line 10', 'LINE 10');
    expect(unifiedDiff('f.txt', a, b)).toBe('--- a/f.txt\n+++ b/f.txt\n@@ -8,7 +8,7 @@\n line 7\n line 8\n line 9\n-line 10\n+LINE 10\n line 11\n line 12\n line 13');
    expect(unifiedDiff('f', 'x', 'x')).toBe('');
  });
});
