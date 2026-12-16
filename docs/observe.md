# Observing a running app

`@xoong/observe` tells the team when the app is slow or broken for the people using it ([ADR-0030](decisions/0030-observe.md)). It measures the
five Web Vitals, catches the errors of the page and the failed API calls, and sends them in batches to **one endpoint of your own origin**. It
stores nothing and draws no dashboard: your backend decides where the events go. No dependency, no cookie, no storage. It is opt-in: an app that
does not import it loads nothing. About 2 kB gzipped.

```js
import { observe } from '@xoong/observe';

observe({ endpoint: '/api/observe', release: '2026.12.1', sample: 0.25 });
```

| Option | Meaning |
|---|---|
| `endpoint` | A path of this site (required). Another origin is refused, so the CSP needs no change: forward from your backend instead. |
| `release` | The version of the app, on every event. Use the git commit or the deploy name. |
| `sample` | The share of page views that are kept (`1`). Decided **once per page view**, so a kept view is complete. `{ vitals: 0.1, errors: 1 }` keeps errors and API problems at their own rate. |
| `user` | `() => id` (or the id itself) to put a person id on the events. Nothing identifies a person unless you pass this. |

`observe()` returns `{ view, flush(), stop() }`: `view` is the page-view id, `flush()` sends what waits, `stop()` sends it and stops listening.

## What is collected

Every event has `type`, `t` (time, ms since 1970), `view` (a random id of this page view), and, when known, `release`, `route` and `user`.
`route` is the **pattern** of the `<xo-router>` route (`/users/:id`), never the address bar. The vitals carry the route the page landed on.

| `type` | Fields | Notes |
|---|---|---|
| `vital` | `name`: `LCP`, `INP`, `CLS`, `FCP`, `TTFB`; `value` (ms; CLS is a score) | Measured with `PerformanceObserver` by the package, with the definitions of web.dev. TTFB and FCP go out at once; LCP, INP and CLS when the page is hidden (their value is only final then), and again if they changed. A browser that does not know an entry type leaves that vital out (Firefox and WebKit have no LCP, INP or CLS in some versions); it never sends a made-up 0. |
| `error` | `message`, `stack` (the first 6 lines, query strings removed), `source` (the script URL without its query) | `error` and `unhandledrejection` on the window, and an `xo-error` that is not an API call (a screen that did not load). |
| `api` | `operation`, `method`, `path` (**the template**, `/users/{id}`), `status` (0: no answer), `code`, `problem` (the problem `type` URL), `ms` | Each `xo-error` of a call of `@xoong/data`. Never a body, a header, a query string or a concrete id. |

Messages are cut at 300 characters. Put no personal data in the message of an error you throw: it is sent as it is.

Events are queued in memory (at most 100) and sent as **one JSON array** with `navigator.sendBeacon` (or `fetch` with `keepalive`) when the page is
hidden, when 20 events are waiting and every 30 seconds.

## The endpoint is part of the contract

The package exports the JSON Schema of the batch: `import { schema } from '@xoong/observe/schema'`. Add this operation to your OpenAPI
document, so the backend validates the batch like any other request, `xoong check-backend` can test it and `xoong mock` serves it:

```yaml
paths:
  /observe:
    post:
      operationId: postObserve
      summary: Vitals, errors and API problems of the browser (@xoong/observe)
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: '#/components/schemas/ObserveBatch' }
      responses:
        '204': { description: Accepted }
        '400': { description: Not a batch, content: { application/problem+json: { schema: { type: object } } } }
components:
  schemas:
    ObserveBatch:
      type: array
      minItems: 1
      maxItems: 100
      items:
        oneOf:
          - $ref: '#/components/schemas/ObserveVital'
          - $ref: '#/components/schemas/ObserveError'
          - $ref: '#/components/schemas/ObserveApi'
    ObserveVital:
      type: object
      additionalProperties: false
      required: [type, view, t, name, value]
      properties:
        type: { const: vital }
        t: { type: integer }
        view: { type: string, maxLength: 64 }
        release: { type: string, maxLength: 64 }
        route: { type: string, maxLength: 200 }
        user: { type: string, maxLength: 200 }
        name: { enum: [LCP, INP, CLS, FCP, TTFB] }
        value: { type: number }
    ObserveError:
      type: object
      additionalProperties: false
      required: [type, view, t, message]
      properties:
        type: { const: error }
        t: { type: integer }
        view: { type: string, maxLength: 64 }
        release: { type: string, maxLength: 64 }
        route: { type: string, maxLength: 200 }
        user: { type: string, maxLength: 200 }
        message: { type: string, maxLength: 300 }
        stack: { type: string, maxLength: 1000 }
        source: { type: string, maxLength: 300 }
    ObserveApi:
      type: object
      additionalProperties: false
      required: [type, view, t, operation, status]
      properties:
        type: { const: api }
        t: { type: integer }
        view: { type: string, maxLength: 64 }
        release: { type: string, maxLength: 64 }
        route: { type: string, maxLength: 200 }
        user: { type: string, maxLength: 200 }
        operation: { type: string, maxLength: 100 }
        method: { type: string, maxLength: 10 }
        path: { type: string, maxLength: 300 }
        status: { type: integer }
        code: { type: string, maxLength: 100 }
        problem: { type: string, maxLength: 200 }
        ms: { type: integer }
```

The page sends the endpoint you give `observe()`; with the proxy of `xoong dev`, `/api/observe` reaches `/observe` of the backend. Answer `204`
quickly: the browser does not wait for it. A batch is sent once; a lost one is lost (this is measurement, not a transaction).

## In development

`xoong dev` accepts the batches at `/api/observe` **when the backend does not handle it** (the proxy answers 404, 405, 501 or 502, or there is no
proxy) and prints a line per event, so the setup can be seen working before the backend has the operation:

```text
observe  LCP 1200 ms  /users/:id 3f9a0c2e
observe  api getUser GET /users/{id} -> 500 oops  /users/:id 3f9a0c2e
observe  error "x is not a function"  /orders 3f9a0c2e
```

Another path: `"observe": "/telemetry"` in `xoong.config.json`; `"observe": false` turns it off. The development server only checks the shape
of the batch (an array of events with their required fields); the OpenAPI operation above is the full contract.

## Recipes

These are sketches for your own backend: xoong does not ship a collector.

**Write the events to a table** (with Drizzle, from `xoong add drizzle`; one row per event, the whole event as JSON next to the columns you chart by):

```ts
import { observeEvents } from './db/schema';          // id, at, view, release, route, type, name, value, operation, status, event (json)

app.post('/observe', validateWith(ObserveBatch), async (req, res) => {
  await db.insert(observeEvents).values(req.body.map((e) => ({
    at: new Date(e.t), view: e.view, release: e.release, route: e.route, type: e.type,
    name: e.name, value: e.value, operation: e.operation, status: e.status, event: e,
  })));
  res.status(204).end();
});
```

Then the questions are plain SQL: the p75 of `LCP` per `route` and `release`; the most frequent `operation` and `status` with `type = 'api'`.
The reason this is a handler of yours and not an operation of `xoong backend`: the batch is one array, and the development backend's operations
create one record per call.

**Forward them to an OpenTelemetry collector** (OTLP/HTTP, logs): turn each event into a log record and post it to the collector's
`/v1/logs`. The names the team already uses become attributes:

```js
const record = (e) => ({
  timeUnixNano: String(BigInt(e.t) * 1_000_000n),
  severityText: e.type === 'vital' ? 'INFO' : 'ERROR',
  body: { stringValue: e.type === 'vital' ? `${e.name} ${e.value}` : (e.message ?? `${e.operation} ${e.status}`) },
  attributes: Object.entries({ 'xoong.type': e.type, 'xoong.route': e.route, 'xoong.operation': e.operation, 'http.route': e.path, 'http.request.method': e.method, 'http.response.status_code': e.status, 'service.version': e.release, 'session.id': e.view })
    .filter(([, v]) => v !== undefined).map(([key, v]) => ({ key, value: typeof v === 'number' ? { intValue: v } : { stringValue: String(v) } })),
});
await fetch(`${collector}/v1/logs`, { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ resourceLogs: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'web' } }] }, scopeLogs: [{ logRecords: req.body.map(record) }] }] }) });
```

**Keep a release honest.** Pass the build's version as `release`, then compare the vitals of the new release with the last one before you
send it to everyone.

## Privacy

No cookie, no storage, no fingerprint: the page-view id is random and lives in memory. The URL of the page is never sent, only the route pattern.
An API problem names the operation and its template path. The `problem` is the `type` URL of the problem document, without its query. You decide
whether to send a person id (`user`), and the sample rate keeps the volume, and what you hold, down. The batch goes to your own origin, so it is
covered by the same privacy notice as the rest of your traffic.

Not in scope: dashboards, alerting, session replay, source-map upload, distributed tracing.
