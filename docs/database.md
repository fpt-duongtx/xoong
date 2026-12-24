# Databases: new, existing, and the way out

xoong does not run your production database and does not migrate it. It makes the **model** (`model.json`), the OpenAPI document and the SQL from it, reads a model **out of** a database you have, and connects the model to **Drizzle**, which owns the migrations. This page is the order of the steps for each case, and what each driver needs. The decision is [ADR-0016](decisions/0016-database-add-ons.md).

## A new project

1. Write the model (`xoong model add-entity`, `add-field`, or a text editor): [the model](decisions/0015-model-and-dev-backend.md).
2. `xoong dev --model model.json` runs the screens and a **development** backend on SQLite, with live events. Nothing to install.
3. When you want a real database: `xoong add drizzle` (below).

```bash
npx xoong add drizzle --database postgres --client neon
```

It asks for the database and the client when you do not give them. It writes, and **installs nothing**:

| File | What it is |
|---|---|
| `generated/schema.drizzle.ts` | The Drizzle schema made from the model (`.js` without a `tsconfig.json`). Written again by `xoong model --drizzle`; do not edit it. |
| `drizzle.config.ts` | drizzle-kit's configuration: the schema, the `./drizzle` folder for migrations, the dialect, `DATABASE_URL`. |
| `src/db/index.ts` | The `db` of your code, for the client you chose. Yours once written. |
| `.env.example` | `DATABASE_URL` (and `DATABASE_AUTH_TOKEN` for libSQL). Copy it to `.env`, which goes to `.gitignore`. |
| `docker-compose.yml` | With `--docker` (PostgreSQL and MySQL): a local database that `.env.example` points at. |
| `package.json` scripts | `db:schema`, `db:generate`, `db:migrate`, `db:push`, `db:studio`; a script that already exists is kept. |

Then run what it prints:

```bash
npm install drizzle-orm @neondatabase/serverless
npm install -D drizzle-kit
cp .env.example .env        # set DATABASE_URL
npm run db:generate         # writes versioned SQL to ./drizzle: read it
npm run db:migrate          # applies it
```

`--dry-run` shows what would be written. A file that exists is kept unless you pass `--force`.

## After you change the model

```bash
npx xoong model model.json --out generated   # or: xoong model add-field ...
npm run db:generate                            # makes the schema again, then the SQL of the difference
npm run db:migrate
```

A database with rows keeps them: a new field becomes `ALTER TABLE ... ADD COLUMN`. **Read the SQL before you migrate**, as with any migration: a column that is required and has no default cannot be added to a table that has rows, and a rename can look like a drop and an add to a tool that only sees the schemas (drizzle-kit asks when it is unsure).

## A project that already has a database

You do not start from the model. You start from the database:

```bash
pg_dump --schema-only --no-owner "$DATABASE_URL" > schema.sql   # read only
npx xoong model import schema.sql                                # writes model.json, lists what it left out
npx xoong model model.json --dialect postgres                    # the OpenAPI document and the SQL, to compare
npx xoong sync generated/openapi.json                            # the screens can use it now
```

`model import` never connects to the database. Read its list of what the model cannot say: **indexes (and a unique constraint made with an index that has an expression or a condition), arrays and other types, expression defaults other than `now()`, checks that are not an enum, and table names with capitals**. A table with a natural key (a slug, a join table with a composite key) becomes an entity with `"key"`, several columns that are unique together become `"unique"`, an integer check becomes an `enum`, and a table whose name is not the plural of an entity keeps it with `"table"`. On the schema of a real project on Neon (23 tables, uuid keys, jsonb, 13 foreign keys) it imported **all 23 tables**; the OpenAPI document made from that model passed `xoong doctor` (115 operations, 0 errors), and the SQL and the Drizzle schema made from it (migrated with drizzle-kit) created tables on PostgreSQL 17 whose 177 columns have the same names, types and nullability as the original. The differences are listed: one check (`email = lower(email)`), the 17 indexes, and unique indexes that come back as unique constraints. They stay in your database as they are; they are not in the model. If you also want Drizzle for the migrations, run `npx drizzle-kit pull` first: it writes the schema of the live database, and `drizzle-kit` takes over from there. Then `xoong add drizzle` for the files, **but keep your own `schema.ts` as the schema of drizzle-kit** (edit `drizzle.config.ts`) when it holds what the model cannot say; the generated one would drop it.

You can also leave xoong out of the database entirely: your backend and your migrations stay as they are, `xoong check-backend` tests the API, and the model is only a description of the part the screens use.

## The databases and clients

| Database | Client | Installs | Notes |
|---|---|---|---|
| PostgreSQL | `neon` | `drizzle-orm`, `@neondatabase/serverless` | Neon over HTTP. Use the **direct (unpooled)** connection string in `DATABASE_URL` for `db:migrate` and the pooled one in the app. |
| PostgreSQL | `postgres-js` | `drizzle-orm`, `postgres` | |
| PostgreSQL | `pg` | `drizzle-orm`, `pg` (`@types/pg` for TypeScript) | |
| MySQL | `mysql2` | `drizzle-orm`, `mysql2` | Also for PlanetScale (its connection string, with TLS). MySQL 8 with the default `caching_sha2_password` needs TLS from drizzle-kit and mysql2; the compose file turns `mysql_native_password` on for a local server only. |
| SQLite | `better-sqlite3` | `drizzle-orm`, `better-sqlite3` | A file. `DATABASE_URL=local.db`. |
| SQLite | `libsql` | `drizzle-orm`, `@libsql/client` | A file or Turso. For Turso set `DATABASE_AUTH_TOKEN` and use `dialect: 'turso'` in `drizzle.config`. |

Another database or client is an object of the shape of `DRIZZLE` in `@xoong/cli` (`import { planDrizzle, DRIZZLE } from '@xoong/cli'`): a library built on xoong passes its own table to `planDrizzle`, so xoong does not decide the list.

## What was run, and what was not

* The schema Drizzle reads from the model was run with `drizzle-kit generate` for the three dialects, and **applied** on PostgreSQL 17 (with `drizzle-kit migrate`, and a later field added to a table that had rows), and on MySQL 8.4 and SQLite (the SQL it wrote). The files `xoong add drizzle` writes were run for PostgreSQL with `pg` and the compose file, end to end, on a machine with docker.
* A model imported from the SQL of a real Neon project (see above) was turned into SQL and run on PostgreSQL 17; the SQL was not run on Neon itself.
* **Not run:** the `neon`, `postgres-js`, `mysql2`, `better-sqlite3` and `libsql` clients and a real Neon project, and a database with the data of a real project. They are written from the documentation of each driver. Check them in your project and tell us.
* The tests of the repository that need docker (containers `xoong-pg` and `xoong-mysql`) run on the maintainer's machine, not in CI.

## Serving the model from your own server

`@xoong/cli/backend` runs the rules of the model (validation, unique, references, lists, timestamps, named writes) over your database, without a driver of
its own: give it a store with `list`, `get`, `insert`, `update`, `remove` and, when your database has one, `transaction`. With Drizzle, each method is one
query on the table of the entity. Your own rules go in the hooks ([backend-library.md](backend-library.md), [ADR-0017](decisions/0017-backend-rules-library.md)).

One database, one handler: two handler instances (two processes) over the same SQLite file do not share the write queue, and the second one fails to begin its transaction. A server error thrown by a hook (a `status` of 500 or more) is logged to the console and the client gets a general message, never the text of the error.

```js
import { createBackendHandler } from '@xoong/cli/backend';
const handle = createBackendHandler(model, store, {
  context: async (request) => ({ userId: (await yourSession(request)).userId }),
  hooks: { afterWrite: async ({ entity, action, record, db }) => { /* writes to other records, in the same transaction */ } },
});
// in your server: const response = (await handle(request)) ?? yourOtherRoutes(request);
```

## The way out

Nothing here locks you in. `generated/openapi.json` and `generated/schema.<dialect>.sql` are plain files; `drizzle/` is plain SQL; `xoong check-backend` tests any backend that replaces the development one. Delete `model.json` and the generated folder and your screens still work against any backend that follows the [backend contract](backend-contract.md).
