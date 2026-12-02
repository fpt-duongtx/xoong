import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  validateModel, parseModel, formatModel, emptyModel, addEntity, removeEntity, renameEntity, addField, changeField, renameField, removeField,
  generateOpenApi, generateSql, DIALECTS, analyze, ModelError,
} from '../src/index.js';
import { plural, tableName, pluralName } from '../src/model.js';

const run = promisify(execFile);
const cli = new URL('../src/cli.js', import.meta.url).pathname;
const USER = {
  name: { type: 'string', required: true, maxLength: 60 },
  email: { type: 'string', required: true, unique: true, maxLength: 120, format: 'email' },
  role: { type: 'string', required: true, enum: ['admin', 'member'], default: 'member' },
  active: { type: 'boolean', default: true },
  createdAt: { type: 'datetime' },
};
const model = () => addEntity(emptyModel('Team admin'), 'User', USER).model;

test('names: plurals, tables, and what a model may not use', () => {
  assert.deepEqual(['user', 'category', 'address', 'box', 'user_group'].map(plural), ['users', 'categories', 'addresses', 'boxes', 'user_groups']);
  assert.equal(tableName('UserGroup'), 'user_groups');
  assert.equal(pluralName('Category'), 'Categories');
  const bad = (m) => validateModel(m).map((p) => p.message);
  assert.ok(bad({ entities: { user: { fields: { a: { type: 'string' } } } } })[0].includes('not a valid entity name'));
  assert.ok(bad({ entities: { Group: { fields: { a: { type: 'string' } } } } })[0].includes('reserved'));
  assert.ok(bad({ entities: { Thing: { fields: { order: { type: 'string' } } } } })[0].includes('reserved'));
  assert.ok(bad({ entities: { Thing: { fields: { id: { type: 'integer' } } } } })[0].includes('"id" is made by the database'));
  assert.deepEqual(bad({ entities: { Thing: { fields: { n: { type: 'string', unique: true } } } } }), [], 'a unique text with no length is fine, except for MySQL (below)');
  assert.throws(() => generateSql({ entities: { Thing: { fields: { n: { type: 'string', unique: true } } } } }, { dialect: 'mysql' }), (e) => /mysql cannot keep a unique constraint/.test(e.message) && /maxLength/.test(e.fix));
  assert.match(generateSql({ entities: { Thing: { fields: { n: { type: 'string', unique: true } } } } }, { dialect: 'postgres' }), /"n" TEXT UNIQUE/);
  assert.ok(bad({ entities: { Thing: { fields: { n: { type: 'ref' } } } } })[0].includes('"to" must name an entity'));
  assert.ok(bad({ entities: { Thing: { fields: { n: { type: 'integer', default: 1.5 } } } } })[0].includes('default'));
  assert.ok(bad({ entities: { Thing: { fields: { ['x'.repeat(64)]: { type: 'string' } } } } }).some((m) => m.includes('longer than 63')));
  assert.deepEqual(validateModel(model()), []);
});

test('operations return a new model and what they touch, and refuse what breaks it', () => {
  const m = model();
  const a = addField(m, 'User', 'phone', { type: 'string', maxLength: 30 });
  assert.deepEqual(Object.keys(a.model.entities.User.fields).slice(-1), ['phone']);
  assert.ok(a.touches.some((t) => t.includes('column phone')));
  assert.equal(m.entities.User.fields.phone, undefined, 'the input is not changed');
  assert.deepEqual(addField(a.model, 'User', 'phone', { type: 'string', maxLength: 30 }).touches, [], 'the same definition is not an error');
  assert.throws(() => addField(a.model, 'User', 'phone', { type: 'integer' }), (e) => e instanceof ModelError && /changeField/.test(e.fix));
  assert.ok(addField(m, 'User', 'age', { type: 'integer', required: true }).touches.join().includes('give it a default'));
  const r = renameField(m, 'User', 'email', 'mail');
  assert.deepEqual(Object.keys(r.model.entities.User.fields), ['name', 'mail', 'role', 'active', 'createdAt'], 'a rename keeps the position');
  assert.throws(() => renameField(m, 'User', 'email', 'name'), /already exists/);
  const c = changeField(m, 'User', 'name', { maxLength: 80, required: null });
  assert.deepEqual(c.model.entities.User.fields.name, { type: 'string', maxLength: 80 });
  assert.throws(() => changeField(m, 'User', 'name', { type: 'nope' }), ModelError);
  assert.equal(removeField(m, 'User', 'phone' in m.entities.User.fields ? 'phone' : 'createdAt').model.entities.User.fields.createdAt, undefined);
  assert.throws(() => removeField(addEntity(emptyModel(), 'Tag', { label: { type: 'string' } }).model, 'Tag', 'label'), /only field/);
  assert.throws(() => addField(m, 'Nope', 'x', { type: 'string' }), (e) => /no entity "Nope"/.test(e.message) && /User/.test(e.fix));
  const e2 = renameEntity(m, 'User', 'Member');
  assert.deepEqual(Object.keys(e2.model.entities), ['Member']);
  assert.ok(e2.touches.join().includes('members'));
  assert.deepEqual(Object.keys(removeEntity(addEntity(m, 'Tag', { label: { type: 'string' } }).model, 'User').model.entities), ['Tag']);
  assert.throws(() => addEntity(m, 'User', { x: { type: 'string' } }), /already exists/);
});

test('formatModel is stable: a fixed order, and parse then format is a fixed point', () => {
  const text = formatModel(model());
  assert.ok(text.endsWith('}\n'));
  assert.equal(formatModel(parseModel(text)), text);
  const shuffled = { entities: { User: { fields: { name: { maxLength: 60, required: true, type: 'string' } } } }, title: 'T' };
  assert.deepEqual(Object.keys(JSON.parse(formatModel(shuffled))), ['title', 'entities']);
  assert.deepEqual(Object.keys(JSON.parse(formatModel(shuffled)).entities.User.fields.name), ['type', 'required', 'maxLength']);
  assert.throws(() => parseModel('{ nope'), /not valid JSON/);
});

test('the OpenAPI document follows the backend contract and xoong reads it without a finding', () => {
  const doc = generateOpenApi(model());
  assert.deepEqual(Object.keys(doc.paths), ['/users', '/users/{id}']);
  assert.deepEqual(Object.values(doc.paths['/users']).map((o) => o.operationId), ['listUsers', 'createUser']);
  assert.deepEqual(doc.components.schemas.UserPage.required, ['items', 'total']);
  const params = doc.paths['/users'].get.parameters.map((p) => p.name);
  assert.deepEqual(params, ['role', 'active', 'limit', 'offset', 'sort']);
  assert.deepEqual(doc.components.schemas.NewUser.required, ['name', 'email'], 'role has a default: it may be left out of a create');
  const a = analyze(doc);
  assert.deepEqual(a.problems.filter((p) => p.level === 'error'), []);
  assert.deepEqual(Object.keys(a.operations).sort(), ['createUser', 'deleteUser', 'getUser', 'listUsers', 'updateUser']);
  assert.equal(a.entities.User.id, 'id');
});

test('SQL for each database', () => {
  const m = model();
  assert.equal(generateSql(m, { dialect: 'postgres' }), `-- Made by xoong model (dialect: postgres). Change the model, not this file.

CREATE TABLE "users" (
  "id" INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  "name" VARCHAR(60) NOT NULL,
  "email" VARCHAR(120) NOT NULL UNIQUE,
  "role" TEXT NOT NULL DEFAULT 'member' CHECK ("role" IN ('admin', 'member')),
  "active" BOOLEAN DEFAULT TRUE,
  "created_at" TIMESTAMPTZ
);
`);
  assert.equal(generateSql(m, { dialect: 'mysql' }), `-- Made by xoong model (dialect: mysql). Change the model, not this file.

CREATE TABLE \`users\` (
  \`id\` INT AUTO_INCREMENT PRIMARY KEY,
  \`name\` VARCHAR(60) NOT NULL,
  \`email\` VARCHAR(120) NOT NULL UNIQUE,
  \`role\` VARCHAR(6) NOT NULL DEFAULT 'member' CHECK (\`role\` IN ('admin', 'member')),
  \`active\` BOOLEAN DEFAULT TRUE,
  \`created_at\` DATETIME
);
`);
  assert.throws(() => generateSql(m, { dialect: 'oracle' }), /Use one of sqlite, postgres, mysql/);
  const custom = generateSql(m, { dialect: { ...JSON.parse('{}'), name: 'mine', quote: (s) => `[${s}]`, id: 'INT', type: () => 'T', checks: () => [], literal: String } });
  assert.ok(custom.includes('CREATE TABLE [users]'), 'a library can pass its own dialect');
});

test('the SQLite output runs, enforces what the model says, and has the shape the API needs', async () => {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch { return; } // Node without node:sqlite
  const db = new DatabaseSync(':memory:');
  db.exec(generateSql(model()));
  const insert = db.prepare('INSERT INTO users (name, email, role) VALUES (?, ?, ?)');
  insert.run('Ada', 'ada@example.com', 'admin');
  assert.deepEqual({ ...db.prepare('SELECT id, role, active FROM users').get() }, { id: 1, role: 'admin', active: 1 });
  assert.throws(() => insert.run('Bob', 'ada@example.com', 'member'), /UNIQUE/);
  assert.throws(() => insert.run('Bob', 'bob@example.com', 'root'), /CHECK/);
  assert.throws(() => insert.run('x'.repeat(61), 'x@example.com', 'member'), /CHECK/);
  assert.throws(() => insert.run(null, 'n@example.com', 'member'), /NOT NULL/);
});

test('xoong model writes the files, refuses a bad model with the fix, and rejects an unknown dialect', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xo-model-'));
  const file = join(dir, 'model.json');
  await writeFile(file, formatModel(model()));
  const r = await run('node', [cli, 'model', file, '--dialect', 'postgres', '--out', join(dir, 'g')]);
  assert.match(r.stdout, /1 entities/);
  assert.ok((await readFile(join(dir, 'g/schema.postgres.sql'), 'utf8')).includes('TIMESTAMPTZ'));
  assert.equal(JSON.parse(await readFile(join(dir, 'g/openapi.json'), 'utf8')).openapi, '3.0.3');
  await writeFile(file, '{ "entities": { "Group": { "fields": { "a": { "type": "string" } } } } }');
  await assert.rejects(run('node', [cli, 'model', file, '--out', join(dir, 'h')]), (e) => e.code === 1 && /reserved/.test(e.stderr) && /Rename the entity/.test(e.stderr));
  await assert.rejects(run('node', [cli, 'model', file, '--dialect', 'oracle']), (e) => e.code === 1 && /sqlite, postgres, mysql|sqlite or postgres or mysql/.test(e.stderr));
});

test('the model sub-commands change the file, print what they touch, and refuse what breaks it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xo-model-edit-'));
  const file = join(dir, 'model.json');
  await writeFile(file, '{"entities":{"User":{"fields":{"name":{"type":"string"}}}}}');
  const x = (...args) => run('node', [cli, 'model', ...args]);
  const add = ['add-field', file, 'User.email', '--type', 'string', '--required', '--unique', '--max-length', '120', '--format', 'email'];
  const r1 = await x(...add);
  assert.match(r1.stdout, /changed .*model\.json/);
  assert.match(r1.stdout, /column email \(new/);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).entities.User.fields.email, { type: 'string', required: true, unique: true, maxLength: 120, format: 'email' });
  assert.match((await x(...add)).stdout, /nothing changed/, 'the same again is not an error');
  const before = await readFile(file, 'utf8');
  assert.match((await x('rename-field', file, 'User.name', 'fullName', '--dry-run')).stdout, /would change/);
  assert.equal(await readFile(file, 'utf8'), before, '--dry-run writes nothing');
  await x('change-field', file, 'User.email', '--set', 'maxLength=200', '--unset', 'format');
  await x('add-entity', file, 'Note', '--field', 'title:string', '--field', 'done:boolean');
  await x('add-field', file, 'User.age', '--type', 'integer', '--default', '18');
  const m = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(m.entities.User.fields.email, { type: 'string', required: true, unique: true, maxLength: 200 });
  assert.equal(m.entities.User.fields.age.default, 18);
  assert.deepEqual(Object.keys(m.entities.Note.fields), ['title', 'done']);
  await assert.rejects(x('remove-entity', file, 'Nope'), (e) => e.code === 1 && /no entity "Nope"/.test(e.stderr) && /Entities: User, Note/.test(e.stderr));
  await assert.rejects(x('add-field', file, 'User', '--type', 'string'), (e) => e.code === 1 && /not Entity\.field/.test(e.stderr));
  await assert.rejects(x('add-field', file, 'User.age2', '--type', 'integer', '--default', 'x'), (e) => e.code === 1 && /not a number/.test(e.stderr));
  const { generateOpenApi } = await import('../src/index.js');
  assert.ok(generateOpenApi(JSON.parse(await readFile(file, 'utf8'))).paths['/notes'], 'the edited model still generates');
});

test('uuid ids, json fields and references: validation, edits and what is generated', () => {
  const base = { entities: {
    User: { id: 'uuid', fields: { name: { type: 'string', required: true }, prefs: { type: 'json' } } },
    Post: { fields: { title: { type: 'string', required: true }, authorId: { type: 'ref', to: 'User', required: true, onDelete: 'cascade' }, editorId: { type: 'ref', to: 'User', onDelete: 'set null' } } },
  } };
  assert.deepEqual(validateModel(base), []);
  const bad = (m) => validateModel(m).map((p) => `${p.where}: ${p.message}`);
  const withPost = (field) => ({ entities: { ...base.entities, Post: { fields: { title: { type: 'string' }, ...field } } } });
  assert.match(bad(withPost({ a: { type: 'ref' } }))[0], /"to" must name an entity/);
  assert.match(bad(withPost({ a: { type: 'ref', to: 'Nope' } }))[0], /"Nope" is not one/);
  assert.match(bad(withPost({ a: { type: 'ref', to: 'User', onDelete: 'x' } }))[0], /onDelete/);
  assert.match(bad(withPost({ a: { type: 'ref', to: 'User', onDelete: 'set null', required: true } }))[0], /cannot be set to null/);
  assert.match(bad(withPost({ a: { type: 'ref', to: 'User', maxLength: 3 } }))[0], /does not apply to a reference/);
  assert.match(bad(withPost({ a: { type: 'json', unique: true } }))[0], /does not apply to json/);
  assert.match(bad(withPost({ a: { type: 'string', to: 'User' } }))[0], /is for references/);
  assert.match(bad({ entities: { Thing: { id: 'big', fields: { x: { type: 'string' } } } } })[0], /"id" is one of/);
  assert.match(bad({ entities: { Alpha: { fields: { b: { type: 'ref', to: 'Beta' } } }, Beta: { fields: { a: { type: 'ref', to: 'Alpha' } } } } })[0], /cycle: Alpha -> Beta -> Alpha/);
  assert.deepEqual(bad({ entities: { Node: { fields: { parent: { type: 'ref', to: 'Node' } } } } }), [], 'a reference to itself is fine');

  // the sql: parents first, a foreign key for each reference, the id of the target decides the column type
  const pg = generateSql(base, { dialect: 'postgres' });
  assert.ok(pg.indexOf('CREATE TABLE "users"') < pg.indexOf('CREATE TABLE "posts"'));
  assert.match(pg, /"id" UUID PRIMARY KEY DEFAULT gen_random_uuid\(\)/);
  assert.match(pg, /"prefs" JSONB/);
  assert.match(pg, /"author_id" UUID NOT NULL/);
  assert.match(pg, /FOREIGN KEY \("author_id"\) REFERENCES "users" \("id"\) ON DELETE CASCADE/);
  assert.match(pg, /ON DELETE SET NULL/);
  assert.match(generateSql(base, { dialect: 'mysql' }), /"?`id` CHAR\(36\) PRIMARY KEY DEFAULT \(UUID\(\)\)|`id` CHAR\(36\) PRIMARY KEY DEFAULT \(UUID\(\)\)/);
  assert.match(generateSql(base, { dialect: 'sqlite' }), /"prefs" TEXT CHECK \(json_valid\("prefs"\)\)/);
  assert.throws(() => generateSql(base, { dialect: { ...DIALECTS_SQLITE_NO_UUID() } }), /no definition/);

  // the document: the id is a uuid string, a reference has the id schema of its target, a filter for every reference
  const api = generateOpenApi(base);
  assert.deepEqual(api.components.schemas.User.properties.id, { type: 'string', format: 'uuid' });
  assert.deepEqual(api.components.schemas.Post.properties.authorId, { type: 'string', format: 'uuid' });
  assert.deepEqual(api.components.schemas.Post.properties.id, { type: 'integer' });
  assert.deepEqual(api.paths['/users/{id}'].parameters[0].schema, { type: 'string', format: 'uuid' });
  assert.ok(api.paths['/posts'].get.parameters.some((p) => p.name === 'authorId'));

  // edits: a reference follows a rename, and an entity that is pointed at cannot be removed
  const renamed = renameEntity(base, 'User', 'Member');
  assert.equal(renamed.model.entities.Post.fields.authorId.to, 'Member');
  assert.match(renamed.touches[0], /references follow: Post\.authorId, Post\.editorId/);
  assert.throws(() => removeEntity(base, 'User'), /pointed at by Post\.authorId, Post\.editorId/);
  const added = addField(base, 'User', 'mentorId', { type: 'ref', to: 'User' });
  assert.equal(added.model.entities.User.fields.mentorId.to, 'User');
  assert.ok(formatModel(addEntity(emptyModel(), 'Item', { n: { type: 'integer' } }, 'uuid').model).includes('"id": "uuid"'));
  assert.deepEqual(parseModel(formatModel(base)), base);
});

const DIALECTS_SQLITE_NO_UUID = () => { const { uuid, ...rest } = DIALECTS.sqlite; return rest; };

test('a plain uuid, the default now, and a json default: validation, SQL and the document', () => {
  const m = { entities: { Lead: { fields: {
    recordId: { type: 'uuid' },
    createdAt: { type: 'datetime', required: true, default: 'now' },
    day: { type: 'date', default: 'now' },
    data: { type: 'json', required: true, default: { a: [1] } },
  } } } };
  assert.deepEqual(validateModel(m), []);
  const bad = (f) => validateModel({ entities: { Lead: { fields: { x: f } } } }).map((p) => p.message);
  assert.match(bad({ type: 'datetime', default: '2020-01-01' })[0], /default of a datetime is "now"/);
  assert.match(bad({ type: 'uuid', maxLength: 3 })[0], /does not apply to a uuid/);
  assert.match(bad({ type: 'uuid', default: 'x' })[0], /does not apply to a uuid/);
  const pg = generateSql(m, { dialect: 'postgres' });
  assert.match(pg, /"record_id" UUID,/);
  assert.match(pg, /"created_at" TIMESTAMPTZ NOT NULL DEFAULT now\(\)/);
  assert.match(pg, /"day" DATE DEFAULT CURRENT_DATE/);
  assert.match(pg, /"data" JSONB NOT NULL DEFAULT '\{"a":\[1\]\}'::jsonb/);
  assert.match(generateSql(m, { dialect: 'mysql' }), /`created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP[\s\S]*`data` JSON NOT NULL DEFAULT \('\{"a":\[1\]\}'\)/);
  assert.match(generateSql(m, { dialect: 'sqlite' }), /"created_at" TEXT NOT NULL DEFAULT \(strftime\('%Y-%m-%dT%H:%M:%fZ', 'now'\)\)/);
  const api = generateOpenApi(m);
  assert.deepEqual(api.components.schemas.NewLead.required, undefined, 'every required field has a default');
  assert.deepEqual(api.components.schemas.Lead.properties.recordId, { type: 'string', format: 'uuid' });
  assert.equal(api.components.schemas.Lead.properties.createdAt.default, undefined, 'now is not a value of the document');
  assert.deepEqual(api.components.schemas.Lead.properties.data.default, { a: [1] });
  assert.throws(() => generateSql(m, { dialect: { ...DIALECTS.postgres, now: undefined } }), /no definition for the default "now"/);
});

test('an entity with a key: validation, edits, SQL and the document', () => {
  const base = { entities: {
    Redirect: { key: 'oldSlug', fields: { oldSlug: { type: 'string', maxLength: 80 }, target: { type: 'string' } } },
    Article: { id: 'uuid', fields: { title: { type: 'string', required: true } } },
    ArticleTag: { key: ['articleId', 'tag'], fields: { articleId: { type: 'ref', to: 'Article', onDelete: 'cascade' }, tag: { type: 'string', maxLength: 20 } } },
    Region: { key: 'userId', fields: { userId: { type: 'ref', to: 'Article' }, zone: { type: 'string' } } },
    Visit: { fields: { redirect: { type: 'ref', to: 'Redirect', required: true } } },
  } };
  assert.deepEqual(validateModel(base), []);
  const bad = (m) => validateModel(m).map((p) => `${p.where}: ${p.message}`);
  const one = (e) => ({ entities: { Thing: e } });
  assert.match(bad(one({ key: 'nope', fields: { a: { type: 'string' } } }))[0], /key "nope" is not a field/);
  assert.match(bad(one({ key: 'a', id: 'uuid', fields: { a: { type: 'string' } } }))[0], /cannot both be set/);
  assert.match(bad(one({ key: 'a', fields: { a: { type: 'boolean' } } }))[0], /a key is a string, integer, uuid or reference/);
  assert.match(bad(one({ key: 'a', fields: { a: { type: 'string', default: 'x' } } }))[0], /a key has no default/);
  assert.match(bad(one({ key: ['a', 'a'], fields: { a: { type: 'string' } } }))[0], /list of different field names/);
  assert.match(bad({ entities: { ...base.entities, Ptr: { fields: { t: { type: 'ref', to: 'ArticleTag' } } } } })[0], /ArticleTag has a composite key/);

  // SQL: no id column, a primary key line, references name the key column of the target, the length of a text key follows
  const pg = generateSql(base, { dialect: 'postgres' });
  assert.match(pg, /CREATE TABLE "redirects" \(\n  "old_slug" VARCHAR\(80\) NOT NULL,\n  "target" TEXT,\n  PRIMARY KEY \("old_slug"\)\n\);/);
  assert.match(pg, /PRIMARY KEY \("article_id", "tag"\),\n  FOREIGN KEY \("article_id"\) REFERENCES "articles" \("id"\) ON DELETE CASCADE/);
  assert.match(pg, /"redirect" VARCHAR\(80\) NOT NULL,\n  FOREIGN KEY \("redirect"\) REFERENCES "redirects" \("old_slug"\)/);
  assert.match(pg, /"user_id" UUID NOT NULL,[\s\S]*PRIMARY KEY \("user_id"\)/);
  assert.throws(() => generateSql({ entities: { R: { key: 'k', fields: { k: { type: 'string' } } } } }, { dialect: 'mysql' }), (e) => /mysql cannot use a text with no length as a key/.test(e.message));

  // the document: the key names the record in the path, x-xoong-id says so, a key is given on create and does not change
  const api = generateOpenApi(base);
  assert.ok(api.paths['/redirects/{oldSlug}'] && api.paths['/article-tags/{articleId}/{tag}'] && api.paths['/regions/{userId}']);
  assert.deepEqual(api.paths['/article-tags/{articleId}/{tag}'].parameters.map((p) => p.name), ['articleId', 'tag']);
  assert.deepEqual(api.components.schemas.ArticleTag['x-xoong-id'], ['articleId', 'tag']);
  assert.equal(api.components.schemas.Redirect['x-xoong-id'], 'oldSlug');
  assert.equal(api.components.schemas.Redirect.properties.id, undefined);
  assert.deepEqual(api.components.schemas.NewRedirect.required, ['oldSlug']);
  assert.deepEqual(Object.keys(api.components.schemas.UpdateRedirect.properties), ['target']);
  assert.deepEqual(api.components.schemas.Visit.properties.redirect, { type: 'string', maxLength: 80 });
  assert.deepEqual(api.components.schemas.Region.properties.userId, { type: 'string', format: 'uuid' });

  // edits: a key field cannot be removed, a rename follows, and the file keeps its shape
  assert.throws(() => removeField(base, 'Redirect', 'oldSlug'), /part of the key/);
  assert.equal(renameField(base, 'Redirect', 'oldSlug', 'slug').model.entities.Redirect.key, 'slug');
  assert.deepEqual(renameField(base, 'ArticleTag', 'tag', 'label').model.entities.ArticleTag.key, ['articleId', 'label']);
  assert.throws(() => removeEntity(base, 'Redirect'), /pointed at by Visit\.redirect/);
  const added = addEntity(emptyModel(), 'Setting', { name: { type: 'string', maxLength: 40 }, value: { type: 'json' } }, 'integer', 'name');
  assert.deepEqual(parseModel(formatModel(added.model)).entities.Setting.key, 'name');
  assert.ok(formatModel(added.model).indexOf('"key"') < formatModel(added.model).indexOf('"fields"'));
  assert.deepEqual(parseModel(formatModel(base)), base);
});

test('the command adds an entity with a key', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xo-key-'));
  const file = join(dir, 'model.json');
  await writeFile(file, JSON.stringify(model()));
  await run('node', [cli, 'model', 'add-entity', file, 'Setting', '--field', 'name:string', '--field', 'value:json', '--key', 'name']);
  await run('node', [cli, 'model', 'add-entity', file, 'UserTag', '--field', 'userId:ref:User', '--field', 'tag:string', '--key', 'userId,tag']);
  const m = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(m.entities.Setting.key, 'name');
  assert.deepEqual(m.entities.UserTag.key, ['userId', 'tag']);
  assert.equal(m.entities.Setting.id, undefined);
  await assert.rejects(run('node', [cli, 'model', 'add-entity', file, 'Bad', '--field', 'a:string', '--key', 'b']), (e) => /key "b" is not a field/.test(e.stderr));
  const out = await run('node', [cli, 'model', file, '--dialect', 'sqlite', '--out', join(dir, 'g')]);
  assert.match(out.stdout, /entities ->/);
  assert.match(await readFile(join(dir, 'g', 'schema.sqlite.sql'), 'utf8'), /PRIMARY KEY \("user_id", "tag"\)/);
});

test('an integer enum, a unique constraint on several fields, and a table name of its own', () => {
  const m = { entities: {
    Redirect: { unique: [['fromPath', 'host']], fields: { fromPath: { type: 'string', maxLength: 200 }, host: { type: 'string', maxLength: 80 }, statusCode: { type: 'integer', required: true, enum: [301, 302, 308], default: 301 } } },
    SiteTheme: { table: 'site_theme', fields: { palette: { type: 'json', required: true, default: {} } } },
    Visit: { fields: { themeId: { type: 'ref', to: 'SiteTheme' } } },
  } };
  assert.deepEqual(validateModel(m), []);
  const bad = (e) => validateModel({ entities: { Thing: { fields: { a: { type: 'string' }, b: { type: 'string' }, j: { type: 'json' }, n: { type: 'integer' } }, ...e } } }).map((p) => p.message);
  assert.match(bad({ unique: [['a']] })[0], /lists of two or more different field names/);
  assert.match(bad({ unique: [['a', 'nope']] })[0], /"nope", which is not a field/);
  assert.match(bad({ unique: [['a', 'j']] })[0], /json field cannot be part of a unique/);
  assert.match(bad({ unique: [['a', 'b'], ['b', 'a']] })[0], /twice/);
  assert.match(bad({ table: 'Site-Theme' })[0], /"table" is a name in lower case/);
  assert.match(validateModel({ entities: { A: { table: 'bs', fields: { x: { type: 'string' } } }, B: { fields: { x: { type: 'string' } } } } })[0].message, /both the table "bs"/);
  assert.match(bad({ key: ['a', 'b'], unique: [['b', 'a']] })[0], /is the key already/);
  assert.match(validateModel({ entities: { T: { fields: { n: { type: 'integer', enum: [1, 'x'] } } } } })[0].message, /"enum" is for strings or integers/);
  assert.match(validateModel({ entities: { T: { fields: { n: { type: 'integer', enum: [1, 2], default: 3 } } } } })[0].message, /not one of the enum values/);

  const pg = generateSql(m, { dialect: 'postgres' });
  assert.match(pg, /"status_code" INTEGER NOT NULL DEFAULT 301 CHECK \("status_code" IN \(301, 302, 308\)\)/);
  assert.match(pg, /UNIQUE \("from_path", "host"\)/);
  assert.match(pg, /CREATE TABLE "site_theme" \(/);
  assert.match(pg, /REFERENCES "site_theme" \("id"\)/);
  assert.throws(() => generateSql({ entities: { T: { unique: [['a', 'b']], fields: { a: { type: 'string' }, b: { type: 'string', maxLength: 5 } } } } }, { dialect: 'mysql' }), /mysql cannot keep a unique constraint/);
  const api = generateOpenApi(m);
  assert.deepEqual(api.components.schemas.Redirect.properties.statusCode, { type: 'integer', enum: [301, 302, 308], default: 301 });
  assert.ok(api.paths['/site-theme'] && api.paths['/site-theme/{id}'], 'the path follows the table name');
  assert.equal(api.paths['/site-theme'].get.operationId, 'listSiteThemes');

  // edits: a field of a constraint stays, a rename follows, a table name stays when the entity is renamed
  assert.throws(() => removeField(m, 'Redirect', 'host'), /part of a unique constraint/);
  assert.deepEqual(renameField(m, 'Redirect', 'host', 'site').model.entities.Redirect.unique, [['fromPath', 'site']]);
  const renamed = renameEntity(m, 'SiteTheme', 'Theme');
  assert.equal(renamed.model.entities.Theme.table, 'site_theme');
  assert.match(renamed.touches.join('\n'), /table site_theme keeps its name/);
  assert.deepEqual(parseModel(formatModel(m)), m);
  const out = JSON.parse(formatModel(m));
  assert.deepEqual(Object.keys(out.entities.Redirect), ['unique', 'fields']);
  assert.deepEqual(Object.keys(out.entities.SiteTheme), ['table', 'fields']);
});

test('the command adds an entity with a unique constraint and a table name', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xo-uniq-'));
  const file = join(dir, 'model.json');
  await writeFile(file, JSON.stringify(model()));
  await run('node', [cli, 'model', 'add-entity', file, 'Redirect', '--field', 'fromPath:string', '--field', 'host:string', '--unique', 'fromPath,host', '--table', 'link_redirect']);
  const m = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(m.entities.Redirect.unique, [['fromPath', 'host']]);
  assert.equal(m.entities.Redirect.table, 'link_redirect');
  await run('node', [cli, 'model', 'change-field', file, 'User.age', '--set', 'enum=[1,2]']).catch(() => {});
  const out = await run('node', [cli, 'model', file, '--dialect', 'postgres', '--out', join(dir, 'g')]);
  assert.match(await readFile(join(dir, 'g', 'schema.postgres.sql'), 'utf8'), /CREATE TABLE "link_redirect"[\s\S]*UNIQUE \("from_path", "host"\)/);
  assert.ok(out.stdout);
});
