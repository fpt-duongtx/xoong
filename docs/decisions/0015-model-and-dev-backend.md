# ADR-0015: A data model that makes the OpenAPI document, the tables and a development backend

Status: Proposed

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

* **SQLite without a dependency.** `node:sqlite` would keep the "no runtime dependency" rule, but it must be checked against `engines.node >=22.12` (it may need a newer Node, or print an experimental warning). If it does not fit, the choice is a flag that needs a newer Node, or an in-memory store with a JSON file, as `examples/admin/backend.mjs` already has.
* **Where the server code lives.** `@xoong/cli` as written above, or `@xoong/server` (which already holds the dev server and proxy). `@xoong/cli` is the default because the server package is the one that can run in production.
* **The model's name and shape.** A JSON file, or the same information written inside the OpenAPI document with `x-xoong-*` extensions. A separate small file is easier for people and assistants to write; the extensions keep one source of truth.
* **First slice.** One entity with a list, a form, a detail view and the live events, tested against `check-backend`, before relations.
