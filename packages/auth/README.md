# @xoong/auth

Sign-in for xoong, configured from the `securitySchemes` of your OpenAPI document: a cookie session, a bearer token from your own login operation, or OAuth 2 with the authorization code and PKCE. One refresh at a time, whoever is waiting. `xo-can` shows only what the person may do.

Stability: **evolving**, see [docs/stability.md](https://github.com/fpt-duongtx/xoong/blob/main/docs/stability.md).

## Install

```bash
npm install @xoong/auth
```

## Use

```js
import { configure } from '@xoong/data';
import { configureAuth } from '@xoong/auth';
import operations from './.xoong/operations.json' with { type: 'json' };

configure(configureAuth({ api: operations, clientId: 'my-app' }).client);   // clientId only for OAuth
```
```html
<xo-router auth="required"><template xo-route="/login" auth="none">…</template>…</xo-router>
<button xo-click="POST /users/{id}/disable" xo-can>Disable</button>
```
`xo-can` is presentation: the backend still refuses what the person may not do.

## More

* Documentation, guides and live demos: https://fpt-duongtx.github.io/xoong/
* Source: https://github.com/fpt-duongtx/xoong/tree/main/packages/auth
* All packages share one version number and are released together: https://github.com/fpt-duongtx/xoong/releases
* xoong is a working prototype (0.0.x): the HTML syntax is still Draft.

MIT licence.
