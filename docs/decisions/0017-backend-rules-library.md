# ADR-0017: The rules of the model as a library, and where xoong stops

Status: Accepted (built in `@xoong/cli/backend`). Amends [ADR-0015](0015-model-and-dev-backend.md).

## Context

[ADR-0015](0015-model-and-dev-backend.md) made a development backend from the model, and said a real backend owns business rules. A real project (Rainlet, a CMS) then
asked for the same `model.json` to be its backend too: one file for the OpenAPI document and for the rules every endpoint repeats (validation, unique, references,
lists, timestamps). Its first version put all of Rainlet's needs in the model, including actions that write another entity (`also`, `{pathSlug}`) and actions that
read who is asking (`{context.userId}`). That is business logic in xoong, against the non-goal of [design-principles.md](../design-principles.md).

The question is where the line is, so that every project using xoong gets the common part and none gets another project's rules.

## Decision

**xoong holds the rules that follow from the model and the backend contract, and nothing that needs another record, a condition or the person asking.** Everything
else is the app's, written in two hooks that run inside the same transaction.

What the library does (`createBackendHandler(model, store, options)` in `@xoong/cli/backend`, a Web `Request -> Response | null` function):

* **The contract**: `{ items, total }` lists with `limit`, `offset`, `sort` (a `400` on an unknown field), filters on enum, boolean and ref fields, `q` over the
  fields of `search`, `counts` per value of an enum; `404`, `405`, `413`; errors as `application/problem+json` with a pointer per field (`#/title/en`).
* **The model**: types, `required`, `maxLength`, `enum`, formats, object and list fields; `unique` and unique lists (also across a bulk batch); a reference
  must point at a live record; `onDelete`; the id (`integer` from the store, `uuid` from the library), `createdAt` and `updatedAt`; `softDelete`; singletons.
* **Named writes of one record**, declared in the model: `set` (a named PATCH), `copy` (a named duplicate) and `delete` (a hard delete, for purge). Their values
  are constants, `"now"`, a field of the record (`{slug}-copy`) or a field of the request body (`{body.comment}`, required). `bulk` is `set` or `delete` on every
  record of `ids`, all or none. There are no conditions, no other entities, and no context in the model.

What the app does, in its hooks:

* `beforeWrite({ entity, action, body, current, context })` runs before every write: create, update, delete, a named write (its name) and each record of a
  bulk write. It returns a new body or throws a `BackendError` (or any error with `status` and `errors` or `fields`).
* `afterWrite({ entity, action, record, previous, context, db })` runs after the write, in the same transaction. A throw undoes the whole write. `db` reads and
  writes other records through the same rules (validation, unique, references), without running the hooks again.
* `upload({ entity, request, context })` reads a file for an entity with `"upload": true` and returns the fields of the record, or a `Response`.
* `context(request)` is how the app passes the user and the session; xoong never reads a cookie or a header itself. Authentication, CSRF, permissions and
  audit stay in the app, before it calls the handler. A path the model does not have returns `null`, so the app's own routes sit in front or behind.

So Rainlet's schedule that publishes the article its path names is `publish: { set: { status: "live" } }` in the model, and an `afterWrite` of four lines that
finds the article and calls `db.update`. "Sign out my other sessions" is `revokeOthers: { set: { sessionsRevokedAt: "now" } }` on the account, and an
`afterWrite` that removes the sessions of `context.userId` except `context.sessionId`. Both are atomic, and neither is in xoong.

**The store is a port.** `list`, `get`, `insert`, `update`, `remove`, and `transaction(fn)` when the database has one. Without it, the library undoes what a
failed write changed. `createMemoryStore(model)` and `createSqliteStore(model, db)` are built in; an app with Drizzle, Prisma or plain SQL writes the five
methods. The library needs no driver.

**`xoong backend` stays a development server.** It is the same handler over `createSqliteStore`, with CORS `*` and `/_events`, on `127.0.0.1`. The library is
what a production app mounts in its own server.

## Why this line

* A rule that follows from the model is the same in every project, and every project would write it again (the reason of ADR-0015). A rule about another record
  or about the person asking differs per project; in the model it would grow into a query language.
* A named write of one record is a PATCH, a POST or a DELETE with a name. It is already in the OpenAPI document as an operation, so declaring it is describing
  the API, not adding logic.
* Hooks inside the transaction give the app what `also` gave, atomically, in plain code it can test.

## Consequences

+ Rainlet and any other project get one place for the common rules, and keep theirs in code next to it.
+ The model stays a description: `validateModel` refuses `also`, `{context.x}` and placeholders that are not a field or `body.<name>`, and the fix names
  `afterWrite`.
- The library is a new surface of `@xoong/cli`. It is Draft like the model: a change is a `breaking:` line in `CHANGELOG.md`.
- A store without `transaction` serializes writes in one process; two processes over one database need a store with transactions.
- The handler loads every row of an entity to filter and sort (fine for a CMS and a dev backend). A store that can query is a later, optional method.
- The same full scan applies to writes, which is the cost to know before a table grows: a write that touches a `unique` field or a unique list reads every row of
  that entity, and a delete reads every row of each entity that references the deleted one (for `restrict`, `cascade` and `set null`). A write that touches
  neither reads nothing extra. A hook's `db.list` reads the whole entity too. The planned fix is an optional store method that answers "is there a row with these
  values" and "which rows reference this id", which needs an index in the store; nothing else in the port changes.
- Writes are serialized by one queue per handler instance. Two handler instances over one database are not serialized by the library; the store's transaction
  is what keeps them consistent. With `createSqliteStore` the second instance fails to begin its transaction (a 500), so give one database one handler.
- `createMemoryStore` copies every table on each write (its `transaction`) and scans the table for the next integer id: it is for tests and prototypes, not for a table of
  many thousand rows.
- Events are sent after the commit, and a listener (`onEvent`) that throws is logged and ignored: the write stays, and the client gets its answer.
- An entity with `"upload": true` and an `upload` hook answers `POST /<path>/upload`, so a record whose key is the text `upload` cannot be read at that path.

## Not in this decision

Authentication, sessions, CSRF, permissions, audit, rate limits, file storage, migrations, conditions in the model (`when`, `match`), computed fields, and a
query language. They stay with the app.
