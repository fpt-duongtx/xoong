# ADR-0024: `xo-can`, showing only what the person may do

Status: Accepted. Implemented in `@xoong/auth` (see [Differences from this ADR](#differences-from-this-adr)). Builds on [ADR-0023](0023-auth-from-security-schemes.md).

## Context

A button that calls an operation the person may not call answers 403 after a click. Apps hide such buttons by hand with conditions on roles,
and those conditions drift from what the backend allows. The backend decides (ADR-0017); the screen should only reflect the decision.

The OpenAPI document gives part of the answer: `security` on an operation lists the OAuth scopes it needs. A token carries the person's scopes.
For apps whose rules are not scopes (roles, ownership), the backend is the only one that knows.

## Decision

**One attribute, `xo-can`, on any element. Its value names an operation, the same way `xo-click` does, and the element is shown only when the
person may call it.**

```html
<button xo-click="POST /users/{id}/disable" xo-can>Disable</button>      <!-- the operation of its own xo-click -->
<a href="/admin" xo-can="listAuditEvents">Audit</a>                       <!-- another operation -->
<section xo-can="deleteUser" xo-can-else="disable">...</section>          <!-- disabled instead of removed -->
```

1. **Decided by scopes when the document has them.** `operations.json` carries the scopes of each operation (ADR-0023). `xo-can` compares them
   with `auth.scopes` (from the token or `auth.me`). No network request.
2. **Decided by the backend when it says so.** When the document has an operation the hints mark as `auth.permissions` (for example
   `GET /me/permissions` answering a list of operation ids, or of `method path` pairs, optionally per record), `xo-can` uses that list instead.
   Per-record answers (`can: { "updateArticle": true }` in a record, the `x-xoong-can` field) are read when the element is inside a view of that
   record. The backend contract documents both shapes.
3. **Hidden means hidden.** By default the element gets the `hidden` attribute (and keeps its place in the DOM, so CSS and tests see it);
   `xo-can-else="disable"` sets `disabled` and `aria-disabled` instead. While `auth.status` is `unknown` the element is hidden.
4. **Not a security boundary, and said so.** The docs and the `explain_syntax` text say that `xo-can` is presentation; the backend still refuses.
   `xoong check` warns when `xo-can` names an operation that has no `security` at all (it would always show).
5. **Bulk actions and table columns.** `<xo-table>` actions take `xo-can` like any button; a column bound to an operation the person cannot call
   is left out.

## Why this way

* An operation name is already the unit of everything in a screen (`xo-click`, `<xo-view get>`), so permissions use the same name and
  `xoong check` validates it like the others.
* Scopes need no extra request; a permissions endpoint covers everything scopes cannot, without xoong knowing what a role is.

## Consequences

+ Screens stop carrying role conditions; one attribute follows the backend's rules.
+ Assistants have one obvious way to hide an action.
- A permissions endpoint is one more thing for a backend to offer; `xoong check-backend` tests its shape when the hints name it.

## Not in this decision

Role or policy languages on the client, field-level permissions in forms (a later extension of `x-xoong-can`), and hiding whole routes (that is
`auth` on the route, ADR-0023, or a `router.guard`).

## Differences from this ADR

* **Per-record answers** (`can`, `x-xoong-can` in a record) are read by `auth.allows(operation, record)` in script; the element does not find the record of its enclosing view by itself yet.
* **`<xo-table>` columns** bound to an operation the person cannot call are not left out yet; row and bulk-action buttons with `xo-can` work like any button.
* **`xoong check-backend` does not test the shape of the permissions operation yet.** `auth.permissions` accepts a list of operation ids or `"METHOD /path"`, `{ "permissions": [...] }`, `{ "can": [...] }` or `{ "deleteUser": true }`.
* **The attribute is listed in `XO_CORE_ATTRIBUTES`** (`xo-can`, `xo-can-else`) so every tool knows it, and implemented in `@xoong/auth`; without `import '@xoong/auth'` it does nothing.
* `xoong check` findings: XO195 (the operation has no `security` and no permissions hint) and XO196 (no operation, or `xo-can-else` alone); an unknown operation is XO201 and a value other than `disable` is XO271.
