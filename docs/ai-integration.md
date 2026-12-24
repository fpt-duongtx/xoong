# AI integration

Status: `llms.txt`, `xoong check` (HTML, JavaScript and TypeScript), `xoong doctor` and the MCP server are **implemented**; the
first-attempt-correctness benchmark harness (with a first small measurement) is **implemented**; the `scaffold` tool is **planned**. Packages: `@xoong/cli`, `@xoong/mcp`.

Goal: an AI assistant that has never seen xoong should write correct code on
the first attempt, using only a short spec and fast, precise feedback.

## 1. `llms.txt`

**Implemented** (`/llms.txt`). A test fails if its length divided by 3.8 is not below 4120 (the budget started near 3,000 tokens and was raised as the public API grew), mentions a CLI command
that does not exist, mentions an `xo-*` attribute `xoong check` does not know, or if `check` knows an
attribute the file does not document. Update it in the same change as any API change. Elements are held to the same rule with
one exception: the elements listed in `test/architecture.test.mjs` (`NOT_IN_LLMS`) are not named in the file because of the
token budget; all of them are in `docs/`, and the MCP tool
`explain_syntax` describes every element and attribute, so an assistant that has the MCP server is not limited by the file. The test
fails when an element is added to `syntax.js` and neither named in `llms.txt` nor on that list.

A single file at the repo root (and served on the docs site) containing the
public API an assistant needs to write a screen: concepts, element attributes, data
rules, complete examples. It is hand-written and checked by the tests above, so it cannot drift unnoticed.

## 2. `xoong check`

**Implemented** for HTML files and for JavaScript/TypeScript (`xoong check <files|folders> [--format json]`): in `.js`, `.mjs`, `.ts`
and `.mts` files it checks the HTML inside html`...` templates (findings point at the file's own lines) and the operation named in a
string literal passed to `client.load/query/mutate/stream`. Calls that build the name dynamically are not checked, and only calls on something that looks like a xoong client (`client`,
`apiClient`, `getClient()`, `xo`) are examined, so `db.query('SELECT 1')` is left alone. The template scanner is a small scanner, not a
JavaScript parser: it skips comments, strings and regex literals and keeps line and column exact, and skips what it cannot read.

Codes (every one has a message that names the fix, and the MCP tool `explain_error` explains each; a test keeps the lists in step):

| Code | What it finds |
|---|---|
| XO201 | unknown operation (with the closest match), in `xo-click`, `xo-submit`, `get`, `op` and in `client.load/query/mutate/stream` |
| XO202 / XO203 | `xo-click` on a GET operation / `get` on a non-GET operation |
| XO204 | read/write method mismatch in JavaScript (`load` on a write, `mutate` on a GET) |
| XO210 | a path parameter of the view's operation with no `p-<name>` |
| XO220 / XO222 | `xo-submit` not on a `<form>` / a `<form xo-submit>` outside an `<xo-view>` (it never binds) |
| XO221 | an attribute that needs a value is empty (`xo-each`, `xo-if`, `xo-body`, `xo-then`, `xo-confirm`, `xo-with`, `xo-optimistic`, `xo-open`, the array buttons) |
| XO230 | unknown `xo-*` element or attribute (with the closest) |
| XO240 / XO241 | a button or link triggered by `xo-click` without an accessible name / an `xo-click` that keyboards cannot reach |
| XO242 / XO243 | `<xo-image>` without `alt` / `<img src="{path}">` inside a view |
| XO250 / XO251 | `<xo-table>` with `sortable` or `page-size`, or `<xo-pager>`, and the view's operation lacks `sort`, `limit` or `offset` / the table or pager is outside `<xo-view get>` |
| XO256 / XO257 | `<xo-table export>` on a list with no `limit`/`offset` (only the loaded page is exported) / an `export` hint that names no `text/csv` operation |
| XO252 / XO255 | `<xo-form op>` has no simple request fields / requires nested fields it cannot generate without a request schema |
| XO253 | `<xo-table filters="f">` and the operation has no query parameter `f` |
| XO254 | `xo-selected` without `xo-click`, `xo-select` off a checkbox |
| XO260 / XO261 / XO262 / XO263 | routes and layouts: a bad or repeated route path / an undeclared `layout` / a layout without `xo-outlet` / `p-x=":name"` without such a route or page-pattern parameter |
| XO265 | `xo-from` that names no `<xo-view id>` of the file, or sits on an element other than `<title>`, `<meta>`, `<link>`, JSON-LD `<script>` |
| XO264 | `<meta name="xo-pattern">`: not a path, declared twice, or on a page with an `<xo-router>` |
| XO270 | an attribute that does nothing where it is: `xo-then`, `xo-notice`, `xo-confirm`, `xo-body`, `xo-optimistic`, `xo-with`, `xo-keep` without `xo-click`/`xo-submit`; `xo-confirm-*` without `xo-confirm`; `<xo-dialog size>` without `heading` |
| XO271 | a value outside the fixed set (`xo-confirm-kind`, `<xo-dialog size>`, the sizes and statuses of the controls); the runtime silently uses the default |
| XO272 | a malformed `field=value` list (`xo-with`, `xo-optimistic`), `xo-param`, `xo-move` or `xo-select` |
| XO273 | `xo-open` names something that is not an `<xo-dialog>` (or nothing in the file); `xo-close` outside an `<xo-dialog>` |
| XO274 | `xo-with` (or the field of `xo-selected="ids"`) names a field the request body of the operation does not have |
| XO275 | `xo-param` sets a parameter the view's operation does not take (it will not filter) |
| XO276 | an attribute outside the element that gives it meaning: `xo-route`/`xo-layout` off a router template, `xo-tab`, `xo-menu-trigger`, `xo-guard`, the array buttons |
| XO277 | `<xo-form>`, `xo-click`, `xo-param` or `xo-refresh` outside an `<xo-view>`: nothing handles it (an `<xo-form>` is never expanded) |
| XO278 | the first `xo-each` of a view does not match the response of its operation: an array is repeated with `.`, an object's array field by its name |
| XO279 | `{...}` in an attribute holds an expression (`hidden="{!flag}"`), not a path: it stays as written |
| XO194 | an operation with `security` is called on a route without `auth="required"` (on the route or on `<xo-router>`; `auth="none"` says it is meant to be open) |
| XO195 | `xo-can` names an operation with no `security` (and no `auth.permissions` hint), so it would always show |
| XO196 | `xo-can` with no operation (no value and no `xo-click`, `xo-submit` or `op` on the element), or `xo-can-else` without `xo-can` |
| XO280 | a form that edits a record (`{id}` in its operation) nested in an `<xo-view>` that has no `get` and no `p-id`: it has neither the record nor the id |
| XO281 | `xo-use="name"` (a fixed name) with no `<template xo-define="name">` in the file and nothing inside to show instead |
| XO282 | `xo-define` not on a `<template>`, or the same template name defined twice in one file |

Locations are line:column. `--format json` prints the findings as a list. The exit code is 1 when there is an error (warnings do not fail
it), 0 otherwise. Options that do not exist are refused for every command (`xoong check --exclud` is an error, not a silent no-op), and
`xoong --help` lists every command with every option; a test keeps the help in step with what the code accepts. `--exclude <glob>` and
`"check": { "exclude": [...] }` in `xoong.config.json` keep files out.

A fast static check that returns errors in a fixed, machine- and human-readable
shape:

```
error XO201 views/users.html:12  xo-click calls "POST /user/{id}/disable"
  unknown operation. Closest: "POST /users/{id}/disable"
  fix: change the path
```

Planned: leaking CSS selectors, deprecated attributes (with the codemod to run), unknown `{path}` fields (against `api.d.ts`).

## 3. `xoong doctor`

Audits the OpenAPI document (and `xoong.hints.json`) and reports what limits xoong: missing `operationId` (XO110, XO111), undocumented
path parameters (XO112), constructs xoong does not apply (XO113: a required header or cookie parameter, HEAD/OPTIONS operations, `servers`, a query `style` or `explode: false`), no response schema (XO120), undocumented errors (XO130), schemas that look like entities but are not treated as
such (XO140), broken or external `$ref`s (XO150, XO151; XO290 for a file that cannot be followed, XO291 for YAML merge keys that expand too far), unions that cannot be told apart (XO160, XO161), a document without paths and a bad `x-xoong-id` (XO100, XO101, XO102)
and mistakes in the hints file: a key that is not a hint (XO171), a `fields` or `idempotencyKeys` entry that names nothing in the document
(XO170, XO172), and the security of the document: an operation that names a scheme the document does not define (XO190), operations that need a credential with no way to get one (XO191), an OAuth scheme without the authorization code flow (XO192), an `auth` hint that names nothing (XO193; see [auth.md](auth.md)). On a Postman collection, a HAR file, a .proto file or a Swagger 2 document it also prints what the conversion found (XO180 to XO184, see [converting.md](converting.md)). `xoong sync` prints the same errors, one line per kind of XO113 (what the document asks for that xoong does not do, and what to put in `configure()`), and counts the other warnings. Exit code 1 when there is an error.

## 4. MCP server

**Implemented** as `@xoong/mcp` (`xoong-mcp [--operations .xoong/operations.json] [--llms llms.txt] [--docs docs] [--model model.json]`):
JSON-RPC over stdio, no SDK, no dependency beyond `@xoong/cli`. Register it in an assistant, for example
`{ "mcpServers": { "xoong": { "command": "npx", "args": ["xoong-mcp"] } } }`. Tools: `get_spec`, `list_operations`, `check`, `explain_error`,
`explain_syntax`, `get_model`, `change_model`, `upgrade_preview` (what the codemods of `xoong upgrade` would change in given files, [upgrading.md](upgrading.md)), `convert_api` (a Postman collection, HAR file, .proto file or Swagger 2 document to the project's API: a preview of the operations and findings, and `xoong sync` only with `apply: true`), `generate_screens` (the screens `xoong generate` would write, with their content, nothing written, [generate.md](generate.md)), `mock_status` (the tables `xoong mock` infers from the API document, the operations it answers from examples, and the findings: which screens will have live data), `search_docs`. It reports the version of the package in `initialize`.

The spec and the documentation **ship inside the package** (`prepack.mjs` copies `llms.txt` and `docs/*.md` into `src/` when the package is
packed, because the tarball may only hold `src/`; the copies are not committed). So `get_spec` and `search_docs` work in a project that
installed `@xoong/mcp` from npm; in this repository the server reads the files at the root. `--llms` replaces the spec, and `--docs` (or a
`docs/` folder in the working directory) adds the project's own docs, which `search_docs` searches first. A test packs a copy of the
package into a `node_modules` layout and asks it for the spec from an empty project.

Tests keep it complete: `explain_error` for every code `check` and `doctor` can print, `explain_syntax` for every element and attribute
of `packages/core/src/syntax.js` (`test/architecture.test.mjs`).

| Tool | Purpose |
|---|---|
| `get_spec` | Returns `llms.txt` |
| `search_docs` | Searches the xoong documentation (the `docs/` folder, shipped with the package; for example the dialogs from JavaScript, `confirm`, `alert`, `prompt`, `ask`) and the project's own docs |
| `list_operations` | Lists operations from the synced OpenAPI document |
| `get_model` | Returns the data model file of the project (`--model`, or `model.json` when it exists); see [ADR-0015](decisions/0015-model-and-dev-backend.md) |
| `change_model` | Adds, renames, changes or removes an entity or a field of the model, the same operations as `xoong model add-field` and the others. It checks the result, refuses what would break the model with the fix, and lists what the change touches. It only previews unless `apply` is `true` |
| `scaffold` (planned) | Generates a view, form or admin screen for an operation |
| `check` | Runs `xoong check` on HTML source text (or `script` source: `html` templates and `client.*` calls) and returns structured errors |
| `explain_error` | Explains an error code (XO2xx from `check`, XO1xx from `doctor`) with the fix |
| `explain_syntax` | Explains an element or attribute: what it does, its attributes, the values it takes (without a name, the list of all) |

The expected loop: read spec, write code, `check`, fix from the error message.

## 5. Measuring it

Success metric: **first-attempt correctness**: the share of tasks an assistant solves in **one attempt**, with only `llms.txt` and the
list of the API's operations, that pass the scorer without human edits.

The harness is in [`tools/benchmark`](../tools/benchmark) (how to run it again: its README): nine tasks (small site, CRUD admin, shared-data dashboard, live updates, admin table, paging and filters, edit by id, bulk delete, error and retry),
each with an OpenAPI file, a task text and a reference solution. `node tools/benchmark/score.mjs <task> <folder>` and
`node tools/benchmark/run.mjs <attempts folder>` score what an assistant wrote. A task passes when all expected files exist,
`xoong check` reports no errors, the required operations and constructs are used, and nothing forbidden appears (hand-written
`fetch`, an HTTP library, `innerHTML`, utility classes, inline handlers). A test keeps the scorer honest: every reference solution must
pass and typical mistakes must fail.

### First measurement (2026-11-08)

One attempt per task, by a small model (Claude Haiku) that could read only `llms.txt` and the operations list and could not run
`xoong check` (so no feedback loop, which is the pessimistic case):

| Task | Result |
|---|---|
| CRUD admin | pass |
| Shared-data dashboard | pass |
| Live updates | pass |
| Small site | scorer first said fail, see below |

What this does and does not show:

* **n = 4, one run each, one model.** It is an existence proof that the spec carries first attempts, not a rate. Do not quote
  "100%".
* The small-site "failure" was a defect in the scorer, not in the attempt: it demanded `p-id` on the view, while the assistant used
  `view.params = { id }` from a script, which `llms.txt` documents. I fixed the scorer to accept either, and re-scored (4/4).
  I changed the scorer after seeing the result; treat the number with that in mind.
* It exposed a real gap: a public page that shows one item selected by `?id=` needed JavaScript. `p-id="?id"` now reads the
  page URL declaratively (also in prerendering with the `url` option), and `llms.txt` says so.
* Not measured yet: the loop with feedback (`check` through MCP), other models, harder tasks, or whether the page *works* in a browser
  (the scorer is static; the reference solutions are what the end-to-end tests cover).

To repeat it: give an assistant `llms.txt`, a task from `tools/benchmark/tasks/*/task.md` and the matching operations list
(`list_operations` of `@xoong/mcp` prints it), collect the files in `<folder>/<task>/`, run `run.mjs`.

### Second measurement (2026-11-18): suite 2, two models, a page that has to work

The suite was rebuilt so the number can be repeated and compared ([tools/benchmark/README.md](../tools/benchmark/README.md)): six tasks (two new: an admin table with a dialog, and paging with
filters), a **behaviour stage** that mounts the page in happy-dom against a mock of the API and exercises it (data shows, buttons call the right operation with the right id, a form sends
what was typed, Next asks for the next page), one fixed prompt with hashes, and every result stored in [`benchmarks/results/ai.json`](../benchmarks/results/ai.json) with the raw answers in
`benchmarks/ai/answers/`. Protocol: single turn, no feedback loop, the model reads one prompt (instructions, `llms.txt`, the operations, the task) and answers once. 3 attempts per task, a fresh
agent for each, `llms.txt` hash `729349`, xoong 0.0.57.

| Task | Sonnet 5.5 | Haiku 5.5 | What went wrong |
|---|---|---|---|
| `live-updates` | 3/3 | 3/3 | |
| `paging-filter` | 2/3 | 2/3 | `hidden="{!$hasPrev}"` (no operators there); the status buttons put outside the `<xo-view>` they drive |
| `crud-admin` | 0/3 | 1/3 | `<xo-form>` outside `<xo-view>`: draws nothing, no error (Haiku once also used a table filter the API has no parameter for: `XO253`) |
| `admin-table` | 0/3 | 0/3 | the same: `<xo-form>` outside `<xo-view>`, in all six |
| `small-site` | 0/3 | 0/3 | `xo-each="items"` on a response that is an array (it is `xo-each="."`) |
| `shared-data` | 0/3 | 0/3 | the same, on `listCustomers` |
| **Passed** | **5/18** | **6/18** | static stage alone: 18/18 and 17/18 |

What it shows:

* **"Looks right" is far from "works".** Every attempt passed the static stage (`xoong check`, the right operations, no forbidden patterns) bar one, and only five or six in eighteen worked. The first
  measurement (2026-11-08) only had the static stage, and its 4/4 said much less than it seemed to.
* **The failures are not random: they are three gaps, repeated across both models and every attempt of a task.** (1) An example in `llms.txt` puts `<xo-form>` beside, not inside, an `<xo-view>`, and
  the runtime expands it only inside one (checked in Chromium: no form, no error), and `xoong check` does not say so. (2) The operations list does not say whether a response is an array or `{ items }`,
  the example uses `items`, and `xoong check` does not check an `xo-each` path against the response. (3) `{...}` in an attribute takes a path, not an expression, and nothing says so. These are the
  findings the benchmark is for: they point at `llms.txt`, at `list_operations` and at `xoong check`, not at the models.
* **A stronger model did not do better here** (28% and 33%, within the noise of 18 attempts each): the gaps are in what the models are given.

What it does not show: n is 3 per task and two models; the scorer is a mock in happy-dom, not a browser against a real backend; the agents had tools only to read the prompt file and write the answer
(their reports of what they read are self-reported); the scorer was corrected once after the first pilot attempt (it rejected `xo-table`/`xo-form` as constructs, did not answer an `xo-confirm`
dialog, and leaked the URL between pages that use `url-params`), and all 36 attempts were scored with the corrected scorer, which is said in the notes of the result.
Compare a new run with these only when the hashes in the result match.

### After the three fixes (2026-11-18, same suite, same tasks)

The three gaps were fixed and the same suite was run again (3 attempts per task, a fresh agent each, `llms.txt` hash `836ea5`):

* `xoong check` **XO277** (error): `<xo-form>`, `xo-click`, `xo-param` or `xo-refresh` outside an `<xo-view>`. **XO278** (error): the first `xo-each` of a view does not match the response of its operation (`.` for an array, the field name for `{ items }`, with a hint). **XO279** (warning): an expression such as `{!$hasPrev}` in an attribute.
* The operations list (`list_operations` in `@xoong/mcp`, and the list in the benchmark prompt) now says what each response is: `Post[]`, `{ items: User[], total: integer }`, `User`.
* `llms.txt`: a rule that reads and writes live inside `<xo-view>`, "a path only, no operators" for `{...}`, and what `xo-each` takes for an array and for `{ items }`; the `<xo-form>` example is wrapped in `<xo-view>`.

| | Before | After |
|---|---|---|
| Sonnet 5.5 | 5/18 | **18/18** |
| Haiku 5.5 | 6/18 | **18/18** |

Read this with care. The tasks are the ones the gaps were found on, so the fixes were written for exactly these failures: the 36 passes show the gaps are closed, not that an assistant will do as well on a screen it
has not seen. The next step for the number to mean more is new tasks the fixes were not made for (a second suite version), and attempts where the assistant can run `xoong check` (the loop with feedback). Two models and 18 attempts each is
still a small sample.

### Third measurement (2026-11-19): tasks the fixes were not made for, and the loop with `xoong check`

Two questions were left open by the 18/18: does it hold on screens the fixes were not tuned on, and what does the loop add when the assistant can run `xoong check`? Suite 3 added three tasks
(`edit-article`: edit the article whose id is in `?id=`; `bulk-delete`: tick rows and delete them with one request; `error-retry`: Loading…, the server's message and Retry), each with a reference
solution, a behaviour check and negative tests. The first measurement of them (`llms.txt` `836ea5`, 3 attempts per task and model):

| Task | Sonnet 5.5 | Haiku 5.5 | What went wrong |
|---|---|---|---|
| `edit-article` | 3/3 | 2/3 | Haiku put a `<xo-view>` without `get` around the form (following "a view without `get` is fine around a form"): the form was empty and had no id, and nothing said so |
| `bulk-delete` | 3/3 | 3/3 | (two of Sonnet's answers were first scored as failures by the scorer: they asked "Are you sure?" with `xo-confirm`, and the scorer did not answer it; fixed, all nine re-scored) |
| `error-retry` | 3/3 | 3/3 | |
| **Passed** | **9/9** | **8/9** | |

What was done with it: a fourth gap, now closed. **XO280** (warning) says that a form that edits a record (its operation has `{id}`) in an `<xo-view>` without `get` and without `p-id` has neither the record
nor the id; the rule in `llms.txt` now says an edit form goes directly inside the `<xo-view get>` that loads the record. The scorer also found a hole of its own: a page that wrote the example's id (3) into
the page passed, so the check now uses the id 7.

Then, on the final `llms.txt` (hash `096088`):

* **Single turn, the three tasks with a form** (`crud-admin`, `admin-table`, `edit-article`, 3 attempts each): Sonnet 9/9, Haiku 8/9. The failure is Haiku's, on `edit-article`: `xo-notice="Saved"` on the button
  instead of on the form, which `xoong check` reports as XO270 (the task did not even ask for a notice).
* **Single turn, the other six tasks** (`small-site`, `shared-data`, `live-updates`, `paging-filter`, `bulk-delete`, `error-retry`, 3 attempts each, same `llms.txt`): Sonnet 18/18, Haiku 18/18.
  Together, on the `llms.txt` that was released: **all nine tasks, 27 attempts per model: Sonnet 5.5 27/27, Haiku 5.5 26/27.**
* **With the loop** (the assistant writes the files, runs `xoong check` up to three times, fixes what it reports; all nine tasks, 1 attempt each per model, stored in
  [`benchmarks/results/ai-loop.json`](../benchmarks/results/ai-loop.json)): Sonnet 9/9, Haiku 9/9. Seventeen of the eighteen attempts found nothing to fix on the first check; Sonnet on `paging-filter`
  needed a second round (XO279 in the first).

How to read it: on the tasks the fixes were not made for, 17 of 18 attempts worked in a single turn, and the one that did not was a gap found and closed (XO280). The failure that remains (a notice on the
wrong element) is one `xoong check` reports, so the loop fixes it in one round. The loop did not move the number because a single turn was already near the top: its value shows where the single turn
fails, which is why XO277-XO280 matter, not in a rate. Still a small sample (two models, one to three attempts per task);
a stronger claim needs more models and tasks written by someone who has not read `llms.txt`.

## 6. Fine-tuning (later)

A small assistant model is considered only after the CLI and MCP have
collected real (code, error, fix) data. Until then, spec + validator + examples
carry the load. See [roadmap.md](roadmap.md).
