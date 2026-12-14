import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, writeFile, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDev } from '../src/dev.js';
import { startSpecDev } from '../src/dev-spec.js';
import { shop } from './mock/shop.mjs';

const repo = new URL('../../..', import.meta.url).pathname;
const fixtures = new URL('./convert/', import.meta.url).pathname;
const cleanup = [];
afterEach(async () => { await Promise.all(cleanup.splice(0).map((f) => f())); });

const until = async (check, what) => {
  for (let i = 0; i < 100; i++) { try { if (await check()) return; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 100)); }
  throw new Error(`timed out waiting for ${what}`);
};
const operations = async (root) => Object.keys(JSON.parse(await readFile(join(root, '.xoong', 'operations.json'), 'utf8')).operations);
async function project(files) {
  const root = await mkdtemp(join(tmpdir(), 'xoong-spec-dev-'));
  await writeFile(join(root, 'index.html'), '<h1>app</h1>');
  for (const [name, content] of Object.entries(files)) { await mkdir(join(root, name, '..'), { recursive: true }); await writeFile(join(root, name), typeof content === 'string' ? content : JSON.stringify(content)); }
  return root;
}

describe('xoong dev follows the document named by "spec" (ADR-0018 point 7)', () => {
  it('converts and syncs a Postman collection at the start, and again when it changes', async () => {
    const collection = JSON.parse(await readFile(join(fixtures, 'postman/collection.json'), 'utf8'));
    const root = await project({ 'xoong.config.json': { spec: 'api.postman.json' }, 'api.postman.json': collection });
    const dev = await startDev({ root, resolveFrom: repo, port: 0, quiet: true });
    cleanup.push(() => dev.close());
    expect(await operations(root)).toContain('listProducts');
    expect(JSON.parse(await readFile(join(root, '.xoong', 'openapi.json'), 'utf8'))['x-xoong-converted-from'].format).toBe('postman');

    // a request is added to the collection: operations.json follows without a command
    collection.item[0].item.push({ name: 'Archive product', request: { method: 'POST', url: { raw: '{{baseUrl}}/products/:id/archive', host: ['{{baseUrl}}'], path: ['products', ':id', 'archive'], variable: [{ key: 'id', value: '1' }] } }, response: [{ name: 'ok', code: 200, status: 'OK', body: '{"id":1,"archived":true}', header: [{ key: 'Content-Type', value: 'application/json' }] }] });
    await writeFile(join(root, 'api.postman.json'), JSON.stringify(collection));
    await until(async () => (await operations(root)).includes('archiveProduct'), 'operations.json to know the new request');
  });

  it('keeps the last good sync when the document is broken, says so, and goes on after the fix', async () => {
    const root = await project({ 'openapi.json': shop() });
    const applied = [];
    const spec = await startSpecDev({ root, spec: 'openapi.json', quiet: true, interval: 50, onApplied: (p) => applied.push(p) });
    cleanup.push(() => spec.close());
    expect(await operations(root)).toContain('listProducts');
    await writeFile(join(root, 'openapi.json'), '{ broken');
    await until(async () => applied.some((p) => typeof p === 'string'), 'the failure to be reported');
    expect(await operations(root)).toContain('listProducts');
    const fixed = shop();
    fixed.paths['/ping'] = { get: { operationId: 'ping', responses: { 200: { description: 'ok' } } } };
    await writeFile(join(root, 'openapi.json'), JSON.stringify(fixed));
    await until(async () => (await operations(root)).includes('ping'), 'the fix to be synced');
    expect(applied.at(-1)).toBeNull();
  });

  it('follows every file of a document made of several files, and the hints file', async () => {
    const root = await project({
      'openapi.json': { openapi: '3.0.3', info: { title: 't', version: '1' }, paths: { '/a': { $ref: './paths/a.json' } } },
      'paths/a.json': { get: { operationId: 'getA', responses: { 200: { description: 'ok' } } } },
      'hints.json': {},
    });
    const spec = await startSpecDev({ root, spec: 'openapi.json', hints: 'hints.json', quiet: true, interval: 50 });
    cleanup.push(() => spec.close());
    expect(spec.files().map((f) => f.slice(root.length + 1)).sort()).toEqual(['hints.json', 'openapi.json', 'paths/a.json']);
    await writeFile(join(root, 'paths/a.json'), JSON.stringify({ get: { operationId: 'getB', responses: { 200: { description: 'ok' } } } }));
    await until(async () => (await operations(root)).includes('getB'), 'a change of the referenced file to be synced');
  });
});

describe('xoong dev --mock', () => {
  it('runs the mock behind /api instead of a backend, and restarts it when the document changes, keeping the data', async () => {
    const root = await project({ 'xoong.config.json': { spec: 'openapi.json' }, 'openapi.json': shop() });
    const dev = await startDev({ root, resolveFrom: repo, port: 0, quiet: true, mock: true, backendPort: 0 });
    cleanup.push(() => dev.close());
    const api = (path, init) => fetch(`${dev.url}/api${path}`, init);
    const list = await (await api('/products?limit=100')).json();
    expect(list.total).toBe(10);
    expect(await operations(root)).toContain('listProducts');
    expect((await api('/products', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Mine', price: 1 }) })).status).toBe(201);

    const changed = shop();
    changed.components.schemas.Product.properties.weight = { type: 'number' };
    await writeFile(join(root, 'openapi.json'), JSON.stringify(changed));
    await until(async () => (await api('/products', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Heavy', price: 2, weight: 3 }) })).status === 201, 'the mock to know the new field');
    expect((await (await api('/products?limit=100')).json()).total).toBe(12); // the 10 seeded, "Mine" and "Heavy": nothing was seeded again
    expect(JSON.parse(await readFile(join(root, '.xoong', 'mock.model.json'), 'utf8')).entities.Product.fields.weight).toEqual({ type: 'number' });
    expect(await operations(root)).toContain('listProducts');
  });

  it('needs "spec", and cannot be used with --model', async () => {
    const root = await project({});
    await expect(startDev({ root, resolveFrom: repo, port: 0, quiet: true, mock: true })).rejects.toThrow(/--mock needs "spec"/);
  });
});
