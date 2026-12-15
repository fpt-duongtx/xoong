# Sign-in and `xo-can`

Status: implemented by `@xoong/auth` ([ADR-0023](decisions/0023-auth-from-security-schemes.md), [ADR-0024](decisions/0024-xo-can.md)).

The OpenAPI document already says how the API authenticates. `xoong sync` reads `components.securitySchemes` and the `security` of each operation into
`.xoong/operations.json`, and `@xoong/auth` does the client half: getting a credential, attaching it, renewing it once, and losing it. The backend still
decides who may do what ([ADR-0017](decisions/0017-backend-rules-library.md)). Nothing here is a security boundary.

```js
import { configure } from '@xoong/data';
import { configureAuth } from '@xoong/auth';
import api from './.xoong/operations.json' with { type: 'json' };

configure(configureAuth({ api, clientId: 'my-app' }).client);   // clientId only for OAuth
```

`configureAuth` returns `{ auth, client }`: `client` holds the options for `configure()` (the same ones you gave it, with the credential, the shared refresh
and the 401 handling added). Your own `headers()` and `onUnauthorized` still run.

## One way per kind of scheme

| The document has | What the client does |
| --- | --- |
| `apiKey` in a cookie, or no scheme at all | **Cookie session** (recommended: no token in JavaScript). Requests send credentials; a 401 sends the person to sign in. |
| `http` bearer, and the hint `auth.login` | **Bearer token from your own login operation.** `<xo-form op="login">` works as usual; the token in its answer (`access_token`, `accessToken` or `token`) is kept in memory, or in `sessionStorage` with `persist: 'session'`. Never `localStorage`. |
| `oauth2` (authorizationCode) or `openIdConnect` | **Authorization code with PKCE.** `auth.signIn()` redirects with a challenge and a state; `/auth/callback` (configurable with `callbackPath`) exchanges the code; the refresh token is used when the server gives one. |
| `oauth2` with only `implicit` or `password` | Refused, with a fix that names PKCE (XO192 in `doctor`, an error from `signIn()`). |
| signed requests, mutual TLS, `apiKey` in a header | Not handled: send the credential yourself with `headers()`. |

The hints file names your own operations (a hint that names nothing is XO193):

```json
{ "auth": { "login": "login", "refresh": "refreshToken", "logout": "logout", "me": "getMe", "permissions": "getMyPermissions" } }
```

* `login`: the answer holds the token. `refresh`: called with the refresh token (the body field whose name contains "refresh", default `refresh_token`), or with no body when the refresh token is a cookie. `logout`: called on `signOut()`.
* `me`: the person. Its answer is `auth.user`; a 401 means signed out. With no `me`, a cookie session is taken as signed in until a request says otherwise.

## One refresh at a time

A request that answers 401, when a refresh is possible (the `refresh` hint, or an OAuth refresh token), waits for **one** shared refresh and is sent once more
with the new credential. A failed refresh signs the person out: the credential is forgotten, the client is reset (`client.reset()`: cache and entity store)
and the person goes to the sign-in route. A request that is not idempotent (not GET, HEAD, OPTIONS, PUT or DELETE) is retried only when its operation has an
idempotency key (the `idempotencyKeys` hint); otherwise the 401 comes back to the screen.

## State

```js
import { auth } from '@xoong/auth';
auth.status.value   // 'unknown' | 'signed-in' | 'signed-out'
auth.user.value     // the answer of auth.me, or the claims of the ID token
auth.scopes.value   // from the token, or from the user's `scopes`
await auth.signIn('/orders');   // OAuth: leaves for the identity provider. Otherwise: goes to the sign-in route with ?returnTo=
await auth.signOut();
```

They are signals, so a screen can read them in an `effect`. When the person is signed out, the window gets an `xo-signed-out` event; its `detail.reason` is `'sign-out'` (`auth.signOut()` or the logout operation) or `'expired'` (the credential could not be renewed). `@xoong/offline` listens to it. After the sign-in form succeeds, the person goes to `returnTo` of the address (a path of this site only).

## Routes: `auth="required"`

```html
<xo-router auth="required">
  <template xo-route="/login" auth="none">...</template>
  <template xo-route="/orders">...</template>
</xo-router>
```

On a route, or on the router for all of them. A signed-out person goes to the sign-in route (`signInPath`, default `/login`) with `returnTo`, or to the
identity provider with OAuth. The sign-in route must have `auth="none"` when the router says `required`. `router.guard` stays for anything else.
`xoong check` warns (XO194) about a screen that calls an operation with `security` on a route without `auth`.

## `xo-can`: show only what the person may do

```html
<button xo-click="POST /users/{id}/disable" xo-can>Disable</button>        <!-- the operation of its own xo-click -->
<a href="/admin" xo-can="listAuditEvents">Audit</a>                         <!-- another operation -->
<button xo-click="deleteUser" xo-can xo-can-else="disable">Delete</button>   <!-- disabled instead of hidden -->
```

* **Scopes first.** The scopes in the `security` of the operation are compared with `auth.scopes`. No request.
* **The backend's list.** With the hint `auth.permissions`, the operation answers which operations the person may call (a list of operation ids or `"METHOD /path"` texts, `{ "permissions": [...] }`, or `{ "deleteUser": true }`), and that list decides instead.
* An element is `hidden` (it keeps its place in the DOM) while the status is `unknown`, and when the person may not call the operation. `xo-can-else="disable"` sets `disabled` and `aria-disabled` instead.
* An operation with no `security` is always shown, and `xoong check` says so (XO195). An operation the document does not know is XO201 like anywhere else; `xo-can` with no operation is XO196.
* `auth.allows('deleteUser', record)` answers the same question in script; a record with `can: { "deleteUser": true }` or `x-xoong-can` answers first.

`xo-can` is presentation. The backend refuses what is not allowed (that is `xoong check-backend`'s subject, and ADR-0017's).

## Recipe: a cookie session with a login form

1. In the document, `components.securitySchemes.session: { type: apiKey, in: cookie, name: sid }`, `security: [{ session: [] }]` at the top, and `security: []` on `login`.
2. Hints: `{ "auth": { "login": "login", "logout": "logout", "me": "getMe" } }`.
3. `xoong sync openapi.json --hints xoong.hints.json`, then `configure(configureAuth({ api }).client)`.
4. The sign-in page: `<template xo-route="/login" auth="none"><xo-view><xo-form op="login"></xo-form></xo-view></template>`; the other routes have `auth="required"` on `<xo-router>`.
5. A button for the person: `<button xo-click="logout">Sign out</button>` (or `auth.signOut()`), and `<span>{auth.user.name}</span>` from script with `auth.user.value`.

## Not covered

Server-side sessions and permission checks (the backend's), a hosted identity service, sign-up and password-reset screens (recipes over your own operations), social-login
buttons, and multi-factor flows beyond what the identity provider's own pages do.
