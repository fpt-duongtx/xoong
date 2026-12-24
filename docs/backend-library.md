# Backend rules library (`@xoong/cli/backend`)

Status: **Draft**, like the data model. A change is a `breaking:` line in [CHANGELOG.md](../CHANGELOG.md). Decision: [ADR-0017](decisions/0017-backend-rules-library.md).

`xoong backend` is a development server. To serve the same `model.json` in production, mount the rules as a library in the server you already have. The library holds what follows from the model and the [backend contract](backend-contract.md). Authentication, CSRF, permissions, audit and a rule about another record or about the person asking stay in your code, in two hooks that run inside the same transaction.

The same page is on the documentation site (Tools, Backend library).

## Mount it

```js
import { createBackendHandler, createMemoryStore } from '@xoong/cli/backend';

const handle = createBackendHandler(model, store, {
  context: async (request) => ({ userId: (await yourSession(request)).userId }),
  hooks: {
    afterWrite: async ({ entity, action, record, db }) => {
      /* writes to other records, in the same transaction */
    },
  },
  onEvent: (event) => { /* patch or resync, after the write commits */ },
  basePath: '/api',
});

// in your server:
const response = (await handle(request)) ?? yourOtherRoutes(request);
```

* `createBackendHandler(model, store, options)` returns `(request) => Promise<Response | null>`. `null` means the path is not in the model, so your own routes sit in front or behind.
* The handler opens no port and sets no CORS header. It loads none of the command line's dependencies (`parse5`, `yaml`, `@xoong/server`) and needs no database driver.
* `options.context(request)` is how the app passes the user and the session. xoong never reads a cookie or a header itself. Run authentication before you call the handler.
* `options.basePath` is a prefix the model's paths sit under, such as `/api`.
* `options.onEvent` receives the live events of the backend contract (`patch`, `resync`) after each write commits. A listener that throws is logged and ignored: the write stays, and the client gets its answer.
* A body larger than 1 MB is a `413` (`application/problem+json`). Errors use RFC 9457 with `errors: [{ "pointer": "#/email", "detail": "…" }]`. Nested fields use `#/title/en`.
* The 0.0.64 form `createBackendHandler(model, db)` with a `node:sqlite` database, exported from `@xoong/cli`, still returns `{ handler, close }` and prints a deprecation warning once. It goes away in 0.1. Migrating: `createBackendHandler(model, createSqliteStore(model, db))` from `@xoong/cli/backend`. Codemod: `0.0.65-backend-handler-store`.

`@xoong/cli/backend` exports `createBackendHandler`, `createMemoryStore(model)`, `createSqliteStore(model, db)` and `BackendError`.

## The store is a port

A store reads and writes rows. It knows nothing of the rules.

| Method | What it does |
|---|---|
| `list(entity)` | Every row of the entity |
| `get(entity, id)` | One row, or null. `id` is the id, the key (parts joined with `/`), or `"singleton"` |
| `insert(entity, row)` | The written row. An integer id is the store's to give when the row has none |
| `update(entity, id, row)` | `row` is the whole record |
| `remove(entity, id)` | Removes the row |
| `transaction(fn)` | Optional. The writes of `fn` commit together, or none do |

Without `transaction`, a failed write is undone by the library. A store without `transaction` serializes writes in one process; two processes over one database need a store with transactions.

`createMemoryStore(model)` keeps rows in memory and copies every table on each write. It scans the table for the next integer id. It is for tests and prototypes, not for a table of many thousand rows.

`createSqliteStore(model, db)` uses a `node:sqlite` `DatabaseSync` with the tables `xoong model` writes. A unique constraint of the database comes back as a `422` on that field; a foreign key as a `409`. `node:sqlite` needs Node 22.13 or later.

An app with Drizzle, Prisma or plain SQL writes the five methods (and `transaction` when the database has one). With Drizzle, each method is one query on the table of the entity. See [database.md](database.md#serving-the-model-from-your-own-server).

## What the library does

From the model and the backend contract:

* Lists return `{ items, total }` with `limit` (default 50, at most 200), `offset`, `sort` (a `400` on an unknown field; `json`, `object` and `list` fields cannot be sorted), filters on enum, boolean and ref fields, `q` over the fields of `search` (a `400` when the entity has no `search`), and `counts` per value of an enum.
* Types, `required`, `maxLength`, `enum`, formats, object and list fields. A pointer per field, including nested (`#/title/en`). A date such as `2026-02-31` is refused.
* `unique` fields and unique lists, also across a bulk batch. A bulk write that swaps two values of a unique field is refused.
* A reference must point at a live record. `onDelete` (`restrict`, `cascade`, `set null`) applies on soft and hard deletes. A cascade onto an entity without `softDelete` is refused (`409`).
* The backend owns `id`, `createdAt` and `updatedAt`. A value sent for them is ignored. An integer id is given by the store (the next one, never reused). A uuid id is given by the library. `updatedAt` is written on every change.
* `"softDelete": true` hides the record (`deletedAt`); lists leave it out and a read is a `404`. A named write can restore it.
* `"singleton": true`: one record, `GET` and `PUT` with no id. `PUT` takes the fields to change, like `PATCH`.
* Named writes of one record, declared in the model: `set` (a named PATCH), `copy` (a named duplicate) and `delete` (a hard delete, for purge), as `POST /<path>/{id}/<name>`. Values are constants, `"now"`, a field of the record (`{slug}-copy`) or a field of the request body (`{body.comment}`, required). `bulk` is `set` or `delete` on every record of `ids` (`POST /<path>/bulk/<name>`), all or none; the answer is `{ items, total }` or `204` for a delete.
* Statuses the handler uses: `400`, `404`, `405`, `409`, `413`, `422`, `500`. `POST` of a collection answers `201`; `DELETE` answers `204`. A hook may throw another status.

`validateModel` refuses `also`, `{context.x}` and placeholders that are not a field or `body.<name>`. The fix names `afterWrite`. There are no conditions, no other entities, and no context in the model.

## What the app does, in its hooks

* `beforeWrite({ entity, action, body, current, context })` runs before every write: create, update, delete, a named write (its name) and each record of a bulk write. It returns a new body or nothing, or throws a `BackendError` (or any error with `status` and `errors` or `fields`).
* `afterWrite({ entity, action, record, previous, context, db })` runs after the write, in the same transaction. A throw undoes the whole write. `db` reads and writes other records through the same rules (validation, unique, references), without running the hooks again. `db.list` returns live records.
* `upload({ entity, request, context })` reads a file for an entity with `"upload": true` and returns the fields of the record, or a `Response`. The handler then answers `POST /<path>/upload`, so a record whose key is the text `upload` cannot be read at that path.
* A hook error with a `status` of 500 or more is logged to the console. The client gets a general message, never the text of the error.

"Sign out my other sessions" is `revokeOthers: { set: { sessionsRevokedAt: "now" } }` on the account, and an `afterWrite` that removes the sessions of `context.userId` except `context.sessionId`. The schedule that publishes the article its path names is `publish: { set: { status: "live" } }` in the model, and an `afterWrite` that finds the article and calls `db.update`. Both are atomic, and neither is in xoong.

## Scaling limits

These are recorded in ADR-0017. They are the cost to know before a table grows.

* The handler loads every row of an entity to filter and sort. A store that can query is a later, optional method.
* The same full scan applies to writes. A write that touches a `unique` field or a unique list reads every row of that entity. A delete reads every row of each entity that references the deleted one (for `restrict`, `cascade` and `set null`). A write that touches neither reads nothing extra. A hook's `db.list` reads the whole entity too. The planned fix is an optional store method that answers "is there a row with these values" and "which rows reference this id", which needs an index in the store; nothing else in the port changes.
* Writes are serialized by one queue per handler instance. Two handler instances over one database are not serialized by the library; the store's transaction is what keeps them consistent. With `createSqliteStore` the second instance fails to begin its transaction (a `500`), so give one database one handler.
* `createMemoryStore` copies every table on each write and scans for the next integer id.

## Not in this library

Authentication, sessions, CSRF, permissions, audit, rate limits, file storage, migrations, conditions in the model (`when`, `match`), computed fields, and a query language. They stay with the app.

`xoong backend` stays a development server: the same handler over `createSqliteStore`, with CORS `*` and `/_events`, on `127.0.0.1`.
