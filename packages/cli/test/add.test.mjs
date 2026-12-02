import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { generateDrizzle, planDrizzle, writePlan, DRIZZLE, DRIZZLE_CLIENTS, ModelError } from '../src/index.js';

const run = promisify(execFile);
const cli = new URL('../src/cli.js', import.meta.url).pathname;
const model = {
  entities: {
    Member: { id: 'uuid', fields: {
      name: { type: 'string', required: true, maxLength: 40 },
      email: { type: 'string', required: true, unique: true, maxLength: 120 },
      role: { type: 'string', required: true, enum: ['admin', 'member'], default: 'member' },
      active: { type: 'boolean', default: true },
      score: { type: 'number' },
      born: { type: 'date' },
      seenAt: { type: 'datetime' },
      prefs: { type: 'json' },
      mentorId: { type: 'ref', to: 'Member', onDelete: 'set null' },
    } },
    Post: { fields: {
      title: { type: 'string', required: true },
      authorId: { type: 'ref', to: 'Member', required: true, onDelete: 'cascade' },
      views: { type: 'integer', default: 0 },
    } },
  },
};

test('the Drizzle schema of a model, for each database', () => {
  const pg = generateDrizzle(model, { dialect: 'postgres' });
  assert.match(pg, /import \{ sql \} from 'drizzle-orm';/);
  assert.match(pg, /from 'drizzle-orm\/pg-core';/);
  assert.match(pg, /import type \{ AnyPgColumn \} from 'drizzle-orm\/pg-core';/);
  assert.match(pg, /export const members = pgTable\('members', \{\n  id: uuid\('id'\)\.primaryKey\(\)\.defaultRandom\(\),/);
  assert.match(pg, /email: varchar\('email', \{ length: 120 \}\)\.notNull\(\)\.unique\(\),/);
  assert.match(pg, /role: text\('role'\)\.notNull\(\)\.default\('member'\),/);
  assert.match(pg, /seenAt: timestamp\('seen_at', \{ withTimezone: true, mode: 'string' \}\),/);
  assert.match(pg, /prefs: jsonb\('prefs'\),/);
  assert.match(pg, /mentorId: uuid\('mentor_id'\)\.references\(\(\): AnyPgColumn => members\.id, \{ onDelete: 'set null' \}\),/);
  assert.match(pg, /check\('members_role_check', sql`\$\{t\.role\} IN \('admin', 'member'\)`\)/);
  assert.match(pg, /id: integer\('id'\)\.primaryKey\(\)\.generatedByDefaultAsIdentity\(\),/);
  assert.match(pg, /authorId: uuid\('author_id'\)\.notNull\(\)\.references\(\(\) => members\.id, \{ onDelete: 'cascade' \}\),/);
  assert.ok(pg.indexOf('export const members') < pg.indexOf('export const posts'), 'a table after the ones it points at');

  const my = generateDrizzle(model, { dialect: 'mysql' });
  assert.match(my, /id: char\('id', \{ length: 36 \}\)\.primaryKey\(\)\.default\(sql`\(UUID\(\)\)`\),/);
  assert.match(my, /id: int\('id'\)\.primaryKey\(\)\.autoincrement\(\),/);
  assert.match(my, /role: varchar\('role', \{ length: 6 \}\)\.notNull\(\)\.default\('member'\),/);
  assert.match(my, /seenAt: datetime\('seen_at', \{ mode: 'string' \}\),/);
  assert.match(my, /prefs: json\('prefs'\),/);

  const lite = generateDrizzle(model, { dialect: 'sqlite' });
  assert.match(lite, /id: text\('id'\)\.primaryKey\(\)\.\$defaultFn\(\(\) => crypto\.randomUUID\(\)\),/);
  assert.match(lite, /active: integer\('active', \{ mode: 'boolean' \}\)\.default\(true\),/);
  assert.match(lite, /prefs: text\('prefs', \{ mode: 'json' \}\),/);
  assert.match(lite, /born: text\('born'\),/);

  // JavaScript: no type import
  assert.doesNotMatch(generateDrizzle(model, { dialect: 'postgres', ts: false }), /import type|AnyPgColumn/);
  assert.throws(() => generateDrizzle(model, { dialect: 'oracle' }), /unknown dialect/);
  assert.throws(() => generateDrizzle({ entities: {} }), ModelError);
});

test('the plan: files, scripts, packages and notes for each client', () => {
  const plan = planDrizzle(model, { database: 'postgres', client: 'neon', ts: true });
  assert.deepEqual(plan.files.map((f) => f.path), ['generated/schema.drizzle.ts', 'drizzle.config.ts', 'src/db/index.ts', '.env.example']);
  assert.deepEqual(plan.install, ['npm install drizzle-orm @neondatabase/serverless', 'npm install -D drizzle-kit']);
  assert.match(plan.files[2].content, /from 'drizzle-orm\/neon-http'/);
  assert.match(plan.files[2].content, /from '\.\.\/\.\.\/generated\/schema\.drizzle';/);
  assert.match(plan.files[1].content, /dialect: 'postgresql'/);
  assert.match(plan.files[1].content, /process\.loadEnvFile\(\)/);
  assert.match(plan.notes.join('\n'), /unpooled/);
  assert.deepEqual(plan.scripts, {
    'db:schema': 'xoong model model.json --dialect postgres --drizzle',
    'db:generate': 'npm run db:schema && drizzle-kit generate',
    'db:migrate': 'drizzle-kit migrate',
    'db:push': 'npm run db:schema && drizzle-kit push',
    'db:studio': 'drizzle-kit studio',
  });

  const js = planDrizzle(model, { database: 'postgres', client: 'pg', ts: false });
  assert.deepEqual(js.files.map((f) => f.path).slice(0, 3), ['generated/schema.drizzle.js', 'drizzle.config.js', 'src/db/index.js']);
  assert.match(js.files[2].content, /schema\.drizzle\.js';/);
  assert.deepEqual(planDrizzle(model, { database: 'postgres', client: 'pg', ts: true }).install[1], 'npm install -D drizzle-kit @types/pg');

  const docker = planDrizzle(model, { database: 'mysql', client: 'mysql2', docker: true });
  const compose = docker.files.find((f) => f.path === 'docker-compose.yml');
  assert.match(compose?.content ?? '', /image: mysql:8\.4\n.*\n    command: --mysql-native-password=ON/s);
  assert.match(docker.files.find((f) => f.path === '.env.example')?.content ?? '', /DATABASE_URL="mysql:\/\/root:mysecretpassword@localhost:3306\/local"/);

  const lite = planDrizzle(model, { database: 'sqlite', client: 'libsql' });
  assert.match(lite.files.find((f) => f.path === '.env.example')?.content ?? '', /DATABASE_AUTH_TOKEN=""/);
  assert.throws(() => planDrizzle(model, { database: 'sqlite', client: 'libsql', docker: true }), /docker is not an option for sqlite/);
  assert.throws(() => planDrizzle(model, { database: 'postgres', client: 'mysql2' }), /"mysql2" is not a client for postgres/);
  assert.throws(() => planDrizzle(model, { database: 'oracle', client: 'x' }), /not a database of this add-on/);
  // a library passes its own table
  const own = { postgres: { ...DRIZZLE.postgres, clients: { custom: { ...DRIZZLE.postgres.clients.pg, label: 'mine', code: () => '// mine\n' } } } };
  assert.equal(planDrizzle(model, { database: 'postgres', client: 'custom', table: own }).files[2].content, '// mine\n');
  assert.deepEqual(DRIZZLE_CLIENTS, { postgres: ['neon', 'postgres-js', 'pg'], mysql: ['mysql2'], sqlite: ['better-sqlite3', 'libsql'] });
});

test('writing a plan keeps what exists, merges scripts, and a dry run writes nothing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xo-add-'));
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { 'db:migrate': 'my-own-migrate', dev: 'xoong dev' } }));
  await writeFile(join(dir, '.gitignore'), 'node_modules');
  await mkdir(join(dir, 'src', 'db'), { recursive: true });
  await writeFile(join(dir, 'src', 'db', 'index.ts'), '// mine');
  const plan = planDrizzle(model, { database: 'postgres', client: 'pg', docker: true });

  const dry = await writePlan(dir, plan, { dryRun: true });
  assert.ok(dry.written.includes('drizzle.config.ts'));
  assert.ok(!existsSync(join(dir, 'drizzle.config.ts')));
  assert.equal(JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')).scripts['db:generate'], undefined);

  const done = await writePlan(dir, plan);
  assert.deepEqual(done.kept, ['src/db/index.ts']);
  assert.equal(await readFile(join(dir, 'src', 'db', 'index.ts'), 'utf8'), '// mine');
  assert.deepEqual(done.keptScripts, ['db:migrate']);
  assert.deepEqual(done.scripts, ['db:schema', 'db:generate', 'db:push', 'db:studio']);
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['db:migrate'], 'my-own-migrate');
  assert.equal(pkg.scripts.dev, 'xoong dev');
  assert.equal(await readFile(join(dir, '.gitignore'), 'utf8'), 'node_modules\n.env\n');
  assert.ok(existsSync(join(dir, 'docker-compose.yml')));

  // again: the schema made from the model is written again, nothing else changes, .env is not added twice
  const again = await writePlan(dir, plan);
  assert.deepEqual(again.written, ['generated/schema.drizzle.ts']);
  assert.equal(again.gitignore, false);
  assert.deepEqual(again.scripts, []);
  const forced = await writePlan(dir, plan, { force: true });
  assert.ok(forced.written.includes('src/db/index.ts'));
  assert.equal(JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')).scripts['db:migrate'], 'drizzle-kit migrate');
});

test('the command: options, a clear message when something is missing, and no install', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xo-add-cli-'));
  const xoong = (args) => run('node', [cli, ...args], { cwd: dir });
  await assert.rejects(xoong(['add', 'drizzle', '--database', 'sqlite', '--client', 'libsql']), (e) => /cannot read model\.json/.test(e.stderr) && /xoong model import/.test(e.stderr));
  await writeFile(join(dir, 'model.json'), JSON.stringify(model));
  await writeFile(join(dir, 'package.json'), '{ "name": "p" }');
  await assert.rejects(xoong(['add', 'drizzle', '--client', 'pg']), (e) => /--database is missing/.test(e.stderr));
  await assert.rejects(xoong(['add', 'drizzle', '--database', 'postgres', '--client', 'mysql2']), (e) => /not a client for postgres/.test(e.stderr));
  await assert.rejects(xoong(['add', 'drizzle', '--database', 'sqlite', '--client', 'libsql', '--docker']), (e) => /docker is not an option for sqlite/.test(e.stderr));

  const out = await xoong(['add', 'drizzle', '--database', 'sqlite', '--client', 'better-sqlite3', '--language', 'js']);
  assert.match(out.stdout, /xoong add drizzle: sqlite \+ better-sqlite3 \(JavaScript\)/);
  assert.match(out.stdout, /npm install drizzle-orm better-sqlite3/);
  assert.match(out.stdout, /npm run db:generate/);
  assert.ok(existsSync(join(dir, 'drizzle.config.js')) && existsSync(join(dir, 'generated', 'schema.drizzle.js')));
  assert.equal(existsSync(join(dir, 'node_modules')), false, 'nothing is installed');

  // xoong model --drizzle writes the schema again, in the language of the project
  await writeFile(join(dir, 'tsconfig.json'), '{}');
  const made = await xoong(['model', 'model.json', '--dialect', 'sqlite', '--drizzle']);
  assert.match(made.stdout, /generated\/schema\.drizzle\.ts/);
  assert.match(await readFile(join(dir, 'generated', 'schema.drizzle.ts'), 'utf8'), /sqliteTable\('members'/);
});

test('the Drizzle schema of entities with a key', () => {
  const m = { entities: {
    Redirect: { key: 'oldSlug', fields: { oldSlug: { type: 'string', maxLength: 80 }, target: { type: 'string' } } },
    Article: { id: 'uuid', fields: { title: { type: 'string', required: true } } },
    ArticleTag: { key: ['articleId', 'tag'], fields: { articleId: { type: 'ref', to: 'Article', onDelete: 'cascade' }, tag: { type: 'string', maxLength: 20 } } },
    Region: { key: 'userId', fields: { userId: { type: 'ref', to: 'Article' }, zone: { type: 'string' } } },
    Visit: { fields: { via: { type: 'ref', to: 'Redirect', required: true } } },
  } };
  const pg = generateDrizzle(m, { dialect: 'postgres' });
  assert.match(pg, /export const redirects = pgTable\('redirects', \{\n  oldSlug: varchar\('old_slug', \{ length: 80 \}\)\.primaryKey\(\),/);
  assert.doesNotMatch(pg.split('export const articles')[0], /\bid:/, 'no id column for a keyed entity');
  assert.match(pg, /articleId: uuid\('article_id'\)\.references\(\(\) => articles\.id, \{ onDelete: 'cascade' \}\)\.notNull\(\),/);
  assert.match(pg, /\(t\) => \[\n  primaryKey\(\{ columns: \[t\.articleId, t\.tag\] \}\),\n\]/);
  assert.match(pg, /userId: uuid\('user_id'\)\.references\(\(\) => articles\.id, \{ onDelete: 'restrict' \}\)\.primaryKey\(\),/);
  assert.match(pg, /via: varchar\('via', \{ length: 80 \}\)\.notNull\(\)\.references\(\(\) => redirects\.oldSlug/);
  assert.match(generateDrizzle(m, { dialect: 'sqlite' }), /primaryKey\(\{ columns: \[t\.articleId, t\.tag\] \}\)/);
  assert.throws(() => generateDrizzle({ entities: { R: { key: 'k', fields: { k: { type: 'string' } } } } }, { dialect: 'mysql' }), /mysql cannot use a text with no length as a key/);
});

test('the Drizzle schema with a table name, a unique constraint on several fields and an integer enum', () => {
  const m = { entities: {
    SiteTheme: { table: 'site_theme', fields: { palette: { type: 'json', required: true, default: {} } } },
    Redirect: { unique: [['fromPath', 'host']], fields: { fromPath: { type: 'string', maxLength: 200 }, host: { type: 'string', maxLength: 80 }, statusCode: { type: 'integer', required: true, enum: [301, 302, 308], default: 301 }, themeId: { type: 'ref', to: 'SiteTheme' } } },
  } };
  const pg = generateDrizzle(m, { dialect: 'postgres' });
  assert.match(pg, /export const siteTheme = pgTable\('site_theme', \{/);
  assert.match(pg, /themeId: integer\('theme_id'\)\.references\(\(\) => siteTheme\.id/);
  assert.match(pg, /unique\('redirects_from_path_host_unique'\)\.on\(t\.fromPath, t\.host\)/);
  assert.match(pg, /check\('redirects_status_code_check', sql`\$\{t\.statusCode\} IN \(301, 302, 308\)`\)/);
  assert.match(pg, /import \{ .*\bunique\b.* \} from 'drizzle-orm\/pg-core'/);
});
