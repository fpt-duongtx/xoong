import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sync, generateOpenApi } from '../src/index.js';
import { startBackend, assertNodeSqlite, STREAM_PATH } from '../src/backend.js';
import { checkBackend } from '../src/check-backend.js';

const model = {
  entities: {
    User: { fields: {
      name: { type: 'string', required: true, maxLength: 20 },
      email: { type: 'string', required: true, unique: true, maxLength: 120, format: 'email' },
      role: { type: 'string', required: true, enum: ['admin', 'member'], default: 'member' },
      active: { type: 'boolean', default: true },
      born: { type: 'date' },
      score: { type: 'number' },
    } },
    Event: { fields: { title: { type: 'string', required: true } } },
  },
};

const call = async (b, method, path, body) => {
  const res = await fetch(b.url + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  return { status: res.status, type: res.headers.get('content-type'), json: text ? JSON.parse(text) : undefined };
};

test('creates, reads, lists, updates and deletes a record, and answers the contract', async () => {
  const b = await startBackend(model, { port: 0, db: ':memory:' });
  try {
    const created = await call(b, 'POST', '/users', { name: 'Ada', email: 'ada@example.com' });
    assert.equal(created.status, 201);
    assert.deepEqual(created.json, { id: 1, name: 'Ada', email: 'ada@example.com', role: 'member', active: true, born: null, score: null });
    await call(b, 'POST', '/users', { name: 'Bob', email: 'bob@example.com', role: 'admin', active: false });
    assert.deepEqual((await call(b, 'GET', '/users/1')).json, created.json);

    const all = await call(b, 'GET', '/users');
    assert.equal(all.json.total, 2);
    assert.deepEqual(all.json.items.map((u) => u.name), ['Ada', 'Bob']);
    assert.deepEqual((await call(b, 'GET', '/users?sort=-name&limit=1')).json.items.map((u) => u.name), ['Bob']);
    assert.deepEqual((await call(b, 'GET', '/users?offset=1')).json.items.map((u) => u.name), ['Bob']);
    assert.deepEqual((await call(b, 'GET', '/users?role=admin')).json, { items: [(await call(b, 'GET', '/users/2')).json], total: 1 });
    assert.equal((await call(b, 'GET', '/users?active=false')).json.total, 1);

    const patched = await call(b, 'PATCH', '/users/1', { name: 'Ada L', score: 1.5 });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.name, 'Ada L');
    assert.equal(patched.json.score, 1.5);
    assert.equal(patched.json.email, 'ada@example.com');

    assert.equal((await call(b, 'DELETE', '/users/1')).status, 204);
    assert.equal((await call(b, 'GET', '/users/1')).status, 404);
    assert.equal((await call(b, 'DELETE', '/users/1')).status, 404);
    // an entity named Event does not collide with the live endpoint
    assert.equal((await call(b, 'POST', '/events', { title: 'x' })).status, 201);
  } finally { await b.close(); }
});

test('refuses what the model does not allow, with the field messages the contract asks for', async () => {
  const b = await startBackend(model, { port: 0, db: ':memory:' });
  try {
    const bad = await call(b, 'POST', '/users', { name: 'x'.repeat(21), email: 'nope', role: 'root', extra: 1 });
    assert.equal(bad.status, 422);
    assert.equal(bad.type, 'application/json; charset=utf-8');
    assert.deepEqual(Object.keys(bad.json.error.fields).sort(), ['email', 'extra', 'name', 'role']);
    assert.equal((await call(b, 'POST', '/users', {})).json.error.fields.name, 'is required');

    await call(b, 'POST', '/users', { name: 'A', email: 'a@example.com' });
    const dup = await call(b, 'POST', '/users', { name: 'B', email: 'a@example.com' });
    assert.equal(dup.status, 422);
    assert.deepEqual(dup.json.error.fields, { email: 'is already used' });

    assert.equal((await call(b, 'PATCH', '/users/1', { name: null })).status, 422);
    assert.equal((await call(b, 'GET', '/users?sort=nothing')).status, 400);
    assert.equal((await call(b, 'GET', '/users?limit=0')).status, 400);
    assert.equal((await call(b, 'GET', '/users?role=root')).status, 400);
    assert.equal((await call(b, 'GET', '/users/abc')).status, 404);
    assert.equal((await call(b, 'GET', '/nothing')).json.error.code, 'not_found');
    assert.equal((await call(b, 'PUT', '/users/1', {})).status, 405);
    const res = await fetch(b.url + '/users', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' });
    assert.equal(res.status, 400);
  } finally { await b.close(); }
});

test('passes xoong check-backend, including its live endpoint', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xo-backend-'));
  const b = await startBackend(model, { port: 0, db: ':memory:' });
  try {
    for (let i = 1; i <= 3; i++) await call(b, 'POST', '/users', { name: `U${i}`, email: `u${i}@example.com` });
    const spec = join(dir, 'openapi.json');
    await writeFile(spec, JSON.stringify(generateOpenApi(model)));
    const r = await sync(spec, { out: join(dir, 'out') });
    const { findings } = await checkBackend(b.url, { operations: r.operations, entities: r.entities }, { stream: STREAM_PATH });
    assert.deepEqual(findings.filter((f) => f.level === 'error'), []);
    assert.deepEqual(findings, []);
  } finally { await b.close(); await rm(dir, { recursive: true, force: true }); }
});

test('sends a patch event for a changed field and resync for a create or delete', async () => {
  const b = await startBackend(model, { port: 0, db: ':memory:' });
  const ctrl = new AbortController();
  try {
    await call(b, 'POST', '/users', { name: 'Ada', email: 'ada@example.com' });
    const res = await fetch(b.url + STREAM_PATH, { signal: ctrl.signal });
    assert.equal(res.headers.get('content-type'), 'text/event-stream');
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let seen = '';
    const until = async (re) => { while (!re.test(seen)) { const { value, done } = await reader.read(); if (done) break; seen += decoder.decode(value); } };
    await until(/connected/);
    await call(b, 'PATCH', '/users/1', { name: 'Ada L', role: 'member' });
    await call(b, 'POST', '/users', { name: 'B', email: 'b@example.com' });
    await call(b, 'DELETE', '/users/2');
    await until(/resync[\s\S]*resync/);
    const events = seen.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)));
    assert.deepEqual(events, [
      { type: 'patch', entity: 'User', id: '1', path: '/name', value: 'Ada L' },
      { type: 'resync' },
      { type: 'resync' },
    ]);
  } finally { ctrl.abort(); await b.close(); }
});

test('keeps its data in a file, and says what to do when the model grew', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xo-backend-'));
  const db = join(dir, 'sub', 'dev.db');
  try {
    let b = await startBackend(model, { port: 0, db });
    await call(b, 'POST', '/events', { title: 'kept' });
    await b.close();
    b = await startBackend(model, { port: 0, db });
    assert.equal((await call(b, 'GET', '/events')).json.items[0].title, 'kept');
    await b.close();

    // a simple new column is added in place and the data stays
    const grown = structuredClone(model);
    grown.entities.Event.fields.place = { type: 'string' };
    b = await startBackend(grown, { port: 0, db });
    assert.equal((await call(b, 'GET', '/events')).json.items[0].place, null);
    assert.equal((await call(b, 'POST', '/events', { title: 'two', place: 'Hue' })).status, 201);
    await b.close();

    // a required column with no default cannot be added to a table that has rows
    grown.entities.Event.fields.owner = { type: 'string', required: true };
    await assert.rejects(startBackend(grown, { port: 0, db }), (e) => /no column owner/.test(e.message) && /--reset/.test(e.fix));
    // a column the model dropped that would refuse every insert
    const dropped = structuredClone(model);
    dropped.entities.Event.fields = { note: { type: 'string' } };
    await assert.rejects(startBackend(dropped, { port: 0, db }), (e) => /required column title/.test(e.message));
    b = await startBackend(grown, { port: 0, db, reset: true });
    assert.equal((await call(b, 'GET', '/events')).json.total, 0);
    await b.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('tells an old Node what to do, and a busy port to take another', async () => {
  assert.throws(() => assertNodeSqlite('20.11.0'), (e) => /22\.13/.test(e.message) && /schema\.sqlite\.sql/.test(e.fix));
  assert.throws(() => assertNodeSqlite('22.12.9'), /22\.13/);
  assert.doesNotThrow(() => assertNodeSqlite('22.13.0'));
  assert.doesNotThrow(() => assertNodeSqlite('26.1.0'));
  const first = await startBackend(model, { port: 0, db: ':memory:' });
  try {
    await assert.rejects(startBackend(model, { port: first.port, db: ':memory:' }), (e) => /in use/.test(e.message) && /--port/.test(e.fix));
  } finally { await first.close(); }
});
