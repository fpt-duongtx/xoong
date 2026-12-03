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

const fieldErrors = (json) => Object.fromEntries((json.errors ?? []).map((e) => [e.pointer, e.detail]));

test('refuses what the model does not allow, with the field messages the contract asks for', async () => {
  const b = await startBackend(model, { port: 0, db: ':memory:' });
  try {
    const bad = await call(b, 'POST', '/users', { name: 'x'.repeat(21), email: 'nope', role: 'root', extra: 1 });
    assert.equal(bad.status, 422);
    assert.equal(bad.type, 'application/problem+json; charset=utf-8');
    assert.deepEqual(Object.keys(fieldErrors(bad.json)).sort(), ['#/email', '#/extra', '#/name', '#/role']);
    assert.equal(fieldErrors((await call(b, 'POST', '/users', {})).json)['#/name'], 'is required');

    await call(b, 'POST', '/users', { name: 'A', email: 'a@example.com' });
    const dup = await call(b, 'POST', '/users', { name: 'B', email: 'a@example.com' });
    assert.equal(dup.status, 422);
    assert.deepEqual(dup.json.errors, [{ pointer: '#/email', detail: 'is already used' }]);

    assert.equal((await call(b, 'PATCH', '/users/1', { name: null })).status, 422);
    assert.equal((await call(b, 'GET', '/users?sort=nothing')).status, 400);
    assert.equal((await call(b, 'GET', '/users?limit=0')).status, 400);
    assert.equal((await call(b, 'GET', '/users?role=root')).status, 400);
    assert.equal((await call(b, 'GET', '/users/abc')).status, 404);
    assert.equal((await call(b, 'GET', '/nothing')).json.status, 404);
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

const blog = {
  entities: {
    Member: { id: 'uuid', fields: { name: { type: 'string', required: true, maxLength: 40 }, prefs: { type: 'json' } } },
    Post: { fields: {
      title: { type: 'string', required: true },
      authorId: { type: 'ref', to: 'Member', required: true, onDelete: 'restrict' },
      editorId: { type: 'ref', to: 'Member', onDelete: 'set null' },
    } },
  },
};

test('uuid ids, json values and references work, and a reference to nothing is a field message', async () => {
  const b = await startBackend(blog, { port: 0, db: ':memory:' });
  try {
    const ada = await call(b, 'POST', '/members', { name: 'Ada', prefs: { theme: 'dark', tags: ['a', 1, null] } });
    assert.equal(ada.status, 201);
    assert.match(ada.json.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.deepEqual(ada.json.prefs, { theme: 'dark', tags: ['a', 1, null] });
    assert.deepEqual((await call(b, 'GET', `/members/${ada.json.id}`)).json, ada.json);
    assert.equal((await call(b, 'GET', '/members/42')).status, 404, 'a number is not a uuid');
    assert.equal((await call(b, 'POST', '/members', { name: 'Bob', prefs: 'plain text' })).json.prefs, 'plain text', 'json is any json value');

    const post = await call(b, 'POST', '/posts', { title: 'Hello', authorId: ada.json.id });
    assert.equal(post.status, 201);
    assert.equal(post.json.authorId, ada.json.id);
    assert.equal(post.json.editorId, null);
    assert.deepEqual((await call(b, 'GET', `/posts?authorId=${ada.json.id}`)).json.total, 1);
    assert.equal((await call(b, 'GET', '/posts?authorId=nope')).status, 400);

    const ghost = await call(b, 'POST', '/posts', { title: 'x', authorId: '11111111-1111-4111-8111-111111111111' });
    assert.equal(ghost.status, 422);
    assert.equal(fieldErrors(ghost.json)['#/authorId'], 'does not exist in Member');
    assert.equal(fieldErrors((await call(b, 'POST', '/posts', { title: 'x', authorId: 7 })).json)['#/authorId'], 'must be the uuid of a record');
    assert.equal((await call(b, 'PATCH', `/posts/${post.json.id}`, { editorId: '11111111-1111-4111-8111-111111111111' })).status, 422);

    // restrict: the author is still used; after the post is gone it can be deleted
    const used = await call(b, 'DELETE', `/members/${ada.json.id}`);
    assert.equal(used.status, 409);
    assert.equal(used.json.status, 409);
    assert.equal((await call(b, 'DELETE', `/posts/${post.json.id}`)).status, 204);
    assert.equal((await call(b, 'DELETE', `/members/${ada.json.id}`)).status, 204);
    assert.equal((await call(b, 'GET', '/members?sort=prefs')).status, 400, 'json cannot be sorted');
  } finally { await b.close(); }
});

test('set null and cascade follow the model, and a json change is a patch event', async () => {
  const model = structuredClone(blog);
  model.entities.Post.fields.authorId.onDelete = 'cascade';
  const b = await startBackend(model, { port: 0, db: ':memory:' });
  try {
    const a = (await call(b, 'POST', '/members', { name: 'A' })).json;
    const e = (await call(b, 'POST', '/members', { name: 'E', prefs: { n: 1 } })).json;
    const p = (await call(b, 'POST', '/posts', { title: 't', authorId: a.id, editorId: e.id })).json;
    await call(b, 'DELETE', `/members/${e.id}`);
    assert.equal((await call(b, 'GET', `/posts/${p.id}`)).json.editorId, null, 'set null');
    await call(b, 'DELETE', `/members/${a.id}`);
    assert.equal((await call(b, 'GET', `/posts/${p.id}`)).status, 404, 'cascade');
  } finally { await b.close(); }
});

test('a new reference column is added to an existing database; a required one is not', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xo-backend-'));
  const db = join(dir, 'dev.db');
  try {
    const first = structuredClone(blog);
    delete first.entities.Post.fields.editorId;
    let b = await startBackend(first, { port: 0, db });
    const m = (await call(b, 'POST', '/members', { name: 'A' })).json;
    await call(b, 'POST', '/posts', { title: 't', authorId: m.id });
    await b.close();
    b = await startBackend(blog, { port: 0, db });
    assert.equal((await call(b, 'GET', '/posts')).json.items[0].editorId, null);
    assert.equal((await call(b, 'PATCH', `/posts/1`, { editorId: m.id })).json.editorId, m.id);
    await b.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a plain uuid field, a default of now, and a json default', async () => {
  const model = { entities: { Lead: { fields: {
    note: { type: 'string' },
    externalId: { type: 'uuid' },
    createdAt: { type: 'datetime', required: true, default: 'now' },
    day: { type: 'date', default: 'now' },
    settings: { type: 'json', required: true, default: { theme: 'light' } },
  } } } };
  const b = await startBackend(model, { port: 0, db: ':memory:' });
  try {
    const made = await call(b, 'POST', '/leads', { note: 'a' });
    assert.equal(made.status, 201);
    assert.match(made.json.createdAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z$/);
    assert.match(made.json.day, /^\d{4}-\d\d-\d\d$/);
    assert.deepEqual(made.json.settings, { theme: 'light' });
    assert.equal(made.json.externalId, null);
    assert.equal((await call(b, 'POST', '/leads', { externalId: '11111111-1111-4111-8111-111111111111' })).status, 201);
    assert.equal(fieldErrors((await call(b, 'POST', '/leads', { externalId: 'nope' })).json)['#/externalId'], 'must be a uuid');
    assert.equal((await call(b, 'PATCH', `/leads/${made.json.id}`, { settings: { theme: 'dark' } })).json.settings.theme, 'dark');
  } finally { await b.close(); }
});

test('an entity with a key: records are named by it, a composite key has several path parts, and events use it', async () => {
  const model = { entities: {
    Redirect: { key: 'oldSlug', fields: { oldSlug: { type: 'string', maxLength: 80 }, target: { type: 'string' } } },
    Article: { id: 'uuid', fields: { title: { type: 'string', required: true } } },
    ArticleTag: { key: ['articleId', 'tag'], fields: { articleId: { type: 'ref', to: 'Article', onDelete: 'cascade' }, tag: { type: 'string', maxLength: 20 } } },
    Region: { key: 'userId', fields: { userId: { type: 'ref', to: 'Article' }, zone: { type: 'string' } } },
    Visit: { fields: { redirect: { type: 'ref', to: 'Redirect', required: true } } },
  } };
  const b = await startBackend(model, { port: 0, db: ':memory:' });
  try {
    const made = await call(b, 'POST', '/redirects', { oldSlug: 'old-post', target: '/new' });
    assert.equal(made.status, 201);
    assert.deepEqual(made.json, { oldSlug: 'old-post', target: '/new' }, 'no id: the key names the record');
    assert.deepEqual((await call(b, 'GET', '/redirects/old-post')).json, made.json);
    assert.equal(fieldErrors((await call(b, 'POST', '/redirects', { target: 'x' })).json)['#/oldSlug'], 'is required');
    assert.deepEqual(fieldErrors((await call(b, 'POST', '/redirects', { oldSlug: 'old-post' })).json), { '#/oldSlug': 'is already used' });
    assert.equal(fieldErrors((await call(b, 'PATCH', '/redirects/old-post', { oldSlug: 'other' })).json)['#/oldSlug'], 'is the key of the record and cannot be changed');
    assert.equal((await call(b, 'PATCH', '/redirects/old-post', { target: '/newer' })).json.target, '/newer');
    assert.equal((await call(b, 'GET', '/redirects/missing')).status, 404);
    assert.deepEqual((await call(b, 'GET', '/redirects?sort=-oldSlug')).json.items.map((r) => r.oldSlug), ['old-post']);

    // a reference to a keyed entity holds its key
    assert.equal((await call(b, 'POST', '/visits', { redirect: 'old-post' })).status, 201);
    assert.equal(fieldErrors((await call(b, 'POST', '/visits', { redirect: 'nope' })).json)['#/redirect'], 'does not exist in Redirect');
    assert.equal((await call(b, 'DELETE', '/redirects/old-post')).status, 409);

    // a composite key: two path parts, both given on create
    const article = (await call(b, 'POST', '/articles', { title: 'A' })).json;
    const tag = await call(b, 'POST', '/article-tags', { articleId: article.id, tag: 'news' });
    assert.equal(tag.status, 201);
    assert.deepEqual(tag.json, { articleId: article.id, tag: 'news' });
    assert.equal((await call(b, 'GET', `/article-tags/${article.id}/news`)).status, 200);
    assert.equal((await call(b, 'GET', `/article-tags/${article.id}`)).status, 404, 'one part is not enough');
    assert.deepEqual(fieldErrors((await call(b, 'POST', '/article-tags', { articleId: article.id, tag: 'news' })).json), { '#/articleId': 'is already used', '#/tag': 'is already used' });
    assert.equal(fieldErrors((await call(b, 'POST', '/article-tags', { articleId: 'nope', tag: 'x' })).json)['#/articleId'], 'must be the uuid of a record');
    // one-to-one: the key is a reference
    assert.equal((await call(b, 'POST', '/regions', { userId: article.id, zone: 'north' })).status, 201);
    assert.equal((await call(b, 'GET', `/regions/${article.id}`)).json.zone, 'north');
    assert.equal((await call(b, 'DELETE', `/article-tags/${article.id}/news`)).status, 204);
    assert.equal((await call(b, 'GET', '/article-tags')).json.total, 0);
  } finally { await b.close(); }
});

test('a backend of keyed entities passes xoong check-backend', async () => {
  const model = { entities: {
    Redirect: { key: 'oldSlug', fields: { oldSlug: { type: 'string', maxLength: 80 }, target: { type: 'string' } } },
    Article: { fields: { title: { type: 'string', required: true } } },
    ArticleTag: { key: ['articleId', 'tag'], fields: { articleId: { type: 'ref', to: 'Article' }, tag: { type: 'string', maxLength: 20 } } },
  } };
  const dir = await mkdtemp(join(tmpdir(), 'xo-backend-'));
  const b = await startBackend(model, { port: 0, db: ':memory:' });
  try {
    for (const slug of ['a', 'b', 'c']) await call(b, 'POST', '/redirects', { oldSlug: slug });
    const article = (await call(b, 'POST', '/articles', { title: 'A' })).json;
    for (const tag of ['x', 'y', 'z']) await call(b, 'POST', '/article-tags', { articleId: article.id, tag });
    await writeFile(join(dir, 'openapi.json'), JSON.stringify(generateOpenApi(model)));
    const r = await sync(join(dir, 'openapi.json'), { out: join(dir, 'out') });
    assert.deepEqual(r.entities.ArticleTag.id, ['articleId', 'tag']);
    assert.equal(r.entities.Redirect.id, 'oldSlug');
    const { findings } = await checkBackend(b.url, { operations: r.operations, entities: r.entities }, { stream: STREAM_PATH });
    assert.deepEqual(findings, []);
  } finally { await b.close(); await rm(dir, { recursive: true, force: true }); }
});

test('an integer enum, a unique constraint on several fields, and a table name of its own', async () => {
  const model = { entities: {
    Redirect: { unique: [['fromPath', 'host']], fields: { fromPath: { type: 'string', maxLength: 200 }, host: { type: 'string', maxLength: 80 }, statusCode: { type: 'integer', required: true, enum: [301, 302, 308], default: 301 } } },
    SiteTheme: { table: 'site_theme', fields: { name: { type: 'string' } } },
  } };
  const b = await startBackend(model, { port: 0, db: ':memory:' });
  try {
    const made = await call(b, 'POST', '/redirects', { fromPath: '/a', host: 'x.io' });
    assert.equal(made.json.statusCode, 301);
    assert.equal((await call(b, 'POST', '/redirects', { fromPath: '/a', host: 'y.io', statusCode: 302 })).status, 201, 'the same path on another host');
    const dup = await call(b, 'POST', '/redirects', { fromPath: '/a', host: 'x.io' });
    assert.equal(dup.status, 422);
    assert.deepEqual(fieldErrors(dup.json), { '#/fromPath': 'is already used', '#/host': 'is already used' });
    assert.equal(fieldErrors((await call(b, 'POST', '/redirects', { fromPath: '/b', host: 'x.io', statusCode: 200 })).json)['#/statusCode'], 'must be one of 301, 302, 308');
    assert.equal(fieldErrors((await call(b, 'POST', '/redirects', { fromPath: '/b', host: 'x.io', statusCode: '301' })).json)['#/statusCode'], 'must be a whole number');
    assert.equal((await call(b, 'GET', '/redirects?statusCode=302')).json.total, 1);
    assert.equal((await call(b, 'GET', '/redirects?statusCode=200')).status, 400);
    assert.equal((await call(b, 'POST', '/site-theme', { name: 'dark' })).status, 201);
    assert.equal((await call(b, 'GET', '/site-theme')).json.total, 1);
    assert.equal((await call(b, 'GET', '/site-themes')).status, 404, 'the path is the table name');
  } finally { await b.close(); }
});

test('a body over 1 MB is a 413 problem with its own title, on the development server', async () => {
  const b = await startBackend(model, { port: 0, db: ':memory:' });
  try {
    const res = await fetch(`${b.url}/users`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x'.repeat(1024 * 1024 + 10) }) });
    assert.equal(res.status, 413);
    assert.equal(res.headers.get('content-type'), 'application/problem+json; charset=utf-8');
    assert.equal((await res.json()).title, 'Content Too Large');
    assert.equal((await call(b, 'GET', '/users')).status, 200, 'the server still answers after a 413');
  } finally { await b.close(); }
});
