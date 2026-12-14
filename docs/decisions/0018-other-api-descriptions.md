# ADR-0018: Other API descriptions become OpenAPI before sync

Status: Accepted, built: `xoong sync` and `xoong doctor` convert a Postman collection, a HAR file, a .proto file and a Swagger 2 document, write `.xoong/openapi.json` with `x-xoong-converted-from`, and print XO180 to XO184; `xoong convert` and the MCP tool `convert_api` exist; the hints `paths` and `operationIds` work. Point 7 is built too ([ADR-0026](0026-mock-backend-from-any-document.md) shares its code): `xoong dev` follows `"spec"` of `xoong.config.json` (and `"hints"`), converts and syncs it again when it, or a file it is made of, changes, and reloads the pages; a document that does not apply is shown as an overlay and the last good sync stays. Guide: [converting.md](../converting.md). Extends [ADR-0003](0003-openapi-driven-data.md) (OpenAPI is the contract) without changing it.

## Context

Everything in xoong starts from an OpenAPI document: `xoong sync` turns it into `operations.json`, `api.d.ts` and the editor data, and the forms, tables, `xoong check`
and the MCP server read those. A backend described in another way has no start today. The README lists "a backend with no OpenAPI document" as a poor fit.

Many backends do have a description, only not in OpenAPI:

* a **Postman collection** (v2.1), the most common hand-kept description of a REST API, often with saved example responses;
* a **HAR file**, which any browser records from a working front end, so even an undocumented backend can be described by using it;
* a **Protocol Buffers** service with `google.api.http` annotations (gRPC transcoding, grpc-gateway, Cloud Endpoints), which is a REST API with exact types;
* **Swagger 2.0**, which `xoong sync` already converts (`packages/cli/src/swagger2.js`) before it analyses anything.

Swagger 2.0 shows the pattern that works: convert first, then the rest of xoong sees only OpenAPI 3. In an assistant-driven project the conversion matters more,
not less: an assistant writes screens well only against exact operation names and shapes, and `list_operations` and `check` can only give those from a document.

## Decision

**A converter layer in `@xoong/cli` turns a known description into an OpenAPI 3.1 document. `sync`, `doctor`, `dev` and the MCP server accept any of those
descriptions where they accept OpenAPI today, and convert on the way in, the way `.d.ts` comes out of `openapi.json`.**

```
postman.json ─┐
traffic.har  ─┼─ convert ──> .xoong/openapi.json ── sync ──> operations.json, api.d.ts, html-data
api.proto    ─┤                (generated, read-only)
swagger 2.0  ─┘
```

1. **One converter shape.** Each format is a module in `packages/cli/src/convert/` with `{ name, detect(text, filename), convert(text, options) }`.
   `convert` is a pure function that returns `{ document, problems }`; it reads no files and makes no requests. `detect` looks at the content first
   (Postman's `info.schema`, HAR's `log.entries`, `syntax = "proto3"`), the file extension second.
2. **`xoong sync <any>` converts transparently** and writes the result to `.xoong/openapi.json`, next to the files it already writes, with a header field
   `x-xoong-converted-from: { format, source }`. It is a generated file like `api.d.ts`: read it, do not edit it. Changes go in the source or in the hints
   file, so a re-sync never loses work.
3. **`xoong convert <in> [--out openapi.json] [--format <name>]`** writes the document for people who want to keep it, edit it, or hand it to another tool.
   After that, the project is an ordinary OpenAPI project. This is the exit.
4. **Problems use the doctor format** (`level`, `code`, `where`, `message`, `fix`) in a new range **XO18x**, and `xoong doctor` prints them with the
   others. A converted document is weaker than a written one in known places; each place is a finding, never a silent guess:
   * XO180: the format was not recognised (the fix names `--format` and the supported names).
   * XO181: a response shape was inferred from examples, not declared (the fix names the request to add an example to, or the hint).
   * XO182: two requests could not be told apart as one path with a parameter (`/users/1` and `/users/me`), with the fix in a hint.
   * XO183: no `operationId` existed; one was made from the method and the path.
   * XO184: something of the source was dropped (auth, scripts, streaming RPCs), with what to do instead.
5. **Hints apply after conversion.** `xoong.hints.json` works the same on a converted document. Two keys are added for what only conversion needs:
   `paths` (`{ "/users/me": "literal" }` and template overrides for inferred paths) and `operationIds` (rename an inferred id).
6. **The MCP server gets one tool, `convert_api`**, that takes the path of a description, returns the operations and the findings as a preview, and
   writes nothing unless `apply` is true (like `change_model`). After an applied run the assistant calls `list_operations` as before.
7. **`xoong dev` re-syncs when the source changes**, when `xoong.config.json` names it with `"spec": "api.postman.json"`. A converted source is as
   live as an OpenAPI one.

### The first converters

| Format | What becomes what | What is dropped or weak |
|---|---|---|
| Postman v2.1 | Folders are tags; each request is an operation; `:id` and `{{id}}` path parts are parameters; the saved responses are examples, and their JSON is the schema (merged over all examples, `required` only where every example has the field). | Pre-request and test scripts, auth helpers (XO184). Shapes without an example (XO181). |
| HAR 1.2 | Requests to one origin (`--origin`, else the most common) are grouped by method and path template; ids in paths are found by shape (numbers, UUIDs, long hex, slugs that vary). Bodies and responses become schemas by the same merge. | Everything not JSON, static files, other origins. Paths it cannot tell apart (XO182). Cookies and auth headers are never copied into the document. |
| Protobuf + `google.api.http` | Each annotated RPC is an operation with its HTTP method and path; messages are schemas with the proto3 JSON mapping (int64 as string, enums as names, `google.protobuf.Timestamp` as `date-time`, well-known wrappers as nullable). `body: "*"` and field bodies, `additional_bindings`. | RPCs without an annotation, streaming RPCs (XO184). Imports are read from the paths given with `--proto-path`. |
| Swagger 2.0 | As today, moved into the same layer. | As today. |

The schema-from-examples merge is one shared function (types per field, `nullable` when some example has `null`, `enum` never inferred, string
formats only for `date-time`, `date`, `uuid` and `email`), so Postman and HAR agree.

## Why this way

* **The contract does not change.** Every other part of xoong keeps reading OpenAPI; a converter cannot leak into the runtime, the checker or the forms.
  A new format is one module with a golden test, nothing else.
* **Generated, then synced, like the types.** People already understand that `api.d.ts` is regenerated from `openapi.json` and not edited. The converted
  document is one more step of the same chain, so there is one mental model.
* **Findings instead of guesses** keep principle 3 (no hidden rules): an inferred shape is fine when the person knows it is inferred and knows the fix.
* **No runtime cost.** The converters live in the CLI, off the browser path (principle 8). They may use the CLI's existing dependencies (`yaml`); a protobuf
  parser is written for the subset needed (messages, enums, services, options, imports) rather than added as a dependency.

## Consequences

+ A Postman collection, a recorded HAR or an annotated proto file is a start, so "no OpenAPI document" is no longer a reason not to try xoong.
+ Assistants get exact operations from any of these through the same `list_operations` and `check`.
- Inferred shapes are only as good as the examples. The doctor findings say where; a project that grows should run `xoong convert` once and keep the
  OpenAPI document from then on.
- The converted document is a new generated file to explain in the docs and in `.gitignore` of new projects (`.xoong/` is already ignored).
- Four formats to keep working. Each has golden files (input, expected OpenAPI, expected findings) in `packages/cli/test/convert/`.

## Not in this decision

* **GraphQL.** Its operations are not REST paths: the client would need a GraphQL transport, and the cache would need GraphQL's entity identity. That is a
  separate ADR if it is ever wanted; converting a GraphQL schema into fake REST operations would break the backend contract.
* AsyncAPI (events), RAML and API Blueprint (rare now; their own tools export OpenAPI), TypeSpec (it compiles to OpenAPI itself: `tsp compile` then sync).
* Reading routes from backend source code (Express, FastAPI, Spring). Those frameworks export OpenAPI already; the docs point to how.
* Proxy recording in `xoong dev` that writes the HAR itself. A natural next step once the HAR converter exists.
