// The SQL of `xoong model` run on real PostgreSQL and MySQL servers.
// It runs when containers named xoong-pg and xoong-mysql are up (see docs/database.md: docker run ... postgres:17, mysql:8.4) and is skipped otherwise,
// so a machine without docker still passes. CI starts the two services the same way.
import { describe, test } from 'vitest';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateSql } from '../src/index.js';

const docker = (args, input) => spawnSync('docker', args, { input, encoding: 'utf8' });
const up = (name) => docker(['inspect', '-f', '{{.State.Running}}', name]).stdout?.trim() === 'true';

const model = {
  entities: {
    Member: { id: 'uuid', fields: {
      name: { type: 'string', required: true, maxLength: 40 },
      email: { type: 'string', required: true, unique: true, maxLength: 120, format: 'email' },
      role: { type: 'string', required: true, enum: ['admin', 'member'], default: 'member' },
      active: { type: 'boolean', default: true },
      score: { type: 'number' },
      born: { type: 'date' },
      seenAt: { type: 'datetime' },
      prefs: { type: 'json' },
      settings: { type: 'json', required: true, default: { theme: 'light' } },
      createdAt: { type: 'datetime', required: true, default: 'now' },
      day: { type: 'date', default: 'now' },
      externalId: { type: 'uuid' },
    } },
    SiteTheme: { table: 'site_theme', fields: { palette: { type: 'json', required: true, default: {} } } },
    Link: { unique: [['fromPath', 'host']], fields: { fromPath: { type: 'string', maxLength: 200 }, host: { type: 'string', maxLength: 80 }, statusCode: { type: 'integer', required: true, enum: [301, 302, 308], default: 301 } } },
    Redirect: { key: 'oldSlug', fields: { oldSlug: { type: 'string', maxLength: 80 }, target: { type: 'string' } } },
    MemberTag: { key: ['memberId', 'tag'], fields: { memberId: { type: 'ref', to: 'Member', onDelete: 'cascade' }, tag: { type: 'string', maxLength: 20 } } },
    Post: { fields: {
      title: { type: 'string', required: true },
      authorId: { type: 'ref', to: 'Member', required: true, onDelete: 'cascade' },
      editorId: { type: 'ref', to: 'Member', onDelete: 'set null' },
    } },
  },
};

const servers = {
  postgres: {
    container: 'xoong-pg',
    run: (db, sql) => docker(['exec', '-i', 'xoong-pg', 'psql', '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1', '-At'], sql),
    admin: (sql) => docker(['exec', '-i', 'xoong-pg', 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1'], sql),
    uuid: "'a0000000-0000-4000-8000-000000000001'",
  },
  mysql: {
    container: 'xoong-mysql',
    run: (db, sql) => docker(['exec', '-i', 'xoong-mysql', 'mysql', '-uroot', '-pxoong', '-N', db], sql),
    admin: (sql) => docker(['exec', '-i', 'xoong-mysql', 'mysql', '-uroot', '-pxoong'], sql),
    uuid: "'a0000000-0000-4000-8000-000000000001'",
  },
};

for (const [dialect, server] of Object.entries(servers)) {
  describe.skipIf(!up(server.container))(`${dialect} (real server)`, () => {
    test('the generated SQL creates the tables, and the constraints hold', () => {
      const db = `xo_${dialect}_${Date.now().toString(36)}`;
      const ok = (r, what) => assert.equal(r.status, 0, `${what}: ${r.stdout}${r.stderr}`);
      const bad = (r, what) => assert.notEqual(r.status, 0, `${what} should be refused`);
      ok(server.admin(`CREATE DATABASE ${db};`), 'create database');
      try {
        ok(server.run(db, generateSql(model, { dialect })), 'create the tables');
        const id = server.uuid;
        // a uuid is made by the database when none is given
        ok(server.run(db, `INSERT INTO members (name, email) VALUES ('Ada', 'ada@example.com');`), 'insert with a generated uuid');
        ok(server.run(db, `INSERT INTO members (id, name, email, prefs) VALUES (${id}, 'Bob', 'bob@example.com', '{"theme": "dark"}');`), 'insert with json');
        // defaults made by the database: now, today, a json value
        const defaults = server.run(db, `SELECT created_at IS NOT NULL, day IS NOT NULL, ${dialect === 'postgres' ? "settings->>'theme'" : "JSON_UNQUOTE(JSON_EXTRACT(settings, '$.theme'))"} FROM members WHERE email = 'ada@example.com';`);
        ok(defaults, 'read the defaults');
        assert.match(defaults.stdout.trim(), dialect === 'postgres' ? /^t\|t\|light$/ : /^1\s+1\s+light$/, 'now, today and the json default are filled by the database');
        if (dialect === 'postgres') bad(server.run(db, `INSERT INTO members (name, email, external_id) VALUES ('X', 'x9@example.com', 'not-a-uuid');`), 'a malformed uuid'); // MySQL keeps it as text: the backend checks the format
        bad(server.run(db, `INSERT INTO members (name, email) VALUES ('Ada 2', 'ada@example.com');`), 'a duplicate email');
        bad(server.run(db, `INSERT INTO members (name, email, role) VALUES ('X', 'x@example.com', 'root');`), 'a role outside the enum');
        bad(server.run(db, `INSERT INTO members (name, email, prefs) VALUES ('X', 'x2@example.com', '{not json');`), 'invalid json');
        ok(server.run(db, `INSERT INTO site_theme (palette) VALUES ('{}');`), 'a table with a name of its own');
        ok(server.run(db, `INSERT INTO links (from_path, host) VALUES ('/a', 'x.io'), ('/a', 'y.io');`), 'the same path on two hosts');
        bad(server.run(db, `INSERT INTO links (from_path, host) VALUES ('/a', 'x.io');`), 'the same path and host twice');
        bad(server.run(db, `INSERT INTO links (from_path, host, status_code) VALUES ('/b', 'x.io', 200);`), 'a status code outside the enum');
        // keys: a natural key, a composite key whose parts reference another table
        ok(server.run(db, `INSERT INTO redirects (old_slug, target) VALUES ('old', '/new');`), 'a natural key');
        bad(server.run(db, `INSERT INTO redirects (old_slug) VALUES ('old');`), 'the same key twice');
        bad(server.run(db, `INSERT INTO redirects (target) VALUES ('x');`), 'no key');
        ok(server.run(db, `INSERT INTO member_tags (member_id, tag) VALUES (${id}, 'a'), (${id}, 'b');`), 'a composite key');
        bad(server.run(db, `INSERT INTO member_tags (member_id, tag) VALUES (${id}, 'a');`), 'the same composite key twice');
        bad(server.run(db, `INSERT INTO member_tags (member_id, tag) VALUES ('b0000000-0000-4000-8000-000000000009', 'a');`), 'a part of the key that points at nothing');
        // references: a missing target is refused; set null and cascade follow the model
        bad(server.run(db, `INSERT INTO posts (title, author_id) VALUES ('t', 'b0000000-0000-4000-8000-000000000009');`), 'a reference to nothing');
        ok(server.run(db, `INSERT INTO posts (title, author_id, editor_id) VALUES ('t', ${id}, ${id});`), 'a post');
        ok(server.run(db, `DELETE FROM members WHERE id = ${id};`), 'delete the member');
        const left = server.run(db, `SELECT COUNT(*) FROM posts;`);
        ok(left, 'count');
        assert.equal(left.stdout.trim(), '0', 'the post went with its author (cascade)');
        const tags = server.run(db, `SELECT COUNT(*) FROM member_tags;`);
        ok(tags, 'count tags');
        assert.equal(tags.stdout.trim(), '0', 'the tags went with the member (cascade on a key part)');
      } finally { server.admin(`DROP DATABASE ${db};`); }
    });
  });
}
