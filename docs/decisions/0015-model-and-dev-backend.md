# ADR-0015: A data model that makes the OpenAPI document, the tables and a development backend

Status: Proposed. Amended by [ADR-0016](0016-database-add-ons.md) (the model grew ids, references, keys and json) and [ADR-0017](0017-backend-rules-library.md) (the rules of the model are a library an app mounts; business rules stay in the app's hooks).

## Context

xoong starts from an OpenAPI document ([ADR-0003](0003-openapi-driven-data.md)). Many people who would like to try it do not have one, and have no backend either. The README says so under "poor fit": without a document the data layer, `xoong check` and the forms have nothing to read.

A friend suggested going all the way: make xoong a full-stack library that generates the database and the API. That conflicts with the non-goal "owning your backend" and with [ADR-0005](0005-optional-server.md) (no API routes, no business logic). It would also tie a 15-package release, the 0.0.x syntax and the 6 KB runtime budget to database and server concerns.

What was decided in the discussion that led here:

* xoong stays a library. A backend is not the core of it.
* What every backend needs from xoong is written down: [backend-contract.md](../backend-contract.md), with `xoong check-backend` to test a running one (0.0.64, GET requests only).
* No new package. The work goes in packages that exist.

## Goal

A person should not write the same query logic again for every endpoint, the way the front end already does not write the same HTTP client again for every screen (no handful of `axios` instances in a React project). xoong has done this for the client: one OpenAPI document gives the typed client, the cache and the forms. The server side is still written by hand. This ADR is about that half.

## Decision

Two additions, both inside `@xoong/cli`, both optional, both off the browser path (so the runtime and its budgets do not change):

1. **`xoong model <model.json>`** writes, from one small model file, an OpenAPI 3 document and the SQL `CREATE TABLE` statements for it. The document follows the backend contract (`{ items, total }` lists, `limit`, `offset`, `sort`, `id` on every record, `operationId` on every operation), so `xoong sync` and every screen work on it without hints.
2. **`xoong backend <model.json>`** runs a **development** backend from the same model: CRUD on SQLite, answering the contract, with the live `patch` and `resync` events. Its test is `xoong check-backend` run against it. It is for trying screens and for demos, not for production.

**The model file is required for the backend, and recommended as the way to start.** Nobody is forced to use a backend: `xoong sync` still works on any OpenAPI document, written by hand or by another tool. A person who chooses `xoong backend` (or `xoong model`) must have a model file, and `xoong new` offers to write a starter one (the recommended path), because the model is the only place that says which tables stand behind the API.

The model file is deliberately small and is a Draft like the HTML syntax: entities, their fields with a type, `required`, `unique`, an enum, a reference to another entity. Nothing else.

## One source, two readers

The single source is the **model file**, not `openapi.json`. `xoong model` writes the OpenAPI document from it, and then two things read what the model describes:

* the front end reads the generated `openapi.json` through `xoong sync` (unchanged: `operations.json`, `api.d.ts`, the forms and tables);
* the development backend reads the **model** and serves the tables and the endpoints.

So the screens and the backend agree because both come from the same model, but they do not share one mechanism: `xoong sync` is the front end's, `xoong backend` is the backend's. The backend is a server that runs (`xoong backend`), not source code written into your project; writing out code you own would be a later step, if ever.

The backend cannot be made from any `openapi.json`. A hand-written or existing document says what the API looks like, not which tables stand behind it, and it may have operations that are not CRUD. A document that carries the model in `x-xoong-*` extensions could drive it (see the open questions); one without them cannot.

## Many databases

The model says what the data **is** (a string of at most 60 characters, a date, a reference to another entity), never how one database stores it. `xoong model --dialect <name>` turns that into the SQL of a database; the OpenAPI document is the same whatever the dialect, so the screens do not change.

* **First dialects: `sqlite`, `postgres`, `mysql`.** SQLite is also what the dev backend runs on. A dialect is one small module with three things: how a model type maps to a column type, how a name is quoted, and how an `id` is generated. A library built on xoong can add a dialect by passing such a module, without a change to xoong.
* **A portable subset.** The model has only what every one of these databases can express: scalar types, `required`, `unique`, a default, an enum, a reference. An enum is written as a `CHECK` constraint, not as the native `ENUM` type, so the same shape works everywhere and a new value is a one-line change. Indexes, JSON operators, partial indexes and the other engine-specific features are not in the model; they belong to the real backend.
* **Types by example.** `id` is an integer identity (`INTEGER PRIMARY KEY` in SQLite, `GENERATED ... AS IDENTITY` in PostgreSQL, `AUTO_INCREMENT` in MySQL); a string is `VARCHAR(n)` or `TEXT`; a date-time is `TIMESTAMP`/`DATETIME` in UTC; a boolean is `BOOLEAN` (a `TINYINT(1)` in MySQL); a decimal is `NUMERIC(p,s)`.
* **Names are checked against the strictest dialect** (identifier length of PostgreSQL, reserved words of all three), so a model that passes works on every one of them, and the error says which name to change.
* **Tested in two ways.** Golden files for the SQL of each dialect (so a change in the output is a visible diff), and the SQLite output is run for real. PostgreSQL and MySQL output is run against real servers in CI only when a service is available there; until it is, the docs say those two dialects are checked by their golden files and not by a database.

What this does not promise: that the dev backend runs on anything but SQLite, and that the generated SQL is the whole schema of a real application. Another output (for example a Prisma or Drizzle schema, which many projects already use) is a later dialect-like target of the same model, not part of this decision.

## Changing the model

The model will change as a project grows, and people and tools (an assistant, a library built on xoong) will change it. Editing the JSON by hand works but drifts: fields in a different order, a missed `required`, a reference to an entity that was renamed. So there is one set of operations, and everything else calls it:

* a **library API** in `@xoong/cli` (pure functions over the model object): `addEntity`, `renameEntity`, `removeEntity`, `addField`, `renameField`, `changeField`, `removeField`, plus `validateModel`. They return the new model and a list of what the change touches (the tables, the endpoints, the screens that name the field). They do not write files and do not run other commands.
* the **CLI** (`xoong model add-field user email --type string --required`, and so on) reads the file, calls the function, writes the file in one fixed format and prints what changed. `--dry-run` prints without writing.
* the **MCP server** exposes the same operations as tools, with the same input and the same result, so an assistant changes the model the way the CLI does.

Rules for all three: one fixed order and formatting of the file (a change shows as a small diff); a change that would break the model (a duplicate name, a reference to a missing entity, removing a field that others refer to) is refused with the fix; every operation is idempotent where it can be (adding the field that is already there with the same definition is not an error); a rename is one operation, never a remove and an add. After a change, `xoong model` regenerates the document and `xoong check` lists the screens that use what changed.

A library built on xoong that wants to let its users add, edit and delete model parts calls the library API, not the command line.

What the dev backend does on a change: it recreates its tables from the model (the data is development data). Moving data between shapes is the job of a real backend and is not promised here.

## Not in this decision

* Authentication, authorization, multi-tenancy, migrations, several databases, computed fields, business rules. A real backend owns them. The model can be exported (OpenAPI, SQL) so that it can start from the same description and grow elsewhere.
* A production runtime. `xoong backend` says on start that it is a development server, as `xoong dev` does.
* Anything in the browser packages (`core`, `data`, `ui`, `controls`, `forms`).

## Consequences

+ A path from nothing to a working admin in a few commands: `xoong model`, `xoong sync`, `xoong backend`, `xoong dev`.
+ The same file gives AI assistants a single place to describe the data.
+ `check-backend` becomes the oracle for the dev backend, and the dev backend becomes a living example of the contract.
+ No change to the runtime, so the published size, the budgets and the benchmark numbers stay as they are.
- `@xoong/cli` grows (new code, not shipped to browsers). Keep it lazily imported like `check-backend`, so the other commands do not pay for it.
- A model format is a new surface to keep stable. It stays Draft in 0.0.x, with a `breaking:` line in the changelog when it changes.
- The dev backend must not be mistaken for a product. The command, the docs and the start message say what it is.

## Open questions, to settle before the code

* **SQLite without a dependency (settled).** `node:sqlite` needs no flag from Node 22.13.0 (it is still marked experimental in the 22 line, so a warning may be printed there); `engines` says `>=22.12`, which is one release short. Decision: `xoong backend` uses `node:sqlite` and checks the Node version when it starts, with a message that names the fix (Node 22.13 or later). The `engines` field stays as it is, because every other command works on 22.12. Verified on Node 26 here; to be run in CI on 22.13 once the code exists.
* **Where the server code lives.** `@xoong/cli` as written above, or `@xoong/server` (which already holds the dev server and proxy). `@xoong/cli` is the default because the server package is the one that can run in production.
* **The model's name and shape.** A JSON file, or the same information written inside the OpenAPI document with `x-xoong-*` extensions. A separate small file is easier for people and assistants to write; the extensions keep one source of truth.
* **First slice.** One entity with a list, a form, a detail view and the live events, tested against `check-backend`, before relations. SQL for `sqlite` first (it can be run), then `postgres` and `mysql` from the same dialect interface.
