# ADR-0030: `@xoong/observe`: vitals, errors and API problems to one endpoint

Status: Accepted, built (guide: [observe.md](../observe.md)). Serves the "Next" list of the roadmap (second item). Builds on the error shape of `@xoong/data` (`XoongError`, `xo-error`,
`problem+json`) and on `<xo-router>`.

## Context

A real app needs to know when it is slow or broken for the people using it. Today a xoong app shows errors to the person (`<xo-toast>`,
`$error`) and the team learns about them from a complaint. The usual answer is a vendor SDK (Sentry, Datadog RUM, the `web-vitals` library plus
an analytics script): tens of kilobytes, a third-party origin in the CSP, and data shapes that ignore what xoong already knows, such as which
operation failed and with which problem type.

xoong already has the useful parts in one place: every failed call is a `XoongError` with the operation id, the status and the problem
`type`/`code`; every screen change goes through `<xo-router>`; the browser exposes the vitals through `PerformanceObserver`.

## Decision

**A new browser package, `@xoong/observe`, with no dependency, that collects three kinds of events and sends them in batches to one endpoint
of the app's own origin. It stores nothing and draws no dashboard.**

```js
import { observe } from '@xoong/observe';
observe({ endpoint: '/api/observe', release: '2026.12.1', sample: 0.25 });
```

1. **What is collected.**
   - **Vitals:** LCP, INP, CLS, FCP and TTFB, measured with `PerformanceObserver` by the package itself (the definitions of web.dev, tested in
     Chromium; Firefox and WebKit report what they support and leave the rest out).
   - **Errors:** `error` and `unhandledrejection` on the window: message, the first frames of the stack, the module URL without its query.
   - **API problems:** each `xo-error` (and each failure the client reports): the operation id, the method and the *template* path
     (`/users/{id}`, never `/users/42`), the status, the problem `type` or `code`, the duration. Never a body, a header or a query string.
   - **Context on every event:** the route pattern of `<xo-router>` (`/users/:id`), the release, a random page-view id, the time. No cookie, no
     storage, no person id unless the app passes one (`observe({ user: () => id })`).
2. **Sending.** Events are queued in memory and sent with `navigator.sendBeacon` (or `fetch` with `keepalive`) as one JSON array when the page is
   hidden, when 20 events are waiting, and every 30 seconds. Sampling (`sample`) decides once per page view, so a kept view is complete.
   Errors and API problems can be kept at a higher rate (`sample: { vitals: 0.1, errors: 1 }`).
3. **The endpoint is part of the contract.** The package exports the JSON Schema of the batch and `docs/observe.md` gives the OpenAPI
   operation to add to the document, so the backend validates it like any other request and `xoong check-backend` can test it. Same origin only:
   nothing to add to the CSP.
4. **In development** the dev server accepts the batches at the configured endpoint when the backend has none (`xoong dev` prints a one-line
   summary per event), so the setup can be seen working before the backend exists.
5. **Budget:** under 2.5 kB gzip, checked by the architecture test like every browser package. It is opt-in: an app that does not import it
   loads nothing.

## Consequences

- One import and one backend operation give an app its vitals and its failures, labelled with the names the team already uses (operation ids
  and route patterns).
- The backend stores and charts the events. Recipes in `docs/observe.md` for writing them to a table of `xoong backend` and for forwarding them
  to an OpenTelemetry collector.
- Not in scope: dashboards, alerting, session replay, source-map upload, distributed tracing (a `traceparent` header on API calls is a
  possible later addition to `@xoong/data`, with its own decision).

## Differences from this ADR

What was built, where it differs from the text above:

- **`XoongError` carries the call.** The error had only the operation id, so `@xoong/data` now sets `method`, `path` (the template, from the operation) and `ms`
  (how long the call took) on the error it reports (`xo-error`). `@xoong/observe` reads them from the event; it does not import `@xoong/data`. Cost: +0.1 kB in
  the `data` budget (21.7 to 21.8 kB).
- **The batch is a flat array of events**, each with its own context (`view`, `t`, `release`, `route`, `user`), as the text says ("one JSON array", "context on every
  event"). The vitals carry the route the page landed on; the other events carry the route at the time. The schema is `@xoong/observe/schema` and is also written as OpenAPI in
  `docs/observe.md`. An API problem also has the `problem` type (its URL without the query).
- **`xo-error` that is not a call** (a screen that did not load, an error of the router) is sent as an `error`, so it is not lost; an error already reported as an API problem is
  not sent a second time as an unhandled rejection.
- **A vital the browser cannot measure is left out**, never sent as 0. The CLS is 0 only in a browser that measures layout shifts and saw none. INP follows web.dev: the slowest
  interaction, the 98th percentile from 50 interactions; the entries of one interaction count once.
- **The queue holds 100 events** at most (a page that fails in a loop does not grow it); a batch is sent once and not retried.
- **`observe()` refuses another origin** with an error that says to forward from the backend, rather than sending to it.
- **The development server** accepts the batches at `/api/observe` (config key `observe`, `false` to turn it off) when the proxy answers 404, 405, 501 or 502 for it, or there is
  no proxy. It checks only the shape of the batch and prints `observe  <event>` per event. It is in `@xoong/cli` (`dev-observe.js`), not in `@xoong/server`.
- **No recipe for `xoong backend`.** The development backend's operations create one record per call, and a batch is one array, so the table recipe in `docs/observe.md` is a
  handler in the app's own backend (Drizzle), next to the OpenTelemetry one. Both are sketches, not tested against a collector.
- **Size:** 2.45 kB gzip of the code (budget 2.5 kB), with the schema. The real-browser test runs in Chromium only.
- The package name is new on npm: the owner publishes `@xoong/observe` by hand once (docs/publishing.md) before the workflow can.
