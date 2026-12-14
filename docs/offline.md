# Working offline

`xoong build --offline` and `@xoong/offline` make an app usable without a network, using only what the API document already says is safe
([ADR-0025](decisions/0025-offline.md)). It is opt-in: an app that does not use it loads no extra code.

## Turn it on

```bash
npx xoong build --offline          # also: "build": { "offline": true } in xoong.config.json
```

The build writes `sw.js` next to the pages. Register it from a module (a strict CSP needs nothing more than `script-src 'self'`: the worker is a
file) and give the client the queue:

```js
import { createClient } from '@xoong/data';
import { offline } from '@xoong/offline';

const client = createClient({ api, baseUrl: '/api', offline });
offline.register();               // '/sw.js'; offline.register({ url: '/admin/sw.js' }) for an app built with --base /admin
```

Add the banner anywhere in the layout: `<xo-offline-status></xo-offline-status>`. It is hidden while online, says so while offline
("You are offline. 2 changes will be sent when the network is back.") and while sending. Style `xo-offline-status` with your tokens;
`data-status` is `offline` or `syncing`.

## What is kept

| | How | Decided by |
|---|---|---|
| The shell | Every file of the build output (pages, scripts, styles, icons) is cached when the worker installs. They are answered from the cache. The cache is named by a hash of the content, so a new build is a new cache and an old file never survives. | The build knows the files (they are the ones in `build-report.json`) |
| Reads | `GET` operations are asked from the network first, for 4 seconds, and answered from the last answer when the network does not answer. | The operations table (`.xoong/operations.json`); `offline.exclude` in the hints for the exceptions |
| Writes | With no network, a mutation **with an idempotency key** is stored in IndexedDB, in order, and applied optimistically. When the network returns, it is sent in order. | The hint `idempotencyKeys`: the server can tell a second delivery is the same call |

A view drawn from the last answer has `$stale` true: `<p xo-if="$stale">Showing what you saw last.</p>`. The view asks again as soon as
the network is back.

### Reads that must never be old

```json
{ "offline": { "exclude": ["getBalance", "listStock"] } }
```

in `xoong.hints.json` (then `xoong sync`). Those operations always go to the network; offline they fail like any request. A name that is not an
operation is reported (XO172).

### Writes

A mutation **without** an idempotency key fails at once when there is no network, with an error that names the hint to add:

```json
{ "idempotencyKeys": { "createOrder": "client_order_id" } }
```

Nothing is replayed that could happen twice. A file upload (multipart) is not kept either.

When the network returns the queue is sent in order. Each item goes through `client.mutate`, so the entities it returns are stored and the
queries it affects are invalidated by the usual rule (`pathsOverlap`, plus `invalidate` overrides). An answer in the 4xx range (for example
`409` or `412`: someone else changed the record) drops that item, takes its optimistic change back, and raises `xo-error` on the screen that made
it, or on the page (`<xo-toast>` shows it) when that screen is gone. `5xx`, `408`, `429`, `401` and a lost connection stop the queue; it tries
again when the browser says it is online and every 15 seconds. The queue survives a reload; its optimistic changes do not (the screen reads again).

Conflicts are the backend's to detect: answer `412` when `If-Match` does not match the record's `ETag`, or `409`. xoong does not merge.

## State

* `offline.status`: a signal, `'online' | 'offline' | 'syncing'`.
* `offline.pending`: a signal, the number of writes waiting.
* `offline.flush()`: send now. `offline.register()`, `offline.update()`, `offline.clear()`.

## Updating, scope, headers

A service worker is a deployment concern.

* A new build writes a new `sw.js`. The browser checks it on every load; the new version is **used on the next load**. `await offline.update()`
  asks for it, activates it and reloads now (it resolves `false` when there is nothing newer).
* Serve `sw.js` with `Cache-Control: no-cache`, so the check is not answered from the HTTP cache.
* The scope is the folder of `sw.js`. With `--base /admin`, the file is `/admin/sw.js` and covers `/admin/`.
* The worker only handles `GET`s of the same origin. A response with `Cache-Control: no-store` is not kept.
* Reads are matched by the end of the path (`/users/{id}` matches `/api/users/7`), so a `baseUrl` of `/api` needs no setting.
* The kept answers are not separated by person. **Sign-out clears everything.** With `@xoong/auth` this happens by itself: `auth.signOut()` (or the
  logout operation) deletes the queue and the saved answers, so the next person on a shared device sees nothing. When the session only expires
  (the credential could not be renewed), the saved answers are deleted but the queued writes are kept, because they could not be sent; they are
  sent after the next sign-in, with that person's credential. On a shared device, sign out rather than walk away. Without `@xoong/auth`, call
  `await offline.clear()` next to `client.reset()`.

## Not included

Background sync of data the person has not opened, peer-to-peer sync, CRDTs, offline sign-in and push notifications.

```html
<xo-offline-status></xo-offline-status>
```
