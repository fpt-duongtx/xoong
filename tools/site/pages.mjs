// The content of the documentation site. `npm run site` writes site/*.html from this file; the architecture test fails when they differ.
import { readFileSync } from 'node:fs';
import { tabs, example, callout, code, codeCard, mark, art } from './lib.mjs';
import { architecturePages } from './architecture.mjs';
import * as figures from './figures.mjs';
import { dialogsPage } from './dialogs-page.mjs';
import { recipesPage } from './recipes-page.mjs';
import { benchmarksPage, homeBenchmarks } from './benchmarks-page.mjs';
import { iconsPage } from './icons-page.mjs';
import { cliPage, backendPage, mcpPage, editorPage, codesPage } from './tooling-pages.mjs';
import { referencePage } from './reference-page.mjs';
import { generatePage, authPage, offlinePage, mockPage, deployPage, observePage, backendLibraryPage } from './app-pages.mjs';

/** The inside of a page of the design kit (design/brand-kit/<file>): its content column with the icon sprite it uses; the crumbs are made by the layout. */
const kit = (file) => {
  const html = readFileSync(new URL(`../../design/brand-kit/${file}`, import.meta.url), 'utf8');
  const sprite = html.match(/<svg[^>]*class="sprite"[\s\S]*?<\/svg>/)?.[0] ?? '';
  const main = html.match(/<main class="content" id="main">([\s\S]*?)<\/main>/)?.[1] ?? '';
  const named = main
    .replace(/assets\/img\//g, 'img/') // the site's pictures live in site/img
    .replace(/ style="[^"]*"/g, '') // a style attribute is blocked by the page's CSP; the elements that had one (a carousel's --xo-carousel-items) set it again from their own attributes
    .replace(/<select(?![^>]*aria-label)/g, '<select aria-label="Example"'); // until the kit names its example selects (axe: select-name)
  return sprite + named.replace(/<div class="crumbs">[\s\S]*?<\/div>/, '').replace(/^\n+/, '');
};

/** The card grid of the design kit's controls overview, each card linked to its page. */
const controlCards = () => {
  const html = readFileSync(new URL('../../design/brand-kit/controls-overview.html', import.meta.url), 'utf8');
  const sprite = html.match(/<svg[^>]*class="sprite"[\s\S]*?<\/svg>/)?.[0] ?? '';
  const pages = { 'Tabs': 'tabs.html', 'Menu and tooltip': 'menu.html', 'Combobox and tags': 'combobox.html', 'Carousel': 'carousel.html', 'Rich text': 'richtext.html', 'Your own control': 'own-control.html', 'Standard': 'components.html', 'All controls': 'controls-demo.html' };
  const grid = (html.match(/<ul class="control-cards">[\s\S]*?<\/ul>/)?.[0] ?? '').replace(/<li><a class="card" href="[^"]*">([\s\S]*?<h3>(.*?)<\/h3>[\s\S]*?)<\/a><\/li>/g, (_, inner, title) => `<li><a class="card" href="${pages[title] ?? 'controls.html'}">${inner}</a></li>`);
  return sprite + grid;
};

/** A whole page of the design kit between its header and footer (a wide page: head, then sections). */
const kitWide = (file) => {
  const html = readFileSync(new URL(`../../design/brand-kit/${file}`, import.meta.url), 'utf8');
  const part = html.slice(html.indexOf('</header>') + '</header>'.length, html.indexOf('<footer'));
  return part.replace(/<main class="wrap">/, '<div class="wrap">').replace(/<\/main>/, '</div>')
    .replace(/assets\/mist\//g, 'brand/mist/').replace(/assets\/(mark[\w-]*\.svg|favicon[\w-]*\.svg|lockup\.png|og[\w-]*\.png)/g, 'brand/$1')
    .replace(/ style="[^"]*"/g, '').replace(/^\s+/, '');
};

const VERSION = JSON.parse(readFileSync(new URL('../../packages/xoong/package.json', import.meta.url), 'utf8')).version; // the release the install page names

const USE = `
<xo-view get="listPeople">
  <template xo-define="admin"><b>{name}</b> is an admin</template>
  <template xo-define="editor"><i>{name}</i> edits</template>
  <ul><li xo-each="items" xo-use="{role}"><small>{name}</small></li></ul>
</xo-view>`;

const TREE = `<xo-view get="getMenu">
  <template xo-define="node">
    <a href="{url}">{label}</a>
    <ul xo-if="children"><li xo-each="children" xo-use="node"></li></ul>
  </template>
  <nav xo-use="node"></nav>
</xo-view>`;

const L_STACK = `
<xo-stack gap="2">
  <div class="panel">One</div>
  <div class="panel">Two</div>
  <div class="panel">Three</div>
</xo-stack>`;
const L_STACK_ALIGN = `
<xo-stack gap="2" align="start">
  <button type="button">Save</button>
  <button type="button">Save and close</button>
</xo-stack>`;
const L_ROW = `
<xo-row justify="between" wrap>
  <strong>Articles</strong>
  <xo-row gap="1"><input type="search" aria-label="Search" placeholder="Search" grow> <button type="button">New</button></xo-row>
</xo-row>`;
const L_ROW_ALIGN = `
<xo-row align="baseline" gap="3">
  <h3>42</h3><span>items</span><a href="#">See all</a>
</xo-row>`;
const L_GRID = `
<xo-grid cols="3">
  <div class="panel">One</div><div class="panel">Two</div><div class="panel">Three</div>
</xo-grid>`;
const L_GRID_AUTO = `
<xo-grid>
  <div class="panel">A card</div><div class="panel">A card</div><div class="panel">A card</div><div class="panel">A card</div>
</xo-grid>`;
const L_CENTER = `
<xo-center size="narrow">
  <xo-stack>
    <strong>Sign in</strong>
    <input type="email" aria-label="Email" placeholder="Email">
    <button type="button">Continue</button>
  </xo-stack>
</xo-center>`;
const L_PAGE = `<body>
  <xo-center>
    <xo-stack gap="4">
      <xo-row justify="between" wrap><h1>Team</h1><button>Invite</button></xo-row>
      <xo-grid>
        <xo-view get="listPeople">
          <article xo-each="items"><h3>{name}</h3><p>{role}</p></article>
        </xo-view>
      </xo-grid>
    </xo-stack>
  </xo-center>
</body>`;

const LAYOUT = `
<xo-center size="narrow">
  <xo-stack gap="3">
    <xo-row justify="between" wrap>
      <strong>Articles</strong>
      <xo-row gap="1"><input type="search" aria-label="Search articles" placeholder="Search" grow> <button type="button">New</button></xo-row>
    </xo-row>
    <xo-grid cols="3">
      <div class="panel">One</div><div class="panel">Two</div><div class="panel">Three</div>
    </xo-grid>
  </xo-stack>
</xo-center>`;

const TABLE = `
<xo-view get="listPeople">
  <xo-table columns="name,email:E-mail,role" sortable filters="name:Search by name" selectable page-size="5" export="people.csv" empty="Nobody here">
    <span slot="role" class="badge">{role}</span>
    <button class="danger" xo-click="deletePerson" xo-confirm="Delete {name}?" xo-notice="Deleted">Delete</button>
    <button slot="bulk" class="danger" xo-click="deletePerson" xo-selected>Delete ticked</button>
  </xo-table>
</xo-view>`;

const START = `
import { configure } from '@xoong/data';
import '@xoong/data/view';
import '@xoong/ui';
import operations from '/.xoong/operations.json' with { type: 'json' };

configure({ api: operations, baseUrl: '/api' });`;

export const pages = [

  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'index.html', section: 'home', title: 'One pot. Whole app.', demo: true,
    description: 'xoong: a small, standards-first web framework. Light DOM, plain CSS, an OpenAPI-driven data layer, no runtime dependencies.',
    body: `
  <section class="hero">
    <div class="wrap">
      <div>
        <span class="eyebrow">Standards-first web framework</span>
        <h1>One pot.<br><em>Whole app.</em></h1>
        <p class="lede">Xoong is a small web framework that cooks with what the browser already gives you. Declare a screen, point it at your OpenAPI document, write plain CSS. That is the whole job.</p>
        <div class="actions">
          <a class="btn primary" href="install.html">Get started</a>
          <a class="btn" href="demo.html">See it running</a>
        </div>
        <ul class="pills"><li><b>0</b> runtime deps</li><li><b>0</b> shadow DOM</li><li><b>0</b> inline scripts</li></ul>
      </div>
      <div class="stage">
        <div class="pot-badge">${mark({ size: 128, steam: true })}</div>
        ${codeCard('people.html', 'html', `
<xo-view get="listPeople">
  <xo-table columns="name,email,role"
            sortable></xo-table>
</xo-view>

<!-- loading, errors, cache and types
     come from your OpenAPI document -->`)}
      </div>
    </div>
  </section>

  <section>
    <div class="wrap">
      <div class="head"><span class="eyebrow">The ingredients</span><h2>Few things, chosen well.</h2><p>Mainstream frameworks make you chase them. Xoong keeps its surface tiny and lets the platform do the heavy lifting.</p></div>
      <ul class="grid">
        <li class="card"><span class="no">01</span><h3>Standards first</h3><p>Custom elements, the DOM, ES modules, the History API, native <code>&lt;dialog&gt;</code> and <code>Intl</code>. No virtual DOM, no JSX, no hooks.</p></li>
        <li class="card"><span class="no">02</span><h3>Light DOM only</h3><p>Your CSS and your tests see the real DOM. No Shadow DOM and no scoped-style magic between you and the page.</p></li>
        <li class="card"><span class="no">03</span><h3>OpenAPI is the contract</h3><p><code>xoong sync</code> reads your spec and writes typed operations. Forms and tables are drawn from the schemas.</p></li>
        <li class="card"><span class="no">04</span><h3>Zero runtime deps</h3><p>Upgrading Node never breaks the runtime, because the runtime runs in the browser and brings nothing along.</p></li>
        <li class="card"><span class="no">05</span><h3>Strict CSP ready</h3><p><code>xoong build</code> outputs static files that run under <code>script-src 'self'</code>. No inline code, ever.</p></li>
        <li class="card"><span class="no">06</span><h3>Made for AI and people</h3><p>One way to do each thing, a short <code>llms.txt</code>, an MCP server, and <code>xoong check</code> with messages that contain the fix.</p></li>
      </ul>
    </div>
  </section>

  <div class="band" role="presentation">
    <div class="wrap">
      <div><strong>1</strong><span>way to do each thing</span></div>
      <div><strong>0</strong><span>runtime dependencies</span></div>
      <div><strong>600+</strong><span>tests, incl. real browsers</span></div>
      <div><strong>MIT</strong><span>licence, forever</span></div>
    </div>
  </div>

  <section>
    <div class="wrap">
      <div class="head"><span class="eyebrow">Taste it</span><h2>This table is the real thing.</h2><p>Sort a column, search, tick rows and delete them. There is no server: a function in the page plays the API, and everything else is xoong.</p></div>
      ${example({ label: 'A data table', preview: TABLE })}
    </div>
  </section>

${homeBenchmarks()}

  <section>
    <div class="wrap">
      <div class="head"><span class="eyebrow">The recipe</span><h2>Three steps from spec to screen.</h2></div>
      <ol class="recipe">
        <li><div><h3>Sync your API</h3><p>Generate typed operations from the OpenAPI document you already have.</p>${code('bash', 'npx xoong sync openapi.json')}</div></li>
        <li><div><h3>Write the screen</h3><p>HTML with a few <code>xo-*</code> elements. Style it with plain CSS and custom properties.</p>${code('html', '<xo-view get="listPeople"><xo-table sortable></xo-table></xo-view>')}</div></li>
        <li><div><h3>Serve it hot</h3><p>Run the dev server, then build static output for strict-CSP hosting.</p>${code('bash', 'npx xoong dev\nnpx xoong build --out dist')}</div></li>
      </ol>
    </div>
  </section>

  <section class="cta">
    <div class="wrap">
      <div class="box">
        <h2>Hungry for less framework?</h2>
        <p>Xoong is a 0.0.x prototype and the syntax is still Draft. Come cook with us early.</p>
        <div class="actions"><a class="btn primary" href="install.html">Install</a><a class="btn" href="how-it-works.html">How it works</a></div>
      </div>
    </div>
  </section>`,
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'overview.html', group: 'Start', nav: 'Overview', title: 'Overview', demo: true, section: 'docs',
    description: 'xoong: a standards-first web framework. Light DOM, plain CSS, an OpenAPI-driven data layer, no runtime dependencies.',
    body: `
<h1>xoong</h1>
<p class="lead">Build data-driven web pages with HTML, plain CSS and your OpenAPI document. Custom elements in the Light DOM, no virtual DOM, no runtime dependencies in the core, no build step needed to try it.</p>
${callout('note', '<strong>Status:</strong> a working prototype (0.x). It is published to npm under the tag <code>next</code>: <code>npm install @xoong/xoong@next</code> (see <a href="install.html">Install</a>). The HTML syntax is still Draft and may change before 0.1.')}

<h2>What you write</h2>
<p>A screen is HTML. The table below reads <code>listPeople</code> from an OpenAPI operation; sorting, search, paging, selection, the confirm dialog and the toast are attributes. Try it: sort a column, type in the search box, tick rows.</p>
${example({
  label: 'A data table',
  preview: TABLE,
  extra: [['main.js', 'js', START], ['OpenAPI', 'json', `
{
  "paths": {
    "/api/people": {
      "get": {
        "operationId": "listPeople",
        "parameters": [{ "name": "sort", "in": "query" }, { "name": "limit", "in": "query" }, { "name": "offset", "in": "query" }, { "name": "name", "in": "query" }],
        "responses": { "200": { "description": "ok" } }
      }
    }
  }
}`]],
})}
<p>There is no server behind this page: a function in the page plays the API (<code>configure({ fetch })</code>), and everything else, the typed operation, the cache, the loading and error states, is the real thing.</p>

<h2>Ideas</h2>
<div class="cards">
  <section><h3>Standards first</h3><p>Custom elements in the Light DOM, the History API, native <code>&lt;dialog&gt;</code> and Popover, <code>Intl</code>, <code>ElementInternals</code> for form controls.</p></section>
  <section><h3>Your API is the contract</h3><p><code>xoong sync</code> reads OpenAPI and writes typed operations. Tables and forms are drawn from the schemas; validation comes from them too.</p></section>
  <section><h3>Plain CSS</h3><p>Design tokens are custom properties in cascade layers. Your own CSS always wins, no utility classes, no CSS-in-JS.</p></section>
  <section><h3>Strict CSP ready</h3><p><code>xoong build</code> writes static output with no inline code and no import map. This site is built that way.</p></section>
  <section><h3>Accessible by default</h3><p>Tabs, menu, tooltip, combobox and the toolbar follow the WAI-ARIA patterns, with keyboard support and tests in three browsers.</p></section>
  <section><h3>Made for AI and humans</h3><p>A short <code>llms.txt</code>, an MCP server, and <code>xoong check</code>, which catches mistakes in markup and tells you the fix.</p></section>
</div>

<h2>Where to go next</h2>
<ul>
  <li><a href="install.html">Install</a> xoong and start a project in a few commands.</li>
  <li>Read <a href="how-it-works.html">how it works</a>, then the guides: <a href="data.html">data and tables</a>, <a href="forms.html">forms</a>, <a href="controls.html">controls</a>, <a href="richtext.html">rich text</a>, <a href="styling.html">styling</a>, <a href="generate.html">an app from the API</a>, <a href="auth.html">sign-in</a>, <a href="deploying.html">deploying</a> and the <a href="backend-library.html">backend library</a>.</li>
  <li>Open the <a href="demo.html">live demo</a>, a small admin screen, or the full pages: an <a href="live-admin.html">admin</a> and a <a href="live-landing.html">landing page</a>.</li>
</ul>`,
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'install.html', section: 'docs', group: 'Start', nav: 'Install', title: 'Install',
    description: 'Install xoong from npm, generate typed operations from OpenAPI and run a project.',
    body: `
<h1>Install</h1>
${callout('note', 'xoong is on npm under the tag next while it is 0.0.x: the API can still change between versions. The repository is public; every version is also a GitHub Release.')}
<p>You need Node 22.12 or newer. The libraries themselves have no runtime dependencies; Node is only for the tools (<code>xoong sync</code>, <code>dev</code>, <code>build</code>).</p>

<h2>1. Install</h2>
<p><code>@xoong/xoong</code> is one install for the runtime, the admin set and the <code>xoong</code> command. Or take single packages: <code>@xoong/core</code>, <code>@xoong/data</code>, <code>@xoong/forms</code>, <code>@xoong/ui</code>, <code>@xoong/controls</code>, <code>@xoong/richtext</code>, <code>@xoong/i18n</code>, <code>@xoong/cli</code>. Sign-in, offline, observe, icons, prerendering and the server are separate packages: <code>@xoong/auth</code>, <code>@xoong/offline</code>, <code>@xoong/observe</code>, <code>@xoong/icons</code>, <code>@xoong/ssr</code>, <code>@xoong/server</code>.</p>
${tabs('Install', [['Terminal', 'bash', `
npm install @xoong/xoong@next`], ['Single packages', 'bash', `
npm install @xoong/core@next @xoong/data@next @xoong/ui@next @xoong/controls@next`]])}

<h2>2. Or use a release file</h2>
<p>Each GitHub Release has one tarball per package and a <code>consume.json</code> that says what to copy into your <code>package.json</code>. Use it to try an unreleased tag or to work without the registry.</p>
${tabs('Release files', [['Terminal', 'bash', `
gh release download v${VERSION} -R fpt-duongtx/xoong -D vendor/xoong`], ['package.json', 'json', `
{
  "dependencies": {
    "@xoong/xoong": "file:./vendor/xoong/xoong-xoong-${VERSION}.tgz",
    "@xoong/ui": "file:./vendor/xoong/xoong-ui-${VERSION}.tgz"
  },
  "overrides": {
    "@xoong/core": "file:./vendor/xoong/xoong-core-${VERSION}.tgz"
  }
}`]])}

<h2>3. Generate typed operations and run</h2>
<p>Give <code>xoong sync</code> your OpenAPI document (a file or a URL). It writes <code>.xoong/operations.json</code>, which the data layer reads, and <code>api.d.ts</code> for TypeScript.</p>
${tabs('Commands', [
  ['Terminal', 'bash', `
npx xoong sync openapi.json      # writes .xoong/operations.json and api.d.ts
npx xoong dev                    # static server with an API proxy
npx xoong build --out dist       # static output for strict-CSP hosting`],
  ['xoong.config.json', 'json', `
{
  "port": 5173,
  "proxy": { "/api": "http://localhost:8080" }
}`],
])}

<h2>4. A first screen</h2>
<p>Or let <code>xoong new</code> do steps 3 and 4: <code>npx xoong new my-app --spec openapi.json</code> creates a project with every screen of a CRUD app (<a href="generate.html">An app from the API</a>).</p>
${tabs('First screen', [
  ['index.html', 'html', `
<!doctype html>
<link rel="stylesheet" href="/@xoong/ui/src/xoong.css">
<script type="module" src="main.js"></script>

<xo-view get="listPeople">
  <p xo-if="$loading">Loading…</p>
  <xo-table columns="name,email:E-mail,role" sortable></xo-table>
</xo-view>`],
  ['main.js', 'js', START],
])}
<p>Run <code>npx xoong check index.html</code> to lint the markup against your API; each message says how to fix it.</p>
<p>Every command and option is on the <a href="cli.html">Command line</a> page; an AI assistant can use <a href="mcp.html">the MCP server</a>, and your editor can complete and explain the elements with <a href="editor.html">editor support</a>.</p>`,
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'how-it-works.html', section: 'docs', group: 'Start', nav: 'How it works', title: 'How it works',
    description: 'How xoong turns an OpenAPI document into data, forms and screens.',
    body: `
<h1>How it works</h1>
<p>xoong has three layers, and you can stop at any of them: a reactive core and base element, a data layer generated from OpenAPI, and ready-made admin parts on top.</p>
${figures.read}
<p>The picture is the whole idea. The few lines on the left are all you write; they make the screen. The client asks your services for the data, keeps each record once, and writes only the DOM nodes that show it. A click goes the same road and ends by refreshing what it touched: see <a href="#actions-and-forms">Actions and forms</a> and the <a href="arch-data-flow.html">Data flow</a> page, which has every step.</p>

<h2>Data</h2>
<p><code>xoong sync</code> turns your OpenAPI document into <code>operations.json</code>. A <code>&lt;xo-view get="listPeople"&gt;</code> calls the operation, caches the answer in a shared store (records with the same id are shared between screens) and exposes <code>$loading</code>, <code>$error</code> and the data to the markup inside it. You never write a cache key, an HTTP client or an error handler.</p>
${tabs('Data', [
  ['HTML', 'html', `
<xo-view get="listPeople">
  <p xo-if="$loading">Loading…</p>
  <p xo-if="$error" role="alert">{$error.code}: {$error.detail}</p>
  <ul>
    <li xo-each="items">{name} <small>{email}</small></li>
  </ul>
</xo-view>`],
  ['Terminal', 'bash', `
npx xoong sync openapi.json`],
])}

<h2>Actions and forms</h2>
<p>Writes are attributes too. A button runs an operation; after it succeeds, every cached query whose path overlaps it is refetched, so lists stay current without extra code. A form with <code>&lt;xo-form op="createPerson"&gt;</code> is drawn from the request schema: nested objects, arrays and unions included. Validation comes from the same schema, with your own rules by path.</p>
${figures.write}
${figures.form}
${tabs('Actions', [
  ['HTML', 'html', `
<button xo-click="POST /api/people/{id}/disable" xo-confirm="Disable {name}?" xo-notice="Disabled">Disable</button>

<xo-form op="createPerson" submit="Add person"></xo-form>`],
  ['JavaScript', 'js', `
// Only when HTML is not enough: the same client, typed from api.d.ts
import { getClient } from '@xoong/data';

const created = await getClient().mutate('createPerson', {}, { name: 'Ada', email: 'ada@example.org' });`],
])}

<h2>Pages</h2>
<p><code>&lt;xo-router&gt;</code> is a declarative History-API router with nested layouts, guards and a "leave this page?" question for unsaved forms. Public pages stay one HTML file each and can be prerendered with <code>@xoong/ssr</code>, or rendered on request with <code>@xoong/server</code> (<a href="arch-build.html">Build and delivery</a>).</p>
${tabs('Router', [['HTML', 'html', `
<xo-router base="/admin">
  <template xo-layout="shell">
    <nav><a href="/people">People</a></nav>
    <main xo-outlet></main>
  </template>
  <template xo-route="/people/:id" layout="shell" title="Person">
    <xo-view get="getPerson" p-id=":id">...</xo-view>
  </template>
  <template xo-route="*">Not found</template>
</xo-router>`]])}

<h2>Language</h2>
<p><code>@xoong/i18n</code> uses plain JSON catalogs and ICU-style messages. <code>xo-t</code> translates markup, and every built-in string (table, forms, controls) is a catalog key, Vietnamese included.</p>
${tabs('i18n', [['HTML', 'html', `
<h1 xo-t="home.title">Welcome</h1>
<input xo-t="placeholder:search.placeholder" placeholder="Search">`], ['JavaScript', 'js', `
import { configureI18n, setLocale } from '@xoong/i18n';

configureI18n({ locale: 'en', load: (locale) => fetch(\`/i18n/\${locale}.json\`).then((r) => r.json()) });
await setLocale('vi');`]])}

<h2>Safety</h2>
<p><code>xoong build</code> rewrites imports to files and removes the need for inline code, so the output runs under <code>default-src 'none'; script-src 'self'; style-src 'self'</code>. This site is built that way, and its tests fail on any CSP violation. Interpolated text is escaped, <code>javascript:</code> URLs become <code>about:blank</code>, and rich text is sanitised on every input.</p>

<h2>Packages</h2>
<p>Install only what you use. Sizes are gzip budgets that the tests enforce.</p>
<div class="table-wrap"><table>
<thead><tr><th>Package</th><th>What it is</th><th>Budget</th></tr></thead>
<tbody>
<tr><td><code>@xoong/core</code></td><td>Signals, <code>html</code> templates, <code>XoElement</code>, <code>XoControl</code></td><td>7.1 KB</td></tr>
<tr><td><code>@xoong/data</code></td><td>Typed client, entity store, <code>&lt;xo-view&gt;</code>, live updates</td><td>22.2 KB</td></tr>
<tr><td><code>@xoong/forms</code></td><td>Form model and binder: validation, arrays, dirty state</td><td>9.5 KB</td></tr>
<tr><td><code>@xoong/ui</code></td><td><code>xoong.css</code> tokens, table, generated form, dialogs (confirm, alert, prompt), toast, router</td><td>15.1 KB</td></tr>
<tr><td><code>@xoong/controls</code></td><td>Tabs, menu, tooltip, combobox, tags, carousel, switch, date, time, slider, stepper, password, copy, image, theme toggle, file, accordion, popover, consent, command, chart</td><td>38 KB</td></tr>
<tr><td><code>@xoong/richtext</code></td><td>Sanitised rich text editor</td><td>15 KB</td></tr>
<tr><td><code>@xoong/i18n</code></td><td>Catalogs, ICU-subset messages, <code>xo-t</code></td><td>5.7 KB</td></tr>
<tr><td><code>@xoong/auth</code></td><td>Sign-in from the security schemes, <code>xo-can</code></td><td>4.8 KB</td></tr>
<tr><td><code>@xoong/offline</code></td><td>Service worker registration, write queue, <code>&lt;xo-offline-status&gt;</code></td><td>3.5 KB</td></tr>
<tr><td><code>@xoong/observe</code></td><td>Web Vitals, window errors and API problems</td><td>2.5 KB</td></tr>
<tr><td><code>@xoong/cli</code></td><td><code>sync</code>, <code>check</code>, <code>dev</code>, <code>build</code>, <code>render</code>, <code>i18n</code>, and the rest of the command line</td><td>tools</td></tr>
<tr><td><code>@xoong/test</code>, <code>mcp</code>, <code>lsp</code>, <code>ssr</code>, <code>server</code>, <code>icons</code></td><td>Mock API and screens for Vitest, an MCP server, editor support, prerendering and request-time rendering, the server, the icon set</td><td>tools</td></tr>
</tbody></table></div>`,
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'data.html', section: 'docs', group: 'Guides', nav: 'Data and tables', title: 'Data and tables', demo: true,
    description: 'Read data with xo-view, draw a table with xo-table, and run actions with plain attributes.',
    body: `
<h1>Data and tables</h1>
<p class="lead">Reads are <code>&lt;xo-view get&gt;</code>. Writes are <code>xo-click</code> and <code>xo-submit</code>. The data layer does the caching, retries, loading and errors.</p>

<h2>Start-up</h2>
<p>This is all the JavaScript most apps need. <code>operations.json</code> is generated by <code>xoong sync</code>; <code>baseUrl</code> is where your API lives.</p>
${tabs('Start-up', [['main.js', 'js', START], ['Terminal', 'bash', 'npx xoong sync openapi.json']])}

<h2>A table in one element</h2>
<p><code>&lt;xo-table&gt;</code> draws a table from the view's data. The attributes below turn on sorting (<code>sort</code> query parameter), a search box per filter (the field's query parameter), row selection, bulk actions and paging (<code>limit</code>, <code>offset</code> and <code>total</code> in the response). Children fill cells: <code>slot="role"</code> replaces the role cell, any other element goes in the last cell.</p>
${example({ label: 'xo-table', preview: TABLE })}
<table class="props">
<thead><tr><th>Attribute</th><th>What it does</th></tr></thead>
<tbody>
<tr><td><code>columns</code></td><td><code>field</code>, <code>field:Label</code> or <code>field:Label:format</code>, comma separated</td></tr>
<tr><td><code>sortable</code></td><td>Header buttons set <code>sort</code> (<code>name</code>, then <code>-name</code>)</td></tr>
<tr><td><code>filters</code></td><td><code>name:Search by name</code>: a search box that sets that query parameter</td></tr>
<tr><td><code>selectable</code></td><td>A checkbox per row; <code>slot="bulk"</code> buttons run once per ticked row</td></tr>
<tr><td><code>page-size</code></td><td>Sets <code>limit</code> and shows Previous and Next (<code>offset</code>)</td></tr>
<tr><td><code>export</code></td><td>An Export button that downloads the ticked rows, or every page of the list, as CSV (<code>export="people.csv"</code>)</td></tr>
<tr><td><code>empty</code></td><td>The text shown when there are no rows</td></tr>
</tbody></table>

<h2>Your own markup</h2>
<p>When a table is not the right shape, write the markup. <code>xo-each</code> repeats an element for each item, <code>xo-if</code> shows it conditionally, <code>{name}</code> reads a field, and <code>xo-param</code> sets a query parameter and refetches (the button for the current value gets <code>aria-current</code>). Text is always escaped.</p>
${example({
  label: 'xo-view with your markup',
  preview: `
<xo-view get="listPeople">
  <p class="toolbar">
    <button xo-param="role=">Everyone</button>
    <button xo-param="role=admin">Admins</button>
    <button xo-param="role=editor">Editors</button>
    <button xo-param="role=viewer">Viewers</button>
  </p>
  <p xo-if="$loading" aria-busy="true">Loading…</p>
  <p xo-if="$error" role="alert">{$error.code}: {$error.detail}</p>
  <ul class="people">
    <li xo-each="items">
      <strong>{name}</strong> <span class="badge">{role}</span><br>
      <a href="mailto:{email}">{email}</a>
    </li>
  </ul>
</xo-view>`,
})}

<h2>Images: xo-src</h2>
<p>A plain <code>&lt;img src="{image.src}"&gt;</code> inside a view is requested by the browser with the literal text before the data is bound (<code>xoong check</code> warns, XO243), also with an
<code>xo-if</code> on it. Write <code>&lt;img xo-src="{image.src}" alt="..."&gt;</code> instead: the template holds no <code>src</code>, so nothing is requested early, the address is set as <code>src</code> when the row is drawn
(the same safe-URL rule), and a page prerendered by <code>xoong render</code> or <code>@xoong/ssr</code> has <code>&lt;img src="/assets/x.webp"&gt;</code> as written, with <code>fetchpriority</code>, <code>loading</code> and the other attributes kept.
<code>xo-srcset</code> does the same for <code>srcset</code>.</p>

<h2>Named templates and trees</h2>
<p><code>&lt;template xo-define="name"&gt;</code> gives markup a name and draws nothing where it is written. <code>xo-use="name"</code> draws it as the content of an element, against the
current item. The name can hold data, so each item picks its template; what the element holds is the fallback when no template has that name (below, a viewer has none).</p>
${example({ label: 'xo-use', preview: USE })}
<p>A template may use itself. A menu, a comment thread or a page of nested blocks is one template instead of one per level; the recursion ends where <code>children</code> is
empty, and a template that would never end is stopped at 32 levels. On a <code>&lt;template xo-use&gt;</code> the content stands with no element around it.</p>
${tabs('A tree', [['HTML', 'html', TREE]])}

<h2>Loading, empty and error</h2>
<p>A view tells you in which state it is: <code>$loading</code> while a request runs, <code>$error</code> when it failed, and an empty list otherwise. <code>&lt;xo-table&gt;</code> shows its <code>empty</code> content only when the list is really empty (not while loading, not after an error); a <code>&lt;template slot="empty"&gt;</code> gives it any markup. <code>xo-refresh</code> on a button fetches the view's data again: a "Try again". Say what happened, what to do, and offer one action.</p>
<p>Try it: type <strong>zzz</strong> for an empty list, or <strong>fail</strong>: the first request with it fails, and Try again then succeeds.</p>
${example({
  label: 'Loading, empty and error states',
  preview: `
<xo-view class="states" get="listPeople" p-limit="4">
  <div class="skeleton" xo-if="$loading" role="status" aria-busy="true">
    <span class="xo-visually-hidden">Loading people</span>
    <div class="sk-head"><i></i><i></i><i></i><i></i><i></i></div>
    ${'<div class="sk-row"><i></i><i></i><i></i><i></i><i></i></div>'.repeat(5)}
  </div>
  <div class="state error" xo-if="$error" role="alert">
    ${art.error}
    <h3>Could not load people</h3>
    <p><code>{$error.code}</code> {$error.detail}. Check your connection and try again.</p>
    <div class="state-actions"><button class="primary" type="button" xo-refresh><span class="ic" data-ic="redo" aria-hidden="true"></span>Try again</button></div>
  </div>
  <xo-table columns="name,email:E-mail" filters="name:Search (try zzz or fail)" empty="Nobody here">
    <template slot="empty"><div class="state">${art.empty}<h3>Nobody here yet</h3><p>No one matches this search.</p><div class="state-actions"><button type="button" xo-param="name=">Clear search</button></div></div></template>
  </xo-table>
</xo-view>`,
})}

<h2>Actions</h2>
<p>A button with <code>xo-click</code> calls an operation by name (or as <code>METHOD /path</code>). <code>{id}</code> and other path parameters come from the row. After it succeeds, the queries it affects are refetched. These attributes shape the call:</p>
<table class="props">
<thead><tr><th>Attribute</th><th>What it does</th></tr></thead>
<tbody>
<tr><td><code>xo-confirm="Delete {name}?"</code></td><td>Asks first, in a native dialog</td></tr>
<tr><td><code>xo-notice="Saved"</code></td><td>Shows a toast on success; errors always show one</td></tr>
<tr><td><code>xo-with="role=admin"</code></td><td>Adds fields to the request body</td></tr>
<tr><td><code>xo-optimistic="role=admin"</code></td><td>Applies the change at once, undone if the call fails</td></tr>
<tr><td><code>xo-selected</code></td><td>Runs once per ticked row (or sends the ticked ids in one request)</td></tr>
</tbody></table>

<h2>Errors and loading</h2>
<p>A running call sets <code>aria-busy</code> on the button. A failure becomes one error type with <code>status</code>, <code>code</code> and <code>detail</code> (from <code>application/problem+json</code>, <code>{ error: { code, message } }</code> or <code>{ detail }</code>), shown by <code>&lt;xo-toast&gt;</code> or by <code>$error</code> in your markup. Listen for <code>xo-done</code> and <code>xo-error</code> to react in code.</p>
${tabs('Errors', [['HTML', 'html', `
<xo-view get="getPerson" p-id="99">
  <p xo-if="$error" role="alert">{$error.status} {$error.code}: {$error.detail}</p>
</xo-view>
<xo-toast></xo-toast>`], ['JavaScript', 'js', `
document.addEventListener('xo-error', (e) => console.warn(e.detail.code, e.detail.detail));`]])}`,
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'forms.html', section: 'docs', group: 'Guides', nav: 'Forms', title: 'Forms', demo: true, richtext: true,
    description: 'Generated and hand-written forms: schema validation, dirty state, arrays with reordering, server errors.',
    body: `
<h1>Forms</h1>
<p class="lead">A form is a <code>&lt;form xo-submit&gt;</code> inside an <code>xo-view</code>. The request schema of the operation gives each field its type, its limits and its errors, and the record fills the fields.</p>

<h2>Generated from the schema</h2>
<p><code>&lt;xo-form op="createPerson"&gt;</code> (inside an <code>&lt;xo-view&gt;</code>) draws every field of the request body: text, e-mail, a select for the enum, and the rich widgets chosen by the schema (<code>x-xoong-widget</code> in OpenAPI, or a hint). Submit it empty to see the validation messages, then add a person with an address that is already used (<code>ada@example.org</code>) to see a server error. The list refreshes by itself after a successful save.</p>
${example({
  label: 'xo-form',
  preview: `
<div class="split">
  <xo-view><xo-form op="createPerson" submit="Add person"></xo-form></xo-view>
  <xo-view get="listPeople" p-sort="-id" p-limit="5">
    <h3>Newest people</h3>
    <ul class="people"><li xo-each="items"><strong>{name}</strong><br><small>{email}</small></li></ul>
  </xo-view>
</div>`,
  extra: [['OpenAPI', 'json', `
"PersonInput": {
  "type": "object",
  "required": ["name", "email"],
  "properties": {
    "name": { "type": "string", "minLength": 2, "maxLength": 40 },
    "email": { "type": "string", "format": "email" },
    "role": { "type": "string", "enum": ["admin", "editor", "viewer"] },
    "topics": { "type": "array", "items": { "type": "string", "enum": ["web", "data", "design", "ops"] }, "x-xoong-widget": "xo-combobox" },
    "keywords": { "type": "array", "items": { "type": "string" }, "x-xoong-widget": "xo-tags" },
    "bio": { "type": "string", "x-xoong-widget": "xo-richtext" }
  }
}`], ['Hints', 'json', { file: 'site/demo/xoong.hints.json' }]],
})}

<h2>Written by hand</h2>
<p>For a layout of your own, write the form. <code>name</code> is a path (<code>title.en</code>, <code>items[0].x</code>). The record fills the fields, errors appear after blur or submit, and <code>$form</code> tells the markup what is going on: <code>dirty</code>, <code>valid</code>, <code>submitting</code>, <code>errors['email']</code>. Put sections in <code>&lt;xo-tabs&gt;</code>: when a field on another tab is invalid, that tab opens before the focus moves there.</p>
${example({
  label: 'A hand-written form',
  preview: `
<xo-view get="getPerson" p-id="1">
  <form xo-submit="updatePerson" xo-notice="Saved">
    <xo-tabs label="Person">
      <section xo-tab="General">
        <label class="field">Name <input name="name" autocomplete="off"></label>
        <span class="error" xo-if="$form.errors['name']">{$form.errors['name']}</span>
        <label class="field">E-mail <input name="email" type="email"></label>
        <span class="error" xo-if="$form.errors['email']">{$form.errors['email']}</span>
        <label class="field">Role
          <select name="role"><option>admin</option><option>editor</option><option>viewer</option></select>
        </label>
      </section>
      <section xo-tab="Topics">
        <xo-combobox name="topics" label="Topics" multiple>
          <option value="web">Web</option><option value="data">Data</option>
          <option value="design">Design</option><option value="ops">Operations</option>
        </xo-combobox>
        <xo-tags name="keywords" label="Keywords" placeholder="Add a keyword"></xo-tags>
      </section>
      <section xo-tab="Bio">
        <xo-richtext name="bio" label="Bio" toolbar="compact"></xo-richtext>
      </section>
    </xo-tabs>
    <p class="toolbar">
      <button>Save</button>
      <span class="hint" xo-if="$form.dirty">Unsaved changes</span>
      <span class="hint" xo-if="$form.submitting" aria-busy="true">Saving…</span>
    </p>
  </form>
</xo-view>`,
})}
<p>Clear the name or type a single letter, go to another tab and press Save: the first invalid field is revealed, and nothing is sent until the form is valid. The leave guard of <code>&lt;xo-router&gt;</code> uses the same <code>dirty</code> state.</p>

<h2>Rows you can add, move and remove</h2>
<p>An array of values or objects is edited with <code>xo-each</code> over the draft. <code>xo-add</code> appends a row, <code>xo-remove</code> removes one, <code>xo-move</code> moves it (the focus follows the row), and <code>xo-drag</code> on a handle lets a pointer drag it onto another row of the same list.</p>
${example({
  label: 'Array rows',
  preview: `
<xo-view get="getPerson" p-id="2">
  <form xo-submit="updatePerson" xo-notice="Saved">
    <fieldset>
      <legend>Keywords</legend>
      <div class="row" xo-each="keywords">
        <span class="handle" xo-drag="keywords[{$index}]" title="Drag to reorder">⠿</span>
        <input name="keywords[{$index}]" aria-label="Keyword">
        <button type="button" xo-move="keywords[{$index}]:up" aria-label="Move up">↑</button>
        <button type="button" xo-move="keywords[{$index}]:down" aria-label="Move down">↓</button>
        <button type="button" xo-remove="keywords[{$index}]" aria-label="Remove">✕</button>
      </div>
      <button type="button" xo-add="keywords">Add keyword</button>
    </fieldset>
    <p class="toolbar"><button>Save</button> <span class="hint" xo-if="$form.dirty">Unsaved changes</span></p>
  </form>
</xo-view>`,
})}

<h2>Your own rules</h2>
<p>Schema rules always apply. Add rules the schema cannot express by path, with the loaded record at hand; a rule returns an empty string when the value is fine, or the message. Rules may be asynchronous, for example to ask the server whether a slug is free.</p>
${tabs('Rules', [['JavaScript', 'js', `
const form = document.querySelector('form');

form.rules = {
  email: (value) => (value.endsWith('@example.org') ? '' : 'Use a company address'),
  '*': (record) => (record.role === 'admin' && !record.topics.length ? { topics: 'Admins need a topic' } : {}),
};
form.serialize = (draft, body) => ({ ...body, name: body.name.trim() }); // the last word on the request body`]])}
<p>On an invalid submit the form fires a cancelable <code>xo-reveal</code> event with the path, so tabs and collapsed sections can open before the focus moves, then <code>xo-invalid</code>.</p>`,
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'data-states.html', section: 'docs', group: 'Guides', nav: 'Loading, empty, error', title: 'Loading, empty and error',
    description: 'What a view shows while it loads, when there is nothing, and when it fails.',
    body: kit('data-states.html'),
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'richtext.html', section: 'docs', group: 'Guides', nav: 'Rich text', title: 'Rich text', demo: true, richtext: true, script: 'page-richtext.js',
    description: 'A small rich text editor for forms: sanitised HTML value, accessible toolbar, two sizes, an expand dialog.',
    body: `
<h1>Rich text</h1>
<p class="lead"><code>&lt;xo-richtext&gt;</code> is a <code>contenteditable</code> area with an accessible toolbar, and its value is <strong>sanitised HTML</strong>. It covers what most admin forms need and hands the rest (media libraries, embeds, custom blocks) to your app.</p>
${tabs('Use', [['main.js', 'js', `
import '@xoong/richtext';`], ['HTML', 'html', `
<link rel="stylesheet" href="/@xoong/richtext/richtext.css">
<xo-richtext name="body" label="Body" placeholder="Write something" media></xo-richtext>`]])}

<h2>Try it</h2>
<p>Drag the handle in the corner of the box to change its width: under 580px the editor switches to the <strong>compact</strong> toolbar and the rest of the tools move into a <em>More</em> menu. The toolbar is chosen by the editor's own width, not the screen's, so an editor in a narrow side panel gets the compact one on a wide screen. Click the image tool to see the media hook, and paste something from a web page: only what the editor allows is kept.</p>
${example({
  label: 'xo-richtext',
  preview: `
<div class="resizable">
  <xo-richtext id="demo-editor" name="body" label="Body" placeholder="Write something" media></xo-richtext>
</div>
<p class="toolbar"><button id="expand" type="button">Expand</button><button id="reset" type="button">Reset</button></p>
<h3>Value</h3>
<pre class="value" tabindex="0"><code id="rt-out"></code></pre>`,
  extra: [['JavaScript', 'js', { file: 'site/src/page-richtext.js' }]],
})}

<h2>What the value may contain</h2>
<p><code>sanitizeHtml()</code> runs on every input, paste, drop and <code>value</code> set. Everything else is unwrapped (its text stays); scripts, styles, frames and the like are removed with their content, and no attribute outside this table survives (no <code>style</code>, <code>class</code>, <code>on*</code>).</p>
<table class="props">
<thead><tr><th>Allowed</th><th>Notes</th></tr></thead>
<tbody>
<tr><td><code>p</code> <code>h2</code> <code>h3</code> <code>blockquote</code> <code>ul</code> <code>ol</code> <code>li</code> <code>br</code></td><td><code>h1</code> becomes <code>h2</code>, <code>h4</code> to <code>h6</code> become <code>h3</code>, <code>div</code> becomes <code>p</code></td></tr>
<tr><td><code>strong</code> <code>em</code> <code>u</code></td><td><code>b</code> and <code>i</code> are mapped</td></tr>
<tr><td><code>a</code> with <code>href</code></td><td>Only <code>http</code>, <code>https</code>, <code>mailto</code>, <code>tel</code>; <code>rel="noopener noreferrer"</code> is added</td></tr>
<tr><td><code>img</code> with <code>src</code>, <code>alt</code></td><td><code>src</code> must be http(s) or a relative URL; no <code>data:</code>, no <code>javascript:</code></td></tr>
</tbody></table>
<p>This table is the <code>default</code> profile. <code>&lt;xo-richtext profile="rich"&gt;</code> also keeps <code>figure</code>/<code>figcaption</code> and <code>aside.note</code>, and <code>defineRichtextProfile(name, profile)</code> registers your own white-list (plain data: tags, typed attributes, class lists, renames, URL schemes). <code>el.sanitize</code> is a step of your own before the profile, which keeps the last word.</p>
${callout('note', 'The client is never a trust boundary. <code>@xoong/richtext/sanitize</code> needs no DOM: the same code gives the same bytes in a browser and in Node, so your <strong>server</strong> can sanitise on save with the same profile.')}

<h2>Media</h2>
<p>The image tool fires a cancelable <code>xo-pick-media</code> event. Open your own library, then call <code>detail.insert({ src, alt })</code> now or later. With the caret in a heading the image goes in a paragraph after it, and nothing is written inline, so it works under a strict CSP.</p>

<h2>Keys and sizes</h2>
<ul>
  <li><strong>Toolbar:</strong> one tab stop; Left, Right, Home and End move inside it. Ctrl or Cmd with B, I, U and K work in the editor.</li>
  <li><strong>Sizes:</strong> <code>toolbar="full"</code> or <code>"compact"</code> forces one; the default follows the editor's width.</li>
  <li><strong>Expand:</strong> <code>el.expand()</code> moves the same editor, with its caret and undo history, into a dialog; Done and Escape close it. The host places its own Expand button.</li>
  <li><strong>Props:</strong> <code>name</code>, <code>label</code>, <code>placeholder</code>, <code>required</code>, <code>readonly</code>, <code>disabled</code>, <code>maxlength</code>, <code>tools="bold italic link"</code>.</li>
</ul>`,
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'theme-builder.html', section: 'docs', group: 'Design', nav: 'Theme builder', title: 'Theme builder', classic: 'theme-builder.js',
    description: 'Pick a preset, change colours, shape and type, check the contrast and download a theme.css for your app.',
    body: kit('theme-builder.html'),
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'layout.html', section: 'docs', group: 'Design', nav: 'Layout', title: 'Layout', demo: false,
    description: 'Stack, row, grid and center: the four arrangements every page needs, as elements with attributes.',
    body: `
<h1>Layout</h1>
<p class="lead">Every page needs the same four arrangements: things one under the other, things side by side, equal columns, and a centred page column. <code>xoong.css</code> has them as
four elements with a few attributes. They are drawn by CSS alone, in a cascade layer (so your own CSS always wins), and they are not utility classes: four names and a handful of values, all checked
by <code>xoong check</code>.</p>
${tabs('Load', [['HTML', 'html', '<link rel="stylesheet" href="/@xoong/ui/src/xoong.css">']])}

<h2>The four elements</h2>
<table>
<thead><tr><th>Element</th><th>What it does</th><th>Attributes</th></tr></thead>
<tbody>
<tr><td><code>&lt;xo-stack&gt;</code></td><td>children one under the other</td><td><code>gap</code> 0 to 4 (default 3); <code>align</code> start, center or end (default: they fill the width)</td></tr>
<tr><td><code>&lt;xo-row&gt;</code></td><td>children side by side, vertically centred</td><td><code>gap</code> 0 to 4 (default 2); <code>wrap</code>; <code>align</code> start, center (default), end, baseline, stretch; <code>justify</code> start (default), center, end, between; a child with <code>grow</code> takes the free space</td></tr>
<tr><td><code>&lt;xo-grid&gt;</code></td><td>equal columns</td><td><code>gap</code> 0 to 4 (default 3); <code>cols</code> 1 to 4 (one column on a phone); without <code>cols</code>, as many columns of at least 16rem as fit</td></tr>
<tr><td><code>&lt;xo-center&gt;</code></td><td>the page column: centred, a readable width, side padding</td><td><code>size</code> narrow (40rem) or wide (80rem); default 64rem</td></tr>
</tbody>
</table>
<p><code>gap</code> is one scale for all of them: 1 is 0.25rem, 2 is 0.5rem, 3 is 1rem, 4 is 1.5rem (the <code>--xo-space-1</code> to <code>--xo-space-4</code> tokens), and 0 is none.</p>

<h2>Stack</h2>
<p>Children one under the other, with a gap between. They fill the width; <code>align="start"</code> (or <code>center</code>, <code>end</code>) lets them keep their own width, for a button that should not stretch.</p>
${example({ label: 'xo-stack', preview: L_STACK })}
${example({ label: 'xo-stack align', preview: L_STACK_ALIGN })}

<h2>Row</h2>
<p><code>justify="between"</code> pushes the first child to the start and the last to the end. <code>grow</code> on a child makes it take the rest of the row and lets it shrink below its content, so a search box
beside a button still fits on a phone. <code>wrap</code> lets children go on a new line when they do not fit. <code>align</code> is the vertical alignment: <code>baseline</code> for text of different sizes,
<code>stretch</code> for equal heights.</p>
${example({ label: 'xo-row', preview: L_ROW })}
${example({ label: 'xo-row align', preview: L_ROW_ALIGN })}

<h2>Grid</h2>
<p><code>cols</code> fixes the number of equal columns (1 to 4) and falls to one column on a phone, so it never gets three squeezed ones. Without <code>cols</code> the grid fits as many columns as there is
room for, each at least <code>--xo-grid-min</code> wide (16rem): a list of cards that needs no breakpoint.</p>
${example({ label: 'xo-grid cols', preview: L_GRID })}
${example({ label: 'xo-grid', preview: L_GRID_AUTO })}

<h2>Center</h2>
<p>The page column: centred, at most 64rem (<code>size="narrow"</code> 40rem for text and forms, <code>size="wide"</code> 80rem), with 1rem of padding at the sides so text never touches the edge of a phone.
Change the default with <code>--xo-center-max</code>.</p>
${example({ label: 'xo-center', preview: L_CENTER })}

<h2>A page</h2>
<p><code>&lt;xo-center&gt;</code> around a <code>&lt;xo-stack&gt;</code>, a <code>&lt;xo-row justify="between"&gt;</code> for the title and its actions, and an <code>&lt;xo-grid&gt;</code> for the content.</p>
${tabs('A page', [['HTML', 'html', L_PAGE]])}

<h2>When you need more</h2>
<ul>
<li><strong>Your CSS wins.</strong> The layout is in a cascade layer, so a rule of yours needs no <code>!important</code>: <code>xo-row { gap: 12px; }</code> replaces the scale for every row.</li>
<li><strong>A sidebar, a hero, a masonry, a sticky header</strong> are not here, on purpose: write them with your own CSS and the tokens (<code>var(--xo-space-3)</code>, <code>var(--xo-color-border)</code>), or use the admin shell
(<code>&lt;body class="xo-admin"&gt;</code>) for an application with a header, a navigation and a main area. See <a href="styling.html">Styling</a>.</li>
<li><strong><code>xoong check</code></strong> warns about a value the CSS does not know (<code>&lt;xo-row gap="9"&gt;</code>, <code>&lt;xo-grid cols="5"&gt;</code>), because the browser would silently use the default. Editors complete the
elements and values from the same data.</li>
<li>The form-array row of a generated form is <code>.xo-array-row</code> (it was <code>.xo-row</code> before these elements: the name belongs to the layout now).</li>
</ul>
`,
  },
  {
    file: 'styling.html', section: 'docs', group: 'Design', nav: 'Styling', title: 'Styling', demo: false, script: 'page-styling.js',
    description: 'Change the look of xoong with CSS custom properties and cascade layers.',
    body: `
<h1>Styling</h1>
<p class="lead">xoong ships design tokens as custom properties and the default look of its parts as plain CSS in cascade layers. There is nothing to build and nothing to eject: your own CSS wins without specificity fights.</p>

<h2>Tokens</h2>
<p>Everything in <code>xoong.css</code> is read from <code>--xo-*</code> properties. Change them on <code>:root</code> for the whole app, or on any element for a region. Move the controls to try it on the sample panel (they set the properties on that panel only).</p>
<div class="playground-controls">
  <span class="setting"><label for="p-accent">Accent</label> <input id="p-accent" type="color" value="#9a4d33"></span>
  <span class="setting"><label for="p-radius">Radius</label> <input id="p-radius" type="range" min="0" max="16" value="6"> <output id="p-radius-out" for="p-radius">6px</output></span>
  <span class="setting"><label for="p-scheme">Scheme</label> <select id="p-scheme"><option value="light dark">Follow the system</option><option value="light">Light</option><option value="dark">Dark</option></select></span>
</div>
<div class="playground" id="playground">
  <div class="toolbar"><button>Default</button><button class="primary">Primary</button><input aria-label="Search" placeholder="Search"><span class="badge">badge</span></div>
  <div class="xo-table"><table>
    <thead><tr><th scope="col">Name</th><th scope="col">Role</th></tr></thead>
    <tbody><tr><td>Ada Lovelace</td><td>admin</td></tr><tr><td>Grace Hopper</td><td>editor</td></tr></tbody>
  </table></div>
  <p class="xo-hint">A hint in the muted colour, and <a href="#playground">a link</a> in the accent colour.</p>
</div>
${tabs('Tokens', [['CSS', 'css', `
:root {
  --xo-color-accent: #0a7;   /* links, focus ring, primary actions */
  --xo-radius: 0;            /* corners of buttons, fields, panels */
  --xo-font: "Inter", system-ui, sans-serif;
}

.sidebar {                   /* or a region: its children follow */
  --xo-color-surface: #fafafa;
  --xo-space-3: 0.75rem;
}`], ['Tokens', 'css', `
--xo-font, --xo-font-mono, --xo-text, --xo-text-small
--xo-space-1 … --xo-space-4, --xo-radius, --xo-form-max-width
--xo-color-bg, --xo-color-surface, --xo-color-text, --xo-color-muted
--xo-color-border, --xo-color-accent, --xo-color-accent-text, --xo-color-danger
--xo-focus`]])}

<h2>Layers</h2>
<p>The default styles live in three layers, <code>xoong.tokens</code>, <code>xoong.base</code> and <code>xoong.components</code>. Unlayered CSS beats any layered CSS, so a plain rule in your stylesheet overrides the default without <code>!important</code> and without matching its specificity. Light and dark come from <code>light-dark()</code> and <code>color-scheme</code>.</p>
${tabs('Layers', [['CSS', 'css', `
/* your stylesheet: no layer, so it wins */
.xo-table th { text-transform: uppercase; letter-spacing: 0.04em; }
xo-dialog > dialog { max-width: 40rem; }

/* or order the layers yourself */
@layer reset, xoong.tokens, xoong.base, xoong.components, app;`]])}

<h2>Layout</h2>
<p>The four arrangements every page needs are elements in <code>xoong.css</code>: <code>&lt;xo-stack&gt;</code>, <code>&lt;xo-row&gt;</code>, <code>&lt;xo-grid&gt;</code> and <code>&lt;xo-center&gt;</code>, drawn by CSS alone and in a cascade
layer, so your own CSS wins. They are not utility classes. See <a href="layout.html">Layout</a>.</p>

<h2>The admin shell</h2>
<p>Put <code>class="xo-admin"</code> on the body (or on <code>&lt;xo-router&gt;</code>) with a <code>&lt;header&gt;</code>, a <code>&lt;nav&gt;</code> and a <code>&lt;main&gt;</code>, and you have a header, a sidebar and a content area that folds into one column on a phone.</p>
${tabs('Shell', [['HTML', 'html', `
<body class="xo-admin">
  <header>My admin</header>
  <nav><a href="/people" aria-current="page">People</a></nav>
  <main>...</main>
</body>`]])}`,
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  ...(benchmarksPage ? [benchmarksPage] : []),
  ...architecturePages,
  generatePage,
  authPage,
  offlinePage,
  deployPage,
  observePage,
  dialogsPage,
  recipesPage,
  cliPage,
  backendPage,
  backendLibraryPage,
  mockPage,
  mcpPage,
  editorPage,
  codesPage,
  referencePage(() => pages),
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'controls.html', section: 'docs', group: 'Controls', nav: 'Introduction', title: 'Controls',
    description: 'Accessible tabs, menu, tooltip, combobox, tags and carousel as custom elements.',
    body: `

<h1>Controls</h1>
<p class="lead">The controls every admin needs, as custom elements in the Light DOM with plain CSS. <code>@xoong/controls</code> depends only on <code>@xoong/core</code>, so it works with or without the rest.</p>
${tabs('Use', [['main.js', 'js', `
import '@xoong/controls';   // registers every element; or import one: '@xoong/controls/tabs'`], ['HTML', 'html', `
<link rel="stylesheet" href="/@xoong/controls/controls.css">  <!-- optional; one @layer, uses the --xo-* tokens -->`]])}

<h2>The controls</h2>
${controlCards()}
`,
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'tabs.html', section: 'docs', group: 'Controls', nav: 'Tabs', title: 'Tabs', script: 'page-tabs.js',
    description: 'The WAI-ARIA tabs pattern as a custom element; panels stay in the form.',
    body: `
<h1>Tabs</h1>
<p>The WAI-ARIA tabs pattern with automatic activation: Left and Right (wrapping), Home and End move and select, and only the selected tab is in the tab order. <code>xo-tab</code> is the label; the section's <code>id</code> is its key. Panels are hidden, not removed, so their form fields stay in the form. <em>The code tabs on this page are made with it.</em></p>
${example({
  label: 'xo-tabs',
  preview: `
<xo-tabs id="demo-tabs" label="Article" value="seo">
  <section xo-tab="General"><p>General settings: title, slug, author.</p></section>
  <section xo-tab="SEO" id="seo"><p>Search engine settings. This tab is selected by <code>value="seo"</code>.</p></section>
  <section xo-tab="Social"><p>How the page looks when it is shared.</p></section>
</xo-tabs>
<p class="hint">Selected: <output id="tabs-out">seo</output></p>`,
  extra: [['JavaScript', 'js', { file: 'site/src/page-tabs.js' }]],
})}
<table class="props">
<thead><tr><th>API</th><th>What it does</th></tr></thead>
<tbody>
<tr><td><code>value</code>, <code>tabs.select(key)</code></td><td>Select a tab by key (its <code>id</code>, or its position)</td></tr>
<tr><td><code>xo-tab-change</code></td><td>Fires with <code>{ value }</code></td></tr>
<tr><td><code>xo-reveal</code></td><td>A form fires it when an invalid field is on another tab; the tab is selected first</td></tr>
<tr><td><code>data-invalid</code></td><td>Set on a tab whose panel has an <code>aria-invalid</code> control</td></tr>
</tbody></table>
`,
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'menu.html', section: 'docs', group: 'Overlays', nav: 'Menu and tooltip', title: 'Menu and tooltip', script: 'page-menu.js',
    description: 'A menu button in the top layer, choice menus and tooltips.',
    body: `
<h1>Menu and tooltip</h1>
<p>The menu button pattern: click, Enter, Space or ArrowDown opens it (ArrowUp opens on the last item); arrows wrap, Home and End jump, a letter jumps to the next item that starts with it, Escape closes and returns to the trigger. The list is drawn in the <strong>top layer</strong> with the Popover API, so a table cell or a scroll area never clips it, and it is positioned through the CSS object model, which a strict CSP allows. A tooltip shows after a delay on hover and at once on keyboard focus, stays while the pointer is on it (WCAG 1.4.13) and describes, never names: an icon-only button still needs <code>aria-label</code>.</p>
${example({
  label: 'xo-menu and xo-tooltip',
  preview: `
<p class="toolbar">
  <xo-menu id="demo-menu" label="Row actions">
    <button xo-menu-trigger>Actions</button>
    <button type="button">Edit</button>
    <button type="button">Duplicate</button>
    <a href="#menu-link">Open link</a>
  </xo-menu>
  <button xo-tooltip="Save the draft (Ctrl+S)" aria-label="Save"><span class="ic" data-ic="download" aria-hidden="true"></span></button>
  <button xo-tooltip="Keyboard focus shows this at once">Focus me</button>
</p>
<p class="hint">Chosen: <output id="menu-out">nothing yet</output></p>`,
  extra: [['JavaScript', 'js', { file: 'site/src/page-menu.js' }]],
})}
<h2 id="tooltip">Tooltip</h2>
<p><code>xo-tooltip="text"</code> on any element is all it takes. The element is not changed (no wrapper, no child, no class): the hint is one shared element drawn <code>position: fixed</code> in the top layer, so an <code>overflow: hidden</code> parent does not clip it. Hover shows it after a delay; keyboard focus shows it at once (a click does not); Escape, leaving, blur, a press, or the element going away closes it, and the pointer may move onto it (WCAG 1.4.13). It flips to the other side at the edge of the viewport and follows a scroll. Touch has no hover, so a tap shows nothing. The hint is a description, not the name: an icon-only button still needs <code>aria-label</code>.</p>
<p>The delay is <code>400</code> ms. Change it for the page with <code>xo-tooltip-delay="700"</code> on the <code>&lt;body&gt;</code> (or any container, for the toolbar in it), for one element on the element, or from script with <code>tooltip.delay</code>; <code>0</code> shows at once. Moving from one hinted element to the next within 300 ms of a hint closing shows the next one at once, so a toolbar does not wait on every button. <code>xo-tooltip-placement</code> is <code>top</code> (default), <code>bottom</code>, <code>left</code> or <code>right</code>.</p>
<p><strong>Inside a modal dialog.</strong> A modal <code>&lt;dialog&gt;</code> is in the top layer and makes the rest of the page inert, so a hint kept in <code>&lt;body&gt;</code> would be covered, or visible but unreachable. While the hint describes an element in an open dialog, the shared hint element is placed in that dialog (the hinted element is still untouched), and goes back to the body for any other element. Escape then closes the hint first and the dialog on the second press.</p>
${example({
  label: 'Tooltip delay, placement and a dialog',
  preview: `
<p class="toolbar" xo-tooltip-delay="150">
  <button xo-tooltip="Shows after 150 ms (set on the toolbar)">Fast</button>
  <button xo-tooltip="Shows after 900 ms" xo-tooltip-delay="900">Slow</button>
  <button xo-tooltip="At once" xo-tooltip-delay="0">None</button>
  <button xo-tooltip="On the right" xo-tooltip-placement="right">Right</button>
  <button xo-tooltip="Below" xo-tooltip-placement="bottom">Below</button>
  <button xo-open="#tip-dialog">Open a dialog</button>
</p>
<xo-dialog id="tip-dialog" heading="A dialog with a hint"><p>The hint is drawn above this dialog.</p><button xo-tooltip="Inside the modal dialog; Escape closes this hint first" xo-tooltip-delay="0">Hover or focus me</button> <button xo-close>Close</button></xo-dialog>`,
})}
`,
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'combobox.html', section: 'docs', group: 'Controls', nav: 'Combobox and tags', title: 'Combobox and tags', script: 'page-combobox.js',
    description: 'Pick from a list you can filter, or type free tags: form controls.',
    body: `
<h1>Combobox and tags</h1>
<p>Both are form controls: <code>name</code>, <code>required</code>, <code>disabled</code>, <code>value</code>, validity, <code>dirty</code> and <code>touched</code>, and they work in <code>&lt;form xo-submit&gt;</code> like a native field. The value is a string, or an array with <code>multiple</code> and for tags. Options come from <code>&lt;option&gt;</code> children, from <code>el.options</code>, or from the schema's <code>enum</code>. <code>creatable</code> lets people add a value that is not in the list; <code>remote</code> leaves filtering to you through the <code>xo-search</code> event.</p>
${example({
  label: 'xo-combobox and xo-tags',
  preview: `
<div class="split">
  <xo-combobox id="demo-author" name="author" label="Author" placeholder="Choose an author">
    <option value="1">Ada Lovelace</option>
    <option value="2">Grace Hopper</option>
    <option value="3">Barbara Liskov</option>
  </xo-combobox>
  <xo-combobox id="demo-topics" name="topics" label="Topics (several, new allowed)" multiple creatable>
    <option value="web">Web</option>
    <option value="data" selected>Data</option>
    <option value="design">Design</option>
  </xo-combobox>
  <xo-tags id="demo-tags" name="keywords" label="Keywords" placeholder="Type and press Enter"></xo-tags>
</div>
<p class="hint">Values: <output id="combo-out"></output></p>`,
  extra: [['JavaScript', 'js', { file: 'site/src/page-combobox.js' }]],
})}
<p>Keys: ArrowDown and ArrowUp open and move (the focus stays in the input, <code>aria-activedescendant</code> follows), Enter picks, Escape closes, Backspace on an empty field removes the last chip. In tags, Enter or a comma adds the typed text. Enter never submits the form while the list is open.</p>

<h2>In a generated form</h2>
<p><code>&lt;xo-form&gt;</code> draws a control for any field with a <code>widget</code> hint that is a tag name: <code>xo-combobox</code>, <code>xo-tags</code>, <code>xo-richtext</code>, or your own element built on <code>XoControl</code>.</p>
${tabs('Widgets', [['xoong.hints.json', 'json', `
{
  "fields": {
    "Page.topics": { "widget": "xo-combobox" },
    "Page.keywords": { "widget": "xo-tags" },
    "Page.role": { "widget": "xo-combobox" }
  }
}`], ['OpenAPI', 'json', `
"keywords": { "type": "array", "items": { "type": "string" }, "x-xoong-widget": "xo-tags" }`]])}
`,
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'more-controls.html', section: 'docs', group: 'Controls', nav: 'More controls', title: 'More controls', demo: true,
    description: 'Switch, date, time, slider, stepper, password, copy, file, textarea, segmented, split button, accordion, popover, chart, stat, image and more: each a form control or an element with the keyboard and ARIA done.',
    body: `
<h1>More controls</h1>
<p>Each is one custom element from <code>@xoong/controls</code> (also its own entry point, for example <code>@xoong/controls/date</code>). The form controls are <code>XoControl</code>s: they have a <code>name</code> and a <code>value</code>, take part in validation, reset with the form and tell you when they are <code>dirty</code>. They look like the rest of the theme because the markup they draw uses the theme's classes. Every one has a keyboard path and an accessible name.</p>

<h2 id="choose">Choose: switch, segmented, split button</h2>
${example({
  label: 'xo-switch, xo-segmented, xo-split-button',
  preview: `
<div class="stack">
  <xo-switch name="notify" checked>Email me about new comments</xo-switch>
  <xo-switch name="menu" size="sm" label="Show in the menu"></xo-switch>
  <xo-segmented name="period" label="Billing period" value="month"><button value="month">Monthly</button><button value="year">Yearly</button></xo-segmented>
  <xo-split-button more="More publish options"><button class="primary">Publish</button><button>Schedule</button><button>Save as draft</button></xo-split-button>
</div>`,
})}
<p>Text inside <code>&lt;xo-switch&gt;</code> is its visible label; without text, give it <code>label</code>. <code>&lt;xo-segmented&gt;</code> takes <code>&lt;button value&gt;</code> children; with <code>multiple</code> each segment toggles. The first child of <code>&lt;xo-split-button&gt;</code> is the main action; the others are the items of its menu.</p>

<h2 id="numbers">Numbers: slider, range slider, stepper</h2>
${example({
  label: 'xo-slider, xo-range-slider, xo-stepper',
  preview: `
<div class="stack">
  <xo-slider name="quality" label="Image quality" min="0" max="100" step="5" value="80"></xo-slider>
  <xo-slider name="blur" label="Blur" min="0" max="2" step="1" value="1" labels="Low,Medium,High"></xo-slider>
  <xo-range-slider name="price" label="Price" min="0" max="100" value="20,70" min-label="Minimum price" max-label="Maximum price"></xo-range-slider>
  <xo-stepper name="perPage" label="Items per page" min="1" max="100" step="5" value="25"></xo-stepper>
</div>`,
})}
<p><code>labels</code> gives screen readers a word for each stop. The stepper clamps to <code>min</code> and <code>max</code>, goes by <code>step</code> with the arrow keys and by ten steps with Page Up and Page Down. Without <code>min</code> or <code>max</code> there is no limit.</p>

<h2 id="dates">Date and time</h2>
${example({
  label: 'xo-date, xo-time',
  preview: `
<div class="stack">
  <xo-date name="publishedAt" label="Publish on" value="2026-11-25"></xo-date>
  <xo-date name="stay" label="Stay" range></xo-date>
  <xo-time name="at" label="Time" step="15" value="09:30"></xo-time>
</div>`,
})}
<p>The value is ISO <code>YYYY-MM-DD</code> (a range: <code>{ start, end }</code>) and <code>HH:mm</code>; the field shows the date in the visitor's locale and also accepts typing. In the calendar: arrows move by day and week, Page Up and Page Down by month, Home and End to the start and end of the week, Escape closes.</p>

<h2 id="text">Text: password, copy, textarea with a counter</h2>
${example({
  label: 'xo-password, xo-copy, xo-textarea',
  preview: `
<div class="stack">
  <xo-password name="password" label="Password" autocomplete="new-password"></xo-password>
  <xo-copy label="API key" value="xo_live_4f9a7f3a"></xo-copy>
  <xo-textarea name="excerpt" label="Excerpt" maxlength="160" rows="3"></xo-textarea>
</div>`,
})}
<p>The eye button of <code>&lt;xo-password&gt;</code> is <code>aria-pressed</code>. <code>&lt;xo-copy&gt;</code> says "Copied" for a moment and fires <code>copied</code>. <code>&lt;xo-textarea&gt;</code> keeps text pasted over the limit and marks it invalid instead of cutting it.</p>

<h2 id="file">File</h2>
${example({
  label: 'xo-file',
  preview: `<xo-file name="logo" label="Logo" accept="image/*" max-size="2MB" hint="PNG or SVG, up to 2 MB"></xo-file>`,
})}
<p>Drag a file onto the zone or press Enter to browse. The value is a <code>File</code> (an array with <code>multiple</code>); a refused file shows why and fires <code>xo-file-reject</code>. Images get a thumbnail; set <code>el.progress = 0.4</code> to show an upload.</p>

<h2 id="structure">Structure: accordion, popover, chart, stat</h2>
${example({
  label: 'xo-accordion, xo-popover, xo-chart, xo-stat',
  preview: `
<div class="stack">
  <xo-accordion single>
    <details><summary>Does it need a build?</summary><div class="xo-accordion__body">No. The browser loads the files you installed.</div></details>
    <details><summary>Can I use my own styles?</summary><div class="xo-accordion__body">Yes: tokens and plain CSS, in layers you control.</div></details>
  </xo-accordion>
  <div class="xo-notify"><button class="icon-only ghost" aria-label="Notifications"><span class="ic" data-ic="bell" aria-hidden="true"></span></button>
    <xo-popover label="Notifications"><p>Nothing new.</p><button class="ghost sm">Mark all read</button></xo-popover></div>
  <xo-stat label="Visits" value="48,210" delta="12.4" delta-label="vs last week" series="20,22,18,26,24,32,29"></xo-stat>
  <xo-chart type="bar" label="Visits per day" unit="k" data='[{"label":"Mon","value":12},{"label":"Tue","value":18},{"label":"Wed","value":9},{"label":"Thu","value":22},{"label":"Fri","value":16}]'></xo-chart>
</div>`,
})}
<p><code>&lt;xo-chart&gt;</code> draws bars or a line from data and always offers the same numbers as a table ("View as table"); the bars can be focused. <code>&lt;xo-popover&gt;</code> opens from the button before it and closes with Escape or a click outside; it stays inside the viewport.</p>

<h2 id="feedback">Feedback: progress, spinner, steps, avatars, one-time code, rename in place</h2>
${example({
  label: 'xo-progress, xo-spinner, xo-steps, xo-avatar, xo-otp, xo-inline-edit',
  preview: `
<div class="stack">
  <xo-progress value="62" label="Upload"></xo-progress>
  <xo-progress label="Working"></xo-progress>
  <div class="row-inline"><xo-spinner label="Loading"></xo-spinner><xo-spinner label="Loading" size="lg"></xo-spinner></div>
  <xo-steps current="1" label="Checkout"><span>Account</span><span>Plan</span><span>Payment</span></xo-steps>
  <div class="row-inline"><xo-avatar name="Mai Trần"></xo-avatar><xo-avatar name="Linh Phạm" status="ok"></xo-avatar>
    <xo-avatars max="2" label="Reviewers"><xo-avatar name="An Lê"></xo-avatar><xo-avatar name="Binh Vo"></xo-avatar><xo-avatar name="Chi Do"></xo-avatar></xo-avatars></div>
  <xo-otp name="code" length="6" label="Verification code"></xo-otp>
  <xo-inline-edit name="title" value="Greece Golden Visa" label="Title"></xo-inline-edit>
</div>`,
})}
<p>Without a <code>value</code>, <code>&lt;xo-progress&gt;</code> is indeterminate. <code>&lt;xo-steps&gt;</code> marks the current step with <code>aria-current="step"</code> and shows a check on done steps, so the state is not only a colour. In <code>&lt;xo-otp&gt;</code> typing moves forward, Backspace back and a paste is split across the boxes; <code>complete</code> fires when every box is filled. In <code>&lt;xo-inline-edit&gt;</code> Enter saves and Escape cancels.</p>

<h2 id="page">Page: image, theme toggle, command palette, cookie consent</h2>
${example({
  label: 'xo-image, xo-theme-toggle',
  preview: `
<div class="stack">
  <xo-image src="img/does-not-exist.png" alt="A picture that is not there" ratio="16/9" fallback="img/also-missing.png"></xo-image>
  <xo-theme-toggle></xo-theme-toggle>
</div>`,
})}
<p><code>&lt;xo-image&gt;</code> loads lazily, keeps its space and shows the alt text when the picture fails (here it does, on purpose). <code>&lt;xo-theme-toggle&gt;</code> sets <code>data-theme</code> on the page and remembers the choice; it is the same button as in this site's header.</p>
${tabs('Command palette and cookie consent', [['HTML', 'html', `
<xo-command shortcut="k" label="Search commands">
  <a href="/articles" data-group="Go to">Articles</a>
  <button data-group="Actions" data-value="new-article">New article</button>
</xo-command>

<xo-consent categories="analytics,marketing">
  <b>We use two cookies.</b> One keeps you signed in, one measures anonymous visits. You choose.
</xo-consent>
<button xo-consent-open>Cookie settings</button>`]])}
<p><code>&lt;xo-command&gt;</code> opens with Ctrl or Cmd plus K; its children are the commands, filtered as you type. <code>&lt;xo-consent&gt;</code> shows a bar until the visitor chooses, saves the choice and fires <code>xo-consent</code>. They are not run on this page because they cover it.</p>

<h2 id="overlays">Navigation and overlays: breadcrumb, tree, drawer</h2>
${example({
  label: 'xo-breadcrumb, xo-tree, xo-drawer',
  preview: `
<div class="stack">
  <xo-breadcrumb max="3" items='[{"label":"Home","href":"#overlays"},{"label":"Docs","href":"#overlays"},{"label":"Controls","href":"#overlays"},{"label":"Tree"}]'></xo-breadcrumb>
  <xo-tree label="Regions" multiple expanded="asia" data='[{"id":"asia","label":"Asia","children":[{"id":"vn","label":"Vietnam"},{"id":"jp","label":"Japan"}]},{"id":"eu","label":"Europe","children":[{"id":"fr","label":"France"}]}]'></xo-tree>
  <button xo-open="#filters-drawer">Open the drawer</button>
  <xo-drawer id="filters-drawer" heading="Filters" side="end" dismiss>
    <p>Choose what to show.</p>
    <button slot="footer" type="button" xo-close>Close</button>
  </xo-drawer>
</div>`,
})}
<p><code>&lt;xo-breadcrumb&gt;</code> marks the last item <code>aria-current="page"</code> and folds the middle into an "..." menu when <code>max</code> is set or the space is short. <code>&lt;xo-tree&gt;</code> follows the WAI-ARIA tree pattern: arrows, Home, End, <code>*</code> and type-ahead; with <code>multiple</code> a parent is checked, unchecked or mixed from its children. <code>&lt;xo-drawer&gt;</code> is a modal side sheet opened with <code>xo-open</code> like <code>&lt;xo-dialog&gt;</code>; Escape closes it and the focus returns to the button.</p>

<h2 id="messages">Messages: alert, skeleton</h2>
${example({
  label: 'xo-alert, xo-skeleton',
  preview: `
<div class="stack">
  <xo-alert kind="info" heading="Heads up">Changes are saved as you type.</xo-alert>
  <xo-alert kind="danger" heading="Payment failed" dismissible>Check your card and try again.</xo-alert>
  <xo-skeleton lines="3"></xo-skeleton>
  <xo-skeleton shape="circle" width="48" label=""></xo-skeleton>
</div>`,
})}
<p><code>&lt;xo-alert&gt;</code> is <code>role="status"</code>, or <code>role="alert"</code> for warning and danger (<code>live</code> overrides). <code>&lt;xo-skeleton&gt;</code> hides its shapes from screen readers and adds one visually hidden "Loading"; the shimmer stops under reduced motion.</p>

<h2 id="pick">Pick: color, rating</h2>
${example({
  label: 'xo-color, xo-rating',
  preview: `
<div class="stack">
  <xo-color name="brand" label="Brand color" value="#0b7285" swatches="#0b7285,#c92a2a,#2b8a3e,#f08c00"></xo-color>
  <xo-rating name="score" label="Your rating" value="3.5" half clearable></xo-rating>
</div>`,
})}
<p><code>&lt;xo-color&gt;</code> submits <code>#rrggbb</code> (<code>#rrggbbaa</code> with <code>alpha</code>); the hex field says what is wrong. <code>&lt;xo-rating&gt;</code> is a radio group with one native radio per star, so the arrow keys work.</p>

<h2>Reference</h2>
<p>Every attribute, property and event is in <a href="https://github.com/fpt-duongtx/xoong/blob/main/docs/controls.md">docs/controls.md</a> and in the editor hints of <code>xoong.html-data.json</code>.</p>`,
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'carousel.html', section: 'docs', group: 'Controls', nav: 'Carousel', title: 'Carousel', demo: true,
    description: 'Cards, banners, testimonials and galleries with scroll snap.',
    body: `
<h1>Carousel</h1>
<p><code>&lt;xo-carousel&gt;</code> is a row of slides, its children, that you move through. It is made on the platform: the slides sit in a scroll container with CSS scroll snap, so touch swiping, the wheel and momentum are the browser's own, and the buttons only ask it to scroll. It follows the WAI-ARIA carousel pattern, and a slide that is out of view cannot be reached with Tab. These are the forms it covers, one element each:</p>

<h2>Cards, several at a time</h2>
<p><code>items</code> sets how many are visible; set <code>--xo-carousel-items</code> in CSS to change it with the screen width. <code>counter</code> shows the position, and the arrows stop at the ends (or wrap with <code>loop</code>).</p>
${example({
  label: 'xo-carousel with cards',
  preview: `
<xo-carousel class="service-cards" label="Services" counter>
  <article class="card"><h3>Digestive check</h3><p>Advice on stomach, bowel and liver symptoms.</p><a href="#book">Book</a></article>
  <article class="card"><h3>Painless endoscopy</h3><p>Stomach and bowel, with sedation.</p><a href="#book">Book</a></article>
  <article class="card"><h3>H. pylori test</h3><p>A sample taken during the endoscopy.</p><a href="#book">Book</a></article>
  <article class="card"><h3>Abdominal ultrasound</h3><p>Done together with the doctor.</p><a href="#book">Book</a></article>
  <article class="card"><h3>Health packages</h3><p>Checks with offers.</p><a href="#book">Book</a></article>
</xo-carousel>`,
  extra: [['CSS', 'css', `
.service-cards { --xo-carousel-items: 1; }
@media (min-width: 40rem) { .service-cards { --xo-carousel-items: 2; } }
@media (min-width: 60rem) { .service-cards { --xo-carousel-items: 3; --xo-carousel-gap: 1.5rem; } }`]],
})}

<h2>A banner or testimonials, moving by itself</h2>
<p>One slide at a time with <code>dots</code> and <code>autoplay</code> (milliseconds). It adds a pause button, pauses while the pointer or the focus is inside, does not run under <code>prefers-reduced-motion</code>, and the slides are announced politely only when it is not moving.</p>
${example({
  label: 'xo-carousel as a banner',
  preview: `
<xo-carousel class="banner" label="What people say" dots autoplay="6000" loop>
  <blockquote><p>The form just worked: validation, errors and the draft came from the OpenAPI document.</p><footer>Ada, platform team</footer></blockquote>
  <blockquote><p>We deleted our table component and kept the markup.</p><footer>Grace, admin app</footer></blockquote>
  <blockquote><p>Strict CSP on day one, no exceptions to write.</p><footer>Barbara, security</footer></blockquote>
</xo-carousel>`,
})}

<h2>A gallery with thumbnails</h2>
<p>A slide with <code>data-thumb</code> gives its picture to the button that goes to it, in place of a dot. Keys on the picture area: Left and Right, Home and End.</p>
${example({
  label: 'xo-carousel as a gallery',
  preview: `
<xo-carousel label="Gallery" dots>
  <img src="img/gallery-1.svg" alt="Clay hills" data-thumb="img/gallery-1.svg">
  <img src="img/gallery-2.svg" alt="Green valley" data-thumb="img/gallery-2.svg">
  <img src="img/gallery-3.svg" alt="Night over the ridge" data-thumb="img/gallery-3.svg">
</xo-carousel>`,
})}

<h2>Slides from data</h2>
<p>The slides can come from the data layer: put <code>xo-each</code> on the slide. The carousel follows its children as they arrive and change.</p>
${example({
  label: 'xo-carousel with data',
  preview: `
<xo-view get="listPeople" p-limit="6">
  <xo-carousel class="service-cards" label="People" items="2" counter no-arrows>
    <article class="card" xo-each="items"><h3>{name}</h3><p>{email}</p><span class="badge">{role}</span></article>
  </xo-carousel>
</xo-view>`,
})}
<h2>Arrows at the sides</h2>
<p>The arrows, dots and counter are children of the carousel's controls row. To lay them out another way, make the row and the arrows' box transparent to layout (<code>display: contents</code>) and place each piece in the carousel's own grid. This is how this site draws them:</p>
${tabs('Layout recipe', [['CSS', 'css', `
xo-carousel { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; column-gap: 0.75rem; align-items: center; }
xo-carousel .xo-carousel-controls, xo-carousel .xo-carousel-nav { display: contents; }
xo-carousel .xo-carousel-track { grid-column: 2; grid-row: 1; }
xo-carousel .xo-carousel-prev { grid-column: 1; grid-row: 1; }
xo-carousel .xo-carousel-next { grid-column: 3; grid-row: 1; }
xo-carousel .xo-carousel-dots { grid-column: 2; grid-row: 2; justify-self: center; }
xo-carousel .xo-carousel-count { grid-column: 2; grid-row: 2; justify-self: end; }`]])}
<table class="props">
<thead><tr><th>API</th><th>What it does</th></tr></thead>
<tbody>
<tr><td><code>items</code></td><td>Slides visible at once (default 1; <code>1.15</code> lets the next one peek)</td></tr>
<tr><td><code>dots</code>, <code>counter</code>, <code>no-arrows</code></td><td>The position buttons (or thumbnails), "1 / 5", hide the arrows</td></tr>
<tr><td><code>loop</code>, <code>autoplay</code></td><td>Next at the end returns to the first; move on by itself every n milliseconds</td></tr>
<tr><td><code>index</code>, <code>count</code>, <code>next()</code>, <code>prev()</code>, <code>goTo(i)</code>, <code>play()</code>, <code>pause()</code></td><td>Control it from code; <code>index</code> is the first visible slide</td></tr>
<tr><td><code>xo-carousel-change</code></td><td>Fires with <code>{ index, count }</code></td></tr>
</tbody></table>
<p>Not included on purpose: crossfade and 3D styles, an endless loop made of cloned slides, and a continuously scrolling logo strip. They need a different mechanism than scroll snap, and the last two are bad for people who use a keyboard or a screen reader; a CSS animation does the logo strip well.</p>
`,
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'own-control.html', section: 'docs', group: 'Extend', nav: 'Your own control', title: 'Your own control',
    description: 'Build a form control on XoControl.',
    body: `
<h1>Your own control</h1>
<p>A control that takes part in forms extends <code>XoControl</code>. It gets a value, validity, <code>dirty</code>, <code>touched</code>, <code>name</code> and <code>disabled</code>, and talks to the form binder through <code>ElementInternals</code>. You only write the rendering and call <code>userInput()</code> when the person changes something.</p>
${tabs('XoControl', [['JavaScript', 'js', `
import { XoControl, define, html } from '@xoong/core';

class RatingStars extends XoControl {
  render() {
    return html\`\${[1, 2, 3, 4, 5].map((n) => html\`
      <button type="button" aria-pressed=\${() => String(this.value >= n)} @click=\${() => this.userInput(n)}>★</button>\`)}\`;
  }
}
define('rating-stars', RatingStars);`], ['HTML', 'html', `
<form xo-submit="updateReview">
  <rating-stars name="rating"></rating-stars>
  <button>Save</button>
</form>`]])}
<h2>Tie things to the element's life</h2>
<p><code>this.signal</code> is an <code>AbortSignal</code> that aborts when the element leaves the page: <code>addEventListener('resize', fn, { signal: this.signal })</code>, <code>fetch(url, { signal: this.signal })</code>, or a library's <code>destroy()</code> from an <code>abort</code> listener. To animate an element when it is first seen, put <code>xo-inview</code> on it and write the animation for <code>[data-inview]</code> in CSS (<code>xo-inview="toggle"</code> also removes it when the element leaves). Wrapping a vanilla library is the same pattern: see <a href="https://github.com/fpt-duongtx/xoong/blob/main/docs/widgets.md">docs/widgets.md</a>.</p>
`,
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'components.html', section: 'docs', group: 'Design', nav: 'Controls standard', title: 'Controls standard',
    description: 'One size scale, one focus ring and the same states for every control.',
    body: kit('components.html'),
  },
  {
    file: 'controls-demo.html', section: 'docs', group: 'Controls', nav: 'All controls', title: 'All controls', demo: true, richtext: true,
    description: 'Every control with realistic content, in one place.',
    body: kit('controls-demo.html').replace(/<xo-view get="listPeople">[\s\S]*?<\/xo-view>/, TABLE.trim()), // the kit holds the table as drawn (static rows); the page runs the real elements, so the view holds the markup that draws it
  },
  {
    file: 'overlays.html', section: 'docs', group: 'Overlays', nav: 'All overlays', title: 'Overlays and copy feedback',
    description: 'Menus, listboxes, tooltips, toasts and confirm dialogs, in both colour schemes.',
    body: kit('overlays.html'),
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'focus-audit.html', section: 'docs', group: 'Design', nav: 'Focus audit', title: 'Focus audit',
    description: 'How the keyboard focus indicator was measured against every surface, in both palettes and schemes.',
    body: kit('focus-audit.html'),
  },
  // ------------------------------------------------------------------------------------------------------------------------------
  iconsPage,
  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'demo.html', section: 'demo', group: 'Live demos', nav: 'All demos', title: 'Live demos', demo: true, richtext: true,
    description: 'A small admin screen built with xoong: a data table, an add dialog and bulk actions on a fake in-page API.',
    body: `
<h1>Live demos</h1>
<p class="lead">Three working examples to try in context. Each one is built only from the Mist kit and the xoong controls; the numbers in them are made up.</p>
<ul class="demo-pick">
  <li><a class="demo-card" href="live-admin.html"><span class="ic" data-ic="chart" aria-hidden="true"></span><strong>Admin app</strong><span>A full-page back office: dashboard, an articles table with sort, select and bulk actions, settings, notifications and a command palette on Ctrl or Cmd plus K.</span><em>Open the full-page demo <span class="ic" data-ic="external-link" aria-hidden="true"></span></em></a></li>
  <li><a class="demo-card" href="live-landing.html"><span class="ic" data-ic="globe" aria-hidden="true"></span><strong>Landing site</strong><span>A marketing page: hero, pricing with a monthly and yearly switch, testimonials, FAQ, a sign-up form with validation and a cookie consent bar.</span><em>Open the full-page demo <span class="ic" data-ic="external-link" aria-hidden="true"></span></em></a></li>
  <li><a class="demo-card" href="#people-admin"><span class="ic" data-ic="users" aria-hidden="true"></span><strong>People admin</strong><span>A data table, an add dialog and bulk actions on a fake API that lives in this page, with no application code. It is right below, with its code.</span><em>Jump to it <span class="ic" data-ic="arrow-down" aria-hidden="true"></span></em></a></li>
</ul>
<p>The two full pages have their own layout. A small bar at the bottom left of each one leads back to the docs and to the other demo.</p>

<h2>People admin</h2>
<p>A small people admin on the in-page API: sort, search, page, add someone, delete one or several. It is a table, a dialog with a generated form, and two buttons; there is no application code. Changes last until you reload.</p>
${example({
  label: 'People admin',
  preview: `
<xo-view get="listPeople">
  <p class="toolbar"><button xo-open="#add">Add person</button></p>
  <xo-table columns="name,email:E-mail,role,topics:Topics" sortable filters="name:Search by name" column-picker selectable page-size="5" export="people.csv" empty="Nobody here">
    <span slot="role" class="badge">{role}</span>
    <span slot="topics"><span class="badge" xo-each="topics">{.}</span></span>
    <button class="danger" xo-click="deletePerson" xo-confirm="Delete {name}?" xo-confirm-ok="Delete" xo-notice="Deleted">Delete</button>
    <button slot="bulk" class="danger" xo-click="deletePerson" xo-selected xo-confirm="Delete the ticked people?" xo-confirm-ok="Delete">Delete ticked</button>
  </xo-table>
</xo-view>
<xo-dialog id="add" heading="Add person">
  <xo-view><xo-form op="createPerson" submit="Add"><button type="button" xo-close>Cancel</button></xo-form></xo-view>
</xo-dialog>`,
  extra: [['main.js', 'js', { file: 'site/src/demo.js' }], ['api.js', 'js', { file: 'site/src/api.js' }]],
})}
<p>The <em>api.js</em> tab is the whole backend of this page. Replace <code>fetch: handle</code> with a <code>baseUrl</code> and the same markup talks to a real server.</p>`,
  },

  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: 'brand.html', section: 'brand', title: 'Brand kit',
    description: 'The identity of xoong: logo, colour, type and voice, with downloads.',
    body: kitWide('brand.html'),
  },

  // ------------------------------------------------------------------------------------------------------------------------------
  {
    file: '404.html', root: true, title: 'Page not found', script: 'not-found.js',
    description: 'This page went off the boil.',
    body: `
  <div class="lost"><div>
    <div class="big" aria-hidden="true"><span>4</span>${mark({ size: 128, steam: true })}<span>4</span></div>
    <h1>This page went off the boil</h1>
    <p>We could not find <span class="path" id="lost-path">this page</span>. It may have moved, or the link may be wrong.</p>
    <div class="actions"><a class="btn primary" href="index.html">Back to the kitchen</a><a class="btn" href="overview.html">Read the docs</a></div>
  </div></div>`,
  },
];
