# @xoong/offline

Working offline: `xoong build --offline` writes a service worker (the app shell and the last answer of every GET), and the client keeps the writes that are safe to send twice. Only depends on `@xoong/core`.

Stability: **experimental**, see [docs/stability.md](https://github.com/fpt-duongtx/xoong/blob/main/docs/stability.md).

## Install

```bash
npm install @xoong/offline
```

## Use

```js
import { createClient } from '@xoong/data';
import { offline } from '@xoong/offline';
createClient({ api, baseUrl: '/api', offline });   // a write with no network waits in IndexedDB if its operation has an idempotency key
offline.register();                                // /sw.js, from `npx xoong build --offline`
```
`offline.status` and `offline.pending` are signals; `<xo-offline-status>` shows them. Signing out: `await offline.clear()`. See docs/offline.md.

## More

* Documentation, guides and live demos: https://fpt-duongtx.github.io/xoong/
* Source: https://github.com/fpt-duongtx/xoong/tree/main/packages/offline
* All packages share one version number and are released together: https://github.com/fpt-duongtx/xoong/releases
* xoong is a working prototype (0.0.x): the HTML syntax is still Draft.

MIT licence.
