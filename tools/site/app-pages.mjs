// The pages of the site for building a whole app: screens from the API (xoong generate), sign-in and xo-can (@xoong/auth),
// working offline (@xoong/offline), the mock backend (xoong mock), deploying (xoong build --target), watching a running app (@xoong/observe)
// and the backend rules library (@xoong/cli/backend).
// The longer text of each is in docs/ (generate.md, auth.md, offline.md, mock.md, deploying.md, observe.md, backend-library.md).
import { code, tabs, callout, esc } from './lib.mjs';

const c = (s) => `<code>${esc(s)}</code>`;
const repo = (path) => `<a href="https://github.com/fpt-duongtx/xoong/blob/main/${path}">${c(path)}</a>`;
const table = (head, rows) => `<div class="table-wrap"><table class="names">
<thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
<tbody>
${rows.map((r) => `<tr>${r.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('\n')}
</tbody></table></div>`;

export const generatePage = {
  file: 'generate.html', section: 'docs', group: 'Start', nav: 'An app from the API', title: 'An app from the API',
  description: 'xoong generate writes every screen of a CRUD app from the OpenAPI document: list, detail, new and edit per resource, and the router that joins them.',
  body: `
<h1>An app from the API</h1>
<p class="lead">${c('xoong generate')} reads the API document and writes the screens of a CRUD app: for each resource a list, a detail, a new and an edit screen, and the ${c('<xo-router>')} page that joins them. The output is plain HTML in the syntax you would write by hand. Nothing is generated at run time, and the files are yours to change.</p>

<h2>Three commands</h2>
${tabs('Generate the screens', [
  ['New project', 'bash', `
npx xoong new my-app --spec openapi.json   # a project with every screen already drawn
cd my-app && npm install
npx xoong dev --mock                       # the app, on a mock backend with real data, before the backend exists`],
  ['Existing project', 'bash', `
npx xoong generate openapi.json --hints xoong.hints.json
npx xoong generate openapi.json --only users --dry      # one resource, print the plan only`],
])}
<p>${c('--dry')} prints the plan and writes nothing; ${c('--only')} limits it to one resource (repeat it for more).</p>

<h2>What a resource is</h2>
<p>A collection path with a list operation: ${c('GET /users')} answers an array of objects, or an object with one array of objects (${c('{ items: [...], total }')}). With it, when the document has them:</p>
${table(['Operation', 'Becomes'], [
  ['<code>POST /users</code>', 'the <strong>new</strong> screen (<code>&lt;xo-form&gt;</code>), then the detail of the created record'],
  ['<code>GET /users/{id}</code>', 'the <strong>detail</strong> screen and the Open link of each row'],
  ['<code>PATCH /users/{id}</code> (else <code>PUT</code>)', 'the <strong>edit</strong> screen, filled from the record'],
  ['<code>DELETE /users/{id}</code>', 'a Delete button that asks first, on the row and on the detail'],
  ['<code>POST /users/{id}/disable</code>', 'a button on the detail screen'],
  ['<code>GET /users/{id}/keys</code>', 'a table on the detail screen of the user'],
])}
<p>A collection whose path has a parameter is drawn only on its parent's detail screen. Other operations (sign-in, reports, a health check) are not drawn, and the command lists them.</p>

<h2>The files</h2>
${code('text', `
index.html                    the router: a layout with a nav link per resource, the routes, sign-in, not found
screens/users/list.html       <xo-table> with sorting and paging when the operation has sort, limit and offset
screens/users/detail.html
screens/users/new.html
screens/users/edit.html`)}
<p>A route loads its file the first time it is shown. ${c('xoong check index.html')} checks those files too, as the content of their route. The dev server answers a route address with ${c('index.html')} when ${c('xoong.config.json')} has ${c('"spa": true')}; ${c('xoong new')} sets it.</p>
${code('html', `
<template xo-route="/users/:id" layout="shell" src="/screens/users/detail.html" auth="required"></template>`)}
<p><strong>Columns</strong> are the first five simple fields of the record (not the id). <strong>Labels</strong> come from the field names (${c('createdAt')} is "Created at"); hints change them. When the list operation needs a credential, its routes get ${c('auth="required"')} and its buttons get ${c('xo-can')} (<a href="auth.html">Sign-in and permissions</a>).</p>

<h2>Running it again</h2>
<p>The command only draws what is missing. A screen that exists is kept unless you give ${c('--force')}. An ${c('index.html')} that exists gets the missing routes before ${c('</xo-router>')} and the missing links in the layout's ${c('<nav>')}. So after the API gains a resource, ${c('xoong sync')} then ${c('xoong generate')} adds its screens and leaves yours alone.</p>
${callout('info', `For assistants: the MCP tool <a href="mcp.html">${c('generate_screens')}</a> returns the same plan with the content of each file and writes nothing. The full text is ${repo('docs/generate.md')}.`)}`,
};

export const authPage = {
  file: 'auth.html', section: 'docs', group: 'Guides', nav: 'Sign-in and permissions', title: 'Sign-in and permissions',
  description: '@xoong/auth reads the security schemes of the OpenAPI document: cookie sessions, bearer tokens and OAuth with PKCE, one shared refresh, protected routes and xo-can.',
  body: `
<h1>Sign-in and permissions</h1>
<p class="lead">The API document already says how the API authenticates. ${c('xoong sync')} reads its security schemes, and ${c('@xoong/auth')} does the client half: getting a credential, attaching it, renewing it once and losing it. The backend still decides who may do what; nothing here is a security boundary.</p>
${tabs('Set up sign-in', [
  ['main.js', 'js', `
import { configure } from '@xoong/data';
import { configureAuth } from '@xoong/auth';
import api from './.xoong/operations.json' with { type: 'json' };

configure(configureAuth({ api, clientId: 'my-app' }).client);   // clientId only for OAuth`],
  ['xoong.hints.json', 'json', `{ "auth": { "login": "login", "refresh": "refreshToken", "logout": "logout", "me": "getMe", "permissions": "getMyPermissions" } }`],
])}

<h2>One way per kind of scheme</h2>
${table(['The document has', 'What the client does'], [
  ['<code>apiKey</code> in a cookie, or no scheme', '<strong>Cookie session</strong> (recommended: no token in JavaScript). A 401 sends the person to sign in.'],
  ['<code>http</code> bearer and the hint <code>auth.login</code>', '<strong>A token from your own login operation</strong>, kept in memory (or <code>sessionStorage</code> with <code>persist: \'session\'</code>). Never <code>localStorage</code>.'],
  ['<code>oauth2</code> authorization code or <code>openIdConnect</code>', '<strong>Authorization code with PKCE</strong>: <code>auth.signIn()</code> redirects, <code>/auth/callback</code> exchanges the code.'],
  ['<code>oauth2</code> with only <code>implicit</code> or <code>password</code>', 'Refused, with a fix that names PKCE (XO192).'],
])}
<p>The hints file names your own operations (the second tab above); a hint that names nothing is XO193.</p>

<h2>One refresh at a time</h2>
<p>A request that answers 401, when a refresh is possible, waits for <strong>one</strong> shared refresh and is sent once more with the new credential. A failed refresh signs the person out: the credential is forgotten, the cache is reset and the person goes to the sign-in route. A write that is not idempotent is retried only when its operation has an idempotency key.</p>
${code('js', `
import { auth } from '@xoong/auth';
auth.status.value   // 'unknown' | 'signed-in' | 'signed-out'
auth.user.value     // the answer of auth.me, or the claims of the ID token
await auth.signIn('/orders');
await auth.signOut();
addEventListener('xo-signed-out', (e) => e.detail.reason);   // 'sign-out' or 'expired'`)}

<h2>Protected routes</h2>
${code('html', `
<xo-router auth="required">
  <template xo-route="/login" auth="none">
    <xo-view><xo-form op="login"></xo-form></xo-view>
  </template>
  <template xo-route="/orders" src="/screens/orders/list.html"></template>
</xo-router>`)}
<p>A signed-out person goes to the sign-in route (${c('/login')} by default) with ${c('?returnTo=')}, a path of this site only. ${c('xoong check')} warns (XO194) about a screen that calls a secured operation on a route without ${c('auth')}.</p>

<h2>xo-can: show only what the person may do</h2>
${code('html', `
<button xo-click="POST /users/{id}/disable" xo-can>Disable</button>        <!-- the operation of its own xo-click -->
<a href="/admin" xo-can="listAuditEvents">Audit</a>                         <!-- another operation -->
<button xo-click="deleteUser" xo-can xo-can-else="disable">Delete</button>   <!-- disabled instead of hidden -->`)}
<p>The scopes in the operation's ${c('security')} are compared with ${c('auth.scopes')}, with no request. With the hint ${c('auth.permissions')}, the backend's list decides instead. The element is ${c('hidden')} while the status is unknown and when the person may not call the operation. ${c('auth.allows(\'deleteUser\', record)')} answers the same question in script.</p>
${callout('warn', `${c('xo-can')} is presentation. The backend must refuse what is not allowed. The full text, with a recipe for a cookie session, is ${repo('docs/auth.md')}.`)}`,
};

export const offlinePage = {
  file: 'offline.html', section: 'docs', group: 'Guides', nav: 'Offline', title: 'Working offline',
  description: 'xoong build --offline and @xoong/offline: a cached shell, reads from the last answer, and writes queued only when the API says a second delivery is safe.',
  body: `
<h1>Working offline</h1>
<p class="lead">${c('xoong build --offline')} and ${c('@xoong/offline')} keep an app usable without a network, using only what the API document says is safe. It is opt-in: an app that does not use it loads no extra code.</p>
${tabs('Turn on offline', [
  ['Terminal', 'bash', `npx xoong build --offline          # or "build": { "offline": true } in xoong.config.json`],
  ['main.js', 'js', `
import { createClient } from '@xoong/data';
import { offline } from '@xoong/offline';

const client = createClient({ api, baseUrl: '/api', offline });
offline.register();               // '/sw.js'`],
  ['Layout', 'html', `<xo-offline-status></xo-offline-status>   <!-- "You are offline. 2 changes will be sent when the network is back." -->`],
])}

<h2>What is kept</h2>
${table(['', 'How', 'Decided by'], [
  ['The shell', 'Every file of the build is cached when the worker installs. A new build is a new cache.', 'The build report'],
  ['Reads', '<code>GET</code>s ask the network first for 4 seconds, then answer from the last answer. The view has <code>$stale</code>.', 'The operations table; <code>offline.exclude</code> in the hints'],
  ['Writes', 'With no network, a mutation <strong>with an idempotency key</strong> is stored in IndexedDB, applied at once, and sent in order later.', 'The hint <code>idempotencyKeys</code>'],
])}
${code('json', `
{
  "offline": { "exclude": ["getBalance"] },
  "idempotencyKeys": { "createOrder": "client_order_id" }
}`)}
<p>A mutation without an idempotency key fails at once when there is no network, with an error that names the hint to add: nothing is replayed that could happen twice. When the queue is sent, a 4xx answer (a ${c('409')} or ${c('412')} conflict) drops that change and shows the error; a 5xx or a lost connection stops the queue until the network is back.</p>
${code('html', `<p xo-if="$stale">Showing what you saw last.</p>`)}

<h2>Sign-out and shared devices</h2>
<p>The kept answers are not separated by person. With ${c('@xoong/auth')}, signing out deletes the queue and the saved answers. When the session only expires, the saved answers are deleted but the queued writes are kept and sent after the next sign-in. Without ${c('@xoong/auth')}, call ${c('await offline.clear()')} next to ${c('client.reset()')}.</p>
${callout('info', `Serve ${c('sw.js')} with ${c('Cache-Control: no-cache')}; a new build is used on the next load, or now with ${c('await offline.update()')}. The full text is ${repo('docs/offline.md')}.`)}`,
};

export const mockPage = {
  file: 'mock.html', section: 'docs', group: 'Tools', nav: 'Mock backend', title: 'Mock backend',
  description: 'xoong mock runs a development backend with a real SQLite database made from an API document, a HAR recording, a Postman collection or a proto file.',
  body: `
<h1>Mock backend</h1>
<p class="lead">${c('xoong mock')} runs a development backend with a real SQLite database, made from an API document. A create, an edit or a delete changes the data, and the change is still there after a reload, so forms, paging, filters and the cache can all be tried before the real backend exists. For tests, ${c('mockApi')} of ${c('@xoong/test')} stays the right tool.</p>
${tabs('Run the mock', [
  ['Terminal', 'bash', `
npx xoong mock openapi.json                  # http://127.0.0.1:8787, data in .xoong/mock.db
npx xoong mock traffic.har --rows 30         # a recording gives the shapes and the first rows
npx xoong dev --mock                         # the dev server with /api going to the mock`],
  ['xoong.config.json', 'json', `{ "spec": "openapi.json", "hints": "xoong.hints.json" }`],
])}
<p>The source can be an OpenAPI document, a folder of files, a Postman collection, a HAR recording, a proto file or a JSON Schema: each is converted to OpenAPI first (<a href="cli.html">Command line</a>).</p>

<h2>What becomes a table</h2>
<p>A schema with an id that a collection ${c('GET')} and an item ${c('GET')} return, on a pair of paths such as ${c('/products')} and ${c('/products/{id}')}. ${c('POST')}, ${c('PATCH')} or ${c('PUT')}, and ${c('DELETE')} change it. A field named ${c('categoryId')} that fits the table ${c('Category')} is a reference. Everything else is answered from the document's example, and changes nothing. To make an action change a record, name it in the hints:</p>
${code('json', `{ "mock": { "archiveProduct": { "set": { "status": "archived" } } } }`)}

<h2>The first data</h2>
<p>On the first start (and with ${c('--reset')}) every table gets rows from the document's examples, then the recorded responses of a HAR or Postman source, then generated rows that fit each field and are the same for the same ${c('--seed')}. After that the data is yours: edit ${c('.xoong/mock.db')} with any SQLite tool, or delete it to start again.</p>

<h2>From the mock to the real backend</h2>
<p>${c('xoong check-backend http://127.0.0.1:8787')} passes against the mock; run it against the real backend later to see that it behaves the same (<a href="backend.html">Backend contract</a>). ${c('--export-model model.json')} keeps the inferred model as your own, for ${c('xoong backend')}.</p>
${callout('info', `The findings XO293 to XO296 say what could not become a table and why (<a href="codes.html">Error codes</a>). The MCP tool ${c('mock_status')} lists them without starting anything. The full text is ${repo('docs/mock.md')}.`)}`,
};

export const deployPage = {
  file: 'deploying.html', section: 'docs', group: 'Guides', nav: 'Deploying', title: 'Deploying',
  description: 'xoong build --target writes what a host needs: _headers and _redirects, a Node, Bun or Deno server, a Cloudflare Worker or a Vercel function, each sending the build\'s CSP and cache headers.',
  body: `
<h1>Deploying</h1>
<p class="lead">${c('xoong build')} writes a complete static site. ${c('--target')} also writes what one host needs to serve it with the right headers, so a first deploy is one command of xoong and one command of the host. xoong calls no host and needs no account.</p>
${tabs('Build for a host', [
  ['Cloudflare', 'bash', `
npx xoong build --target cloudflare     # dist/, worker.js, wrangler.toml
npx wrangler deploy`],
  ['Vercel', 'bash', `
npx xoong build --target vercel         # dist/, vercel.json, api/xoong.js
npx vercel deploy`],
  ['Static', 'bash', `
npx xoong build --target static         # _headers and _redirects inside dist/
npx wrangler pages deploy dist          # or: npx netlify deploy --dir dist --prod`],
  ['Node, Bun, Deno', 'bash', `
npx xoong build --target node           # server.mjs next to dist/ (bun: the same file; deno: server.ts)
node server.mjs`],
])}

<h2>What each target writes</h2>
${table(['Target', 'Writes', 'Files come from', 'Renders at request time'], [
  ['<code>static</code>', '<code>_headers</code>, <code>_redirects</code> (inside <code>dist/</code>)', 'the host', 'no'],
  ['<code>node</code>', '<code>server.mjs</code>', 'the disk', 'yes'],
  ['<code>bun</code>', '<code>server.mjs</code>', 'the disk', 'yes'],
  ['<code>deno</code>', '<code>server.ts</code>', 'the disk', 'no'],
  ['<code>cloudflare</code>', '<code>worker.js</code>, <code>wrangler.toml</code>', 'the <code>ASSETS</code> binding', 'no'],
  ['<code>vercel</code>', '<code>api/xoong.js</code>, <code>vercel.json</code>', 'the platform serves <code>dist/</code>; the function answers proxy routes', 'no (that is <code>vercelSSR</code>, written by hand)'],
])}
<p>Every target sends the Content-Security-Policy of ${c('build-report.json')}, ${c('no-cache')} for pages and ${c('sw.js')}, and immutable caching for files whose name carries a content hash.</p>
<p>${c('xoong build --target vercel')} writes a function that answers the proxy routes only. Request-time rendering on Vercel is ${c('vercelSSR')} from ${c('@xoong/server/vercel')}, written by hand: pages rendered on request, 200, 404 and 301, the build's files, the CSP and cache rules of ${c('deployHandler')}, and the sitemap and robots routes when you pass them. A public page can also carry CDN cache tags. The complete example is ${repo('examples/vercel-days')}.</p>

<h2>One setting for every host</h2>
${code('json', `
{
  "spa": true,
  "deploy": {
    "target": "cloudflare",
    "proxy": { "/api": "https://api.example.com" },
    "headers": { "X-Frame-Options": "DENY" }
  }
}`)}
<p>${c('deploy.proxy')} is the proxy of production, a key of its own: a ${c('localhost')} address is refused. ${c('deploy.render')} (request-time rendering) is accepted on ${c('node')} and ${c('bun')} only; on the other hosts the build stops and says which can run it.</p>
${callout('info', `The commands of each host, the settings and what is not done are in ${repo('docs/deploying.md')}. The decision is ${repo('docs/decisions/0029-deploy-adapters.md')}.`)}`,
};

export const observePage = {
  file: 'observe.html', section: 'docs', group: 'Guides', nav: 'Observe', title: 'Observing a running app',
  description: '@xoong/observe sends Web Vitals, window errors and API problems, labelled with operation ids and route patterns, in batches to one endpoint of your own origin.',
  body: `
<h1>Observing a running app</h1>
<p class="lead">${c('@xoong/observe')} tells the team when the app is slow or broken for the people using it. It measures LCP, INP, CLS, FCP and TTFB, catches the errors of the page and the failed API calls, and sends them in batches to <strong>one endpoint of your own origin</strong>. It stores nothing and draws no dashboard, has no dependency, uses no cookie and no storage, and is about 2 kB gzipped. It is opt-in: an app that does not import it loads nothing.</p>
${tabs('Turn on observe', [
  ['main.js', 'js', `
import { observe } from '@xoong/observe';

observe({ endpoint: '/api/observe', release: '2026.12.1', sample: 0.25 });
// sample: { vitals: 0.1, errors: 1 } keeps errors and API problems at their own rate
// user: () => session.id   only if you want a person id on the events`],
  ['Terminal', 'bash', `
npx xoong dev     # accepts the batches at /api/observe while the backend has no such operation, and prints a line per event`],
  ['Output', 'text', `
observe  LCP 1200 ms  /users/:id 3f9a0c2e
observe  api getUser GET /users/{id} -> 500 oops  /users/:id 3f9a0c2e
observe  error "x is not a function"  /orders 3f9a0c2e`],
])}

<h2>What is collected</h2>
${table(['Event', 'Fields', 'Notes'], [
  ['<code>vital</code>', '<code>name</code>, <code>value</code>', 'Measured with <code>PerformanceObserver</code> by the package. TTFB and FCP at once; LCP, INP and CLS when the page is hidden. A browser that does not know a vital leaves it out.'],
  ['<code>error</code>', '<code>message</code>, <code>stack</code>, <code>source</code>', '<code>error</code> and <code>unhandledrejection</code> on the window. The first frames of the stack; script URLs without their query.'],
  ['<code>api</code>', '<code>operation</code>, <code>method</code>, <code>path</code>, <code>status</code>, <code>code</code>, <code>ms</code>', 'Each <code>xo-error</code> of a call of <code>@xoong/data</code>: the <strong>template</strong> path (<code>/users/{id}</code>), never a body, a header, a query string or an id.'],
])}
<p>Every event also has the route <em>pattern</em> of ${c('<xo-router>')} (${c('/users/:id')}), the release, a random page-view id and the time. Sampling is decided once per page view, so a kept view is complete. Events go out with ${c('sendBeacon')} (or ${c('fetch')} with ${c('keepalive')}) when the page is hidden, at 20 events and every 30 seconds.</p>

<h2>The endpoint is part of the contract</h2>
<p>${c('@xoong/observe/schema')} exports the JSON Schema of the batch, and the guide gives the OpenAPI operation to add to your document: the backend validates the batch like any other request and ${c('xoong check-backend')} can test it. The same origin only, so the CSP needs nothing new. The guide also has recipes for writing the events to a table and for forwarding them to an OpenTelemetry collector.</p>
${callout('info', `Not in scope: dashboards, alerting, session replay, source-map upload and tracing. The full text is ${repo('docs/observe.md')}; the decision is ${repo('docs/decisions/0030-observe.md')}.`)}`,
};

export const backendLibraryPage = {
  file: 'backend-library.html', section: 'docs', group: 'Tools', nav: 'Backend library', title: 'Backend rules library',
  description: '@xoong/cli/backend: createBackendHandler over a store you give it, the validation and CRUD rules of the model, hooks for business rules, and the scaling limits of ADR-0017.',
  body: `
<h1>Backend rules library</h1>
<p class="lead">${c('xoong backend')} is a development server. To serve the same ${c('model.json')} in production, mount ${c('createBackendHandler(model, store, options)')} from ${c('@xoong/cli/backend')} in the server you already have. The library holds what follows from the model and the <a href="backend.html">backend contract</a>. Authentication, CSRF, permissions, audit and a rule about another record or about the person asking stay in your code.</p>
${tabs('Mount the handler', [['JavaScript', 'js', `
import { createBackendHandler } from '@xoong/cli/backend';

const handle = createBackendHandler(model, store, {
  context: async (request) => ({ userId: (await yourSession(request)).userId }),
  hooks: { afterWrite: async ({ entity, action, record, db }) => { /* other records, same transaction */ } },
  onEvent: (event) => { /* patch or resync, after the write commits */ },
  basePath: '/api',
});
// const response = (await handle(request)) ?? yourOtherRoutes(request);`]])}
<p>${c('createBackendHandler')} returns ${c('(request) => Promise<Response | null>')}. ${c('null')} means the path is not in the model, so your own routes sit in front or behind. The handler opens no port and sets no CORS header. It loads none of the command line's dependencies and needs no database driver. ${c('options.context(request)')} is how the app passes the user and the session: xoong never reads a cookie or a header itself. Run authentication before you call the handler. ${c('basePath')} is a prefix such as ${c('/api')}. Errors are RFC 9457 ${c('application/problem+json')} with a pointer per field (${c('#/title/en')} nested). A body over 1 MB is a ${c('413')}.</p>
<p>The 0.0.64 form ${c('createBackendHandler(model, db)')} with a ${c('node:sqlite')} database, from ${c('@xoong/cli')}, still returns ${c('{ handler, close }')} and prints a deprecation warning once. It goes away in 0.1. Use ${c('@xoong/cli/backend')} and ${c('createSqliteStore(model, db)')}; the codemod is ${c('0.0.65-backend-handler-store')}.</p>

<h2>The store is a port</h2>
${table(['Method', 'What it does'], [
  ['<code>list(entity)</code>', 'Every row of the entity'],
  ['<code>get(entity, id)</code>', 'One row, or null. <code>id</code> is the id, the key (parts joined with <code>/</code>), or <code>"singleton"</code>'],
  ['<code>insert</code>, <code>update</code>, <code>remove</code>', 'Write a row. An integer id is the store\'s to give when the row has none'],
  ['<code>transaction(fn)</code>', 'Optional. Without it, a failed write is undone by the library'],
])}
<p>${c('@xoong/cli/backend')} also exports ${c('createMemoryStore(model)')} (tests and prototypes: it copies every table on each write) and ${c('createSqliteStore(model, db)')} (a ${c('node:sqlite')} ${c('DatabaseSync')}; Node 22.13 or later). An app with Drizzle, Prisma or plain SQL writes the five methods. With Drizzle, each method is one query on the table of the entity (${repo('docs/database.md')}).</p>

<h2>Validation and CRUD</h2>
<p>Lists return ${c('{ items, total }')} with ${c('limit')} (default 50, at most 200), ${c('offset')}, ${c('sort')} (a ${c('400')} on an unknown field), filters on enum, boolean and ref fields, ${c('q')} over ${c('search')}, and ${c('counts')} per value of an enum. The library checks types, ${c('required')}, ${c('maxLength')}, ${c('enum')}, formats, object and list fields, ${c('unique')} and unique lists (also across a bulk batch), and that a reference points at a live record. ${c('onDelete')} applies on soft and hard deletes. The backend owns ${c('id')}, ${c('createdAt')} and ${c('updatedAt')}: a value sent for them is ignored. ${c('"softDelete": true')} hides the record; ${c('"singleton": true')} is ${c('GET')} and ${c('PUT')} with no id. Named writes of one record (${c('set')}, ${c('copy')}, ${c('delete')}) and ${c('bulk')} (${c('set')} or ${c('delete')} on every record of ${c('ids')}, all or none) are declared in the model. There are no conditions, no other entities, and no context in the model: ${c('validateModel')} refuses ${c('also')} and ${c('{context.x}')} and names ${c('afterWrite')} as the fix.</p>

<h2>Hooks</h2>
<ul>
<li>${c('beforeWrite({ entity, action, body, current, context })')} runs before every write: create, update, delete, a named write (its name) and each record of a bulk write. It returns a new body or throws a ${c('BackendError')} (or any error with ${c('status')} and ${c('errors')} or ${c('fields')}).</li>
<li>${c('afterWrite({ entity, action, record, previous, context, db })')} runs after the write, in the same transaction. A throw undoes the whole write. ${c('db')} reads and writes other records through the same rules, without running the hooks again.</li>
<li>${c('upload({ entity, request, context })')} reads a file for an entity with ${c('"upload": true')} and returns the fields of the record, or a ${c('Response')}. The path is ${c('POST /<path>/upload')}.</li>
</ul>
<p>A hook error with a ${c('status')} of 500 or more is logged. The client gets a general message. ${c('onEvent')} runs after the commit; a listener that throws is logged and ignored.</p>

<h2>Scaling limits</h2>
<p>These are recorded in ${repo('docs/decisions/0017-backend-rules-library.md')}.</p>
<ul>
<li>The handler loads every row of an entity to filter and sort. The same full scan applies to writes: a write that touches a ${c('unique')} field or a unique list reads every row of that entity, and a delete reads every row of each entity that references the deleted one. A hook's ${c('db.list')} reads the whole entity too.</li>
<li>Writes are serialized by one queue per handler instance. Two handler instances over one database are not serialized by the library. With ${c('createSqliteStore')} the second instance fails to begin its transaction (a ${c('500')}), so give one database one handler.</li>
<li>${c('createMemoryStore')} copies every table on each write and scans for the next integer id. It is not for a table of many thousand rows.</li>
<li>A store without ${c('transaction')} serializes writes in one process; two processes over one database need a store with transactions.</li>
</ul>
${callout('info', `Not in this library: authentication, sessions, CSRF, permissions, audit, rate limits, file storage, migrations, conditions in the model, computed fields, and a query language. The full text is ${repo('docs/backend-library.md')}; the decision is ${repo('docs/decisions/0017-backend-rules-library.md')}.`)}`,
};
