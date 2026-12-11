# @xoong/ssr

Prerender xoong pages: runs the real `<xo-view>` runtime in Node (happy-dom), waits for the data and writes HTML. There is no hydration step: the browser re-renders from the saved template.

Stability: **evolving**, see [docs/stability.md](https://github.com/fpt-duongtx/xoong/blob/main/docs/stability.md).

## Install

```bash
npm install @xoong/ssr
```

## Use

```bash
npx xoong render page.html --api https://api.example.org --out page.prerendered.html
```
`createRenderer({ operations, baseUrl, workers, timeoutMs })` renders at request time in worker threads (each with its own DOM), for `@xoong/server`'s `render` option: pages with the visitor's data, path parameters and `<title xo-from>`. See [docs/server.md](https://github.com/fpt-duongtx/xoong/blob/main/docs/server.md#3-ssr-prerendering-and-request-time-rendering).

## More

* Documentation, guides and live demos: https://fpt-duongtx.github.io/xoong/
* Source: https://github.com/fpt-duongtx/xoong/tree/main/packages/ssr
* All packages share one version number and are released together: https://github.com/fpt-duongtx/xoong/releases
* xoong is a working prototype (0.0.x): the HTML syntax is still Draft.

MIT licence.
