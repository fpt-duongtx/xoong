// @ts-check
/** The command line of `xoong mock` (ADR-0026): what the options mean, and what it prints. The work is in mock.js. */
import { readFile, writeFile } from 'node:fs/promises';
import { formatModel } from './model.js';
import { startMock, inferMock, readHintsFile } from './mock.js';

/** Findings as `xoong doctor` prints them, a few of each kind, so a large document stays readable. */
export function printFindings(/** @type {any[]} */ findings, limit = 3) {
  const shown = new Map();
  for (const p of findings) {
    const n = shown.get(p.code) ?? 0;
    shown.set(p.code, n + 1);
    if (n < limit) console.log(`${p.level} ${p.code} ${p.where}\n  ${p.message}\n  fix: ${p.fix}`);
  }
  for (const [code, n] of shown) if (n > limit) console.log(`... and ${n - limit} more ${code}`);
}

/** @param {{ args: string[], value: (o: string, f?: string) => string | undefined, all: (o: string) => string[], has: (f: string) => boolean }} a */
export async function runMock(a) {
  const number = (/** @type {string} */ option, /** @type {string | undefined} */ fallback) => {
    const v = a.value(option, fallback);
    if (v === undefined) return undefined;
    if (!/^\d+$/.test(v)) throw new Error(`xoong mock: ${option} must be a whole number, not "${v}"`);
    return Number(v);
  };
  const options = { hints: await readHintsFile(a.value('--hints')), format: a.value('--format'), origin: a.value('--origin'), protoPath: a.all('--proto-path') };
  const out = a.value('--export-model');
  if (out) {
    const { inference, findings } = await inferMock(a.args[0], options);
    if (!a.has('--force') && await readFile(out, 'utf8').then(() => true, () => false)) throw new Error(`xoong mock: ${out} already exists. Use --force to replace it, or give another file.`);
    await writeFile(out, formatModel(inference.model));
    printFindings(findings);
    console.log(`${Object.keys(inference.model.entities).length} entities -> ${out}\n  next: xoong model ${out}, then xoong backend ${out}`);
    return;
  }
  const running = await startMock(a.args[0], { ...options, port: number('--port', '8787'), db: a.value('--db', '.xoong/mock.db'), reset: a.has('--reset'), rows: number('--rows', undefined), seed: number('--seed', '1') });
  printFindings(running.findings);
  const tables = Object.entries(running.seeded).map(([name, c]) => `${name} ${c.examples + c.generated} rows${c.examples ? ` (${c.examples} from the document)` : ''}${c.skipped ? `, ${c.skipped} skipped: ${c.error}` : ''}`);
  console.log(`xoong mock (development only: no authentication, any origin, data in ${running.db})\n  ${running.url}  live events: ${running.url}/_events\n  ${Object.keys(running.inference.model.entities).length} tables, ${running.inference.statics.length} operations answered from examples${running.modelFile ? `; model: ${running.modelFile}` : ''}${tables.length ? `\n  seeded: ${tables.join('; ')}` : ''}\n  make it yours: xoong mock ${a.args[0]} --export-model model.json`);
  process.on('SIGINT', () => running.close().then(() => process.exit(0)));
}
