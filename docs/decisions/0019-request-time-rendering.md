# ADR-0019: Rendering a page at request time, still without hydration

Status: Accepted, implemented in 0.0.66 (`createRenderer`, `render` in `createHandler`, `xo-from` titles, `--routes`). Differences: the renderer is injected (`render.renderer`; `nodeRender()` builds the worker pool), so the handler stays portable; the head is streamed only for pages marked `stream: true`, because the status of the primary view must be known before any byte is sent; `xoong check` does not check `xo-from` yet; the router does not update `xo-from` metadata on navigation. 0.0.67 adds to the head: `<link rel="canonical" xo-from>`, `<script type="application/ld+json" xo-from>` (each value JSON-escaped; a block that does not parse is left out), `og:url` and `og:image` made absolute, a canonical, og:* or robots that cannot be filled is left out, and an error page gets `<meta name="robots" content="noindex,follow">` unless the page or its data set one; `xoong check` knows `xo-from` and `xo-primary` (XO265). See [ADR-0032](0032-render-on-vercel-and-in-process-data.md) to [ADR-0035](0035-page-url-pattern.md). Extends [ADR-0005](0005-optional-server.md) (the server is optional) and the prerendering of `@xoong/ssr` ([server.md](../server.md) section 3).

## Context

`@xoong/ssr` prerenders public pages at build time: the same `<xo-view>` runtime runs on a happy-dom DOM, the output is light DOM, and in the browser each
view renders again from its `<template data-xo-template>`. There is no hydration and no mismatch class of bugs. This is the strongest part of the design and
stays.

What it cannot do is the main reason people pick Next.js over a client-rendered app:

* a page whose content depends on the visitor (an account page, a dashboard, a cart) cannot be server-rendered at all;
* a page with a path parameter (`/products/:id`) is not rendered per route, because `p-*` params from the URL are "not done";
* the page's `<title>` and `<meta>` cannot carry the record's data, so shared links and search results show a generic title.

Rendering is also process-wide today: the first render installs DOM globals on `globalThis`, and calls are queued one after another. That is fine in a
build script and wrong in a server answering many visitors.

## Decision

**`@xoong/ssr` gets a request-time mode, mounted by `@xoong/server` as an opt-in capability. It renders the same page HTML with the visitor's data, in
isolated workers, and the browser takes over exactly as it does after prerendering.**

1. **One function for both modes.** `renderPage(html, options)` stays. A new `createRenderer({ operations, baseUrl, workers, timeoutMs })` returns
   `render(html, { url, headers })` and owns a pool of `worker_threads`, each with its own happy-dom window, so DOM globals never touch the server's
   own process and visitors never share a DOM. Default pool size is the number of CPUs minus one, at least one.
2. **The visitor's credentials are explicit.** `createHandler({ render: { pages, forward } })`: `forward` is the list of request headers the renderer may
   pass to the API (for example `['cookie', 'authorization']`); nothing else is forwarded, and nothing is forwarded at all when it is empty. The API sees
   the same requests the browser would make, so permissions stay in the backend.
3. **Which pages.** `pages` is a list of path patterns (`'/account'`, `'/products/:id'`) or a function `(request) => boolean`. Any other HTML page is
   served as a static file, as today. A route of an `<xo-router>` is rendered when the URL matches it (`--url` already does this for prerendering).
4. **Path parameters from the URL.** `p-id=":id"` inside a route, and a `p-*` that reads the page's own pattern, get their value from the request URL in
   both modes. `xoong render --routes routes.json` prerenders a list of URLs, and `--from-operation listProducts --param id` asks the API for the ids, so
   a catalogue is prerendered without a hand-written list.
5. **Metadata from data, with no new element.** A `<title>` and a `<meta name|property content>` in `<head>` may use the same `{...}` interpolation as
   the body, bound to a view by `xo-from="viewId"` (`<title xo-from="product">{name} · Shop</title>`). The renderer resolves it after the views have
   loaded; in the browser the router updates it on navigation. `xoong check` checks the fields against the view's operation like any other binding.
6. **Streaming the answer.** The renderer flushes `<head>` and everything before the first `<xo-view>` at once, then the rest when the views have data, so
   the browser starts loading CSS and modules while the API answers. A view that fails renders its `$error` branch and the status stays 200, unless the
   page's primary view (the one with `xo-primary`, or the only one) answers 404 or 401: then the page answers with that status, so crawlers and
   redirects behave.
7. **Timeouts and failure.** A render that exceeds `timeoutMs` (default 3 s at request time) is abandoned and the client-rendered page is served instead,
   with a `Server-Timing: xo-render;desc="timeout"` header. The page always works, only later.

The handler stays the Web `(Request) => Response` function, so request-time rendering runs wherever `@xoong/server` runs. Workers are the Node adapter's
part (`@xoong/server/node`); on runtimes without threads the pool is one isolated context per request.

## Why this way

* **No hydration is kept.** The server output is the first paint, the browser renders again from the template. A personalised page cannot mismatch
  because nothing is reconciled. This is what keeps principle 3 (no hidden rules): no `use client`, no server components, no serialisation boundary.
* **One implementation of the syntax.** The server runs the browser's runtime, so a feature never works in one place and not in the other.
* **Credentials are a list, not magic.** Forwarding cookies to an API is a security decision; the person writes it down once.

## Consequences

+ Personalised and per-record pages get a server-rendered first paint and correct titles, which is most of what a public site needs from Next.js.
+ Prerendering gains path parameters and data in `<head>`.
- The browser renders twice what the server already rendered (cheap for light DOM, but measured in the benchmark page before this leaves Proposed).
- Worker pools cost memory per worker (one DOM each). The docs give the number from a measurement.
- A render forwards credentials to the API from the server; the API must not trust the server's IP more than a browser's. The security doc says so.

## Not in this decision

Caching rendered pages (ADR-0020), partial or islands rendering, server-only code in pages, React-style server components, and rendering inside an edge
runtime without a DOM implementation.
