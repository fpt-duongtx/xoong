# ADR-0023: Sign-in on the client, configured from the document's security schemes

Status: Accepted. Implemented in `@xoong/auth`; see [Differences from this ADR](#differences-from-this-adr) and the guide [auth.md](../auth.md).

## Context

Every real app signs people in. Today `createClient` takes `headers()` (per-request headers), `credentials` and `onUnauthorized(err)`, and each
project writes the rest by hand: where the token lives, how it is refreshed, what happens to the requests that were in flight when it expired, where
the person goes after signing in. That is the code assistants get most wrong, because every project does it differently.

The OpenAPI document already says how the API authenticates: `components.securitySchemes` (`http` bearer, `apiKey` in a header or cookie,
`oauth2` with its flows and URLs, `openIdConnect` with its discovery URL), and `security` on the document and on each operation. `xoong sync`
reads neither today.

[ADR-0017](0017-backend-rules-library.md) keeps authentication out of xoong on the **server**: the backend checks who is asking. This ADR is about
the **client** half only: getting a credential, attaching it, renewing it, and losing it.

## Decision

**A new browser package, `@xoong/auth`, configured by `xoong sync` from the security schemes. One way per scheme kind; the app writes no token code.**

1. **Sync reads security.** `operations.json` gains `security` per operation (the scheme names and scopes, with the document-level default applied,
   `[]` for public operations) and a top-level `securitySchemes` with what the client needs (kind, header or cookie name, OAuth URLs, scopes). No
   secrets are ever in the document; a client id comes from configuration.
2. **`configureAuth(options)`** installs itself on the client through the existing `headers` and `onUnauthorized` hooks, so `@xoong/data` does not
   change. What it does by scheme kind:
   * **Cookie session** (`apiKey` in a cookie, or no scheme with `credentials: 'include'`): nothing to store; a 401 sends the person to sign in.
     This is the recommended kind, and the docs say why (no token in JavaScript).
   * **Bearer token from the app's own login operation** (`http` bearer, plus an operation the hints mark as `auth.login`, and optionally
     `auth.refresh` and `auth.logout`): `<xo-form op="login">` works as usual; its answer's token is kept in memory and, when `persist: 'session'`
     is chosen, in `sessionStorage`. Never `localStorage` by default.
   * **OAuth 2 authorization code with PKCE** (`oauth2` or `openIdConnect`): `signIn()` redirects with a PKCE challenge and a state, `/auth/callback`
     (a path of the app, configurable) exchanges the code, refresh uses the refresh token when the server gives one. Implicit and password
     flows are refused with a fix that names PKCE.
3. **One refresh at a time.** When a request answers 401 and a refresh is possible, requests wait on one shared refresh, then retry once with
   the new credential; a failed refresh signs the person out. Requests that are not idempotent are retried only when they carry an idempotency
   key (the existing hint), otherwise the 401 is returned to the screen.
4. **State is a signal.** `auth.user` (the result of an operation the hints mark as `auth.me`, or the ID token's claims), `auth.status`
   (`'unknown' | 'signed-in' | 'signed-out'`), `signIn(returnTo)`, `signOut()`. Screens read `auth.user` like any other signal; signing out
   clears the client cache and the entity store.
5. **Routes.** `<xo-router>` gets `auth="required"` on a route (or on the router for all routes) instead of a hand-written `router.guard`: a
   signed-out person goes to the sign-in route with `returnTo`. `router.guard` stays for anything else.
6. **Checks.** `xoong doctor` reports operations with `security` that names an undefined scheme, a document with operations needing auth but no
   way to get a credential (XO19x), and `xoong check` reports a screen calling a secured operation on a route without `auth`.

## Why this way

* The document already describes the authentication; reading it is the same move as reading paths and schemas.
* The client hooks exist; auth is a package on top, so apps that do their own keep doing it and nothing in `@xoong/data` grows.
* Fixed choices (cookie first, PKCE only, memory before storage, one refresh) are the secure defaults; making them the only way keeps
  principle 1 and keeps assistants from copying an insecure pattern.

## Consequences

+ A new app signs people in with configuration only, and every app does it the same way.
+ Token handling is in one tested place, including the refresh race that hand-written code usually gets wrong.
- A new runtime package with its own size budget (target under 3 KB gzip).
- Backends with unusual schemes (signed requests, mutual TLS) keep using `headers()` themselves; the docs say so.

## Not in this decision

Server-side sessions and permission checks (the backend's), a hosted identity service, sign-up and password-reset screens (recipes over the
app's own operations), social-login buttons, and multi-factor flows beyond what the identity provider's own pages do.

## Differences from this ADR

* **`configureAuth` returns the options, it does not install itself.** `configure(configureAuth({ api, ... }).client)` (or `createClient`): the options carry `headers`, `onUnauthorized`, `credentials` and a wrapped `fetch`. The shared refresh and the single retry live in that `fetch`, because `@xoong/data` has no hook between "the answer was 401" and "the error is thrown". `@xoong/data` is unchanged. Your own `headers()` (synchronous here) and `onUnauthorized` still run.
* **`operations.json` leaves `security` out for a public operation** (instead of `[]`), and has `securitySchemes` and `auth` (the hints) only when the document or the hints have them. An operation with an empty alternative (`security: [{}, ...]`) is public too.
* **Retry rule:** GET, HEAD, OPTIONS, PUT and DELETE are repeated after a refresh; any other method only when its operation has an idempotency key (the `idempotencyKeys` hint).
* **`@xoong/ui` depends on `@xoong/auth`** (only `@xoong/auth/state`, a signal and a few functions) so that `auth="required"` works without the router importing the whole package. `auth="none"` opts a route out when the router says `required`.
* **A cookie session with no `auth.me` operation is taken as signed in** until a request answers 401, so `auth="required"` does not flash the sign-in page.
* **Size:** 4.6 KB gzip as unminified code, above the 3 KB target (the budget in `test/architecture.test.mjs` says why).
* **Findings:** XO190 (undefined scheme), XO191 (no way to get a credential), XO192 (an OAuth flow the client refuses), XO193 (an `auth` hint that names nothing) in `doctor`; XO194 (a secured operation on a route without `auth`, within one file) in `check`.
* **Not done:** the ID token's claims are decoded, not verified (they are for display; the backend verifies); `openIdConnect` discovery is read at sign-in time only; no `localStorage` option at all.
