import { test } from 'vitest';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackendHandler, createMemoryStore, createSqliteStore } from '../src/backend-handler.js';
import { openDatabase, startBackend } from '../src/backend.js';
import { generateOpenApi } from '../src/model-generate.js';

const model = {
  entities: {
    Member: { fields: { name: { type: 'string', required: true } } },
    Post: { fields: {
      title: { type: 'string', required: true },
      authorId: { type: 'ref', to: 'Member', onDelete: 'set null' },
      editorId: { type: 'ref', to: 'Member', onDelete: 'set null' },
    } },
    Folder: { fields: { name: { type: 'string', required: true } } },
    Doc: { fields: { folderId: { type: 'ref', to: 'Folder', onDelete: 'cascade' }, name: { type: 'string' } } },
    Tag: { fields: {
      folderId: { type: 'ref', to: 'Folder', onDelete: 'set null' },
      docId: { type: 'ref', to: 'Doc', onDelete: 'set null' },
    } },
    Route: { key: ['host', 'path'], fields: { host: { type: 'string', required: true }, path: { type: 'string', required: true } } },
    Item: {
      fields: {
        slug: { type: 'string', required: true, unique: true },
        n: { type: 'string' },
        active: { type: 'boolean', default: true },
        meta: { type: 'object', fields: { lang: { type: 'string', required: true, default: 'en' }, note: { type: 'string' } } },
      },
      actions: { copy: { copy: { slug: '{slug}-copy' } } },
      bulk: { moveSlug: { set: { slug: '{n}' } }, purge: { delete: true } },
    },
    Code: { key: 'code', fields: { code: { type: 'integer', required: true }, label: { type: 'string' } } },
    Node: { fields: { name: { type: 'string' }, parentId: { type: 'ref', to: 'Node', onDelete: 'cascade' } }, bulk: { purge: { delete: true } } },
  },
};

const stores = {
  memory: () => ({ store: createMemoryStore(model), close: () => {} }),
  sqlite: async (dir) => {
    const db = await openDatabase(model, join(dir, 'r.db'));
    return { store: createSqliteStore(model, db), close: () => db.close(), db };
  },
};

async function each(run) {
  const dir = await mkdtemp(join(tmpdir(), 'xoong-review-'));
  try {
    for (const [name, make] of Object.entries(stores)) {
      const made = await make(dir);
      const handle = createBackendHandler(model, made.store);
      try { await run(handle, name, made); } finally { made.close(); }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}

const send = async (handle, method, path, body) => {
  const res = await handle(new Request(`http://x${path}`, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }));
  const text = res ? await res.text() : null;
  return { status: res?.status ?? null, json: text ? JSON.parse(text) : undefined };
};

test('set null applies to every reference of a deleted record, in memory and SQLite', () => each(async (handle, name) => {
  await send(handle, 'POST', '/members', { name: 'Ada' });
  const post = (await send(handle, 'POST', '/posts', { title: 'T', authorId: 1, editorId: 1 })).json;
  assert.equal((await send(handle, 'DELETE', '/members/1')).status, 204, name);
  const after = (await send(handle, 'GET', `/posts/${post.id}`)).json;
  assert.equal(after.authorId, null, name);
  assert.equal(after.editorId, null, name);
}));

test('a cascade and a set null that reach the same record in one delete do not restore a stale row', () => each(async (handle, name) => {
  await send(handle, 'POST', '/folders', { name: 'F' });
  await send(handle, 'POST', '/docs', { folderId: 1, name: 'D' });
  await send(handle, 'POST', '/tags', { folderId: 1, docId: 1 });
  assert.equal((await send(handle, 'DELETE', '/folders/1')).status, 204, name);
  const tag = (await send(handle, 'GET', '/tags/1')).json;
  assert.equal(tag.docId, null, name);
  assert.equal(tag.folderId, null, name);
  assert.equal((await send(handle, 'GET', '/docs/1')).status, 404, name);
}));

test('composite keys keep a "/" inside a part apart from the separator, in memory and SQLite', () => each(async (handle, name) => {
  await send(handle, 'POST', '/routes', { host: 'a.com', path: 'x' });
  await send(handle, 'POST', '/routes', { host: 'a.com/x', path: 'y' });
  await send(handle, 'POST', '/routes', { host: 'a.com', path: '/x/y' });
  assert.equal((await send(handle, 'GET', '/routes/a.com/%2Fx%2Fy')).json.path, '/x/y', name);
  assert.equal((await send(handle, 'GET', '/routes/a.com%2Fx/y')).json.path, 'y', name);
  assert.equal((await send(handle, 'DELETE', '/routes/a.com/%2Fx%2Fy')).status, 204, name);
  assert.equal((await send(handle, 'GET', '/routes/a.com/%2Fx%2Fy')).status, 404, name);
  assert.equal((await send(handle, 'GET', '/routes/a.com/x')).json.host, 'a.com', name);
  assert.equal((await send(handle, 'POST', '/routes', { host: 'a.com', path: '' })).status, 422, name);
}));

test('a bulk write cannot swap a unique value between two of its records, the same way in both stores', () => each(async (handle, name) => {
  await send(handle, 'POST', '/items', { slug: 'a', n: 'b' });
  await send(handle, 'POST', '/items', { slug: 'b', n: 'a' });
  const swap = await send(handle, 'POST', '/items/bulk/move-slug', { ids: [1, 2] });
  assert.equal(swap.status, 422, name);
  assert.equal((await send(handle, 'GET', '/items/1')).json.slug, 'a', name);
}));

test('bulk: the same record named twice is one record, and a record a cascade already removed is not an error', () => each(async (handle, name) => {
  await send(handle, 'POST', '/items', { slug: 'x' });
  const twice = await send(handle, 'POST', '/items/bulk/purge', { ids: [1, '1'] });
  assert.equal(twice.status, 204, name);
  assert.equal((await send(handle, 'GET', '/items/1')).status, 404, name);

  const root = (await send(handle, 'POST', '/nodes', { name: 'root' })).json;
  const child = (await send(handle, 'POST', '/nodes', { name: 'child', parentId: root.id })).json;
  assert.equal((await send(handle, 'POST', '/nodes/bulk/purge', { ids: [root.id, child.id] })).status, 204, name);
  assert.equal((await send(handle, 'GET', '/nodes')).json.total, 0, name);
  assert.equal(await send(handle, 'POST', '/nodes/bulk/none', { ids: [2] }).then((r) => r.status), null, 'an unknown bulk name is not handled here');
}));

test('a boolean filter takes only true or false, not a property of the object', () => each(async (handle, name) => {
  await send(handle, 'POST', '/items', { slug: 'q' });
  assert.equal((await send(handle, 'GET', '/items?active=toString')).status, 400, name);
  assert.equal((await send(handle, 'GET', '/items?active=true')).json.total, 1, name);
}));

test('an integer natural key is a whole number above 0, as a reference to it is', () => each(async (handle, name) => {
  const zero = await send(handle, 'POST', '/codes', { code: 0 });
  assert.equal(zero.status, 422, name);
  assert.equal(zero.json.errors[0].pointer, '#/code', name);
  assert.equal((await send(handle, 'POST', '/codes', { code: 3, label: 'three' })).status, 201, name);
  assert.equal((await send(handle, 'GET', '/codes/3')).json.label, 'three', name);
}));

test('object fields fill the defaults of their own fields, nested or not', () => each(async (handle, name) => {
  const created = await send(handle, 'POST', '/items', { slug: 'd', meta: {} });
  assert.equal(created.status, 201, name);
  assert.equal(created.json.meta.lang, 'en', name);
}));

test('a hook that throws an AggregateError gets a 500 problem, not a crash', () => each(async (_handle, name, made) => {
  const handle = createBackendHandler(model, made.store, {
    hooks: { beforeWrite: () => { throw new AggregateError([new Error('ECONNREFUSED')], 'db down'); } },
  });
  const res = await send(handle, 'POST', '/items', { slug: 'z' });
  assert.equal(res.status, 500, name);
  assert.equal(res.json.status, 500, name);
}));

test('a body with no Content-Length is refused past 1 MB while it streams', async () => {
  const handle = createBackendHandler(model, createMemoryStore(model));
  const chunk = new Uint8Array(256 * 1024).fill(120);
  const stream = new ReadableStream({ pull(controller) { if (this.n === undefined) this.n = 0; if (this.n++ < 8) controller.enqueue(chunk); else controller.close(); } });
  const res = await handle(new Request('http://x/items', { method: 'POST', headers: { 'content-type': 'application/json' }, body: stream, duplex: 'half' }));
  assert.equal(res.status, 413);
  assert.equal((await res.json()).title, 'Content Too Large');
});

test('the development server answers a malformed Host header with 400 and keeps running', async () => {
  const b = await startBackend(model, { port: 0, db: ':memory:' });
  try {
    const status = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: b.port, path: '/items', headers: { host: 'bad host[' } }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
      req.end();
    });
    assert.equal(status, 400);
    assert.equal((await fetch(`${b.url}/items`)).status, 200);
  } finally { await b.close(); }
});

test('a transaction that cannot begin leaves the store usable for the next one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xoong-tx-'));
  const db = await openDatabase(model, join(dir, 't.db'));
  try {
    const store = createSqliteStore(model, db);
    db.exec('BEGIN');
    await assert.rejects(store.transaction(async () => {}));
    db.exec('ROLLBACK');
    await assert.rejects(store.transaction(async () => { store.insert('Member', { name: 'lost' }); throw new Error('stop'); }));
    assert.deepEqual(store.list('Member'), []);
    await store.transaction(async () => { store.insert('Member', { name: 'kept' }); });
    assert.equal(store.list('Member').length, 1);
  } finally { db.close(); await rm(dir, { recursive: true, force: true }); }
});

test('a reference to a keyed entity is migrated to the key column, not to id', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xoong-migrate-'));
  const file = join(dir, 'm.db');
  const before = { entities: { Code: { key: 'code', fields: { code: { type: 'string', required: true } } }, Item: { fields: { name: { type: 'string' } } } } };
  const after = { entities: { ...before.entities, Item: { fields: { name: { type: 'string' }, code: { type: 'ref', to: 'Code', onDelete: 'set null' } } } } };
  try {
    (await openDatabase(before, file)).close();
    const db = await openDatabase(after, file);
    const fk = db.prepare('PRAGMA foreign_key_list("items")').all();
    assert.equal(fk.length, 1);
    assert.equal(fk[0].table, 'codes');
    assert.equal(fk[0].to, 'code');
    db.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('the OpenAPI body of a named write types a nested {body.a.b} as an object', () => {
  const doc = generateOpenApi({
    entities: { Note: { fields: { text: { type: 'string' }, meta: { type: 'object', fields: { note: { type: 'string' } } } }, actions: { annotate: { set: { text: '{body.meta.note}' } } } } },
  });
  const schema = Object.values(doc.paths).flatMap((p) => Object.values(p)).map((o) => o.requestBody?.content?.['application/json']?.schema).find((s) => s?.properties?.meta);
  assert.ok(schema, 'a request body with meta');
  assert.equal(schema.properties.meta.type, 'object');
  assert.equal(schema.properties.meta.properties.note.type, 'string');
  assert.deepEqual(schema.required, ['meta']);
});

test('a listener that throws after the commit does not fail the write, and does not undo it (with or without a store transaction)', () => each(async (_handle, name, made) => {
  const { transaction, ...plain } = made.store;
  const log = console.error;
  console.error = () => {};
  try {
    for (const [kind, store] of [['with transaction', made.store], ['without', plain]]) {
      const handle = createBackendHandler(model, store, { onEvent: () => { throw new Error('listener broke'); } });
      const slug = `l-${kind.length}`;
      const res = await send(handle, 'POST', '/items', { slug });
      assert.equal(res.status, 201, `${name} ${kind}`);
      assert.equal((await send(handle, 'GET', `/items/${res.json.id}`)).status, 200, `${name} ${kind}`);
    }
  } finally { console.error = log; }
}));

test('a hook error with a 5xx status does not send its message to the client', () => each(async (_handle, name, made) => {
  const handle = createBackendHandler(model, made.store, {
    hooks: { beforeWrite: () => { throw Object.assign(new Error('password=hunter2 host 10.0.0.5'), { status: 502 }); } },
  });
  const log = console.error;
  console.error = () => {};
  try {
    const res = await send(handle, 'POST', '/items', { slug: 'q' });
    assert.equal(res.status, 502, name);
    assert.ok(!JSON.stringify(res.json).includes('hunter2'), name);
  } finally { console.error = log; }
}));
