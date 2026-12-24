# Backend contract

Status: **Draft**. Applies to `@xoong/data` and `@xoong/ui` 0.0.x.

xoong does not replace your backend ([design-principles.md](design-principles.md), non-goals). It can run the rules of a data model (`@xoong/cli/backend`, [backend-library.md](backend-library.md)); business rules stay in the app. This page
is the whole list, on one page, for whoever writes a backend: by hand, with a framework, or with a generator. If your backend does what is below, screens written for
it need no adapter code. Where a rule is only a convention that xoong can bend with a hint, it says so.

The same page is on the documentation site (Tools, Backend contract). The reference implementation is [`examples/admin/backend.mjs`](../examples/admin/backend.mjs) (about 100 lines, in memory, used by the end-to-end test).
It is an example, not a product.

## 1. The document

* An **OpenAPI 3.x** document describes every operation the screens use. `xoong sync` reads it ([data-layer.md](data-layer.md#1-sync)).
* Give every operation an **`operationId`**. Cache keys and `xoong check` use it; without one the id is `METHOD path` and `xoong doctor` complains.
* The document is the contract: if a response has a field the document does not declare, the typed client and the forms cannot know about it.

## 2. Identity

* An object that appears in more than one place has an **`id`** property, or the schema says which with `x-xoong-id: <property>`. Composite keys and other shapes are
  declared with hints ([data-layer.md](data-layer.md#12-backend-shapes-handled-by-hints-and-detection)).
* The same id means the same record in every response. Two screens showing `User#42` read one record, so a mutation that returns the changed object updates both.

## 3. Reads

| Rule | Why |
|---|---|
| `GET` is safe and has no side effects | Reads are cached and refetched freely (`staleTime`, default 30 s). |
| A list returns an object with the rows in **`items`** and a numeric **`total`** | `<xo-table>` reads `items` (change with `of=`), and shows Next only while `offset + limit < total`. |
| A list that is a table accepts query parameters **`limit`**, **`offset`** and **`sort`** | Declare them on the operation; `xoong check` reports XO250 when a table asks for one the operation lacks. |
| `sort` is a field name, `-name` for descending; an unknown field is a `400` | Header buttons set `sort` to `name`, then `-name`. The server sorts. |
| A filter is a query parameter with the field's name (`status=active`) | `filters="status"` on a table sets exactly that. An empty value is left out. |
| A single record is `GET /things/{id}`, `404` when it does not exist | A detail view shows the server's error as it is. |
| Optional: `q` searches, `counts` gives the number of rows per value of one field, before that field's own filter | `filters="q:Search"` sets `q`; a tab can show `{counts.draft}`. |
| A record that is deleted but can be restored (soft delete) is left out of lists and is a `404` | A screen never shows a row the user just deleted. |
| Settings with one record (a singleton) are `GET` and `PUT /settings`, with no id | `PUT` takes the fields to change, like `PATCH`. |

A response wrapped in an envelope (`{ code, message, data }`) can be read with the hint `unwrap` instead of changing the backend.

## 4. Writes

* Use the REST path to say what changed. After a mutation succeeds, every cached read whose path shares a prefix with the mutation's path is refetched
  ([data-layer.md](data-layer.md#3-mutations-and-invalidation)). So `POST /users`, `PATCH /users/{id}`, `DELETE /users/{id}` and `POST /users/{id}/disable`
  refresh the list and the record without any configuration. The HTTP method does not matter to this rule, except that a `DELETE` of a record does not ask
  for that record again (it would answer 404).
* **Return the changed record** from `POST`, `PUT` and `PATCH` (`201` or `200`, the full object). It goes into the entity store at once, so other screens update
  without a refetch. `DELETE` may return `204` with no body.
* Actions that are not CRUD are a `POST` on a sub-path (`/users/{id}/disable`), named by the operation.
* A bulk action needs no bulk endpoint: a `<xo-table selectable>` button with `xo-selected` calls the single-record operation once per ticked row. When the
  backend has one, `xo-selected="ids"` sends one request with `{ "ids": [...], ...fields }` ([admin.md](admin.md#list-state-tabs-and-bulk-actions)); it should
  change every record or none, and return `{ items, total }` (or `204` for a delete).
* A request id the server wants fresh per attempt can be filled by the client with the hint `idempotencyKeys`.
* Uploads are `multipart/form-data`; a streamed reply (a chat answer over `POST`) is `text/event-stream`. Both are detected from the document.

## 5. Errors

Any `4xx` or `5xx` with a JSON body. Preferred shape, RFC 9457 (`application/problem+json`):

```json
{ "type": "about:blank", "title": "Validation failed", "status": 422, "detail": "email is not valid",
  "errors": [ { "pointer": "#/email", "detail": "is not valid" } ] }
```

A pointer names the field of the request body: `#/email`, or `/email` (both are read the same way), and `#/address/city` for a nested field.

`xoong backend` and `@xoong/cli/backend` send this shape. The example backend (`examples/admin/backend.mjs`) uses a compact one that works the same way:

```json
{ "error": { "code": "validation_failed", "message": "email is not valid", "fields": { "email": "email is not valid" } } }
```

What the client does with it:

| Status | Meaning for the screen |
|---|---|
| `400` | A request the client should not have sent (a bad `sort`, bad JSON). Shown as a toast. |
| `401` | Goes to `onUnauthorized` (redirect to login, refresh a token). No toast. |
| `403` | Shown as an error; a view can handle it with `$error.status`. |
| `404` | A detail view shows the error; a delete of a record that is already gone is an error too. |
| `422` | **Validation.** The field messages (`errors`, `fields`) are put next to the inputs; the summary is the `detail` or `message`. |
| `5xx` and network | Logged to the console with the operation; retried according to `retry`. |

Field names are the **dotted path of the input** (`address.city`, `items.0.sku`). Other frameworks' error shapes (FastAPI, Laravel and Rails, Django REST, Spring,
Zod, JSON:API) are understood as they are, so you do not have to change a backend that already has one
([data-layer.md](data-layer.md#one-client-one-place-for-paths-and-settings)). A client-side check is only a convenience; **the server validates every request**.

## 6. Live updates (optional)

Only needed for views with `live`. One endpoint, Server-Sent Events, set once with `configure({ streamUrl })`, sent with the page's credentials.
Each message is one JSON object on a `data:` line:

```json
{ "type": "patch",  "entity": "User", "id": "42", "path": "/status", "value": "disabled", "version": 17 }
{ "type": "upsert", "entity": "User", "id": "42", "value": { "id": 42, "name": "Ada" }, "version": 18 }
{ "type": "delete", "entity": "User", "id": "42", "version": 19 }
{ "type": "resync" }
```

* `entity` is the **schema name** in the OpenAPI document, `id` is the record's id as a string (composite ids: parts joined with `/`).
* **Field changes: `patch`.** **Created or removed records: `resync`** (clients refetch what they show), or `upsert` and `delete` when you know the exact record.
  This is what the example backend does, and it is the simplest correct choice.
* `version` is optional, per entity, and increasing; an older event is dropped. If you cannot keep a version, leave it out.
* You never need to replay missed events: after a reconnect the client forgets what it knows and refetches. Send `: keep-alive` comments if a proxy closes idle
  connections, and do not buffer the response.

## 7. Safety the backend owns

xoong cannot do these for you:

* **Authentication and authorization on every operation**, not only in the UI. Hiding a button is not access control.
* **Validation of every field**, of the types in the document and the rules that are not in it.
* **CSRF** if you use cookies: send the token in a header the client sets once with `configure({ headers })`, or use `SameSite` cookies. See [security.md](security.md).
* **CORS** or a same-origin proxy (`xoong dev` and `@xoong/server` can proxy `/api`).
* A data-shaped `Content-Type` on every response, and no HTML in a JSON error.

## 8. Checklist

A backend is ready for xoong screens when:

- [ ] `xoong sync` and `xoong doctor` report nothing for its OpenAPI document.
- [ ] Every operation has an `operationId`; every shared object has an `id`.
- [ ] Lists return `{ items, total }` and accept `limit`, `offset`, `sort`.
- [ ] `POST`, `PUT` and `PATCH` return the changed record; `404` and `422` use one of the shapes above.
- [ ] `401` and `403` are real, and every write is validated on the server.
- [ ] (Live only) the SSE endpoint sends `patch` for field changes and `resync` for creates and deletes.

A running backend can be checked with:

```bash
xoong check-backend http://localhost:8080 [--header "Authorization: Bearer x"] [--stream /events]
```

It sends **only `GET` requests**, so it never writes to your backend. It checks the list shape (`items`, `total`), that every row has its id, that `limit` and `sort` are honoured, that a missing path is a JSON `404`, and, with `--stream`, the content type and the first event of the live endpoint. Findings have the codes `XB01` to `XB34`, each with its fix. It cannot check what needs a write (that `POST`, `PUT` and `PATCH` return the changed record, that a `422` carries field messages); those stay on the checklist.

No backend yet? [`xoong backend model.json`](decisions/0015-model-and-dev-backend.md) runs a development one from a data model, and it passes this check. It is for development only.
To serve the same model in production, mount `createBackendHandler(model, store, options)` from `@xoong/cli/backend` in your own server
([backend-library.md](backend-library.md), [ADR-0017](decisions/0017-backend-rules-library.md)): it does everything on this page that follows from the model, over a store you give it, and leaves
authentication and business rules to your code and its hooks.

## What the contract does not cover

Business rules, the database, migrations, authentication schemes, file storage, and how the backend is deployed. These belong to the backend, whatever it is built
with (with `@xoong/cli/backend`, business rules go in its `beforeWrite` and `afterWrite` hooks). A package that generates a backend can target this contract and use `examples/admin/backend.mjs` as its test oracle; it lives outside xoong.
