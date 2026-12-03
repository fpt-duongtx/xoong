import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackendHandler, createMemoryStore, BackendError } from '../src/backend.js';
import { validateModel, formatModel } from '../src/model.js';
import { generateOpenApi, generateSql } from '../src/model-generate.js';
import { generateDrizzle } from '../src/model-drizzle.js';
import { doctor, sync } from '../src/commands.js';
import { createClient } from '../../data/src/client.js';

/** Full CMS model covering every entity pattern, action, singleton, softDelete, object/list, search, counts, upload. */
const cmsModel = {
  title: 'Rainlet CMS',
  entities: {
    Collection: {
      id: 'uuid',
      softDelete: true,
      search: ['name', 'slug'],
      fields: {
        slug: { type: 'string', required: true, unique: true, maxLength: 80 },
        name: { type: 'string', required: true, maxLength: 120 },
        createdAt: { type: 'datetime' },
        updatedAt: { type: 'datetime' },
      },
      actions: {
        restore: { set: { deletedAt: null } },
      },
    },
    Article: {
      id: 'uuid',
      softDelete: true,
      search: ['title', 'slug', 'tags'],
      counts: 'status',
      fields: {
        slug: { type: 'string', required: true, unique: true, maxLength: 120 },
        title: {
          type: 'object',
          required: true,
          fields: {
            en: { type: 'string', required: true, maxLength: 200 },
            vi: { type: 'string', maxLength: 200 },
            zh: { type: 'string', maxLength: 200 },
            ru: { type: 'string', maxLength: 200 },
            es: { type: 'string', maxLength: 200 },
          },
        },
        tags: { type: 'list', items: { type: 'string', maxLength: 40 }, default: [] },
        status: { type: 'string', required: true, enum: ['draft', 'published', 'archived'], default: 'draft' },
        featured: { type: 'boolean', default: false },
        collectionId: { type: 'ref', to: 'Collection', onDelete: 'restrict' },
        publishedAt: { type: 'datetime' },
        createdAt: { type: 'datetime' },
        updatedAt: { type: 'datetime' },
      },
      actions: {
        publish: { set: { status: 'published', publishedAt: 'now' } },
        unpublish: { set: { status: 'draft', publishedAt: null } },
        restore: { set: { deletedAt: null } },
        duplicate: { copy: { slug: '{slug}-copy', status: 'draft', publishedAt: null } },
        purge: { delete: true },
      },
      bulk: {
        status: { set: { status: '{body.status}' } },
      },
    },
    Page: {
      id: 'uuid',
      softDelete: true,
      search: ['slug'],
      fields: {
        slug: { type: 'string', required: true, unique: true, maxLength: 120 },
        status: { type: 'string', required: true, enum: ['draft', 'published'], default: 'draft' },
        publishedAt: { type: 'datetime' },
        createdAt: { type: 'datetime' },
        updatedAt: { type: 'datetime' },
      },
      actions: {
        publish: { set: { status: 'published', publishedAt: 'now' } },
        unpublish: { set: { status: 'draft', publishedAt: null } },
        restore: { set: { deletedAt: null } },
      },
    },
    Review: {
      fields: {
        articleId: { type: 'ref', to: 'Article', required: true, onDelete: 'cascade' },
        status: { type: 'string', required: true, enum: ['pending', 'approved', 'changes_requested'], default: 'pending' },
        comment: { type: 'string', maxLength: 500 },
        createdAt: { type: 'datetime' },
        updatedAt: { type: 'datetime' },
      },
      actions: {
        requestChanges: { set: { status: 'changes_requested', comment: '{body.comment}' } },
        approve: { set: { status: 'approved' } },
      },
    },
    Schedule: {
      fields: {
        kind: { type: 'string', required: true, enum: ['article', 'page'] },
        path: { type: 'string', required: true, maxLength: 200 },
        at: { type: 'datetime', required: true },
        status: { type: 'string', required: true, enum: ['queued', 'live', 'cancelled'], default: 'queued' },
        createdAt: { type: 'datetime' },
        updatedAt: { type: 'datetime' },
      },
      actions: {
        unschedule: { set: { status: 'cancelled' } },
        reschedule: { set: { at: '{body.at}' } },
        publish: {
          set: { status: 'live' },
          also: { entity: '{kind}', match: { slug: '{pathSlug}' }, set: { status: 'published' } },
        },
      },
    },
    ApiKey: {
      id: 'uuid',
      fields: {
        name: { type: 'string', required: true, maxLength: 80 },
        prefix: { type: 'string', required: true, unique: true, maxLength: 24 },
        revokedAt: { type: 'datetime' },
        createdAt: { type: 'datetime' },
      },
      actions: {
        revoke: { set: { revokedAt: 'now' } },
      },
    },
    AuditIssue: {
      fields: {
        code: { type: 'string', required: true },
        status: { type: 'string', required: true, enum: ['open', 'ignored', 'fixed'], default: 'open' },
      },
      actions: {
        ignore: { set: { status: 'ignored' } },
      },
    },
    Theme: {
      singleton: true,
      fields: {
        accent: { type: 'string', required: true, default: '#2563eb' },
        radius: { type: 'integer', required: true, default: 8 },
        menuItems: {
          type: 'list',
          default: [],
          items: {
            type: 'object',
            fields: {
              label: { type: 'string', required: true },
              href: { type: 'string', required: true, format: 'uri' },
            },
          },
        },
        updatedAt: { type: 'datetime' },
      },
      actions: {
        reset: { set: { accent: '#2563eb', radius: 8, menuItems: [] } },
      },
    },
    Session: {
      id: 'uuid',
      fields: {
        userId: { type: 'string', required: true },
        label: { type: 'string' },
      },
    },
    Account: {
      singleton: true,
      fields: {
        email: { type: 'string', format: 'email' },
        totpPending: { type: 'string' },
      },
      actions: {
        totpCancel: { set: { totpPending: null } },
        revokeOthers: {
          delete: true,
          entity: 'Session',
          match: { userId: '{context.userId}' },
          except: { id: '{context.sessionId}' },
        },
      },
    },
    Trash: {
      id: 'uuid',
      fields: {
        kind: { type: 'string', required: true },
        label: { type: 'string', required: true },
      },
      actions: {
        purge: { delete: true },
      },
    },
    Media: {
      id: 'uuid',
      table: 'media',
      upload: true,
      fields: {
        url: { type: 'string', required: true },
        mime: { type: 'string', required: true },
        createdAt: { type: 'datetime' },
      },
    },
  },
};

/** Helper to call a Web Request handler cleanly without opening any port or SQLite. */
async function invoke(handle, method, path, body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await handle(new Request(`http://cms.local${path}`, init));
  if (res === null) return null;
  const text = await res.text();
  return {
    status: res.status,
    type: res.headers.get('content-type') ?? '',
    json: text ? JSON.parse(text) : undefined,
    res,
  };
}

/** A minimal plain in-memory store written by a host app (5 methods only, no SQLite). */
function customPlainMemoryStore() {
  const tables = new Map();
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name);
  };
  return {
    list: (entity) => [...table(entity).values()].map((r) => structuredClone(r)),
    get: (entity, id) => { const r = table(entity).get(String(id)); return r ? structuredClone(r) : null; },
    insert: (entity, row) => { const copy = structuredClone(row); table(entity).set(String(copy.id), copy); return structuredClone(copy); },
    update: (entity, id, row) => { const t = table(entity); if (!t.has(String(id))) return null; const copy = structuredClone(row); t.set(String(id), copy); return structuredClone(copy); },
    remove: (entity, id) => table(entity).delete(String(id)),
  };
}

test('memory store without SQLite: CRUD, validation, timestamps, soft-delete, q/limit/sort/counts, singleton, actions, bulk, also, context', async () => {
  assert.deepEqual(validateModel(cmsModel), []);

  const store = customPlainMemoryStore();
  const handle = createBackendHandler(cmsModel, store, {
    context: (req) => ({
      userId: req.headers.get('x-user-id'),
      sessionId: req.headers.get('x-session-id'),
    }),
  });

  // 1. Unknown routes return null (so host server handles /health, /session, etc.)
  assert.equal(await invoke(handle, 'GET', '/health'), null);
  assert.equal(await invoke(handle, 'POST', '/session', { email: 'a@b.com' }), null);
  assert.equal(await invoke(handle, 'POST', '/articles/1/does-not-exist', {}), null);
  // Media has upload: true, but no options.hooks.upload was passed -> no upload route!
  assert.equal(await invoke(handle, 'POST', '/media/upload', {}), null);

  // 2. Create Collection + Article (uuid id, createdAt/updatedAt auto-set, body id/timestamps ignored)
  const col = await invoke(handle, 'POST', '/collections', { slug: 'guides', name: 'Guides' });
  assert.equal(col.status, 201);
  assert.match(col.json.id, /^[0-9a-f-]{36}$/i);

  const a1 = await invoke(handle, 'POST', '/articles', {
    id: '11111111-1111-4111-8111-111111111111',
    createdAt: '1999-01-01T00:00:00.000Z',
    updatedAt: '1999-01-01T00:00:00.000Z',
    slug: 'hello-world',
    title: { en: 'Hello World', vi: 'Xin chào' },
    tags: ['intro', 'cms'],
    collectionId: col.json.id,
  });
  assert.equal(a1.status, 201);
  assert.notEqual(a1.json.id, '11111111-1111-4111-8111-111111111111', 'body id is ignored');
  assert.notEqual(a1.json.createdAt, '1999-01-01T00:00:00.000Z', 'body createdAt is ignored');
  assert.equal(a1.json.createdAt, a1.json.updatedAt);
  assert.equal(a1.json.status, 'draft');
  assert.equal(a1.json.featured, false);
  assert.deepEqual(a1.json.tags, ['intro', 'cms']);
  assert.equal(a1.json.deletedAt, null);

  // Duplicate slug -> 422 application/problem+json with #/slug pointer
  const dup = await invoke(handle, 'POST', '/articles', {
    slug: 'hello-world',
    title: { en: 'Another' },
  });
  assert.equal(dup.status, 422);
  assert.equal(dup.type, 'application/problem+json; charset=utf-8');
  assert.deepEqual(dup.json.errors, [{ pointer: '#/slug', detail: 'is already used' }]);

  // Nested object & list validation -> nested JSON pointers (#/title/en, #/tags/1)
  const badNested = await invoke(handle, 'POST', '/articles', {
    slug: 'bad-nested',
    title: { vi: 'Missing English' },
    tags: ['ok', 42],
  });
  assert.equal(badNested.status, 422);
  assert.deepEqual(badNested.json.errors, [
    { pointer: '#/title/en', detail: 'is required' },
    { pointer: '#/tags/1', detail: 'must be a string' },
  ]);

  // Ref pointing to nonexistent collection -> 422
  const badRef = await invoke(handle, 'POST', '/articles', {
    slug: 'bad-ref',
    title: { en: 'Bad Ref' },
    collectionId: '22222222-2222-4222-8222-222222222222',
  });
  assert.equal(badRef.status, 422);
  assert.deepEqual(badRef.json.errors, [{ pointer: '#/collectionId', detail: 'does not exist in Collection' }]);

  // 3. Action `publish` changes status + sets publishedAt and returns the updated row
  const pub = await invoke(handle, 'POST', `/articles/${a1.json.id}/publish`);
  assert.equal(pub.status, 200);
  assert.equal(pub.json.status, 'published');
  assert.match(pub.json.publishedAt, /^\d{4}-\d\d-\d\dT/);

  // 4. Action `duplicate` creates a new row with `{slug}-copy` and returns 201
  const copy = await invoke(handle, 'POST', `/articles/${a1.json.id}/duplicate`);
  assert.equal(copy.status, 201);
  assert.notEqual(copy.json.id, a1.json.id);
  assert.equal(copy.json.slug, 'hello-world-copy');
  assert.equal(copy.json.status, 'draft');
  assert.equal(copy.json.publishedAt, null);
  assert.deepEqual(copy.json.title, { en: 'Hello World', vi: 'Xin chào' });

  // Create a third article and soft-delete it
  const a3 = await invoke(handle, 'POST', '/articles', {
    slug: 'to-trash',
    title: { en: 'Deleted Post' },
    tags: ['old'],
  });
  assert.equal((await invoke(handle, 'DELETE', `/articles/${a3.json.id}`)).status, 204);
  assert.equal((await invoke(handle, 'GET', `/articles/${a3.json.id}`)).status, 404, 'soft-deleted row hidden from GET');

  // 5. List: q search, limit, sort (and invalid sort -> 400), counts, soft-deleted hidden
  const listAll = await invoke(handle, 'GET', '/articles?limit=1&sort=-slug');
  assert.equal(listAll.status, 200);
  assert.equal(listAll.json.total, 2, 'soft-deleted article excluded');
  assert.equal(listAll.json.items.length, 1);
  assert.equal(listAll.json.items[0].slug, 'hello-world-copy');
  assert.deepEqual(listAll.json.counts, { all: 2, draft: 1, published: 1, archived: 0 });

  const searchRes = await invoke(handle, 'GET', '/articles?q=xin%20ch%C3%A0o');
  assert.equal(searchRes.status, 200);
  assert.equal(searchRes.json.total, 2, 'matches nested localized object field');

  const filterStatus = await invoke(handle, 'GET', '/articles?status=published');
  assert.equal(filterStatus.json.total, 1);
  assert.deepEqual(filterStatus.json.counts, { all: 2, draft: 1, published: 1, archived: 0 }, 'counts reflect all statuses before status filter');

  assert.equal((await invoke(handle, 'GET', '/articles?sort=nope')).status, 400);
  assert.equal((await invoke(handle, 'GET', '/articles?sort=title')).status, 400, 'object field cannot be sorted');
  assert.equal((await invoke(handle, 'GET', '/articles?limit=0')).status, 400);
  assert.equal((await invoke(handle, 'GET', '/articles?status=invalid')).status, 400);

  // 6. Restore soft-deleted article, then unpublish, then purge (hard delete)
  const restored = await invoke(handle, 'POST', `/articles/${a3.json.id}/restore`);
  assert.equal(restored.status, 200);
  assert.equal(restored.json.deletedAt, null);
  assert.equal((await invoke(handle, 'GET', `/articles/${a3.json.id}`)).status, 200);

  const unpub = await invoke(handle, 'POST', `/articles/${a1.json.id}/unpublish`);
  assert.equal(unpub.status, 200);
  assert.equal(unpub.json.status, 'draft');
  assert.equal(unpub.json.publishedAt, null);

  // Hard delete via `purge` on Trash and Article
  const trash = await invoke(handle, 'POST', '/trashes', { kind: 'article', label: 'old' });
  assert.equal((await invoke(handle, 'POST', `/trashes/${trash.json.id}/purge`)).status, 204);
  assert.equal((await invoke(handle, 'GET', `/trashes/${trash.json.id}`)).status, 404);

  // Hard delete blocked with 409 when referenced (`onDelete: restrict`)
  await invoke(handle, 'POST', `/articles/${a3.json.id}/purge`);
  assert.equal((await invoke(handle, 'GET', `/articles/${a3.json.id}`)).status, 404);

  // 7. Bulk status action
  const bulk = await invoke(handle, 'POST', '/articles/bulk/status', {
    ids: [a1.json.id, copy.json.id],
    status: 'archived',
  });
  assert.equal(bulk.status, 200);
  assert.equal(bulk.json.count, 2);
  assert.deepEqual(bulk.json.items.map((x) => x.status), ['archived', 'archived']);

  // 8. Page & Collection restore/publish/unpublish
  const page = await invoke(handle, 'POST', '/pages', { slug: 'about' });
  assert.equal((await invoke(handle, 'POST', `/pages/${page.json.id}/publish`)).json.status, 'published');
  assert.equal((await invoke(handle, 'POST', `/pages/${page.json.id}/unpublish`)).json.status, 'draft');
  await invoke(handle, 'DELETE', `/pages/${page.json.id}`);
  assert.equal((await invoke(handle, 'POST', `/pages/${page.json.id}/restore`)).json.deletedAt, null);

  await invoke(handle, 'DELETE', `/collections/${col.json.id}`);
  assert.equal((await invoke(handle, 'GET', `/collections/${col.json.id}`)).status, 404);
  assert.equal((await invoke(handle, 'POST', `/collections/${col.json.id}/restore`)).json.deletedAt, null);

  // 9. Review: requestChanges (reads comment from body) & approve
  const rev = await invoke(handle, 'POST', '/reviews', { articleId: a1.json.id });
  const reqCh = await invoke(handle, 'POST', `/reviews/${rev.json.id}/request-changes`, { comment: 'Fix intro typo' });
  assert.equal(reqCh.status, 200);
  assert.equal(reqCh.json.status, 'changes_requested');
  assert.equal(reqCh.json.comment, 'Fix intro typo');
  const appr = await invoke(handle, 'POST', `/reviews/${rev.json.id}/approve`);
  assert.equal(appr.json.status, 'approved');

  // 10. Schedule: reschedule, unschedule, and publish with `also` (`{kind}` + `{pathSlug}`)
  const sched = await invoke(handle, 'POST', '/schedules', {
    kind: 'article',
    path: '/blog/hello-world',
    at: '2026-12-10T09:00:00.000Z',
  });
  const resched = await invoke(handle, 'POST', `/schedules/${sched.json.id}/reschedule`, { at: '2026-12-11T10:00:00.000Z' });
  assert.equal(resched.json.at, '2026-12-11T10:00:00.000Z');
  const pubSched = await invoke(handle, 'POST', `/schedules/${sched.json.id}/publish`);
  assert.equal(pubSched.status, 200);
  assert.equal(pubSched.json.status, 'live');
  // The `also` write published Article with slug `hello-world`!
  assert.equal((await invoke(handle, 'GET', `/articles/${a1.json.id}`)).json.status, 'published');
  assert.equal((await invoke(handle, 'POST', `/schedules/${sched.json.id}/unschedule`)).json.status, 'cancelled');

  // 11. ApiKey revoke & AuditIssue ignore
  const key = await invoke(handle, 'POST', '/api-keys', { name: 'CI', prefix: 'rk_123' });
  const revoked = await invoke(handle, 'POST', `/api-keys/${key.json.id}/revoke`);
  assert.match(revoked.json.revokedAt, /^\d{4}-\d\d-\d\dT/);

  const issue = await invoke(handle, 'POST', '/audit-issues', { code: 'BROKEN_LINK' });
  assert.equal((await invoke(handle, 'POST', `/audit-issues/${issue.json.id}/ignore`)).json.status, 'ignored');

  // 12. Singleton Theme: GET, PUT, reset action (and no list/id routes)
  const themeInit = await invoke(handle, 'GET', '/theme');
  assert.equal(themeInit.status, 200);
  assert.deepEqual(themeInit.json, { accent: '#2563eb', radius: 8, menuItems: [], updatedAt: null });

  const themePut = await invoke(handle, 'PUT', '/theme', {
    accent: '#111111',
    radius: 12,
    menuItems: [{ label: 'Docs', href: 'https://example.com/docs' }],
  });
  assert.equal(themePut.status, 200);
  assert.equal(themePut.json.accent, '#111111');
  assert.equal(themePut.json.radius, 12);
  assert.equal(themePut.json.menuItems.length, 1);
  assert.match(themePut.json.updatedAt, /^\d{4}-\d\d-\d\dT/);

  const badTheme = await invoke(handle, 'PUT', '/theme', {
    menuItems: [{ label: 'Bad', href: 'not-a-url' }],
  });
  assert.equal(badTheme.status, 422);
  assert.deepEqual(badTheme.json.errors, [{ pointer: '#/menuItems/0/href', detail: 'must be a URL' }]);

  const themeReset = await invoke(handle, 'POST', '/theme/reset');
  assert.equal(themeReset.status, 200);
  assert.equal(themeReset.json.accent, '#2563eb');
  assert.equal(themeReset.json.radius, 8);
  assert.deepEqual(themeReset.json.menuItems, []);
  assert.equal(await invoke(handle, 'GET', '/theme/1'), null, 'singleton has no id route');

  // 13. Account singleton: totpCancel & revokeOthers using context(request)
  await invoke(handle, 'PUT', '/account', { email: 'duong@example.com', totpPending: 'SECRET' });
  const cancelled = await invoke(handle, 'POST', '/account/totp-cancel');
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.json.totpPending, null);

  const s1 = (await invoke(handle, 'POST', '/sessions', { userId: 'u1', label: 'Current' })).json;
  const s2 = (await invoke(handle, 'POST', '/sessions', { userId: 'u1', label: 'Phone' })).json;
  const s3 = (await invoke(handle, 'POST', '/sessions', { userId: 'u2', label: 'Other user' })).json;
  const revOthers = await invoke(handle, 'POST', '/account/revoke-others', undefined, {
    'x-user-id': 'u1',
    'x-session-id': s1.id,
  });
  assert.equal(revOthers.status, 200);
  assert.deepEqual(revOthers.json, { deleted: 1 });
  const remaining = (await invoke(handle, 'GET', '/sessions')).json.items.map((x) => x.id).sort();
  assert.deepEqual(remaining, [s1.id, s3.id].sort());
  assert.equal((await invoke(handle, 'GET', `/sessions/${s2.id}`)).status, 404);
});

test('ref 409 on hard delete, composite unique 422, beforeWrite hook, upload hook, and @xoong/data error parsing', async () => {
  const model = {
    entities: {
      Author: {
        fields: { name: { type: 'string', required: true } },
      },
      Post: {
        unique: [['locale', 'slug']],
        fields: {
          locale: { type: 'string', required: true },
          slug: { type: 'string', required: true },
          authorId: { type: 'ref', to: 'Author', required: true, onDelete: 'restrict' },
        },
      },
      Asset: {
        upload: true,
        fields: { url: { type: 'string', required: true } },
      },
    },
  };
  const store = createMemoryStore(model);
  const handle = createBackendHandler(model, store, {
    context: () => ({ role: 'editor' }),
    hooks: {
      beforeWrite({ entity, action, body, context }) {
        if (entity === 'Post' && body.slug === 'admin') {
          throw new BackendError(422, 'Reserved slug', { slug: 'is reserved' });
        }
        if (entity === 'Post' && action === 'create' && typeof body.slug === 'string') {
          return { ...body, slug: body.slug.toLowerCase().trim(), ...(context.role ? {} : {}) };
        }
      },
      async upload({ entity }) {
        assert.equal(entity, 'Asset');
        return { url: '/uploads/photo.webp' };
      },
    },
  });

  const author = (await invoke(handle, 'POST', '/authors', { name: 'Ada' })).json;
  // beforeWrite transforms slug to lowercase
  const p1 = await invoke(handle, 'POST', '/posts', { locale: 'en', slug: '  Hello  ', authorId: author.id });
  assert.equal(p1.status, 201);
  assert.equal(p1.json.slug, 'hello');

  // beforeWrite throws field error -> 422 application/problem+json
  const reserved = await invoke(handle, 'POST', '/posts', { locale: 'en', slug: 'admin', authorId: author.id });
  assert.equal(reserved.status, 422);
  assert.deepEqual(reserved.json.errors, [{ pointer: '#/slug', detail: 'is reserved' }]);

  // Composite unique violation -> 422 with both pointers
  const dup = await invoke(handle, 'POST', '/posts', { locale: 'en', slug: 'hello', authorId: author.id });
  assert.equal(dup.status, 422);
  assert.deepEqual(dup.json.errors, [
    { pointer: '#/locale', detail: 'is already used' },
    { pointer: '#/slug', detail: 'is already used' },
  ]);

  // Ref restrict -> 409 when referenced
  const blocked = await invoke(handle, 'DELETE', `/authors/${author.id}`);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.type, 'application/problem+json; charset=utf-8');

  // Upload route works when hook is provided
  const up = await invoke(handle, 'POST', '/assets/upload', {});
  assert.equal(up.status, 201);
  assert.equal(up.json.url, '/uploads/photo.webp');

  // Verify @xoong/data client parses our RFC 9457 problem+json errors into err.fields
  const client = createClient({
    api: { operations: { createPost: { id: 'createPost', method: 'POST', path: '/posts' } }, entities: {} },
    baseUrl: 'http://cms.local',
    fetch: (input, init) => handle(new Request(typeof input === 'string' ? input : input.url, init)),
  });
  await assert.rejects(
    client.mutate('createPost', {}, { locale: 'en', slug: 'admin', authorId: author.id }),
    (err) => err.status === 422 && err.fields?.slug === 'is reserved',
  );
});

test('generated OpenAPI has all action/bulk/singleton/object/list schemas and passes xoong doctor & sync with 0 errors', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xo-cms-'));
  try {
    const doc = generateOpenApi(cmsModel);
    // Object and list fields keep proper OpenAPI types (never coerced to string)
    assert.equal(doc.components.schemas.Article.properties.title.type, 'object');
    assert.equal(doc.components.schemas.Article.properties.title.properties.en.type, 'string');
    assert.equal(doc.components.schemas.Article.properties.tags.type, 'array');
    assert.equal(doc.components.schemas.Article.properties.tags.items.type, 'string');
    assert.equal(doc.components.schemas.Theme.properties.menuItems.type, 'array');
    assert.equal(doc.components.schemas.Theme.properties.menuItems.items.type, 'object');
    // Counts included on ArticlePage, absent on PagePage
    assert.ok(doc.components.schemas.ArticlePage.properties.counts);
    assert.equal(doc.components.schemas.PagePage.properties.counts, undefined);
    // Singleton Theme has GET and PUT at /theme, no list or id routes
    assert.equal(doc.paths['/theme'].get.operationId, 'getTheme');
    assert.equal(doc.paths['/theme'].put.operationId, 'updateTheme');
    assert.equal(doc.paths['/theme'].post, undefined);
    assert.equal(doc.paths['/theme/reset'].post.operationId, 'resetTheme');
    // Action & bulk operationIds
    assert.equal(doc.paths['/articles/{id}/publish'].post.operationId, 'publishArticle');
    assert.equal(doc.paths['/articles/{id}/duplicate'].post.operationId, 'duplicateArticle');
    assert.equal(doc.paths['/articles/bulk/status'].post.operationId, 'bulkStatusArticle');
    assert.equal(doc.paths['/reviews/{id}/request-changes'].post.operationId, 'requestChangesReview');
    assert.equal(doc.paths['/schedules/{id}/publish'].post.operationId, 'publishSchedule');
    assert.equal(doc.paths['/account/totp-cancel'].post.operationId, 'totpCancelAccount');
    assert.equal(doc.paths['/account/revoke-others'].post.operationId, 'revokeOthersAccount');
    assert.equal(doc.paths['/trashes/{id}/purge'].post.operationId, 'purgeTrash');
    assert.equal(doc.paths['/media/upload'].post.operationId, 'uploadMedia');
    // RFC 9457 error response in OpenAPI
    assert.ok(doc.components.responses.Error.content['application/problem+json']);

    // Run xoong doctor and xoong sync on the generated spec
    const specFile = join(dir, 'openapi.json');
    await writeFile(specFile, JSON.stringify(doc, null, 2));
    const report = await doctor(specFile);
    assert.equal(report.errors, 0, 'xoong doctor has 0 errors');
    assert.deepEqual(report.problems, [], 'xoong doctor has 0 problems');

    const synced = await sync(specFile, { out: join(dir, 'out') });
    for (const op of ['publishArticle', 'duplicateArticle', 'bulkStatusArticle', 'requestChangesReview', 'publishSchedule', 'resetTheme', 'totpCancelAccount', 'revokeOthersAccount', 'purgeTrash', 'uploadMedia']) {
      assert.ok(synced.operations[op], `xoong sync emitted operation ${op}`);
    }

    // SQL (all 3 dialects) & Drizzle generation succeed cleanly with object, list, softDelete, singleton
    for (const dialect of ['sqlite', 'postgres', 'mysql']) {
      const sql = generateSql(cmsModel, { dialect });
      assert.match(sql, /deleted_at/);
      const drizzle = generateDrizzle(cmsModel, { dialect });
      assert.match(drizzle, /deletedAt/);
    }
    // formatModel preserves new entity & field properties cleanly
    assert.deepEqual(validateModel(JSON.parse(formatModel(cmsModel))), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('model validation catches invalid singleton, softDelete, search, counts, object, list, actions, and bulk', () => {
  const bad = (m) => validateModel(m).map((p) => `${p.where}: ${p.message}`);
  assert.match(bad({ entities: { Theme: { singleton: true, softDelete: true, fields: { a: { type: 'string' } } } } })[0], /singleton entity cannot have "softDelete"/);
  assert.match(bad({ entities: { Item: { counts: 'title', fields: { title: { type: 'string' } } } } })[0], /does not have an "enum"/);
  assert.match(bad({ entities: { Item: { search: ['missing'], fields: { title: { type: 'string' } } } } })[0], /not a field of Item/);
  assert.match(bad({ entities: { Item: { fields: { obj: { type: 'object', unique: true } } } } })[0], /"unique" does not apply to object/);
  assert.match(bad({ entities: { Item: { fields: { tags: { type: 'list', default: 'nope' } } } } })[0], /default of a list field must be an array/);
  assert.match(bad({ entities: { Item: { fields: { status: { type: 'string' } }, actions: { bad: { set: { nope: 1 } } } } } })[0], /not a field of Item/);
  assert.match(bad({ entities: { Item: { fields: { status: { type: 'string' } }, actions: { both: { set: { status: 'x' }, delete: true } } } } })[0], /exactly one of/);
  assert.match(bad({ entities: { Item: { fields: { status: { type: 'string' } }, bulk: { bad: { set: { nope: 'x' } } } } } })[0], /not a field of Item/);
});
