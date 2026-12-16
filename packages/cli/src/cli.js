#!/usr/bin/env node
// @ts-check
import { sync, doctor, failed, loadSource } from './commands.js';
import { stringify as stringifyYaml } from 'yaml';
import { startDev, parseProxyFlags, loadConfig } from './dev.js';
import { checkFiles, formatFindings } from './check.js';
import { scaffold } from './scaffold.js';
import { COMMANDS, parseArgs } from './args.js';
import { helpText } from './usage.js';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';

// The help is made from the table in usage.js, the one the parser and the documentation site use as well.
const HELP = helpText();

/** The options of the commands that read a description in another format. */
const convertOptions = (/** @type {{ value: (o: string, f?: string) => string | undefined, all: (o: string) => string[] }} */ a) => ({ format: a.value('--format'), origin: a.value('--origin'), protoPath: a.all('--proto-path') });

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === '--version' || cmd === '-v') { console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version); process.exit(0); }
if (rest.includes('--help') || rest.includes('-h') || cmd === '--help' || cmd === '-h' || cmd === 'help') { console.log(HELP); process.exit(0); } // never start work on a help request

try {
  // `i18n` has two sub-commands; the table of options is per command (args.js). An option that does not exist is refused, never ignored.
  // A command with sub-commands (`i18n extract`, `model add-field`): the two words are the name when the table has them. `model <file>` has none.
  const two = `${cmd} ${rest[0]}`;
  const sub = cmd === 'i18n' || Object.hasOwn(COMMANDS, two);
  const name = sub ? two : cmd;
  const known = Object.hasOwn(COMMANDS, name);
  const a = known ? parseArgs(name, sub ? rest.slice(1) : rest) : null;
  if (!a) {
    console.log(HELP); // an unknown command, or a missing argument
    process.exitCode = cmd ? 2 : 0;
  } else if (cmd === 'sync') {
    const result = await sync(a.args[0], { out: a.value('--out', '.xoong'), hints: a.value('--hints'), ...convertOptions(a) });
    console.log(`synced ${Object.keys(result.operations).length} operations, ${Object.keys(result.entities).length} entities`);
    const errors = result.problems.filter((p) => p.level === 'error');
    for (const p of errors) console.error(`error ${p.code} ${p.where}\n  ${p.message}\n  fix: ${p.fix}`);
    if (failed(result.problems)) process.exitCode = 1;
    const dropped = result.problems.filter((p) => p.code === 'XO113'); // what the document asks for and xoong does not do: said in full, one line per kind
    for (const p of dropped) console.warn(`warning ${p.code}: ${p.message}. ${p.fix}`);
    const warnings = result.problems.length - errors.length - dropped.length;
    if (warnings) console.log(`${warnings} warnings: run "xoong doctor ${a.args[0]}"`);
  } else if (cmd === 'convert') {
    const { document, problems, format } = await loadSource(a.args[0], convertOptions(a));
    if (!document) throw new Error(`xoong: ${problems[0].message}. ${problems[0].fix}`);
    if (format === 'openapi') throw new Error(`xoong: ${a.args[0]} is an OpenAPI 3 document already; there is nothing to convert`);
    const out = a.value('--out', 'openapi.json');
    const { 'x-xoong-converted-from': from, ...clean } = document; // the exit: the file is an ordinary OpenAPI document, nothing marks it as generated
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, /\.ya?ml$/i.test(out) ? stringifyYaml(clean) : JSON.stringify(clean, null, 2) + '\n');
    const operations = Object.values(clean.paths ?? {}).reduce((n, item) => n + Object.keys(item).length, 0);
    for (const p of problems) console.warn(`${p.level === 'error' ? 'error' : 'warning'} ${p.code} ${p.where}\n  ${p.message}\n  fix: ${p.fix}`);
    console.log(`converted ${from.format} to OpenAPI 3.1: ${operations} operations, ${problems.length} findings\n  written: ${out}\n  next: xoong sync ${out}`);
  } else if (cmd === 'doctor') {
    const { text, problems } = await doctor(a.args[0], { hints: a.value('--hints'), all: a.has('--all'), ...convertOptions(a) });
    console.log(text);
    process.exitCode = failed(problems) ? 1 : 0;
  } else if (cmd === 'new') {
    const result = await scaffold(a.args[0], { spec: a.value('--spec'), title: a.value('--title'), link: a.value('--link') });
    console.log(`created ${result.dir}\n  first screen: ${result.screen ?? 'none (no list operation found)'}\n  next: cd ${a.args[0]} && npm install && npm run dev\n  ${a.value('--link') ? '(packages linked from ' + a.value('--link') + ')' : '(the @xoong/* packages come from npm; to use a checkout of the xoong repository instead, run again with --link <path to the xoong repository>)'}`);
  } else if (cmd === 'generate') {
    const { generate } = await import('./generate.js');
    const r = await generate(a.args[0], { hints: a.value('--hints'), only: a.all('--only'), dry: a.has('--dry'), force: a.has('--force'), ...convertOptions(a) });
    for (const f of r.files) console.log(`${r.written ? '' : '(dry) '}${f.action === 'skip' ? 'kept   ' : f.action === 'update' ? 'updated' : 'wrote  '} ${f.path}`);
    for (const n of r.notes) console.warn(`note: ${n}`);
    if (r.notDrawn.length) console.log(`not drawn (not CRUD-shaped): ${r.notDrawn.map((o) => o.id).join(', ')}`);
    for (const f of r.findings) console.error(`error ${f.code} ${f.file}:${f.line}  ${f.message}`);
    process.exitCode = r.findings.length ? 1 : 0;
  } else if (cmd === 'check') {
    const opsFile = a.value('--operations', '.xoong/operations.json');
    let table;
    try { table = JSON.parse(await readFile(opsFile, 'utf8')); } catch { throw new Error(`xoong: cannot read ${opsFile}. Run \`xoong sync <openapi>\` first, or pass --operations <file>`); }
    const exclude = [...a.all('--exclude'), ...(((await loadConfig('.')).check ?? {}).exclude ?? [])];
    const { findings, files } = await checkFiles(a.args, table, { exclude });
    console.log(a.value('--format', 'text') === 'json' ? JSON.stringify(findings, null, 2) : formatFindings(findings, { files }));
    process.exitCode = findings.some((f) => f.level === 'error') ? 1 : 0;
  } else if (cmd === 'upgrade') {
    const { upgrade, formatUpgrade } = await import('./upgrade.js');
    const operations = await readFile(a.value('--operations', '.xoong/operations.json'), 'utf8').then(JSON.parse, () => undefined);
    const result = await upgrade({ from: a.value('--from'), to: a.value('--to'), write: a.has('--write'), force: a.has('--force'), operations });
    console.log(formatUpgrade(result, { write: a.has('--write') }));
    process.exitCode = result.check.errors ? 1 : 0;
  } else if (cmd === 'check-backend') {
    const { checkBackend, formatBackendFindings } = await import('./check-backend.js');
    const opsFile = a.value('--operations', '.xoong/operations.json');
    let table;
    try { table = JSON.parse(await readFile(opsFile, 'utf8')); } catch { throw new Error(`xoong: cannot read ${opsFile}. Run \`xoong sync <openapi>\` first, or pass --operations <file>`); }
    const headers = Object.fromEntries(a.all('--header').map((h) => { const i = h.indexOf(':'); if (i < 1) throw new Error(`xoong check-backend: --header must be "Name: value", not "${h}"`); return [h.slice(0, i).trim(), h.slice(i + 1).trim()]; }));
    const { findings, checked } = await checkBackend(a.args[0], table, { headers, stream: a.value('--stream') });
    console.log(a.value('--format', 'text') === 'json' ? JSON.stringify(findings, null, 2) : formatBackendFindings(findings, checked));
    process.exitCode = findings.some((f) => f.level === 'error') ? 1 : 0;
  } else if (cmd === 'mock') {
    await (await import('./mock-cli.js')).runMock(a);
  } else if (cmd === 'backend') {
    const { startBackend } = await import('./backend.js');
    const { parseModel, ModelError } = await import('./model.js');
    let text;
    try { text = await readFile(a.args[0], 'utf8'); } catch { throw new Error(`xoong: cannot read ${a.args[0]}`); }
    try {
      const running = await startBackend(parseModel(text, a.args[0]), { port: Number(a.value('--port', '8787')), db: a.value('--db', '.xoong/dev.db'), reset: a.has('--reset') });
      console.log(`xoong backend (development only: no authentication, any origin, data in ${running.db})\n  ${running.url}  live events: ${running.url}/_events\n  check it: xoong check-backend ${running.url} --stream /_events`);
      process.on('SIGINT', () => running.close().then(() => process.exit(0)));
    } catch (e) {
      if (!(e instanceof ModelError)) throw e;
      console.error(`error: ${e.message}\n  ${e.fix}`);
      process.exitCode = 1;
    }
  } else if (name === 'add drizzle') {
    const { planDrizzle, writePlan, usesTypeScript, DRIZZLE, DRIZZLE_DATABASES } = await import('./add.js');
    const { parseModel, ModelError } = await import('./model.js');
    const modelFile = a.value('--model', 'model.json') ?? 'model.json';
    let text;
    try { text = await readFile(modelFile, 'utf8'); } catch { throw new Error(`xoong: cannot read ${modelFile}. Make one with \`xoong model import <schema.sql>\` (from a database you have) or write it (see xoong model --help), or pass --model <file>`); }
    /** Asks for an option that was not given, when there is a terminal to ask on. */
    const choose = async (/** @type {string} */ what, /** @type {string[]} */ options, /** @type {string} */ flag) => {
      if (!process.stdin.isTTY) throw new ModelError(`${flag} is missing`, `Give ${flag} (one of ${options.join(', ')}).`);
      const { createInterface } = await import('node:readline/promises');
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = (await rl.question(`${what}\n${options.map((o, i) => `  ${i + 1}. ${o}`).join('\n')}\n> `)).trim();
        return options[Number(answer) - 1] ?? (options.includes(answer) ? answer : (() => { throw new ModelError(`"${answer}" is not one of the choices`, `Give ${flag} (one of ${options.join(', ')}).`); })());
      } finally { rl.close(); }
    };
    try {
      const model = parseModel(text, modelFile);
      const database = a.value('--database') ?? await choose('Which database?', DRIZZLE_DATABASES, '--database');
      const clients = Object.keys((/** @type {any} */ (DRIZZLE))[database]?.clients ?? {});
      const client = a.value('--client') ?? (clients.length === 1 ? clients[0] : await choose(`Which client for ${database}?`, clients, '--client'));
      const docker = a.has('--docker');
      const lang = a.value('--language');
      const ts = lang ? lang === 'ts' : usesTypeScript('.');
      const plan = planDrizzle(model, { database: /** @type {any} */ (database), client, docker, ts, modelFile });
      const dryRun = a.has('--dry-run');
      const done = await writePlan('.', plan, { dryRun, force: a.has('--force') });
      const verb = dryRun ? 'would write' : 'wrote';
      console.log(`xoong add drizzle: ${database} + ${client} (${ts ? 'TypeScript' : 'JavaScript'})${dryRun ? ' (dry run: nothing written)' : ''}`);
      if (done.written.length) console.log(`  ${verb}: ${done.written.join(', ')}`);
      if (done.kept.length) console.log(`  kept (they exist; --force replaces them): ${done.kept.join(', ')}`);
      if (done.scripts.length) console.log(`  package.json scripts ${dryRun ? 'to add' : 'added'}: ${done.scripts.join(', ')}`);
      if (done.keptScripts.length) console.log(`  package.json scripts kept (they exist): ${done.keptScripts.join(', ')}`);
      if (done.gitignore) console.log(`  .env ${dryRun ? 'to add' : 'added'} to .gitignore`);
      console.log(`Install (xoong installs nothing):\n${plan.install.map((l) => `  ${l}`).join('\n')}\nNext:\n  1. cp .env.example .env, and set ${plan.env.join(', ')}${docker ? '; docker compose up -d' : ''}\n  2. npm run db:generate, read the SQL in ./drizzle, then npm run db:migrate\n${plan.notes.map((n) => `  - ${n}`).join('\n')}`);
    } catch (e) {
      if (!(e instanceof ModelError)) throw e;
      console.error(`error: ${e.message}`);
      process.exitCode = 1;
    }
  } else if (name === 'add widget') {
    const { planWidget, writePlan } = await import('./add.js');
    const { ModelError } = await import('./model.js');
    try {
      const plan = planWidget(a.args[0]);
      const dryRun = a.has('--dry-run');
      const done = await writePlan('.', plan, { dryRun, force: a.has('--force') });
      console.log(`xoong add widget ${a.args[0]}${dryRun ? ' (dry run: nothing written)' : ''}`);
      if (done.written.length) console.log(`  ${dryRun ? 'would write' : 'wrote'}: ${done.written.join(', ')}`);
      if (done.kept.length) console.log(`  kept (it exists; --force replaces it): ${done.kept.join(', ')}`);
      for (const line of [...plan.install.map((l) => `Install (xoong installs nothing): ${l}`), ...plan.notes]) console.log(`  ${line}`);
    } catch (e) {
      if (!(e instanceof ModelError)) throw e;
      console.error(`error: ${e.message}`);
      process.exitCode = 1;
    }
  } else if (name === 'model import') {
    const { importSql, formatImport } = await import('./model-import.js');
    let text;
    try { text = await readFile(a.args[0], 'utf8'); } catch { throw new Error(`xoong: cannot read ${a.args[0]}`); }
    const out = a.value('--out', 'model.json') ?? 'model.json';
    const result = importSql(text);
    const { text: modelText, report } = formatImport(result);
    if (!Object.keys(result.model.entities).length) { console.error(`error: no table could be imported from ${a.args[0]}\n${report}`); process.exitCode = 1; }
    else if (!a.has('--force') && await readFile(out, 'utf8').then(() => true, () => false)) { console.error(`error: ${out} already exists. Use --out for another file, or --force to replace it.`); process.exitCode = 1; }
    else {
      await writeFile(out, modelText);
      console.log(`${report}\n  written: ${out}\n  next: xoong model ${out}, then xoong sync generated/openapi.json`);
    }
  } else if (cmd === 'model' && name.startsWith('model ')) {
    const { parseModel, formatModel, applyModelEdit, ModelError } = await import('./model.js');
    const { editFromArgs } = await import('./model-cli.js');
    const file = a.args[0];
    let text;
    try { text = await readFile(file, 'utf8'); } catch { throw new Error(`xoong: cannot read ${file}`); }
    try {
      const { action, input } = editFromArgs(name.slice(6), a.args.slice(1), a);
      const { model, touches } = applyModelEdit(parseModel(text, file), action, input);
      const changed = formatModel(model);
      if (!a.has('--dry-run') && changed !== text) await writeFile(file, changed);
      console.log(touches.length ? `${a.has('--dry-run') ? 'would change' : 'changed'} ${file}:\n${touches.map((t) => `  ${t}`).join('\n')}` : `${file} already has this: nothing changed`);
    } catch (e) {
      if (!(e instanceof ModelError)) throw e;
      console.error(`error: ${e.message}`);
      process.exitCode = 1;
    }
  } else if (cmd === 'model') {
    const { parseModel, ModelError } = await import('./model.js');
    const { generateOpenApi, generateSql } = await import('./model-generate.js');
    const dialect = a.value('--dialect', 'sqlite') ?? 'sqlite';
    const out = a.value('--out', 'generated') ?? 'generated';
    let text;
    try { text = await readFile(a.args[0], 'utf8'); } catch { throw new Error(`xoong: cannot read ${a.args[0]}`); }
    try {
      const model = parseModel(text, a.args[0]);
      await mkdir(out, { recursive: true });
      await writeFile(`${out}/openapi.json`, JSON.stringify(generateOpenApi(model), null, 2) + '\n');
      await writeFile(`${out}/schema.${dialect}.sql`, generateSql(model, { dialect }));
      let drizzle = '';
      if (a.has('--drizzle')) {
        const { generateDrizzle } = await import('./model-drizzle.js');
        const { usesTypeScript } = await import('./add.js');
        const ts = usesTypeScript('.');
        await writeFile(`${out}/schema.drizzle.${ts ? 'ts' : 'js'}`, generateDrizzle(model, { dialect: /** @type {'postgres'|'mysql'|'sqlite'} */ (dialect), ts }));
        drizzle = `, ${out}/schema.drizzle.${ts ? 'ts' : 'js'}`;
      }
      console.log(`${Object.keys(model.entities).length} entities -> ${out}/openapi.json, ${out}/schema.${dialect}.sql${drizzle}\n  next: xoong sync ${out}/openapi.json`);
    } catch (e) {
      if (!(e instanceof ModelError)) throw e;
      console.error(`error: ${e.message}`);
      process.exitCode = 1;
    }
  } else if (cmd === 'render') {
    let renderPage;
    try { ({ renderPage } = await import('@xoong/ssr')); } catch { throw new Error('xoong: `render` needs the @xoong/ssr package: npm install @xoong/ssr'); }
    const opsFile = a.value('--operations', '.xoong/operations.json');
    let operations;
    try { operations = JSON.parse(await readFile(opsFile, 'utf8')); } catch { throw new Error(`xoong: cannot read ${opsFile}. Run \`xoong sync <openapi>\` first, or pass --operations <file>`); }
    const at = a.value('--url');
    const routesFile = a.value('--routes'), fromOp = a.value('--from-operation');
    if (routesFile || fromOp) { // many URLs of one page: --routes routes.json, or --from-operation listProducts --param id --pattern /products/:id
      const { routesFromOperation, matchPath } = await import('@xoong/ssr');
      const pattern = a.value('--pattern');
      const urls = fromOp
        ? await routesFromOperation({ operations, operation: fromOp, param: a.value('--param', 'id'), pattern: pattern ?? (() => { throw new Error('xoong: --from-operation needs --pattern, for example --pattern /products/:id'); })(), baseUrl: a.value('--api') })
        : JSON.parse(await readFile(routesFile, 'utf8'));
      const dir = a.value('--out');
      if (!dir) throw new Error('xoong: --routes and --from-operation write one file per URL: pass --out <folder>');
      const source = await readFile(a.args[0], 'utf8');
      for (const route of urls) {
        const path = new URL(String(route), 'http://xoong.local').pathname;
        const out = `${dir}/${path.replace(/^\/|\/$/g, '')}${path === '/' ? '' : '/'}index.html`.replace('//', '/');
        const rendered = await renderPage(source, { operations, baseUrl: a.value('--api'), url: new URL(String(route), 'http://xoong.local').href, ...(pattern && matchPath(pattern, path) ? { pattern } : {}) });
        await mkdir(dirname(out), { recursive: true }); await writeFile(out, rendered);
      }
      console.log(`rendered ${urls.length} URL(s) of ${a.args[0]} -> ${dir}`);
    } else {
    const html = await renderPage(await readFile(a.args[0], 'utf8'), { operations, baseUrl: a.value('--api'), ...(at ? { url: new URL(at, 'http://xoong.local').href } : {}), ...(a.value('--pattern') ? { pattern: a.value('--pattern') } : {}) });
    const out = a.value('--out');
    if (out) { await mkdir(dirname(out), { recursive: true }); await writeFile(out, html); console.log(`rendered ${a.args[0]} -> ${out}`); } else process.stdout.write(html);
    }
  } else if (name === 'i18n extract') {
    const { extractFrom, toCatalog } = await import('./i18n-extract.js');
    const out = a.value('--out');
    const { catalog, problems } = toCatalog(await extractFrom(a.args));
    const json = JSON.stringify(catalog, null, 2) + '\n';
    if (out) { await mkdir(dirname(out), { recursive: true }); await writeFile(out, json); console.log(`${Object.keys(catalog).length} messages -> ${out}`); } else process.stdout.write(json);
    for (const p of problems) console.error(`error: ${p}`);
    process.exitCode = problems.length ? 1 : 0;
  } else if (name === 'i18n check') {
    const { checkCatalog } = await import('./i18n-extract.js');
    const problems = checkCatalog(JSON.parse(await readFile(/** @type {string} */ (a.value('--source')), 'utf8')), JSON.parse(await readFile(a.args[0], 'utf8')), a.args[0]);
    for (const p of problems) console.error(p);
    console.log(problems.length ? `${problems.length} problems` : 'ok');
    process.exitCode = problems.length ? 1 : 0;
  } else if (cmd === 'build') {
    const { build } = await import('./build.js');
    const r = await build({ root: a.value('--root', '.'), out: a.value('--out', 'dist'), base: a.value('--base', ''), include: a.all('--include'), exclude: a.all('--exclude'), preload: a.has('--no-preload') ? false : undefined, minify: a.has('--minify') ? true : undefined, bundle: a.has('--bundle') ? true : undefined, inlineScripts: a.value('--inline-scripts'), offline: a.has('--offline') ? true : undefined, target: a.value('--target'), budget: a.value('--budget') === undefined ? undefined : Number(a.value('--budget')) });
    const total = r.files.reduce((n, f) => n + f.bytes, 0);
    const gz = r.files.reduce((n, f) => n + f.gzip, 0);
    console.log(`built ${r.files.length} files into ${r.out}${r.minified ? ' (minified)' : ''}${r.bundled ? ' (bundled)' : ''} (${(total / 1024).toFixed(1)} KB, ${(gz / 1024).toFixed(1)} KB gzip)`);
    for (const w of r.warnings) console.warn(`warning: ${w}`);
    if (r.preloads != null) console.log(`${r.preloads} modulepreload links; pass --no-preload to omit`);
    if (r.deploy) console.log(`deploy (${r.deploy.target}): wrote ${r.deploy.files.join(', ')}`);
    if (r.offline) console.log(`offline: sw.js keeps ${r.offline.files} URLs (version ${r.offline.version}); register it with offline.register() from @xoong/offline`);
    if (r.firstLoad.some((p) => p.over !== undefined)) {
      console.log('\nfirst load per page (gzip: HTML, stylesheets, scripts and their static imports):');
      for (const p of r.firstLoad) console.log(`  ${p.over ? 'OVER ' : 'ok   '} ${(p.gzip / 1024).toFixed(1).padStart(6)} KB  ${p.files} files  ${p.page}`);
    }
    console.log(`\nruns under:  Content-Security-Policy: ${r.csp}`);
    if (r.failed) process.exitCode = 1;
  } else if (cmd === 'dev') {
    const port = a.value('--port');
    if (port !== undefined && !(/^\d+$/.test(port) && Number(port) <= 65535)) throw new Error(`xoong dev: --port must be a number from 0 to 65535, not "${port}"`);
    await startDev({ root: a.value('--root'), port: port ? Number(port) : undefined, proxy: parseProxyFlags(a.all('--proxy')), spa: a.has('--spa') || undefined, base: a.value('--base'), model: a.value('--model'), backendPort: a.value('--backend-port') ? Number(a.value('--backend-port')) : undefined, db: a.value('--db'), reset: a.has('--reset'), mock: a.has('--mock'), reload: a.has('--no-reload') ? false : undefined });
    // keep running until interrupted
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
}
