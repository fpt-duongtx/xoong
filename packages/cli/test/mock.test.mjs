import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { startMock, inferMock, describeMock } from '../src/mock.js';
import { fieldValue } from '../src/mock-sample.js';
import { sync } from '../src/commands.js';
import { checkBackend } from '../src/check-backend.js';
import { shop } from './mock/shop.mjs';

const run = promisify(execFile);
const cli = new URL('../src/cli.js', import.meta.url).pathname;
const convertDir = new URL('./convert/', import.meta.url).pathname;
const cleanup = [];
afterEach(async () => { await Promise.all(cleanup.splice(0).map((f) => f())); });

async function project(document = shop()) {
  const dir = await mkdtemp(join(tmpdir(), 'xoong-mock-'));
  await writeFile(join(dir, 'shop.json'), JSON.stringify(document));
  return dir;
}
const mock = async (source, options = {}) => {
  const m = await startMock(source, { port: 0, quiet: true, ...options });
  cleanup.push(() => m.close());
  return m;
};
const api = (m) => async (path, init) => {
  const res = await fetch(m.url + path, { ...init, ...(init?.body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) } : {}) });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
};
/** The rows of a table without what the database stamps at the moment it creates them. */
const rowsOf = async (m, path) => (await api(m)(`${path}?limit=100`)).json.items.map(({ createdAt, updatedAt, ...row }) => row);

describe('xoong mock: the seed', () => {
  it('starts with the examples of the document, then generated rows, and the same seed gives the same rows', async () => {
    const dir = await project();
    const a = await mock(join(dir, 'shop.json'), { db: ':memory:' });
    expect(a.seeded.Category).toEqual({ examples: 2, generated: 0, skipped: 0 }); // the document shows two: they are all there is
    expect(a.seeded.Product).toEqual({ examples: 0, generated: 10, skipped: 0 });
    expect(await rowsOf(a, '/categories')).toEqual([{ id: 1, name: 'Hats' }, { id: 2, name: 'Shoes' }]);
    const products = await rowsOf(a, '/products');
    expect(products).toHaveLength(10);
    expect(products[0]).toMatchObject({ id: 1, name: 'Product 1', sku: 'SKU-1001' });
    expect(products.every((p) => [1, 2].includes(p.categoryId))).toBe(true); // a reference points at a row that exists
    expect(products.every((p) => ['draft', 'active', 'archived'].includes(p.status))).toBe(true);

    const same = await mock(join(dir, 'shop.json'), { db: ':memory:' });
    expect(await rowsOf(same, '/products')).toEqual(products);
    const other = await mock(join(dir, 'shop.json'), { db: ':memory:', seed: 7 });
    expect(await rowsOf(other, '/products')).not.toEqual(products);
    expect((await rowsOf(other, '/products'))).toHaveLength(10);
  });

  it('--rows tops a table up to that many, and counts the examples in it', async () => {
    const dir = await project();
    const m = await mock(join(dir, 'shop.json'), { db: ':memory:', rows: 5 });
    expect(m.seeded.Category).toEqual({ examples: 2, generated: 3, skipped: 0 });
    expect((await rowsOf(m, '/categories')).map((r) => r.name).slice(0, 2)).toEqual(['Hats', 'Shoes']);
    expect(await rowsOf(m, '/products')).toHaveLength(5);
  });

  it('seeds from the recorded responses of a HAR file, and of a Postman collection', async () => {
    const har = await mock(join(convertDir, 'har/recording.har'), { db: ':memory:' });
    expect(har.seeded.User.examples).toBe(5);
    expect(har.seeded.User.generated).toBe(0);
    const users = await rowsOf(har, '/users');
    expect(users).toHaveLength(5);
    expect(users.every((u) => /@/.test(u.email))).toBe(true);
    const postman = await mock(join(convertDir, 'postman/collection.json'), { db: ':memory:' });
    expect(postman.seeded.Product).toEqual({ examples: 3, generated: 0, skipped: 0 });
  });

  it('keeps no recorded value in the converted document of xoong sync (only the mock reads them)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xoong-mock-sync-'));
    await sync(join(convertDir, 'har/recording.har'), { out: dir });
    expect(await readFile(join(dir, 'openapi.json'), 'utf8')).not.toContain('"examples"');
  });

  it('generates a value that fits the field: unique, short enough, in the enum, and the same for the same place', () => {
    const f = (field, name, index, entity = 'Thing', seed = 1) => fieldValue(field, { entity, name, index, seed });
    expect(new Set([0, 1, 2, 3, 4].map((i) => f({ type: 'string', unique: true }, 'code', i))).size).toBe(5);
    expect(new Set([0, 1, 2].map((i) => f({ type: 'string', format: 'email', unique: true }, 'email', i))).size).toBe(3);
    expect(f({ type: 'string', maxLength: 5 }, 'title', 3).length).toBeLessThanOrEqual(5);
    expect(f({ type: 'string', maxLength: 3, unique: true }, 'name', 11)).toMatch(/12$/);
    expect(['a', 'b']).toContain(f({ type: 'string', enum: ['a', 'b'] }, 'kind', 3));
    expect(f({ type: 'string' }, 'name', 2, 'User')).toBe('Jordan Lee');
    expect(f({ type: 'date' }, 'born', 0)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(f({ type: 'uuid' }, 'ref', 0)).toMatch(/^[0-9a-f-]{36}$/);
    expect(f({ type: 'integer' }, 'age', 4)).toBe(f({ type: 'integer' }, 'age', 4));
    expect(f({ type: 'integer' }, 'age', 4, 'Thing', 2)).not.toBe(f({ type: 'integer' }, 'age', 4, 'Thing', 1));
  });
});

describe('xoong mock: the data lives in a database you own', () => {
  it('a create, an edit and a delete change the data, and the change is still there after a restart', async () => {
    const dir = await project();
    const db = join(dir, '.xoong', 'mock.db');
    const first = await mock(join(dir, 'shop.json'), { db });
    const call = api(first);
    const made = await call('/products', { method: 'POST', body: { name: 'Scarf', price: 9.5, status: 'active', categoryId: 2 } });
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ id: 11, name: 'Scarf', categoryId: 2 });
    expect((await call('/products/11', { method: 'PATCH', body: { price: 12 } })).json.price).toBe(12);
    expect((await call('/products/1', { method: 'DELETE' })).status).toBe(204);
    expect((await call('/products/1')).status).toBe(404);
    expect((await call('/products', { method: 'POST', body: { name: 'x' } })).status).toBe(422); // the contract's validation
    expect((await call('/products?status=active&limit=2')).json.items.every((p) => p.status === 'active')).toBe(true);
    await first.close();

    const again = await startMock(join(dir, 'shop.json'), { port: 0, quiet: true, db });
    cleanup.push(() => again.close());
    expect(again.seeded).toEqual({}); // an existing database is not filled again
    const list = (await api(again)('/products?limit=100')).json;
    expect(list.total).toBe(10);
    expect(list.items.find((p) => p.id === 11)).toMatchObject({ name: 'Scarf', price: 12 });
    expect(list.items.some((p) => p.id === 1)).toBe(false);
    expect(JSON.parse(await readFile(join(dir, '.xoong', 'mock.model.json'), 'utf8')).entities.Product.fields.name).toEqual({ type: 'string', required: true });
    await again.close();

    const reset = await startMock(join(dir, 'shop.json'), { port: 0, quiet: true, db, reset: true });
    cleanup.push(() => reset.close());
    expect((await api(reset)('/products?limit=100')).json.total).toBe(10);
    expect((await api(reset)('/products/1')).status).toBe(200); // made again from the document
  });

  it('answers the operations that are not a table\'s from the document, and a PUT is an edit', async () => {
    const dir = await project();
    const m = await mock(join(dir, 'shop.json'), { db: ':memory:' });
    const call = api(m);
    expect((await call('/reports/sales')).json).toEqual({ total: 1.5, days: [1, 2, 3] });
    expect((await call('/products/1/archive', { method: 'POST' })).json).toMatchObject({ name: expect.any(String) }); // the sample of its response; the product is not changed
    expect((await call('/products/1')).json.status).not.toBe(undefined);
    const put = await call('/products/2', { method: 'PUT', body: { name: 'Renamed' } });
    expect(put.status).toBe(200);
    expect(put.json.name).toBe('Renamed');
    expect((await call('/nothing')).status).toBe(404);
    const status = describeMock(m.inference, m.findings, { db: ':memory:' });
    expect(status.staticOperations.map((s) => s.call)).toEqual(['POST /products/{id}/archive', 'GET /reports/sales']);
    expect(status.entities.map((e) => [e.name, e.path, e.writes])).toEqual([['Category', '/categories', ['create', 'delete']], ['Product', '/products', ['create', 'update', 'delete']]]);
  });

  it('a hint turns an operation into a named write that changes the database', async () => {
    const dir = await project();
    const m = await mock(join(dir, 'shop.json'), { db: ':memory:', hints: { mock: { archiveProduct: { set: { status: 'archived' } } } } });
    const call = api(m);
    expect((await call('/products/3/archive', { method: 'POST' })).json).toMatchObject({ id: 3, status: 'archived' });
    expect((await call('/products/3')).json.status).toBe('archived');
  });

  it('is the development backend: xoong check-backend passes against it', async () => {
    const dir = await project();
    const m = await mock(join(dir, 'shop.json'), { db: ':memory:' });
    const analysis = await sync(join(dir, 'shop.json'), { out: join(dir, '.xoong') });
    const table = JSON.parse(await readFile(join(dir, '.xoong', 'operations.json'), 'utf8'));
    const { findings, checked } = await checkBackend(m.url, table);
    expect(findings.filter((f) => f.level === 'error')).toEqual([]);
    expect(checked).toBeGreaterThan(0);
    expect(Object.keys(analysis.entities)).toEqual(['Category', 'Product']);
  });

  it('reload() follows a changed document: a new column is served, the data stays, and a document that cannot be read keeps the last one', async () => {
    const dir = await project();
    const m = await mock(join(dir, 'shop.json'), { db: join(dir, '.xoong', 'mock.db') });
    const call = api(m);
    await call('/categories', { method: 'POST', body: { name: 'Bags' } });
    const changed = shop();
    changed.components.schemas.Category.properties.note = { type: 'string' };
    changed.components.schemas.Product.properties.weight = { type: 'number' };
    await writeFile(join(dir, 'shop.json'), JSON.stringify(changed));
    expect(await m.reload()).toBeNull();
    expect((await call('/categories', { method: 'POST', body: { name: 'Belts', note: 'new' } })).json.note).toBe('new');
    expect((await call('/categories?limit=100')).json.total).toBe(4); // the two examples, Bags and Belts: not seeded again
    await writeFile(join(dir, 'shop.json'), '{ not json');
    expect(await m.reload()).toMatch(/not recognised/);
    expect((await call('/categories?limit=100')).json.total).toBe(4); // still running on the last good model
  });

  it('says why when the document gives no table at all', async () => {
    const dir = await project({ openapi: '3.0.3', info: { title: 't', version: '1' }, paths: { '/ping': { get: { responses: { 200: { description: 'ok' } } } } } });
    await expect(startMock(join(dir, 'shop.json'), { port: 0, quiet: true, db: ':memory:' })).rejects.toThrow(/no table could be inferred/);
  });

  it('infers from a folder of files, and mock_status-style findings carry their codes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xoong-mock-dir-'));
    const doc = shop();
    await writeFile(join(dir, 'openapi.json'), JSON.stringify({ ...doc, components: { schemas: { Category: { $ref: './category.json' }, Product: doc.components.schemas.Product } } }));
    await writeFile(join(dir, 'category.json'), JSON.stringify(shop().components.schemas.Category));
    const { inference, findings, files } = await inferMock(dir);
    expect(Object.keys(inference.model.entities)).toEqual(['Category', 'Product']);
    expect(files.map((f) => f.split('/').pop())).toEqual(['openapi.json', 'category.json']);
    expect([...new Set(findings.map((f) => f.code))].sort()).toEqual(['XO195', 'XO196']);
  });
});

describe('xoong mock on the command line', () => {
  it('--export-model writes the inferred model as the project\'s own, prints the findings, and refuses to overwrite without --force', async () => {
    const dir = await project();
    const out = join(dir, 'model.json');
    const first = await run('node', [cli, 'mock', join(dir, 'shop.json'), '--export-model', out]);
    expect(first.stdout).toMatch(/2 entities -> /);
    expect(first.stdout).toMatch(/XO195/);
    const model = JSON.parse(await readFile(out, 'utf8'));
    expect(Object.keys(model.entities)).toEqual(['Category', 'Product']);
    await expect(run('node', [cli, 'mock', join(dir, 'shop.json'), '--export-model', out])).rejects.toMatchObject({ stderr: expect.stringMatching(/already exists/) });
    await run('node', [cli, 'mock', join(dir, 'shop.json'), '--export-model', out, '--force']);
    // it is an ordinary model now: xoong model reads it
    await run('node', [cli, 'model', out, '--out', join(dir, 'generated')]);
    expect(JSON.parse(await readFile(join(dir, 'generated', 'openapi.json'), 'utf8')).paths['/products']).toBeDefined();
  });

  it('refuses an option that does not exist and a --rows that is not a number', async () => {
    const dir = await project();
    await expect(run('node', [cli, 'mock', join(dir, 'shop.json'), '--rowz', '3'])).rejects.toMatchObject({ stderr: expect.stringMatching(/unknown option --rowz/) });
    await expect(run('node', [cli, 'mock', join(dir, 'shop.json'), '--rows', 'many', '--db', ':memory:'])).rejects.toMatchObject({ stderr: expect.stringMatching(/--rows must be a whole number/) });
  });
});
