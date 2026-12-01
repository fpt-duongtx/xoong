import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDev } from '../src/dev.js';

const repo = new URL('../../..', import.meta.url).pathname;
const cleanup = [];
afterEach(async () => { await Promise.all(cleanup.splice(0).map((f) => f())); });

const model = (fields = {}) => ({ entities: { User: { fields: { name: { type: 'string', required: true, maxLength: 40 }, ...fields } } } });
const until = async (check, what) => {
  for (let i = 0; i < 100; i++) { try { if (await check()) return; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 100)); }
  throw new Error(`timed out waiting for ${what}`);
};
const post = (dev, body) => fetch(`${dev.url}/api/users`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function project(m = model()) {
  const root = await mkdtemp(join(tmpdir(), 'xoong-model-dev-'));
  await writeFile(join(root, 'index.html'), '<h1>app</h1>');
  await writeFile(join(root, 'model.json'), JSON.stringify(m));
  return root;
}

describe('xoong dev --model', () => {
  it('writes what the model makes, runs the backend behind /api, and follows the model file', async () => {
    const root = await project();
    const dev = await startDev({ root, resolveFrom: repo, port: 0, quiet: true, model: 'model.json', backendPort: 0, db: ':memory:' });
    cleanup.push(() => dev.close());

    const ops = JSON.parse(await readFile(join(root, '.xoong', 'operations.json'), 'utf8'));
    expect(Object.keys(ops.operations)).toContain('listUsers');
    expect((await post(dev, { name: 'Ada' })).status).toBe(201);
    expect((await (await fetch(`${dev.url}/api/users`)).json()).total).toBe(1);

    // a valid change: the new field is served, and the data stays
    await writeFile(join(root, 'model.json'), JSON.stringify(model({ nickname: { type: 'string' } })));
    await until(async () => (await post(dev, { name: 'Bob', nickname: 'b' })).status === 201, 'the backend to know the new field');
    const spec = JSON.parse(await readFile(join(root, 'generated', 'openapi.json'), 'utf8'));
    expect(Object.keys(spec.components.schemas.User.properties)).toContain('nickname');
    expect(JSON.parse(await readFile(join(root, '.xoong', 'operations.json'), 'utf8')).operations.createUser).toBeTruthy();
  }, 30000);

  it('keeps the last good model when the file is not valid', async () => {
    const root = await project();
    const dev = await startDev({ root, resolveFrom: repo, port: 0, quiet: true, model: 'model.json', backendPort: 0, db: ':memory:' });
    cleanup.push(() => dev.close());
    await writeFile(join(root, 'model.json'), '{ nope');
    await new Promise((r) => setTimeout(r, 1200));
    expect((await post(dev, { name: 'Ada' })).status).toBe(201);
  }, 30000);

  it('tells what to do when the model is wrong at the start', async () => {
    const root = await project({ entities: {} });
    await expect(startDev({ root, resolveFrom: repo, port: 0, quiet: true, model: 'model.json', backendPort: 0, db: ':memory:' })).rejects.toThrow(/no entities/);
  });
});
