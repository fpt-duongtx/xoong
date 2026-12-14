# ADR-0028: `xoong generate`: screens from the contract

Status: Accepted, implemented in 0.0.66 (`xoong generate`, `xoong new` through it, `xoong check` of route files, MCP `generate_screens`). Differences:
the input is the document and hints read the way `xoong sync` reads them (`loadSource` and `analyze`), because `operations.json` has no field
lists (point 1); a collection whose path has a parameter is drawn only on its parent's detail screen; `xoong check` checks a route file as the
content of its route; generated pages need `"spa": true`, which `xoong new` sets and `generate` reminds of. Follows [ADR-0008](0008-admin-set.md) (the admin set), [ADR-0023](0023-auth-from-security-schemes.md) (auth) and
[ADR-0024](0024-xo-can.md) (`xo-can`); prerequisite of the app studio ([research/app-studio.md](../research/app-studio.md), phase 2).

## Context

`xoong new` writes one screen: the first list operation it finds, as a bare `<table>`. Everything else is written by hand or by an assistant,
although the document already says which resources exist, which fields they have, who may call what, and how a record is created,
changed and removed. The pieces to draw those screens exist and are tested: `<xo-router>` with route `src` files and `auth="required"`,
`<xo-table>`, `<xo-form>` (built from the request schema), `xo-click` with `xo-confirm`, `xo-then` and `xo-notice`, and `xo-can`.

What is missing is the step that writes those pieces for every resource. React and Next.js have no contract to write them from, so this is
the place where xoong can be much faster than they are, without adding a runtime.

## Decision

**`xoong generate` writes plain HTML screens (list, detail, new, edit) for each resource of the synced contract, plus the router that
connects them. The files belong to the project from then on: the command never overwrites one without `--force`.**

1. **Input is the document and the hints, read as `xoong sync` reads them** (the same `loadSource` and `analyze`), so hints (`idNames`, `unwrap`,
   `fields`, `auth`) apply and there is no second reader of OpenAPI. (Proposed as the synced table; it has no field lists.)
2. **A resource** is a collection path with a list operation (`GET /things`, an array or `{ items: [] }` of objects), and, when present:
   - create (`POST /things`);
   - read (`GET /things/{id}`);
   - update (`PATCH`, else `PUT /things/{id}`);
   - delete (`DELETE /things/{id}`);
   - item actions (`POST /things/{id}/<word>`).

   A collection under an item (`/things/{id}/parts`) is drawn as a table on the detail screen of its parent, not as a resource of its own.
   An operation that fits none of these is listed in the report as "not drawn".
3. **Output**, for a resource `users`, is one route file per screen:
   - `screens/users/list.html`: `<xo-table>`, row actions, a link to new;
   - `screens/users/detail.html`: the fields as a `<dl>`, the item actions, sub-collections;
   - `screens/users/new.html`: `<xo-form>` on create, then `xo-then` to the detail;
   - `screens/users/edit.html`: `<xo-form>` on update inside a view of the record.

   They are loaded by `<template xo-route="/users" src="screens/users/list.html">`. The `index.html` that holds the `<xo-router>` gets:
   - a layout with a `<nav>` link per resource;
   - the routes;
   - a sign-in route when the `auth.login` hint names one;
   - a `*` route.
4. **Only existing syntax is written.** No runtime code, no new package, no generated marker, no "do not edit" header. The output is what a
   person following `llms.txt` would write. `xoong check` runs on every file written and must report no error (a test enforces this
   on the fixtures).
5. **From the contract, without guessing:**
   - **Columns.** At most five simple fields, in schema order. Fields named by `idNames` and nested objects are left out. A `date-time` or
     `date` format becomes the table format of that name.
   - **Labels.** Labels come from the field names, the same way `<xo-table>` and `<xo-form>` already make them.
   - **Auth.** A route whose list operation has `security` gets `auth="required"`. A button or link whose operation has `security` gets
     `xo-can`.
   - **Delete.** Delete asks first (`xo-confirm`) and goes back to the list (`xo-then`).
6. **Running it again** draws only what is missing:
   - It skips an existing file and reports it.
   - In an existing `index.html` it adds a route that is missing before `</xo-router>`, and a nav link to the layout's `<nav>`.
   - What it cannot place (no `<xo-router>`, no `<nav>`) is reported with the line to add.
   - `xoong generate users` limits the run to named resources.
   - `--dry` prints the plan and writes nothing.
7. **`xoong new` uses it.** A new project from a document gets every screen at once instead of one table, so `xoong new app --spec api.json`
   followed by `xoong dev --mock` (ADR-0026) is a working app with no hand-written line.
8. **MCP:** `generate_screens` returns the plan (paths and contents) without writing, for an assistant to review or adapt.

## Consequences

- A full CRUD app from a document is one command. The studio's phase 2 is this command behind a button.
- Generated screens follow the syntax of the version that wrote them. Later syntax changes reach them through `xoong upgrade` (ADR-0027),
  like any hand-written file.
- The screens are deliberately plain (the admin set's look). Branding is CSS. A layout other than nav plus main is the project's own
  `index.html`.
- Not in scope: screens for other frameworks, backend code (that is `xoong model` and `xoong mock`), dashboards and charts, and screens
  for operations that are not CRUD-shaped beyond the report entry.
