# Converting other API descriptions

Everything in xoong starts from an OpenAPI 3 document. If your backend is described another way, `xoong sync` converts the description to OpenAPI first
and then goes on as usual ([ADR-0018](decisions/0018-other-api-descriptions.md)). The conversion is in `@xoong/cli`; nothing of it reaches the browser.

```
postman.json ─┐
traffic.har  ─┼─ convert ──> .xoong/openapi.json ── sync ──> operations.json, api.d.ts, html-data
api.proto    ─┤                (generated, read-only)
swagger 2.0  ─┘
```

| Format | Use it when | What you get |
|---|---|---|
| Postman collection (v2.0, v2.1) | the team keeps a collection of the API | each request is an operation; folders are tags; `:id` and `{{id}}` are path parameters; the saved responses give the shapes |
| HAR 1.2 | the backend has no description, but a front end works: record it in the browser's network tab and "Save all as HAR" | the JSON requests to one origin, grouped by method and path template |
| Protobuf with `google.api.http` | a gRPC service is exposed as REST (grpc-gateway, Cloud Endpoints, Envoy transcoding) | each annotated RPC is an operation; messages are schemas with the proto3 JSON mapping |
| Swagger 2.0 | an older document | as before |

OpenAPI 3 documents are not converted: `xoong sync` reads them as it always did. GraphQL, AsyncAPI, RAML, API Blueprint and reading routes from backend
source code are not converted (ADR-0018 says why).

## Keep it in step

Name the source in `xoong.config.json` (`"spec": "api.postman.json"`, and `"hints"` for its hints file) and `xoong dev` converts and syncs it when it starts and again when it changes, then reloads the pages. A source that does not convert is shown as an overlay and the last good sync stays. `xoong mock` (see [mock.md](mock.md)) makes a backend with data from any of these sources.

## Use it

```bash
xoong sync api.postman.json            # converts, then syncs; the format is found from the content
xoong sync recording.har --origin https://api.example.com
xoong sync shop.proto --proto-path third_party
xoong doctor recording.har             # the conversion findings with the others
```

`xoong sync` writes `.xoong/openapi.json` next to the files it always writes. It has the field
`x-xoong-converted-from: { "format": "postman", "source": "api.postman.json" }`. Like `api.d.ts` it is **generated**: do not edit it. Fix the source, or use the
hints file below, and sync again. `.xoong/` is already ignored by git.

To keep the OpenAPI document and stop depending on the source (the exit):

```bash
xoong convert recording.har --out openapi.json    # --format, --origin and --proto-path as for sync; .yaml and .yml are written as YAML
xoong sync openapi.json
```

`xoong convert` writes an ordinary OpenAPI 3.1 file (without the `x-xoong-converted-from` marker). A project that grows should do this once and
keep editing that file: shapes inferred from examples are only as good as the examples.

The format is found from the content first (Postman's `info.schema`, HAR's `log.entries`, `syntax = "proto3"`, `swagger: "2.0"`) and from the file extension second.
`--format postman|har|proto|swagger2` names it when neither says.

The MCP server has the same thing as the tool `convert_api`: it previews the operations and the findings and writes nothing until `apply` is true
([ai-integration.md](ai-integration.md#4-mcp-server)).

## What the findings mean

A converted document is weaker than a written one in known places. Each place is a finding in the `xoong doctor` format, never a silent guess.

| Code | Meaning | What to do |
|---|---|---|
| XO180 | The format was not recognised (an error: nothing is converted) | Give `--format`, or an OpenAPI 3 document |
| XO181 | A shape was inferred from examples (or there is none) | Save more example responses in the source (a field is required only when every example has it), or `xoong convert` and edit |
| XO182 | `/users/me` next to `/users/{id}`: a value or a path of its own? It is kept as its own path | The `paths` hint, below |
| XO183 | No `operationId`; one was made from the request name (Postman) or the method and the path (HAR) | The `operationIds` hint, below |
| XO184 | Something of the source was left out: Postman scripts and auth helpers, HAR requests to other origins or that are not JSON, streaming RPCs and RPCs without an annotation, types of files that were not found | The message says what to do instead |

## Hints for converted documents

`xoong.hints.json` works as for any document (pass it with `--hints`), with two more keys that only conversion needs:

```json
{
  "paths": { "/users/me": "literal", "/posts/hello-world": "/posts/{slug}", "/users/{id}": "/users/{userId}" },
  "operationIds": { "getUsersById": "getUser", "GET /users": "listUsers" }
}
```

* `paths` (Postman paths are written by the author and are not changed; this is for HAR). The key is a path as it was seen, or a path template as it was inferred.
  `"literal"` keeps a path as it is (no parameter in it); another path is the template to use. The other hint keys apply after conversion, as always.
* `operationIds` renames an inferred id. The key is the inferred id or `"METHOD /path"`.

## The rules of each converter

**The shapes from examples** (Postman and HAR, one function for both): a type for each field; `null` among the types when some example has `null`
(a field that is only ever `null` is any value); `required` only for the fields every example has; a field whose type changes between examples is any value;
`enum` is never inferred; a string has a `format` only for `date-time`, `date`, `uuid` and `email`, and only when every example matches. An object response
becomes a named schema in `components/schemas` (the resource of the path: `/users/{id}` is `User`), so the same resource seen in a list, a read and a create is one entity.
No example value is kept in the document.

**Postman.** Only the top-level folder is the tag. The request name makes the `operationId` (`List products` is `listProducts`). Query parameters that are disabled in
Postman are left out. JSON bodies may hold `{{variables}}`. Headers are never copied; collection and request auth are reported (XO184) and are sent with `configure({ headers })`.

**HAR.** Requests to one origin (`--origin`, else the most common) are kept; they must be JSON (or a write without a body), and static files are left out.
A path segment is a parameter when it is a number, a UUID, a ULID or long hex, or a hyphenated slug (`hello-world`) that varies where the rest of the path is the same.
The first parameter of a path is `{id}`; with several they are named after the segment before them (`{userId}`). **Cookies, auth headers and every header are never read into the document.**

**Protobuf.** `google.api.http` with `get`, `put`, `post`, `delete`, `patch` or `custom`, `body: "*"` or a field, `response_body`, and `additional_bindings` (the later
ones get the id with a number). `{name=products/*}` keeps `products/` in the path and `{name}` is the part the `*` matches. Fields that are not in the path or the body
are query parameters (nested messages as `filter.brand`, repeated fields as arrays). Messages follow the proto3 JSON mapping: `int64` and `uint64` are strings,
enums are their names, `bytes` is base64 (`format: byte`), `Timestamp` is `date-time`, the wrappers (`StringValue` and the others) are nullable, `map<K, V>` is an object, a field
with `(google.api.field_behavior) = REQUIRED` is required. Every operation has a `default` response with the `Status` schema of gRPC transcoding. Imported files are read from the
folder of the file and from each `--proto-path`; `google/api/*` and `google/protobuf/*` are built in. The parser is small and written for this: messages, enums, `oneof`,
`map`, services, options and imports; there is no protobuf dependency.

## Adding a format

A format is one module in `packages/cli/src/convert/` with `{ name, detect(text, filename), convert(text, options) }`, added to the list in `convert/index.js`.
`convert` is pure: it returns `{ document, problems }` and reads no files and makes no requests. Add golden files (an input, the expected OpenAPI document, the expected findings)
to `packages/cli/test/convert/` and a case to `packages/cli/test/convert-golden.test.mjs`; `UPDATE_GOLDEN=1` writes them for you to read in the diff.
