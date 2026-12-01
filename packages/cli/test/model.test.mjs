import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  validateModel, parseModel, formatModel, emptyModel, addEntity, removeEntity, renameEntity, addField, changeField, renameField, removeField,
  generateOpenApi, generateSql, analyze, ModelError,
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
  assert.ok(bad({ entities: { Thing: { fields: { n: { type: 'string', unique: true } } } } })[0].includes('maxLength'));
  assert.ok(bad({ entities: { Thing: { fields: { n: { type: 'ref' } } } } })[0].includes('not supported yet'));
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
  assert.deepEqual(doc.components.schemas.NewUser.required, ['name', 'email', 'role']);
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
