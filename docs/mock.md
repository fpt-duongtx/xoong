# Try an app before the backend exists: `xoong mock`

`xoong mock <document>` runs a development backend with a real SQLite database, made from an API document ([ADR-0026](decisions/0026-mock-backend-from-any-document.md)).
A create, an edit or a delete changes the data and the change is still there after a reload, so forms, paging, filters and the cache can all be tried.
It is the backend of [`xoong backend`](database.md) with a model that xoong infers instead of one you wrote. For tests, `mockApi` of `@xoong/test` stays the right tool.

```
openapi.json | a folder of files | postman.json | traffic.har | api.proto | a JSON Schema
   └─ (convert) ─► OpenAPI ─► model ─► .xoong/mock.model.json ─► backend + SQLite (.xoong/mock.db)
                                │                                        ▲
                                └─ findings                              └─ seed: examples, then recorded responses, then generated rows
```

```bash
xoong mock openapi.json                  # http://127.0.0.1:8787, data in .xoong/mock.db
xoong mock traffic.har --rows 30         # a recording gives the shapes and the first rows
xoong mock openapi.json --export-model model.json   # keep the inferred model as your own and stop
```

In a project, name the document once and run the dev server on it:

```json
{ "spec": "openapi.json", "hints": "xoong.hints.json" }
```

```bash
xoong dev --mock      # /api goes to the mock; the document is synced and the mock restarts when it changes
```

## What becomes a table

A schema with an identity (`id`, `x-xoong-id`, `idNames` and `schemas` of the hints: the rule of `xoong sync`) that a collection `GET` returns and an item `GET`
returns, on a pair of paths such as `/products` and `/products/{id}`. The last word of the path is the table (lower case, joined with `-`); all tables
share one prefix. `POST` on the collection, `PATCH` or `PUT` on the item and `DELETE` on the item are the writes (the mock allows all of them: a document
without one is not turned into a read-only table). A field named `categoryId` that fits the id of the table `Category` is a reference, and so is any field with
`x-xoong-ref: Category`. Arrays and objects are stored as JSON.

Everything else is answered with the document's example for its success status, or a sample made from its response schema, and changes nothing. Each such
place is a finding (XO195). To make a `POST /products/{id}/archive` change a record, name it in the hints file:

```json
{ "mock": { "archiveProduct": { "set": { "status": "archived" } } } }
```

## The first data

On the first start (and with `--reset`) every table gets rows from, in this order: the document's examples (the list response, the record response and the schema's
`example`); the recorded responses of a HAR or Postman source; generated rows. A table that has examples keeps only those, unless `--rows` asks for more. Generated
values depend on the field (type, format, `maxLength`, `enum`, names such as `email` or `name`), are unique where the field is unique, and are the same for the same
`--seed`. References point at rows that exist. After that the data is yours: edit `.xoong/mock.db` with any SQLite tool, or delete it to start again. When the
document changes, tables that are new are filled; the others are left alone.

## What the findings say

| Code | Meaning |
|---|---|
| XO193 | a path is not a table: no id, a composite id, a name that is not one lower-case word, another prefix, or a model the backend refuses |
| XO194 | the mock differs from the document: a list and a record return different schemas, a text id (the mock makes numbers), a key the client sends |
| XO195 | an operation answered from an example |
| XO196 | a field or reference the model cannot hold (`first_name`: names are camelCase) |

`xoong mock` reads what `xoong sync` reads and the findings of [converting](converting.md) and of [reading files](#documents-in-several-files) come first. The MCP tool `mock_status`
lists the tables, the operations answered from examples and the findings without starting anything.

## From the mock to the real backend

`xoong check-backend http://127.0.0.1:8787` passes against the mock; run it against the real backend later to see that it behaves the same. `--export-model`
writes the model as `model.json`: from then on `xoong model` and `xoong backend` own it ([database.md](database.md)).

## Documents in several files

`xoong sync`, `doctor` and `mock` read a folder (its `openapi.yaml`, `openapi.json`, `swagger.*` or `api.*`) and follow `$ref`s to other files, so XO151 no longer
appears for a local file. A schema in another file becomes a named schema of `components.schemas`, a path item or a parameter is copied in, and `#/...` inside a
file points into that file. Only files below the folder of the entry are read, remote `$ref`s are never fetched, and a `$ref` that cannot be followed is XO190.
YAML merge keys (`<<: *base`) are expanded within a limit; a document that would grow past 250000 values is refused (XO191).

## Not here

Latency and failures (`--chaos`), recording a real backend, authentication (the mock accepts any credential), and running it in production.
