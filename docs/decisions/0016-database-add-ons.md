# ADR-0016: Database add-ons, written into the project the way `sv add` does

Status: Accepted (the add-on, the Drizzle schema, `model import` and `docs/database.md` are built; the remaining open questions are below)

## Context

[ADR-0015](0015-model-and-dev-backend.md) gives a project a data model, the OpenAPI document and SQL made from it, and a development backend on SQLite. That covers a project that starts new. It does not cover:

* a project that **already has a database with data** (Neon, another PostgreSQL, MySQL), and needs to change its schema without losing rows;
* a project that wants its **real backend** to use a database driver, which `@xoong/cli` must not depend on (it has no dependencies, and every dependency it gains is one the browser-only user also installs).

**The survey.** The project `tieuhoalamhong` is the first real case: PostgreSQL on Neon, `@neondatabase/serverless` and `pg` as its own dependencies, 23 tables, **uuid primary keys** (16), **`jsonb` columns** (about 24), `timestamp with time zone` (35), **13 foreign keys**. Its SQL is the output of drizzle-kit from a `schema.ts` kept in another repository, with a small migration script of its own (it checks that the columns exist before it creates anything). It already has an OpenAPI document for its admin API and runs `xoong sync` on it. What we learned:

1. The model of ADR-0015 cannot describe this database: it has integer ids only, no `json` type, no references between entities. A `xoong model import` of today's model would lose most of it.
2. The project does not need a second migration engine. It needs the one it has to stay in charge, and a way to add a table or a column without reading a manual.
3. What it needs from xoong is on the front: `sync`, `check`, `check-backend` against its own API. That already works.

**How Svelte does it.** `sv add drizzle` ([documentation](https://svelte.dev/docs/cli/drizzle)) does not build an ORM or a migrator. It asks which database (PostgreSQL, MySQL, SQLite), which client (postgres.js or Neon, mysql2 or PlanetScale, better-sqlite3, libsql or Turso) and whether to write a `docker-compose.yml`, then writes the configuration, a first schema and the scripts **into the user's project**, and the user installs the dependencies. The tool that knows migrations (Drizzle) keeps knowing them.

## Decision

**xoong does not write its own migration engine and does not take database drivers as dependencies.** It writes the files that connect a project to a tool that already does both, the way `sv add` does, and says in the output what to install.

1. **`xoong add drizzle`** (the first add-on) asks, or takes as options: `--database postgres|mysql|sqlite`, `--client` (postgres: `neon`, `postgres-js`, `pg`; mysql: `mysql2`; sqlite: `better-sqlite3`, `libsql`; Drizzle has no driver for `node:sqlite`), and `--docker` (PostgreSQL and MySQL only, as in Svelte). It writes `drizzle.config.*`, `src/db/schema.*` made **from the model**, `.env.example`, the `db:generate`, `db:migrate`, `db:push` and `db:studio` scripts, and a `docker-compose.yml` when asked. It never runs `npm install`: it prints the exact command, and `docs/database.md` explains each choice and what it adds.
2. **The model leads the schema, Drizzle owns the migrations.** After `xoong model add-field`, `xoong add drizzle` is not run again: `xoong model` writes the Drizzle schema (`generated/schema.drizzle.ts`) next to the OpenAPI document, and the person runs `drizzle-kit generate` and `drizzle-kit migrate`. Those make versioned SQL files that keep existing rows. xoong prints that this is the next step; it does not run it against a database.
3. **A project that already has a database** starts from the database: `drizzle-kit pull` writes the schema from the live database (a documented step, not ours), and `xoong model import <schema>` reads the **SQL or the introspected schema** into a `model.json`, and says exactly what it could not represent (see 4). The import is read-only and never connects: it takes a file (`pg_dump --schema-only` output, or the SQL `drizzle-kit` wrote).
4. **The model grows only as far as real schemas need, and says so when it cannot follow.** Done in this order: `id` kinds (`integer`, `uuid`), the `json` type and `ref` (a reference to another entity, with `onDelete`); timestamps with a time zone are `datetime` in PostgreSQL already. Still missing: composite keys, indexes, defaults that are expressions (`now()`), arrays, and a join table for many-to-many. Until a feature exists in the model, the import writes the entity it can, leaves the rest out, and lists every table, column and constraint it skipped. A project with 23 tables, uuids and `jsonb` is within reach of `import` now for its keys, types and references, but will list what it skips (indexes, expression defaults, arrays) until those exist.
5. **Other databases and services** (Turso, PlanetScale, Supabase, a self-hosted server) are options of the same add-on, added by writing a small object (`{ database, client, dependencies, files }`), the same way `generateSql` takes a dialect. A library built on xoong passes its own, so xoong does not decide the list.

## What the person is told

Every add-on prints, before it writes anything: the files it will write, the packages the project must install, and the environment variables to set. `--dry-run` prints only that. `docs/database.md` has one section per database and client with the connection string shape, what to run for a new database and for one with data, and **how to leave** (the SQL and the OpenAPI document are always plain files).

## Not in this decision

* Running migrations against a database (`xoong` will not connect to one; Drizzle does that).
* Prisma and other ORMs: the add-on shape allows them; each needs someone who uses it to say what its files should be.
* Data migration (moving rows between databases).
* Authentication, hosting, backups.

## Consequences

+ A project with data, such as `tieuhoalamhong`, keeps its own migration tool and loses nothing; xoong adds the model-to-schema step and the checks.
+ `@xoong/cli` stays free of database dependencies. The cost of a driver sits in the project that chose it, with the documentation next to the files.
+ The PostgreSQL output can be tested for real: a PostgreSQL service in CI runs the generated SQL and the Drizzle schema (today the SQL is compared with stored files only).
- Two tools in one flow (xoong writes the schema, Drizzle migrates). The documentation has to show the sequence once, plainly.
- The model must grow (uuid, json, ref) before the import is useful for real schemas. Until then the honest answer for such a project is "use `check-backend` and your own migrations".

## Open questions

1. ~~TypeScript or JavaScript~~ Settled: TypeScript when the project has `tsconfig.json`, otherwise JavaScript (`--language` overrides).
2. Whether `import` should also read a live database through an optional driver the person passes in (`--driver ./neon.mjs`), after the file route works.
3. The name: `xoong add drizzle` (like `sv add`), or `xoong db drizzle`.
