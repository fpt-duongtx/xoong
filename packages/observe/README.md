# @xoong/observe

Vitals (LCP, INP, CLS, FCP, TTFB), window errors and API problems (the operation and the template path, never the ids), sent in batches to one endpoint of your own origin. No dependency, no cookie, no storage.

Stability: **experimental**, see [docs/stability.md](https://github.com/fpt-duongtx/xoong/blob/main/docs/stability.md).

## Install

```bash
npm install @xoong/observe
```

## Use

```js
import { observe } from '@xoong/observe';
observe({ endpoint: '/api/observe', release: '2026.12.1', sample: 0.25 });   // sample: { vitals: 0.1, errors: 1 } for two rates
```
`npx xoong dev` accepts the batches at `/api/observe` and prints a line per event while the backend has no such operation. The batch schema is `@xoong/observe/schema`; the OpenAPI operation and recipes are in docs/observe.md.

## More

* Documentation, guides and live demos: https://fpt-duongtx.github.io/xoong/
* Source: https://github.com/fpt-duongtx/xoong/tree/main/packages/observe
* All packages share one version number and are released together: https://github.com/fpt-duongtx/xoong/releases
* xoong is a working prototype (0.0.x): the HTML syntax is still Draft.

MIT licence.
