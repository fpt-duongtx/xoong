import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackendHandler, createMemoryStore, createSqliteStore, BackendError } from '../src/backend-handler.js';
import { createBackendHandler as createDeprecatedHandler, openDatabase } from '../src/backend.js';
import { validateModel, formatModel } from '../src/model.js';
import { generateOpenApi, generateSql } from '../src/model-generate.js';
import { generateDrizzle } from '../src/model-drizzle.js';
import { doctor, sync } from '../src/commands.js';
import { createClient } from '../../data/src/client.js';

/**
 * The model of a CMS like Rainlet's. Only what follows from the model is here; what is Rainlet's own (a schedule that publishes
 * the article its path names, signing out the other sessions of the user asking) is in its hooks below.
 */
const cmsModel = {
  title: 'Rainlet CMS',
  entities: {
    Collection: {
      id: 'uuid', softDelete: true, search: ['name', 'slug'],
      fields: {
        slug: { type: 'string', required: true, unique: true, maxLength: 80 },
        name: { type: 'string', required: true, maxLength: 120 },
        createdAt: { type: 'datetime' }, updatedAt: { type: 'datetime' },
      },
      actions: { restore: { set: { deletedAt: null } } },
    },
    Article: {
      id: 'uuid', softDelete: true, search: ['title', 'slug', 'tags'], counts: 'status',
      fields: {
        slug: { type: 'string', required: true, unique: true, maxLength: 120 },
        title: { type: 'object', required: true, fields: { en: { type: 'string', required: true, maxLength: 200 }, vi: { type: 'string', maxLength: 200 } } },
        tags: { type: 'list', items: { type: 'string', maxLength: 40 }, default: [] },
        status: { type: 'string', required: true, enum: ['draft', 'published', 'archived'], default: 'draft' },
        featured: { type: 'boolean', default: false },
        collectionId: { type: 'ref', to: 'Collection', onDelete: 'restrict' },
        publishedAt: { type: 'datetime' },
        createdAt: { type: 'datetime' }, updatedAt: { type: 'datetime' },
      },
      actions: {
        publish: { set: { status: 'published', publishedAt: 'now' } },
        unpublish: { set: { status: 'draft', publishedAt: null } },
        restore: { set: { deletedAt: null } },
        duplicate: { copy: { slug: '{slug}-copy', status: 'draft', publishedAt: null } },
        purge: { delete: true },
      },
      bulk: { status: { set: { status: '{body.status}' } }, purge: { delete: true } },
    },
    Page: {
      id: 'uuid', softDelete: true,
      fields: { slug: { type: 'string', required: true, unique: true, maxLength: 120 }, status: { type: 'string', required: true, enum: ['draft', 'published'], default: 'draft' } },
      actions: { publish: { set: { status: 'published' } } },
    },
    Review: {
      fields: {
        articleId: { type: 'ref', to: 'Article', required: true, onDelete: 'cascade' },
        status: { type: 'string', required: true, enum: ['pending', 'approved', 'changes_requested'], default: 'pending' },
        comment: { type: 'string', maxLength: 500 },
      },
      actions: { requestChanges: { set: { status: 'changes_requested', comment: '{body.comment}' } }, approve: { set: { status: 'approved' } } },
    },
    Schedule: {
      fields: {
        kind: { type: 'string', required: true, enum: ['article', 'page'] },
        path: { type: 'string', required: true, maxLength: 200 },
        at: { type: 'datetime', required: true },
        status: { type: 'string', required: true, enum: ['queued', 'live', 'cancelled'], default: 'queued' },
      },
      actions: { unschedule: { set: { status: 'cancelled' } }, reschedule: { set: { at: '{body.at}' } }, publish: { set: { status: 'live' } } },
    },
    ApiKey: {
      id: 'uuid',
      fields: { name: { type: 'string', required: true, maxLength: 80 }, prefix: { type: 'string', required: true, unique: true, maxLength: 24 }, revokedAt: { type: 'datetime' } },
      actions: { revoke: { set: { revokedAt: 'now' } } },
    },
    Theme: {
      singleton: true,
      fields: {
        accent: { type: 'string', required: true, default: '#2563eb' },
        radius: { type: 'integer', required: true, default: 8 },
        menuItems: { type: 'list', default: [], items: { type: 'object', fields: { label: { type: 'string', required: true }, href: { type: 'string', required: true, format: 'uri' } } } },
        updatedAt: { type: 'datetime' },
      },
      actions: { reset: { set: { accent: '#2563eb', radius: 8, menuItems: [] } } },
    },
    Session: { id: 'uuid', fields: { userId: { type: 'string', required: true }, label: { type: 'string' } } },
    Account: {
      singleton: true,
      fields: { email: { type: 'string', format: 'email' }, totpPending: { type: 'string' }, sessionsRevokedAt: { type: 'datetime' } },
      actions: { totpCancel: { set: { totpPending: null } }, revokeOthers: { set: { sessionsRevokedAt: 'now' } } },
    },
    Media: { id: 'uuid', table: 'media', upload: true, fields: { url: { type: 'string', required: true }, mime: { type: 'string', required: true } } },
  },
};

/** Rainlet's own rules, in the two hooks the library gives it. */
const rainletHooks = {
  beforeWrite({ entity, action, current }) {
    if (entity === 'ApiKey' && action === 'delete' && !current.revokedAt) throw new BackendError(409, 'Revoke the key before deleting it.');
  },
  async afterWrite({ entity, action, record, context, db }) {
    if (entity === 'Schedule' && action === 'publish') {
      const target = record.kind === 'article' ? 'Article' : 'Page';
      const slug = record.path.split('/').pop();
      const found = (await db.list(target)).find((r) => r.slug === slug);
      if (!found) throw new BackendError(422, 'Nothing to publish.', { path: `no ${record.kind} has the slug ${slug}` });
      await db.update(target, found.id, { status: 'published' });
    }
    if (entity === 'Account' && action === 'revokeOthers') {
      for (const s of await db.list('Session')) if (s.userId === context.userId && s.id !== context.sessionId) await db.remove('Session', s.id);
    }
  },
};
const rainletContext = (request) => ({ userId: request.headers.get('x-user-id'), sessionId: request.headers.get('x-session-id') });

async function invoke(handle, method, path, body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = typeof body === 'string' ? body : JSON.stringify(body); }
  const res = await handle(new Request(`http://cms.local${path}`, init));
  if (res === null) return null;
  const text = await res.text();
  return { status: res.status, type: res.headers.get('content-type') ?? '', json: text ? JSON.parse(text) : undefined };
}
const pointers = (r) => Object.fromEntries((r.json.errors ?? []).map((e) => [e.pointer, e.detail]));

/** A store an app writes over its own database: the five methods, no transaction. It gives integer ids, as a database would. */
function plainStore(singletons = ['Theme', 'Account']) {
  const tables = new Map();
  let next = 0;
  const table = (name) => { if (!tables.has(name)) tables.set(name, new Map()); return tables.get(name); };
  return {
    list: (e) => [...table(e).values()].map((r) => structuredClone(r)),
    get: (e, id) => structuredClone(table(e).get(String(id)) ?? null),
    insert: (e, row) => {
      const saved = singletons.includes(e) || row.id !== undefined ? structuredClone(row) : { id: ++next, ...structuredClone(row) };
      table(e).set(String(saved.id ?? 'singleton'), saved);
      return structuredClone(saved);
    },
    update: (e, id, row) => { if (!table(e).has(String(id))) return null; table(e).set(String(id), structuredClone(row)); return structuredClone(row); },
    remove: (e, id) => table(e).delete(String(id)),
  };
}

test('records: create, read, list and change follow the model, and errors are problem+json with a pointer per field', async () => {
  assert.deepEqual(validateModel(cmsModel), []);
  const handle = createBackendHandler(cmsModel, createMemoryStore(cmsModel));

  const col = await invoke(handle, 'POST', '/collections', { slug: 'guides', name: 'Guides' });
  assert.equal(col.status, 201);
  assert.match(col.json.id, /^[0-9a-f-]{36}$/);
  const a1 = await invoke(handle, 'POST', '/articles', {
    id: '11111111-1111-4111-8111-111111111111', createdAt: '1999-01-01T00:00:00.000Z', updatedAt: '1999-01-01T00:00:00.000Z',
    slug: 'hello-world', title: { en: 'Hello World', vi: 'Xin chào' }, tags: ['intro'], collectionId: col.json.id,
  });
  assert.equal(a1.status, 201);
  assert.notEqual(a1.json.id, '11111111-1111-4111-8111-111111111111', 'the id is the backend\'s');
  assert.notEqual(a1.json.createdAt, '1999-01-01T00:00:00.000Z', 'so are the timestamps');
  assert.equal(a1.json.createdAt, a1.json.updatedAt);
  assert.deepEqual({ status: a1.json.status, featured: a1.json.featured, deletedAt: a1.json.deletedAt }, { status: 'draft', featured: false, deletedAt: null });

  const dup = await invoke(handle, 'POST', '/articles', { slug: 'hello-world', title: { en: 'Another' } });
  assert.equal(dup.status, 422);
  assert.equal(dup.type, 'application/problem+json; charset=utf-8');
  assert.deepEqual(dup.json, { type: 'about:blank', title: 'Unprocessable Content', status: 422, detail: 'slug is already used', errors: [{ pointer: '#/slug', detail: 'is already used' }] });
  assert.deepEqual(pointers(await invoke(handle, 'POST', '/articles', { slug: 'x', title: { vi: 'no en', fr: 'x' }, tags: ['ok', 42], nope: 1 })), {
    '#/nope': 'is not a field of Article', '#/title/en': 'is required', '#/title/fr': 'is not a field of this object', '#/tags/1': 'must be a string',
  });
  assert.deepEqual(pointers(await invoke(handle, 'POST', '/articles', { slug: 'x', title: { en: 'x' }, collectionId: '22222222-2222-4222-8222-222222222222' })), { '#/collectionId': 'does not exist in Collection' });

  const patched = await invoke(handle, 'PATCH', `/articles/${a1.json.id}`, { featured: true, updatedAt: '1999-01-01T00:00:00.000Z' });
  assert.equal(patched.json.featured, true);
  assert.notEqual(patched.json.updatedAt, '1999-01-01T00:00:00.000Z');
  assert.equal(patched.json.createdAt, a1.json.createdAt);

  await invoke(handle, 'POST', '/articles', { slug: 'second', title: { en: 'Second' }, status: 'published' });
  const gone = await invoke(handle, 'POST', '/articles', { slug: 'gone', title: { en: 'Gone' } });
  assert.equal((await invoke(handle, 'DELETE', `/articles/${gone.json.id}`)).status, 204);
  assert.equal((await invoke(handle, 'GET', `/articles/${gone.json.id}`)).status, 404, 'a soft-deleted record is hidden');

  const page = await invoke(handle, 'GET', '/articles?limit=1&sort=-slug');
  assert.deepEqual({ total: page.json.total, slugs: page.json.items.map((r) => r.slug), counts: page.json.counts }, { total: 2, slugs: ['second'], counts: { all: 2, draft: 1, published: 1, archived: 0 } });
  assert.equal((await invoke(handle, 'GET', '/articles?q=xin%20ch%C3%A0o')).json.total, 1, 'q reaches into an object field');
  const filtered = await invoke(handle, 'GET', '/articles?status=published');
  assert.deepEqual({ total: filtered.json.total, counts: filtered.json.counts }, { total: 1, counts: { all: 2, draft: 1, published: 1, archived: 0 } }, 'counts are before the filter on their own field');
  for (const bad of ['sort=nope', 'sort=title', 'limit=0', 'limit=201', 'status=invalid']) assert.equal((await invoke(handle, 'GET', `/articles?${bad}`)).status, 400, bad);
  assert.equal((await invoke(handle, 'GET', '/reviews?q=x')).status, 400, 'q needs "search" in the model');
});

test('named writes: set, copy and delete of one record, with "now", {field} and {body.x}', async () => {
  const handle = createBackendHandler(cmsModel, createMemoryStore(cmsModel));
  const a = (await invoke(handle, 'POST', '/articles', { slug: 'hello', title: { en: 'Hello' } })).json;

  const published = await invoke(handle, 'POST', `/articles/${a.id}/publish`);
  assert.equal(published.status, 200);
  assert.equal(published.json.status, 'published');
  assert.match(published.json.publishedAt, /^\d{4}-\d\d-\d\dT/);

  const copy = await invoke(handle, 'POST', `/articles/${a.id}/duplicate`);
  assert.equal(copy.status, 201);
  assert.deepEqual({ slug: copy.json.slug, status: copy.json.status, publishedAt: copy.json.publishedAt, title: copy.json.title }, { slug: 'hello-copy', status: 'draft', publishedAt: null, title: { en: 'Hello' } });
  assert.notEqual(copy.json.id, a.id);
  assert.deepEqual(pointers(await invoke(handle, 'POST', `/articles/${a.id}/duplicate`)), { '#/slug': 'is already used' }, 'a copy is checked like a create');

  await invoke(handle, 'DELETE', `/articles/${a.id}`);
  assert.equal((await invoke(handle, 'POST', `/articles/${a.id}/publish`)).status, 404, 'a named write does not reach a deleted record');
  assert.equal((await invoke(handle, 'POST', `/articles/${a.id}/restore`)).json.deletedAt, null, 'except one that sets deletedAt');
  assert.equal((await invoke(handle, 'POST', `/articles/${a.id}/purge`)).status, 204);
  assert.equal((await invoke(handle, 'POST', `/articles/${a.id}/restore`)).status, 404, 'purge deletes for good');

  const review = (await invoke(handle, 'POST', '/reviews', { articleId: copy.json.id })).json;
  const missing = await invoke(handle, 'POST', `/reviews/${review.id}/request-changes`, {});
  assert.equal(missing.status, 422);
  assert.deepEqual(missing.json.errors, [{ pointer: '#/comment', detail: 'is required' }]);
  const asked = await invoke(handle, 'POST', `/reviews/${review.id}/request-changes`, { comment: 'Fix the intro' });
  assert.deepEqual({ status: asked.json.status, comment: asked.json.comment }, { status: 'changes_requested', comment: 'Fix the intro' });
  assert.deepEqual(pointers(await invoke(handle, 'POST', `/schedules/${(await invoke(handle, 'POST', '/schedules', { kind: 'page', path: '/a', at: '2026-12-10T09:00:00.000Z' })).json.id}/reschedule`, { at: 'tomorrow' })), { '#/at': 'must be a date and time as ISO 8601' }, 'the value from the body is validated like the field');
});

test('singletons: GET before any write gives the defaults, PUT merges, a named write sets fields', async () => {
  const handle = createBackendHandler(cmsModel, createMemoryStore(cmsModel));
  assert.deepEqual((await invoke(handle, 'GET', '/theme')).json, { accent: '#2563eb', radius: 8, menuItems: [], updatedAt: null });
  const put = await invoke(handle, 'PUT', '/theme', { radius: 12, menuItems: [{ label: 'Docs', href: 'https://example.com/docs' }] });
  assert.deepEqual({ accent: put.json.accent, radius: put.json.radius, items: put.json.menuItems.length }, { accent: '#2563eb', radius: 12, items: 1 });
  assert.match(put.json.updatedAt, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(pointers(await invoke(handle, 'PUT', '/theme', { menuItems: [{ label: 'Bad', href: 'not-a-url' }] })), { '#/menuItems/0/href': 'must be a URL' });
  assert.deepEqual((await invoke(handle, 'POST', '/theme/reset')).json.menuItems, []);
  assert.equal(await invoke(handle, 'GET', '/theme/1'), null, 'a singleton has no record paths');
  assert.equal((await invoke(handle, 'DELETE', '/theme')).status, 405);
  assert.equal((await invoke(handle, 'POST', '/account/totp-cancel')).json.totpPending, null, 'a named write on a singleton that was never written');
});

test('bulk: the same write on every record of ids, all of them or none', async () => {
  const model = { entities: {
    Tag: { id: 'uuid', fields: { name: { type: 'string', required: true, unique: true }, status: { type: 'string', enum: ['on', 'off'], default: 'on' } },
      bulk: { rename: { set: { name: '{body.name}' } }, status: { set: { status: '{body.status}' } }, purge: { delete: true } } },
  } };
  const events = [];
  const handle = createBackendHandler(model, createMemoryStore(model), { onEvent: (e) => events.push(e) });
  const [a, b, c] = await Promise.all(['a', 'b', 'c'].map(async (name) => (await invoke(handle, 'POST', '/tags', { name })).json));

  const off = await invoke(handle, 'POST', '/tags/bulk/status', { ids: [a.id, b.id, a.id], status: 'off' });
  assert.equal(off.status, 200);
  assert.deepEqual({ total: off.json.total, statuses: off.json.items.map((t) => t.status) }, { total: 2, statuses: ['off', 'off'] });
  assert.deepEqual(pointers(await invoke(handle, 'POST', '/tags/bulk/status', { ids: [c.id], status: 'maybe' })), { '#/status': 'must be one of on, off' });

  events.length = 0;
  const clash = await invoke(handle, 'POST', '/tags/bulk/rename', { ids: [a.id, b.id], name: 'same' });
  assert.equal(clash.status, 422);
  assert.deepEqual(clash.json.errors, [{ pointer: '#/name', detail: 'is already used' }], 'two records of one batch cannot both take a unique value');
  assert.deepEqual((await invoke(handle, 'GET', '/tags?sort=name')).json.items.map((t) => t.name), ['a', 'b', 'c'], 'nothing was written');
  assert.deepEqual(events, [], 'and nothing was announced');
  assert.equal((await invoke(handle, 'POST', '/tags/bulk/status', { ids: [a.id, '33333333-3333-4333-8333-333333333333'], status: 'on' })).status, 404);
  assert.equal((await invoke(handle, 'GET', `/tags/${a.id}`)).json.status, 'off', 'a missing id stops the whole batch');
  assert.deepEqual(pointers(await invoke(handle, 'POST', '/tags/bulk/status', { ids: [], status: 'on' })), { '#/ids': 'must be a list of one or more ids' });

  assert.equal((await invoke(handle, 'POST', '/tags/bulk/purge', { ids: [a.id, b.id] })).status, 204);
  assert.deepEqual((await invoke(handle, 'GET', '/tags')).json.items.map((t) => t.name), ['c']);
  assert.equal(await invoke(handle, 'POST', '/tags/bulk/unknown', { ids: [c.id] }), null);
});

test('hooks: beforeWrite sees every write, afterWrite writes other records in the same transaction, and a throw undoes all of it', async () => {
  for (const store of [createMemoryStore(cmsModel), plainStore()]) {
    const events = [];
    const handle = createBackendHandler(cmsModel, store, { hooks: rainletHooks, context: rainletContext, onEvent: (e) => events.push(e) });
    const article = (await invoke(handle, 'POST', '/articles', { slug: 'launch', title: { en: 'Launch' } })).json;
    const schedule = (await invoke(handle, 'POST', '/schedules', { kind: 'article', path: '/blog/launch', at: '2026-12-10T09:00:00.000Z' })).json;
    const live = await invoke(handle, 'POST', `/schedules/${schedule.id}/publish`);
    assert.equal(live.json.status, 'live');
    assert.equal((await invoke(handle, 'GET', `/articles/${article.id}`)).json.status, 'published', 'Rainlet\'s afterWrite published the article the path names');

    const orphan = (await invoke(handle, 'POST', '/schedules', { kind: 'page', path: '/missing', at: '2026-12-10T09:00:00.000Z' })).json;
    events.length = 0;
    const failed = await invoke(handle, 'POST', `/schedules/${orphan.id}/publish`);
    assert.equal(failed.status, 422);
    assert.deepEqual(failed.json.errors, [{ pointer: '#/path', detail: 'no page has the slug missing' }]);
    assert.equal((await invoke(handle, 'GET', `/schedules/${orphan.id}`)).json.status, 'queued', 'the schedule was put back');
    assert.deepEqual(events, [], 'a write that was undone sends no event');

    const key = (await invoke(handle, 'POST', '/api-keys', { name: 'CI', prefix: 'rk_1' })).json;
    assert.equal((await invoke(handle, 'DELETE', `/api-keys/${key.id}`)).status, 409, 'beforeWrite runs on a delete too');
    await invoke(handle, 'POST', `/api-keys/${key.id}/revoke`);
    assert.equal((await invoke(handle, 'DELETE', `/api-keys/${key.id}`)).status, 204);

    const s1 = (await invoke(handle, 'POST', '/sessions', { userId: 'u1', label: 'This one' })).json;
    await invoke(handle, 'POST', '/sessions', { userId: 'u1', label: 'Phone' });
    const s3 = (await invoke(handle, 'POST', '/sessions', { userId: 'u2' })).json;
    const revoked = await invoke(handle, 'POST', '/account/revoke-others', undefined, { 'x-user-id': 'u1', 'x-session-id': s1.id });
    assert.equal(revoked.status, 200);
    assert.match(revoked.json.sessionsRevokedAt, /^\d{4}-/);
    assert.deepEqual((await invoke(handle, 'GET', '/sessions')).json.items.map((s) => s.id).sort(), [s1.id, s3.id].sort(), 'the context said whose sessions');
  }
});

test('a hook can only write what the model allows, and an app route can sit in front of the handler', async () => {
  const handle = createBackendHandler(cmsModel, createMemoryStore(cmsModel), {
    hooks: {
      beforeWrite: ({ entity, body }) => (entity === 'Page' && typeof body.slug === 'string' ? { ...body, slug: body.slug.trim().toLowerCase() } : undefined),
      afterWrite: async ({ entity, record, db }) => { if (entity === 'Collection') await db.insert('Page', { slug: record.slug, status: 'gone' }); },
    },
  });
  assert.equal((await invoke(handle, 'POST', '/pages', { slug: '  About ' })).json.slug, 'about');
  assert.deepEqual(pointers(await invoke(handle, 'POST', '/collections', { slug: 'c', name: 'C' })), { '#/status': 'must be one of draft, published' }, 'a write of a hook is validated');
  assert.equal((await invoke(handle, 'GET', '/collections')).json.total, 0);

  const app = async (request) => (new URL(request.url).pathname === '/health' ? new Response('ok') : (await handle(request)) ?? new Response('not found', { status: 404 }));
  assert.equal(await (await app(new Request('http://cms.local/health'))).text(), 'ok');
  assert.equal((await app(new Request('http://cms.local/pages'))).status, 200);
  assert.equal((await app(new Request('http://cms.local/session'))).status, 404);
});

test('soft delete and onDelete: restrict and cascade look at live records, purge cascades for good, a cycle ends', async () => {
  const model = { entities: {
    Folder: { id: 'uuid', softDelete: true, fields: { name: { type: 'string', required: true }, parentId: { type: 'ref', to: 'Folder', onDelete: 'cascade' } }, actions: { purge: { delete: true } } },
    Doc: { id: 'uuid', softDelete: true, fields: { folderId: { type: 'ref', to: 'Folder', onDelete: 'cascade' } } },
    Note: { id: 'uuid', fields: { folderId: { type: 'ref', to: 'Folder', onDelete: 'restrict' } } },
    Pin: { id: 'uuid', fields: { folderId: { type: 'ref', to: 'Folder', onDelete: 'cascade' } } },
  } };
  const handle = createBackendHandler(model, createMemoryStore(model));
  const root = (await invoke(handle, 'POST', '/folders', { name: 'root' })).json;
  const child = (await invoke(handle, 'POST', '/folders', { name: 'child', parentId: root.id })).json;
  await invoke(handle, 'PATCH', `/folders/${root.id}`, { parentId: child.id });
  const doc = (await invoke(handle, 'POST', '/docs', { folderId: child.id })).json;

  const note = (await invoke(handle, 'POST', '/notes', { folderId: child.id })).json;
  assert.equal((await invoke(handle, 'DELETE', `/folders/${root.id}`)).status, 409, 'restrict: a live note still uses the child folder');
  await invoke(handle, 'DELETE', `/notes/${note.id}`);
  const pin = (await invoke(handle, 'POST', '/pins', { folderId: child.id })).json;
  const refused = await invoke(handle, 'DELETE', `/folders/${root.id}`);
  assert.equal(refused.status, 409);
  assert.match(refused.json.detail, /Pin .* has no softDelete/);
  await invoke(handle, 'DELETE', `/pins/${pin.id}`);

  assert.equal((await invoke(handle, 'DELETE', `/folders/${root.id}`)).status, 204, 'the cycle root -> child -> root ends');
  for (const path of [`/folders/${root.id}`, `/folders/${child.id}`, `/docs/${doc.id}`]) assert.equal((await invoke(handle, 'GET', path)).status, 404, path);
  assert.deepEqual(pointers(await invoke(handle, 'POST', '/docs', { folderId: child.id })), { '#/folderId': 'does not exist in Folder' }, 'a reference must point at a live record');
  assert.deepEqual(pointers(await invoke(handle, 'POST', '/folders', { name: 'root' })), {}, 'no unique here, so a new folder is fine');

  assert.equal((await invoke(handle, 'POST', `/folders/${root.id}/purge`)).status, 204, 'purge reaches a soft-deleted record');
  assert.equal((await invoke(handle, 'GET', '/docs')).json.total, 0);
});

test('ids: integer ids come from the store (1, 2, 3), in memory and in SQLite, and SQLite constraints come back as 422', async () => {
  const model = { entities: {
    User: { fields: { email: { type: 'string', required: true, unique: true }, born: { type: 'date' } } },
    Settings: { singleton: true, fields: { siteName: { type: 'string', required: true, default: 'Site' } } },
  } };
  const db = await openDatabase(model, ':memory:');
  try {
    for (const store of [createMemoryStore(model), createSqliteStore(model, db)]) {
      const handle = createBackendHandler(model, store);
      const ids = [];
      for (const email of ['a@x.io', 'b@x.io', 'c@x.io']) ids.push((await invoke(handle, 'POST', '/users', { email })).json.id);
      assert.deepEqual(ids, [1, 2, 3]);
      await invoke(handle, 'DELETE', '/users/3');
      assert.equal((await invoke(handle, 'POST', '/users', { email: 'd@x.io' })).json.id, 4, 'an id is not given twice');
      assert.deepEqual(pointers(await invoke(handle, 'POST', '/users', { email: 'e@x.io', born: '2026-02-31' })), { '#/born': 'must be a date as YYYY-MM-DD' });
      assert.equal((await invoke(handle, 'GET', '/users/abc')).status, 404);
      assert.equal((await invoke(handle, 'PUT', '/settings', { siteName: 'Rainlet' })).json.siteName, 'Rainlet');
      assert.equal((await invoke(handle, 'GET', '/settings')).json.siteName, 'Rainlet');
    }
    const store = createSqliteStore(model, db);
    await assert.rejects(async () => store.insert('User', { email: 'a@x.io' }), (err) => err instanceof BackendError && err.status === 422 && err.errors[0].pointer === '#/email');
    await assert.rejects(() => store.transaction(async () => { store.insert('User', { email: 'z@x.io' }); throw new Error('stop'); }), /stop/);
    assert.equal(db.prepare("SELECT count(*) AS n FROM users WHERE email = 'z@x.io'").get().n, 0, 'the SQLite transaction rolled back');
  } finally { db.close(); }
});

test('paths: only the model\'s, with 400, 405 and 413 where HTTP says so, and the upload route only with its hook', async () => {
  const handle = createBackendHandler(cmsModel, createMemoryStore(cmsModel), { basePath: '/api/' });
  assert.equal(await invoke(handle, 'GET', '/articles'), null, 'outside basePath');
  assert.equal((await invoke(handle, 'GET', '/api/articles')).status, 200);
  for (const path of ['/api/health', '/api/session', '/api/articles/1/2/3']) assert.equal(await invoke(handle, 'POST', path, {}), null, path);
  assert.equal((await invoke(handle, 'POST', '/api/media/upload', {})).status, 405, 'without hooks.upload, /media/upload is only the path of a record');
  assert.equal((await invoke(handle, 'GET', '/api/articles/%E0%A4%A')).status, 400);
  assert.equal((await invoke(handle, 'PUT', '/api/articles')).status, 405);
  assert.equal((await invoke(handle, 'GET', '/api/articles/bulk/status')).status, 405, 'bulk is POST only');
  assert.equal((await invoke(handle, 'POST', '/api/articles', '{nope')).status, 400);
  assert.equal((await invoke(handle, 'POST', '/api/articles', '[]')).status, 400);
  assert.equal((await invoke(handle, 'POST', '/api/articles', JSON.stringify({ slug: 'x'.repeat(1024 * 1024) }))).status, 413);

  const uploads = createBackendHandler(cmsModel, createMemoryStore(cmsModel), {
    context: () => ({ user: 'u1' }),
    hooks: { upload: async ({ entity, request, context }) => (request.headers.get('x-raw') ? Response.json({ stored: 'elsewhere' }, { status: 202 }) : { url: `/uploads/${entity}-${context.user}.webp`, mime: 'image/webp' }) },
  });
  const up = await invoke(uploads, 'POST', '/media/upload', {});
  assert.equal(up.status, 201);
  assert.equal(up.json.url, '/uploads/Media-u1.webp');
  assert.equal((await invoke(uploads, 'POST', '/media/upload', {}, { 'x-raw': '1' })).status, 202);
  assert.equal((await invoke(uploads, 'POST', '/articles/upload', {})).status, 405, 'only an entity with "upload": true');
});

test('errors: a hook throws a BackendError or any error with status and fields, the browser client reads the pointers, and a bug is a 500', async () => {
  const model = { entities: { Post: { fields: { slug: { type: 'string', required: true } } } } };
  const handle = createBackendHandler(model, createMemoryStore(model), {
    hooks: { beforeWrite({ body }) {
      if (body.slug === 'admin') throw new BackendError(422, 'Reserved slug', { slug: 'is reserved' });
      if (body.slug === 'plain') throw Object.assign(new Error('Taken elsewhere'), { status: 409 });
      if (body.slug === 'bug') throw new TypeError('oops');
    } },
  });
  assert.deepEqual((await invoke(handle, 'POST', '/posts', { slug: 'admin' })).json.errors, [{ pointer: '#/slug', detail: 'is reserved' }]);
  assert.deepEqual((await invoke(handle, 'POST', '/posts', { slug: 'plain' })).json, { type: 'about:blank', title: 'Conflict', status: 409, detail: 'Taken elsewhere' });
  const errorLog = console.error;
  console.error = () => {};
  try { assert.equal((await invoke(handle, 'POST', '/posts', { slug: 'bug' })).status, 500); } finally { console.error = errorLog; }

  const client = createClient({
    api: { operations: { createPost: { id: 'createPost', method: 'POST', path: '/posts' } }, entities: {} },
    baseUrl: 'http://cms.local',
    fetch: (input, init) => handle(new Request(typeof input === 'string' ? input : input.url, init)),
  });
  await assert.rejects(client.mutate('createPost', {}, { slug: 'admin' }), (err) => err.status === 422 && err.fields.slug === 'is reserved');
});

test('createBackendHandler(model, db), the form of 0.0.64, still works and says once how to move', async () => {
  const model = { entities: { Note: { fields: { text: { type: 'string', required: true } } } } };
  const db = await openDatabase(model, ':memory:');
  const warnings = [];
  const onWarning = (w) => warnings.push(w);
  process.on('warning', onWarning);
  try {
    const old = createDeprecatedHandler(model, db);
    createDeprecatedHandler(model, db).close();
    assert.equal(typeof old.handler, 'function');
    assert.equal(typeof old.close, 'function');
    old.close();
    await new Promise((r) => setImmediate(r));
    assert.equal(warnings.filter((w) => w.code === 'XOONG_BACKEND_HANDLER').length, 1);
    assert.equal(typeof createDeprecatedHandler(model, createMemoryStore(model)), 'function', 'with a store it is the new handler');
  } finally { process.off('warning', onWarning); db.close(); }
  assert.throws(() => createBackendHandler(model, {}), /needs a store with list, get, insert, update and remove/);
  assert.throws(() => createMemoryStore(), /needs the model/);
});

test('the OpenAPI of the model has every route the handler answers, and passes xoong doctor and xoong sync', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xo-cms-'));
  try {
    const doc = generateOpenApi(cmsModel);
    const schemas = doc.components.schemas;
    assert.equal(schemas.Article.properties.title.type, 'object');
    assert.equal(schemas.Article.properties.title.additionalProperties, false);
    assert.equal(schemas.Article.properties.tags.items.type, 'string');
    assert.equal(schemas.Theme.properties.menuItems.items.type, 'object');
    assert.ok(schemas.ArticlePage.properties.counts);
    assert.equal(schemas.PagePage.properties.counts, undefined);
    assert.deepEqual(Object.keys(doc.paths['/theme']).sort(), ['get', 'put']);
    const op = (path, method = 'post') => doc.paths[path]?.[method];
    assert.equal(op('/theme/reset').operationId, 'resetTheme');
    assert.ok(op('/articles/{id}/publish').responses['200']);
    assert.ok(op('/articles/{id}/duplicate').responses['201']);
    assert.ok(op('/articles/{id}/purge').responses['204']);
    assert.equal(op('/articles/{id}/publish').requestBody, undefined, 'a write with no {body.x} takes no body');
    assert.deepEqual(op('/reviews/{id}/request-changes').requestBody.content['application/json'].schema.required, ['comment']);
    assert.deepEqual(op('/articles/bulk/status').requestBody.content['application/json'].schema.required, ['ids', 'status']);
    assert.ok(op('/articles/bulk/status').responses['200']);
    assert.ok(op('/articles/bulk/purge').responses['204']);
    assert.equal(op('/media/upload').operationId, 'uploadMedia');
    assert.ok(doc.components.responses.Error.content['application/problem+json']);

    const specFile = join(dir, 'openapi.json');
    await writeFile(specFile, JSON.stringify(doc, null, 2));
    const report = await doctor(specFile);
    assert.equal(report.errors, 0);
    assert.deepEqual(report.problems, []);
    const synced = await sync(specFile, { out: join(dir, 'out') });
    for (const name of ['publishArticle', 'duplicateArticle', 'purgeArticle', 'bulkStatusArticle', 'bulkPurgeArticle', 'requestChangesReview', 'publishSchedule', 'resetTheme', 'revokeOthersAccount', 'uploadMedia']) assert.ok(synced.operations[name], name);

    for (const dialect of ['sqlite', 'postgres', 'mysql']) {
      assert.match(generateSql(cmsModel, { dialect }), /deleted_at/);
      assert.match(generateDrizzle(cmsModel, { dialect }), /deletedAt/);
    }
    assert.deepEqual(validateModel(JSON.parse(formatModel(cmsModel))), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('the model refuses what is not a rule of the model: other records, who is asking, a bad default', () => {
  const bad = (entity) => validateModel({ entities: { Item: { fields: { status: { type: 'string' }, path: { type: 'string' } }, ...entity }, Other: { fields: { name: { type: 'string' } } } } }).map((p) => `${p.where}: ${p.message}`);
  assert.match(bad({ actions: { publish: { set: { status: 'x' }, also: { entity: 'Other', set: { name: 'y' } } } } })[0], /"also" is not part of a named write/);
  assert.match(bad({ actions: { mine: { set: { status: '{context.userId}' } } } })[0], /"\{context.userId\}" is not a placeholder/);
  assert.match(bad({ actions: { go: { set: { status: '{pathSlug}' } } } })[0], /"\{pathSlug\}" is not a placeholder/);
  assert.match(bad({ actions: { both: { set: { status: 'x' }, delete: true } } })[0], /exactly one of set, copy, delete/);
  assert.match(bad({ actions: { stamp: { set: { createdAt: 'now' } } } })[0], /managed by the backend/);
  assert.match(bad({ bulk: { dup: { copy: { status: 'x' } } } })[0], /"copy" is not part of a named write/);
  assert.match(bad({ bulk: { bad: { set: { nope: 'x' } } } })[0], /not a field of Item/);
  assert.match(bad({ fields: { code: { type: 'string', maxLength: 3, default: 'toolong' } } })[0], /the default must be at most 3 characters/);
  assert.match(validateModel({ entities: { Theme: { singleton: true, fields: { accent: { type: 'string', required: true } } } } }).map((p) => p.message)[0], /a required field of a singleton needs a default/);
  assert.match(validateModel({ entities: { Theme: { singleton: true, softDelete: true, fields: { a: { type: 'string' } } } } })[0].message, /singleton entity cannot have "softDelete"/);
  assert.match(validateModel({ entities: { Theme: { singleton: true, fields: { a: { type: 'string' } }, actions: { purge: { delete: true } } } } })[0].message, /cannot be deleted/);
});
