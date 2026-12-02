import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { importSql, generateSql, validateModel } from '../src/index.js';

const run = promisify(execFile);
const cli = new URL('../src/cli.js', import.meta.url).pathname;
const skippedOf = (r) => r.skipped.map((s) => `${s.where}: ${s.why}`);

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
    } },
    Post: { fields: {
      title: { type: 'string', required: true },
      authorId: { type: 'ref', to: 'Member', required: true, onDelete: 'cascade' },
      editorId: { type: 'ref', to: 'Member', onDelete: 'set null' },
    } },
  },
};

test('reads back the SQL that xoong model writes, for every dialect', () => {
  for (const dialect of ['postgres', 'mysql']) {
    const r = importSql(generateSql(model, { dialect }));
    assert.deepEqual(r.model, model, dialect);
    assert.deepEqual(r.skipped, [], dialect);
  }
  // SQLite has no date type and writes the id as TEXT: those come back as what the database says
  const lite = importSql(generateSql(model, { dialect: 'sqlite' }));
  assert.deepEqual(skippedOf(lite), ['members.id: a text id is read as a uuid (the model has integer and uuid ids): check that every id is one']);
  const { born, seenAt, ...rest } = model.entities.Member.fields;
  assert.deepEqual(lite.model.entities.Member.fields, { ...rest, born: { type: 'string' }, seenAt: { type: 'string' } });
  assert.deepEqual(lite.model.entities.Post, model.entities.Post);
  assert.deepEqual(validateModel(lite.model), []);
});

const PG_DUMP = `
--
-- PostgreSQL database dump
--
SET statement_timeout = 0;
SET search_path = public, pg_catalog;
CREATE TABLE public.users (
    id integer NOT NULL,
    name character varying(60) NOT NULL,
    email character varying(120) NOT NULL,
    role text DEFAULT 'member'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    legacy bytea,
    tags text[],
    "group" text,
    settings jsonb DEFAULT '{}'::jsonb,
    CONSTRAINT users_role_check CHECK ((role = ANY (ARRAY['admin'::text, 'member'::text])))
);
CREATE SEQUENCE public.users_id_seq AS integer START WITH 1 INCREMENT BY 1 NO MINVALUE NO MAXVALUE CACHE 1;
ALTER SEQUENCE public.users_id_seq OWNED BY public.users.id;
ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);
CREATE TABLE public.articles (
    id integer NOT NULL,
    title text NOT NULL,
    user_id integer NOT NULL,
    reviewer_id integer,
    body text
);
CREATE TABLE public.article_tags (
    article_id integer NOT NULL,
    tag text NOT NULL
);
CREATE TABLE public.site_theme (
    id integer NOT NULL,
    color text
);
CREATE FUNCTION public.touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END; $$;
ALTER TABLE ONLY public.users ADD CONSTRAINT users_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.users ADD CONSTRAINT users_email_key UNIQUE (email);
ALTER TABLE ONLY public.articles ADD CONSTRAINT articles_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.article_tags ADD CONSTRAINT article_tags_pkey PRIMARY KEY (article_id, tag);
ALTER TABLE ONLY public.site_theme ADD CONSTRAINT site_theme_pkey PRIMARY KEY (id);
CREATE INDEX articles_user_idx ON public.articles USING btree (user_id);
ALTER TABLE ONLY public.articles ADD CONSTRAINT articles_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.articles ADD CONSTRAINT articles_reviewer_fkey FOREIGN KEY (reviewer_id) REFERENCES public.users(id) ON DELETE SET NULL;
`;

test('reads a pg_dump: what it can, and a reason for everything it leaves out', () => {
  const r = importSql(PG_DUMP);
  assert.deepEqual(validateModel(r.model), []);
  assert.deepEqual(r.model, { entities: {
    User: { fields: {
      name: { type: 'string', maxLength: 60, required: true },
      email: { type: 'string', maxLength: 120, required: true, unique: true },
      role: { type: 'string', enum: ['admin', 'member'], default: 'member', required: true },
      createdAt: { type: 'datetime', default: 'now', required: true },
      settings: { type: 'json', default: {} },
    } },
    Article: { fields: {
      title: { type: 'string', required: true },
      userId: { type: 'ref', to: 'User', onDelete: 'cascade', required: true },
      reviewerId: { type: 'ref', to: 'User', onDelete: 'set null' },
      body: { type: 'string' },
    } },
    ArticleTag: { key: ['articleId', 'tag'], fields: { articleId: { type: 'integer' }, tag: { type: 'string' } } },
    SiteTheme: { table: 'site_theme', fields: { color: { type: 'string' } } },
  } });
  const why = skippedOf(r).join('\n');
  assert.match(why, /users\.legacy: the type bytea is not in the model/);
  assert.match(why, /users\.tags: the type text\[\] is not in the model/);
  assert.match(why, /users\.group: left out because the model refuses it: .*reserved word/);
  assert.match(why, /indexes: 1 index/);
  assert.equal(r.tables, 4);
});

const DRIZZLE = `CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" varchar(120) NOT NULL,
	"profile" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"action" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_idx" ON "users" USING btree ("email");`;

test('reads the SQL of drizzle-kit: uuid ids, schema-qualified references, breakpoints', () => {
  const r = importSql(DRIZZLE);
  assert.deepEqual(r.model, { entities: {
    User: { id: 'uuid', fields: { email: { type: 'string', maxLength: 120, required: true, unique: true }, profile: { type: 'json' }, createdAt: { type: 'datetime', default: 'now', required: true } } },
    AuditLog: { id: 'uuid', fields: { userId: { type: 'ref', to: 'User', onDelete: 'set null' }, action: { type: 'string', required: true } } },
  } });
  assert.deepEqual(skippedOf(r), []);
});

test('says so when nothing can be imported, and keeps a unique text with no length', () => {
  assert.deepEqual(importSql('CREATE TABLE a_b (x integer);').model.entities, {});
  const r = importSql('CREATE TABLE users (id integer PRIMARY KEY, handle text UNIQUE NOT NULL);');
  assert.deepEqual(r.model.entities.User.fields.handle, { type: 'string', required: true, unique: true });
  assert.deepEqual(r.skipped, []);
});

test('reads a plain uuid column, now() defaults, and json defaults', () => {
  const r = importSql(`CREATE TABLE leads (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    record_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    day date DEFAULT CURRENT_DATE,
    data jsonb DEFAULT '{"a": [1, 2]}'::jsonb NOT NULL,
    note jsonb DEFAULT 'not json'::jsonb
  );`);
  assert.deepEqual(r.model.entities.Lead, { id: 'uuid', fields: {
    recordId: { type: 'uuid' },
    createdAt: { type: 'datetime', default: 'now', required: true },
    day: { type: 'date', default: 'now' },
    data: { type: 'json', default: { a: [1, 2] }, required: true },
    note: { type: 'json' },
  } });
  assert.match(skippedOf(r).join('\n'), /leads\.note: the default 'not json'/);
});

test('the command writes the model, reports what it left out, and does not replace a file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xo-import-'));
  await writeFile(join(dir, 'schema.sql'), PG_DUMP);
  const out = join(dir, 'model.json');
  const first = await run('node', [cli, 'model', 'import', join(dir, 'schema.sql'), '--out', out]);
  assert.match(first.stdout, /4 of 4 tables imported; not in the model:/);
  assert.match(first.stdout, /next: xoong model/);
  assert.deepEqual(Object.keys(JSON.parse(await readFile(out, 'utf8')).entities), ['User', 'Article', 'ArticleTag', 'SiteTheme']);
  await assert.rejects(run('node', [cli, 'model', 'import', join(dir, 'schema.sql'), '--out', out]), (e) => /already exists/.test(e.stderr));
  await run('node', [cli, 'model', 'import', join(dir, 'schema.sql'), '--out', out, '--force']);
  await writeFile(join(dir, 'empty.sql'), 'SELECT 1;');
  await assert.rejects(run('node', [cli, 'model', 'import', join(dir, 'empty.sql'), '--out', join(dir, 'x.json')]), (e) => /no table could be imported/.test(e.stderr));
});

const pgUp = spawnSync('docker', ['inspect', '-f', '{{.State.Running}}', 'xoong-pg'], { encoding: 'utf8' }).stdout?.trim() === 'true';
test.skipIf(!pgUp)('reads the pg_dump of a real PostgreSQL server (docker container xoong-pg)', () => {
  const db = `xo_imp_${Date.now().toString(36)}`;
  const psql = (args, input) => spawnSync('docker', ['exec', '-i', 'xoong-pg', 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', ...args], { input, encoding: 'utf8' });
  assert.equal(psql([], `CREATE DATABASE ${db};`).status, 0);
  try {
    const made = psql(['-d', db], `
      CREATE TABLE users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name varchar(60) NOT NULL, email varchar(120) NOT NULL UNIQUE,
        role text NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')), prefs jsonb, active boolean NOT NULL DEFAULT true, born date, seen_at timestamptz);
      CREATE TABLE posts (id serial PRIMARY KEY, title text NOT NULL, author_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, score numeric(5,2), tags text[]);
      CREATE INDEX posts_author ON posts (author_id);
      CREATE TABLE post_tags (post_id integer REFERENCES posts(id), tag text, PRIMARY KEY (post_id, tag));`);
    assert.equal(made.status, 0, made.stderr);
    const dump = spawnSync('docker', ['exec', 'xoong-pg', 'pg_dump', '-U', 'postgres', '-s', db], { encoding: 'utf8' });
    assert.equal(dump.status, 0, dump.stderr);
    const r = importSql(dump.stdout);
    assert.deepEqual(validateModel(r.model), []);
    assert.deepEqual(r.model.entities.User, { id: 'uuid', fields: {
      name: { type: 'string', maxLength: 60, required: true },
      email: { type: 'string', maxLength: 120, required: true, unique: true },
      role: { type: 'string', enum: ['admin', 'member'], default: 'member', required: true },
      prefs: { type: 'json' }, active: { type: 'boolean', default: true, required: true }, born: { type: 'date' }, seenAt: { type: 'datetime' },
    } });
    assert.deepEqual(r.model.entities.Post, { fields: { title: { type: 'string', required: true }, authorId: { type: 'ref', to: 'User', onDelete: 'cascade', required: true }, score: { type: 'number' } } });
    assert.deepEqual(r.model.entities.PostTag, { key: ['postId', 'tag'], fields: { postId: { type: 'ref', to: 'Post' }, tag: { type: 'string' } } });
    const why = skippedOf(r).join('\n');
    assert.match(why, /posts\.tags: the type text\[\]/);
    assert.match(why, /indexes: 1 index/);
    // and what was imported can be made again: the SQL of the model runs on the same server
    const again = psql(['-d', db], `DROP SCHEMA public CASCADE; CREATE SCHEMA public;\n${generateSql(r.model, { dialect: 'postgres' })}`);
    assert.equal(again.status, 0, again.stderr);
  } finally { psql([], `DROP DATABASE ${db};`); }
});

test('a table with a natural key: one column that is not id, several columns, or a reference', () => {
  const r = importSql(`
    CREATE TABLE articles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL);
    CREATE TABLE article_slug_redirects (old_slug text PRIMARY KEY NOT NULL, article_id uuid NOT NULL REFERENCES articles(id), created_at timestamptz DEFAULT now() NOT NULL);
    CREATE TABLE article_tags (article_id uuid NOT NULL REFERENCES articles(id) ON DELETE CASCADE, tag varchar(20) NOT NULL, PRIMARY KEY (article_id, tag));
    CREATE TABLE user_regions (user_id uuid PRIMARY KEY REFERENCES articles(id), zone text);
    CREATE TABLE visits (id serial PRIMARY KEY, via text NOT NULL REFERENCES article_slug_redirects(old_slug));
    CREATE TABLE flags (enabled boolean PRIMARY KEY, note text);
    CREATE TABLE no_key (x integer);
  `);
  assert.deepEqual(r.model.entities.ArticleSlugRedirect, { key: 'oldSlug', fields: {
    oldSlug: { type: 'string' },
    articleId: { type: 'ref', to: 'Article', required: true },
    createdAt: { type: 'datetime', default: 'now', required: true },
  } });
  assert.deepEqual(r.model.entities.ArticleTag, { key: ['articleId', 'tag'], fields: { articleId: { type: 'ref', to: 'Article', onDelete: 'cascade' }, tag: { type: 'string', maxLength: 20 } } });
  assert.deepEqual(r.model.entities.UserRegion, { key: 'userId', fields: { userId: { type: 'ref', to: 'Article' }, zone: { type: 'string' } } });
  assert.deepEqual(r.model.entities.Visit.fields.via, { type: 'ref', to: 'ArticleSlugRedirect', required: true });
  assert.equal(r.model.entities.Flag, undefined);
  assert.match(skippedOf(r).join('\n'), /flags: the key column enabled has the type boolean/);
  assert.match(skippedOf(r).join('\n'), /no_key: no primary key/);
  assert.deepEqual(validateModel(r.model), []);
});

test('reads back the SQL of a model with keys, for every dialect', () => {
  const m = { entities: {
    Article: { id: 'uuid', fields: { title: { type: 'string', required: true } } },
    Redirect: { key: 'oldSlug', fields: { oldSlug: { type: 'string', maxLength: 80 }, articleId: { type: 'ref', to: 'Article', required: true } } },
    ArticleTag: { key: ['articleId', 'tag'], fields: { articleId: { type: 'ref', to: 'Article', onDelete: 'cascade' }, tag: { type: 'string', maxLength: 20 } } },
    Visit: { fields: { via: { type: 'ref', to: 'Redirect', required: true } } },
  } };
  for (const dialect of ['postgres', 'mysql']) assert.deepEqual(importSql(generateSql(m, { dialect })).model, m, dialect);
});

test('a unique constraint on several columns, an integer enum, and a table that is not the plural of an entity', () => {
  const r = importSql(`
    CREATE TABLE site_theme (id integer PRIMARY KEY DEFAULT 1 NOT NULL, palette jsonb DEFAULT '{}'::jsonb NOT NULL);
    CREATE TABLE module_records (id uuid PRIMARY KEY, module text NOT NULL, slug text NOT NULL, status_code integer DEFAULT 301 NOT NULL,
      CONSTRAINT module_records_status_check CHECK (status_code IN (301, 302, 308)), CONSTRAINT module_records_mod_slug UNIQUE (module, slug));
    CREATE TABLE "Mixed_Case" (id integer PRIMARY KEY, x text);
    CREATE UNIQUE INDEX other_idx ON module_records USING btree (slug, module);
  `);
  assert.deepEqual(r.model.entities.SiteTheme, { table: 'site_theme', fields: { palette: { type: 'json', default: {}, required: true } } });
  assert.deepEqual(r.model.entities.ModuleRecord, { id: 'uuid', unique: [['module', 'slug']], fields: {
    module: { type: 'string', required: true }, slug: { type: 'string', required: true }, statusCode: { type: 'integer', enum: [301, 302, 308], default: 301, required: true },
  } });
  assert.match(skippedOf(r).join('\n'), /Mixed_Case: the table name has capitals/);
});

test('a model with a table name, a unique constraint and an integer enum reads back, for every dialect', () => {
  const m = { entities: {
    SiteTheme: { table: 'site_theme', fields: { palette: { type: 'json', required: true, default: {} } } },
    Redirect: { unique: [['fromPath', 'host']], fields: { fromPath: { type: 'string', maxLength: 200 }, host: { type: 'string', maxLength: 80 }, statusCode: { type: 'integer', required: true, enum: [301, 302, 308], default: 301 } } },
  } };
  for (const dialect of ['postgres', 'mysql']) assert.deepEqual(importSql(generateSql(m, { dialect })).model, m, dialect);
});
