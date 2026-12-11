// Golden tests of the converters (ADR-0018): for each format an input, the OpenAPI document it must give, and the findings.
// To accept a change on purpose: UPDATE_GOLDEN=1 npx vitest run packages/cli/test/convert-golden, then read the diff of the .json files.
import { test, expect } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertDescription, resolveImports, detectFormat } from '../src/convert/index.js';
import { analyze } from '../src/openapi.js';

const here = join(dirname(fileURLToPath(import.meta.url)), 'convert');
const CASES = [
  { format: 'postman', dir: 'postman', input: 'collection.json' },
  { format: 'har', dir: 'har', input: 'recording.har', hints: undefined },
  { format: 'har', dir: 'har', input: 'recording.har', name: 'hinted', hints: { paths: { '/users/me': '/users/{id}', '/users/{userId}/orders/{orderId}': '/users/{userId}/orders/{orderId}' }, operationIds: { getUsersById: 'getUser', 'POST /users': 'createUser' } }, origin: 'https://api.example.com' },
  { format: 'proto', dir: 'proto', input: 'shop.proto' },
];

for (const c of CASES) {
  const label = `${c.format}${c.name ? ` (${c.name})` : ''}: ${c.input}`;
  test(`golden ${label}`, async () => {
    const file = join(here, c.dir, c.input);
    const text = await readFile(file, 'utf8');
    const imports = c.format === 'proto' ? await resolveImports(text, file, []) : {};
    const result = convertDescription(text, { filename: basename(file), source: basename(file), origin: c.origin, hints: c.hints, imports });
    expect(result.format).toBe(c.format);
    expect(detectFormat(text, basename(file))).toBe(c.format);
    const stem = join(here, c.dir, c.name ? `expected.${c.name}` : 'expected');
    const actual = { openapi: JSON.stringify(result.document, null, 2) + '\n', findings: JSON.stringify(result.problems, null, 2) + '\n' };
    if (process.env.UPDATE_GOLDEN) { await writeFile(`${stem}.openapi.json`, actual.openapi); await writeFile(`${stem}.findings.json`, actual.findings); }
    expect(actual.openapi).toBe(await readFile(`${stem}.openapi.json`, 'utf8'));
    expect(actual.findings).toBe(await readFile(`${stem}.findings.json`, 'utf8'));
    // whatever the converter writes, the rest of xoong must read it without an error
    const a = analyze(result.document);
    expect(a.problems.filter((p) => p.level === 'error')).toEqual([]);
    expect(Object.keys(a.operations).length).toBeGreaterThan(0);
  });
}
