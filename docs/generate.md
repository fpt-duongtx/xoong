# Screens from the API: `xoong generate`

`xoong generate` writes the screens of a CRUD app from the API document: for each resource a list, a detail, a new and an edit screen,
and the `<xo-router>` page that joins them ([ADR-0028](decisions/0028-generate-screens.md)). The output is plain HTML in the syntax
of the admin set ([admin.md](admin.md)). Nothing is generated at run time, and the files are yours: change them like any other screen.

```bash
xoong generate openapi.json --hints xoong.hints.json     # every resource
xoong generate openapi.json --only users --dry          # one resource, print the plan only
xoong dev                                               # or: xoong dev --mock, for data before the backend exists
```

`xoong new my-app --spec openapi.json` runs it for you, so a new project starts with every screen.

## What a resource is

A collection path with a list operation: `GET /users` answers an array of objects, or an object with one array of objects
(`{ items: [...], total }`). With it, when the document has them:

| Operation | Becomes |
|---|---|
| `POST /users` | the **new** screen (`<xo-form>`), then the detail of the created record |
| `GET /users/{id}` | the **detail** screen (the fields as a `<dl>`) and the Open link of each row |
| `PATCH /users/{id}` (else `PUT`) | the **edit** screen, prefilled from the record |
| `DELETE /users/{id}` | a Delete button that asks first, on the row and on the detail |
| `POST /users/{id}/disable` | a button on the detail screen |
| `GET /users/{id}/keys` | a table on the detail screen of the user |

A collection whose path has a parameter, such as `/users/{id}/keys`, is drawn only on its parent's detail screen. Other operations, like sign-in,
reports or a health check, are not drawn, and the command lists them.

## The files

```
index.html                    the router: a layout with a nav link per resource, the routes, sign-in, not found
screens/users/list.html       <xo-table> with sorting and paging when the operation has sort, limit and offset
screens/users/detail.html
screens/users/new.html
screens/users/edit.html
```

Routes load their file the first time they are shown (`<template xo-route="/users/:id" src="/screens/users/detail.html">`).
`xoong check index.html` checks those files too, as the content of their route. The dev server must answer a route address with
`index.html`: `"spa": true` in `xoong.config.json` (`xoong new` sets it, and `generate` reminds you when it is missing).

**Columns** are the first five simple fields of the record (not the id), in the order of the schema. A `date-time` field is
formatted as a date and time. **Labels** come from the field names (`createdAt` is "Created at"), the same way `<xo-table>` and `<xo-form>`
make them. Hints change them, as for any form ([admin.md](admin.md)).

**Sign-in.** When the list operation needs a credential, its routes get `auth="required"`. A link or button whose operation needs one gets
`xo-can`, so a person who may not call it does not see it ([auth.md](auth.md)). With an `auth.login` hint the page gets a `/login` route
with the form of that operation.

## Running it again

The command draws only what is missing:

- an existing screen is kept (`kept` in the output), unless you give `--force`;
- an existing `index.html` gets the routes that are missing, before `</xo-router>`, and the nav links that are missing, in the layout's `<nav>`. When it
  has no router or no nav, the command prints the lines to add instead.

So after the API gains a resource, `xoong sync` and then `xoong generate` add its screens and leave yours alone.

## For assistants

The MCP tool `generate_screens` returns the same plan with the content of each file and writes nothing. Show it to the person, adapt
it, then run `xoong generate` or write the files.
