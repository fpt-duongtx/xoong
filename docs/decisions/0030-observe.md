# ADR-0030: `@xoong/observe`: vitals, errors and API problems to one endpoint

Status: Proposed. Serves the "Next" list of the roadmap (second item). Builds on the error shape of `@xoong/data` (`XoongError`, `xo-error`,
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
