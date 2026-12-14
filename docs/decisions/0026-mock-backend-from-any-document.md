# ADR-0026: `xoong mock`, a development backend with a real database from any API document

Status: Accepted, built (guide: [mock.md](../mock.md)). Extends [ADR-0015](0015-model-and-dev-backend.md) and [ADR-0017](0017-backend-rules-library.md); reads what
[ADR-0018](0018-other-api-descriptions.md) converts.

**Differences from the first text.** Findings use XO190 to XO196 (XO190 to XO192 for reading files, XO193 to XO196 for the mock). The mock is `startMock` in `@xoong/cli/mock`
(`modelFromOpenApi` is in `@xoong/cli/model` as written); `startBackend` gained `handler` and `beforeListen`, so the mock is still the one development backend.
The entity path is the collection path, `table` is its last word, and all tables must share one prefix (the backend serves `<prefix>/<table>`). A read-only
document does not make a read-only table: the backend has no such switch, so the mock allows every write. `PUT` on an item is served as the model's `PATCH`.
Names that are not camelCase (`first_name`) are left out of the model with XO196, not renamed, because the wire name would change. A HAR or Postman source
keeps its recorded bodies only for the mock (`keepExamples`); the converted document of `xoong sync` still holds shapes only (ADR-0018). A table that has examples keeps only
those unless `--rows` is given. The hint is `hints.mock` keyed by operationId. `--export-model` refuses an existing file without `--force`. The plain JSON Schema source
makes a collection and an item path for each definition with an `id`. Not built: the `$ref` zip input (as decided) and a `--model-out` for the model file (it is written next to the database).

## Context

People want to build screens before the backend exists, or without running it. `@xoong/test` has `mockApi`, with handlers written by hand: right
for tests, wrong for trying an app, because a create, an edit or a delete must change the data and the change must still be there after a reload.
Otherwise forms, paging, filters and the cache cannot be tried.

xoong already has the backend half: `xoong backend` serves a `model.json` from SQLite with the whole contract (lists, filters, validation, unique,
references, live events), and `xoong model import` reads a model from SQL. ADR-0015 left one gap open: a model cannot be made from an arbitrary
OpenAPI document, because the document does not say which tables stand behind it.

Most documents do say enough for the common case: a schema with an id, served by a collection path and an item path, is a table.

## Decision

**`xoong mock <document>` infers a model from the document, seeds it, and runs the existing development backend on it, with the data in a SQLite
file that survives restarts. What cannot be inferred answers with the document's examples, and each such place is a finding.**

```
openapi.json | postman.json | traffic.har | api.proto
   └─ (ADR-0018 convert) ─► OpenAPI ─► modelFromOpenApi ─► .xoong/mock.model.json ─► createBackendHandler + createSqliteStore(.xoong/mock.db)
                                            │                                              ▲
                                            └─ findings                                    └─ seed: examples, HAR data, generated values
```

1. **Inferring the model** (`modelFromOpenApi(document, hints)` in `@xoong/cli/model`, the counterpart of `model-import.js`):
   * An entity is a component schema with an identity (the same rule `xoong sync` already uses: `id`, `idNames`, `x-xoong-id`) that is returned
     by a collection `GET` and an item `GET` on a path pair (`/things`, `/things/{id}`). The path's last segment is the entity's path; the
     table name follows the model's rules.
   * Fields come from the schema: type, format, `required`, `enum`, `maxLength`, `nullable`, nested objects and arrays as `json`. A field named
     `<entity>Id` (or with `x-xoong-ref`) whose type matches another entity's id is a reference.
   * `POST`, `PATCH`/`PUT` and `DELETE` on those paths are the model's create, update and delete. Their absence makes the entity read-only, as in
     the document.
   * Operations that are not CRUD on an entity (`POST /users/{id}/disable`, `GET /reports/sales`) answer the document's example for their
     success status (or a generated sample of the response schema) and are listed as findings. A hint can turn one into a named write of
     ADR-0017 (`"mock": { "disableUser": { "set": { "status": "disabled" } } }`), which then changes the database.
2. **Seeding.** On first start, or with `--reset`, each entity gets rows from, in this order: the document's examples for that schema and its
   list responses; the records of a HAR or Postman source (ADR-0018 keeps them); generated rows (`--rows 20`, default 10), deterministic from
   `--seed` so screenshots and tests are stable. References point at seeded rows; unique fields get unique values.
3. **It is `xoong backend`.** Same handler, same store, CORS, `/_events`, `127.0.0.1` only, same "development only" banner. `xoong check-backend`
   passes against it by construction, and later against the real backend, which is how a team knows the real one behaves like the mock.
4. **Promotion.** `xoong mock --export-model model.json` writes the inferred model as the project's own. From then on `xoong model` and
   `xoong backend` own it (ADR-0015), and it can be edited with `change_model`.
5. **`xoong dev --mock`** runs the mock instead of proxying to a backend, and restarts it when the document changes (with ADR-0021's reload).
6. **MCP.** `mock_status` lists the inferred entities, the static operations and the findings, so an assistant knows which screens will have
   live data.

Findings use the doctor format in the next free XO1xx range: a schema with no identity, a path pair whose schemas differ, an operation answered
statically, a reference that could not be resolved.

## Reused from schema-tool, by copying logic, not by depending

`fpt-duongtx/schema-tool` (a Next.js app with `@schema-tool/parser` and `@schema-tool/codegen`, TypeScript) imports OpenAPI and JSON Schema,
previews a model and exports types, routes, Zod, MSW and Python. xoong takes **no dependency** on it. These parts are worth porting as plain
JavaScript into `@xoong/cli`, rewritten to xoong's model and conventions, with their tests ported as golden tests:

| schema-tool file | What it has | Where it goes in xoong |
|---|---|---|
| `packages/codegen/src/sample.ts` | Deterministic samples: example precedence (response media-type example, then schema example, then field example, then heuristics), a table of string formats (email, uuid, date, date-time, uri, hostname, ipv4/6), field-name heuristics (`*Id`, `name`, `email`, slug, status), domain bias from the path (`/products` gives product names), arrays of 3 by default. | The seed generator (point 2), reading the model's field types instead of schema-tool's `TypeRef`. The domain word lists are trimmed and made neutral. |
| `packages/parser/src/bundle.ts`, `load-input.ts` | Multi-file documents with relative `$ref`s, entry detection (`openapi.yaml`, `api.json`, ...), unresolved refs as issues with JSON pointers, remote refs never fetched. | `load()` in `commands.js`, so `xoong sync` stops warning XO151 for local external refs. A directory, not a zip (a zip needs a dependency). |
| `packages/parser/src/yaml-merge.ts` | A bound on YAML merge-key expansion before `toJS()` (a crafted document can blow up exponentially). | `load()`, as a safety limit with a finding. |
| `packages/parser/src/schema.ts` (parts) | JSON Schema with `$defs` and draft-07 `definitions`, standalone root schemas, unions. | `modelFromOpenApi`, for the field mapping and for accepting a plain JSON Schema as a mock source. |
| Preview UI (Map and Details tabs, drag a type onto an operation, "Scaffold REST") | Editing a model visually. | Not code: the idea goes to the app studio (docs/research/app-studio.md). |

Not taken: the TypeScript, Zod, MSW, Next.js-route and Python emitters (xoong generates no application code), the zip support, and the React UI.

**Licence.** schema-tool has no licence file and `@schema-tool/codegen` says ISC and `private`; its ADR names several authors. Before code is
copied into xoong (MIT), the owner confirms in writing (an issue or the PR description) that the copied parts may be relicensed under MIT, and
each ported file says where it came from in a header comment. Until then the port is a clean rewrite from the behaviour described above.

## Why this way

* One backend implementation: the mock is the dev backend with an inferred model, so it follows the contract, and `check-backend` is the bridge
  to the real one.
* A real database is what makes trying an app honest; static JSON is kept for tests, where `mockApi` already serves it.
* Inference with findings, never silent guesses (principle 3); promotion turns a guess into a decision the person owns.

## Consequences

+ Any document, including a Postman collection or a recorded HAR, gives a working app with editable data in one command.
+ `load()` becomes safer and handles multi-file documents, for every command.
- Inference is only as good as the document's structure; REST-unlike APIs get mostly static answers, and the findings say so.
- Ported code is code to maintain; it is rewritten small and tested in this repo, not tracked against schema-tool.

## Not in this decision

Latency and failure injection (a later `--chaos` flag), recording a real backend's answers to replay, authentication in the mock (it accepts any
credential; ADR-0023's flows can be tried against it with a stub sign-in), and running the mock in production.
