// @ts-check
/**
 * Prerender a page with data: the same <xo-view> runtime that runs in the browser runs here, on a DOM from happy-dom, so
 * there is one implementation of the syntax, not two. The output is plain HTML that already shows the data. It is not
 * hydrated: every top-level <xo-view> keeps its original markup in a <template data-xo-template>, and in the browser the
 * view renders again from that template (same result, then live updates and actions work as usual).
 *
 *   const html = await renderPage(pageHtml, { operations, baseUrl: 'http://localhost:8080' });
 *
 * Render pages one after another: the DOM globals are process-wide, so calls are queued.
 * This is for build scripts. A server answering visitors uses `createRenderer` (renderer.js): each worker thread has its own DOM, so concurrent
 * requests never share globals, data or credentials (tested with 50 requests at once in test/concurrent.test.mjs).
 *
 * Two things to know: (1) the first render installs `window`, `document` and friends on `globalThis` for the rest of the process,
 * so libraries that detect a browser by `typeof window` will think they run in one: prerender in a build script or a
 * dedicated process, not inside a server that also runs such code. (2) A page whose API calls fail still renders (its
 * `$error` branches show); pass `failOnError: true`, or collect them with `onError`, to treat that as a failure.
 */

/** @type {Promise<{ configure: any }> | null} */
let booted = null;
let queue = Promise.resolve();

async function boot() {
  const { Window } = await import('happy-dom'); // loaded on the first render, so importing this package costs nothing in a process that only uses createRenderer
  const window = new Window({
    url: 'http://xoong.local/',
    settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, handleDisabledFileLoadingAsSuccess: true }, // scripts and styles of the page are not run or fetched here
  });
  const g = /** @type {any} */ (globalThis);
  for (const name of ['window', 'document', 'customElements', 'HTMLElement', 'Element', 'Node', 'DocumentFragment', 'Text', 'Comment', 'Event', 'CustomEvent', 'HTMLTemplateElement', 'DOMParser']) {
    if (name === 'window') g.window = window;
    else Object.defineProperty(g, name, { value: /** @type {any} */ (window)[name], configurable: true, writable: true });
  }
  Object.defineProperty(g, 'location', { get: () => window.location, configurable: true }); // p-id="?id" reads it
  await import('@xoong/data/view'); // registers <xo-view>
  await import('@xoong/ui'); // registers <xo-table>, <xo-form>, ...
  await import('@xoong/ui/router'); // a prerendered page must have its <xo-router> now, not after a lazy load
  const view = await import('@xoong/data/view');
  return /** @type {{ configure: any, setParamSource: (fn: ((name: string) => string | undefined) | null) => void }} */ ({ ...(await import('@xoong/data')), setParamSource: view.setParamSource });
}

/** Match a URL path against a pattern like `/products/:id` (a trailing `*` takes the rest). The values of the `:name` segments, or null when the path does not match. */
export function matchPath(pattern, pathname) {
  const want = pattern.split('/').filter(Boolean), have = pathname.split('/').filter(Boolean);
  /** @type {Record<string, string>} */ const out = {};
  for (let i = 0; i < want.length; i++) {
    if (want[i] === '*') return out;
    if (i >= have.length) return null;
    if (want[i].startsWith(':')) { try { out[want[i].slice(1)] = decodeURIComponent(have[i]); } catch { return null; } } else if (want[i] !== have[i]) return null;
  }
  return want.length === have.length ? out : null;
}

/** The operations as [method, regex, id] so a request path can be named by its operationId. */
function operationMatchers(operations) {
  return Object.values(operations?.operations ?? {}).map((o) => ({ id: o.id, method: String(o.method).toUpperCase(), regex: new RegExp(`^${String(o.path).split(/\{[^}]+\}/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+')}/?$`) }))
    .sort((a, b) => a.regex.source.split('[^/]+').length - b.regex.source.split('[^/]+').length); // the path with fewer parameters wins
}

/**
 * @typedef {{ operations: any, baseUrl?: string, fetch?: typeof fetch, headers?: () => Record<string,string>, timeoutMs?: number, url?: string, pattern?: string, params?: Record<string, string>, onError?: (e: any) => void, failOnError?: boolean, onShell?: (shell: string) => void }} RenderOptions
 * @typedef {{ html: string, status: number, tags: { method: string, path: string, operationId?: string }[], tail: string | null }} Rendered
 */

/**
 * @param {string} html                     the page
 * @param {RenderOptions} options
 *   `operations`: contents of .xoong/operations.json. `baseUrl`: where the API is reachable from the server.
 *   `pattern`: the path pattern of the page (`/products/:id`): `p-id=":id"` reads its values from the `url` (`params` gives them directly).
 * @returns {Promise<string>}
 */
export function renderPage(html, options) {
  return renderDocument(html, options).then((r) => r.html);
}

/**
 * Like `renderPage`, with what a server needs besides the HTML: the `status` the page should answer with (the primary view's 404 or 401), the `tags`
 * (every API read the views made, with its operationId) and, when `onShell` is given, the head of the page as soon as it is known (`tail` is then the rest).
 * @param {string} html @param {RenderOptions} options @returns {Promise<Rendered>}
 */
export function renderDocument(html, options) {
  const run = queue.then(() => render(html, options));
  queue = run.then(() => undefined, () => undefined);
  return run;
}

/** Which head element takes data from a view: its kind, or null. */
function headKind(el) {
  const tag = el.tagName;
  if (tag === 'TITLE') return 'title';
  if (tag === 'META') return 'meta';
  if (tag === 'LINK') return 'link';
  if (tag === 'SCRIPT' && /^application\/ld\+json$/i.test(el.getAttribute('type') ?? '')) return 'jsonld';
  return null;
}

// The `{path}` bindings of a JSON-LD template are wrapped in two private characters so the values can be found again in the answer and escaped as JSON strings.
// (The same path shape the view accepts; braces of the JSON itself are not bindings and stay as they are.)
const BIND = /^\.?[\p{L}_$@][\p{L}\p{N}_$@-]*(?:\.[\p{L}\p{N}_$@-]+|\[\d+\])*(?:\s*\|[^{}]*)?$/u;
const OPEN = '\uE000', CLOSE = '\uE001';
function markBindings(source) {
  const raw = source.split(/(\\?\{[^{}]+\})/);
  return raw.map((p, i) => (i % 2 === 1 && p[0] !== '\\' && BIND.test(p.slice(1, -1).trim()) && !(raw[i - 1].endsWith('{') && raw[i + 1].startsWith('}')) ? OPEN + p + CLOSE : p)).join('');
}
/** The JSON-LD text with each value escaped for a JSON string, parsed and written back small (and safe inside <script>), or null when it is not JSON. */
function jsonLd(text) {
  const filled = text.replace(new RegExp(`${OPEN}([\\s\\S]*?)${CLOSE}`, 'g'), (_, value) => JSON.stringify(value).slice(1, -1));
  try { return JSON.stringify(JSON.parse(filled)).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029'); } catch { return null; }
}
/** A canonical URL (and og:url, og:image) is absolute: a path is completed with the origin of the request. */
function absoluteUrl(value, base) {
  try { return new URL(value, base).href; } catch { return value; }
}

const escapeAttr = (v) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

async function render(html, { operations, baseUrl = '', fetch: fetchImpl, headers, timeoutMs = 10_000, url = 'http://xoong.local/', pattern, params, onError, failOnError = false, onShell }) {
  booted ??= boot();
  /** @type {any} */ let data;
  try { data = await booted; } catch (e) { booted = null; throw e; } // a failed boot (happy-dom missing) is not cached
  const failures = [];
  const tags = [];
  /** @type {any} */ (globalThis).window.happyDOM.setURL(url); // so p-id="?id" sees the request's query string
  const parsed = new /** @type {any} */ (globalThis).DOMParser().parseFromString(html, 'text/html');
  const own = pattern ?? parsed.head.querySelector('meta[name="xo-pattern"]')?.getAttribute('content')?.trim() ?? undefined; // the page's own URL pattern (ADR-0035); the caller's wins
  const routeParams = params ?? (own ? matchPath(own, new URL(url).pathname) ?? {} : null);
  data.setParamSource(routeParams ? (name) => routeParams[name] : null); // p-id=":id" without a router; an <xo-router> replaces it when it connects
  const matchers = operationMatchers(operations);
  const apiPath = new URL(baseUrl || '/', 'http://xoong.local').pathname.replace(/\/$/, '');
  const real = fetchImpl ?? ((u, i) => globalThis.fetch(u, i));
  const recording = (input, init) => { // every read a view makes is a tag of the page (ADR-0020)
    try {
      const method = String(init?.method ?? input?.method ?? 'GET').toUpperCase();
      const u = new URL(typeof input === 'string' ? input : input.url ?? String(input), new URL(baseUrl || 'http://xoong.local/', 'http://xoong.local'));
      if (method === 'GET') {
        const path = apiPath && u.pathname.startsWith(apiPath) ? u.pathname.slice(apiPath.length) || '/' : u.pathname;
        const tag = { method, path, operationId: matchers.find((m) => m.method === method && m.regex.test(path))?.id };
        if (!tags.some((t) => t.path === tag.path)) tags.push(tag);
      }
    } catch { /* an odd URL is not a tag */ }
    return real(input, init);
  };
  const client = data.configure({ api: operations, baseUrl, fetch: recording, headers, retry: 0, onError: (e) => { failures.push(e); onError?.(e); } });

  // Remember each top-level view's original markup before it renders.
  const views = [...parsed.body.querySelectorAll('xo-view')].filter((v) => !v.parentElement?.closest('xo-view'));
  views.forEach((v, i) => v.setAttribute('data-xo-ssr', String(i)));
  const originals = views.map((v) => v.innerHTML);
  // <title xo-from="view">, <meta xo-from="view" content="...">, <link rel="canonical" xo-from="view" href="..."> and <script type="application/ld+json" xo-from="view"> use the data of a view:
  // the text is drawn inside the view (hidden, not in its saved template) and read back.
  const fromHead = [...parsed.head.querySelectorAll('[xo-from]')].filter((el) => headKind(el));
  const heads = fromHead.map((el, i) => {
    const view = views.find((v) => v.getAttribute('id') === el.getAttribute('xo-from'));
    const kind = headKind(el);
    const source = kind === 'title' || kind === 'jsonld' ? el.textContent : el.getAttribute(kind === 'link' ? 'href' : 'content') ?? '';
    if (view) { const span = parsed.createElement('span'); span.hidden = true; span.setAttribute('data-xo-meta', String(i)); span.textContent = kind === 'jsonld' ? markBindings(source) : source; view.append(span); }
    return { el, view: view?.getAttribute('data-xo-ssr'), source, i, kind };
  });
  // The head of the page is known before the data is, unless the head itself needs data or a router sets the title: it can be sent at once.
  const shell = onShell && !fromHead.length && !parsed.querySelector('xo-router') ? headText(parsed) : null;
  if (shell) onShell?.(shell);

  const body = /** @type {any} */ (globalThis).document.body;
  body.innerHTML = parsed.body.innerHTML;
  try {
    const deadline = Date.now() + timeoutMs;
    for (let calm = 0; calm < 3;) { // wait until nothing is loading for a few turns
      await new Promise((r) => setTimeout(r, 0));
      calm = client.pending === 0 ? calm + 1 : 0;
      if (Date.now() > deadline) throw new Error(`xoong ssr: the page did not finish loading its data within ${timeoutMs} ms`);
    }
    const primary = body.querySelector('xo-view[data-xo-ssr][xo-primary]') ?? (views.length === 1 ? body.querySelector('xo-view[data-xo-ssr]') : null);
    const code = primary?.error?.status;
    const status = code === 404 || code === 401 ? code : 200; // other failures show the view's $error branch and the page still answers 200
    for (const m of heads) { // resolve the metadata of the head
      const text = m.view != null ? body.querySelector(`xo-view[data-xo-ssr="${m.view}"]`)?.querySelector(`[data-xo-meta="${m.i}"]`)?.textContent : undefined;
      const failed = m.view == null || body.querySelector(`xo-view[data-xo-ssr="${m.view}"]`)?.error || text === undefined;
      if (m.kind === 'jsonld') { // structured data: a value is JSON-escaped where it lands, and a document that does not parse is left out rather than sent broken
        const json = failed ? null : jsonLd(text);
        if (json === null) m.el.remove(); else { m.el.setAttribute('data-xo-source', m.source); m.el.textContent = json; }
        continue;
      }
      const value = (failed ? m.source.replace(/\{[^}]*\}/g, '') : text).replace(/\s+/g, ' ').trim();
      const claims = m.kind === 'link' || (m.kind === 'meta' && (m.el.getAttribute('name') === 'robots' || /^og:/.test(m.el.getAttribute('property') ?? '')));
      if (claims && (failed || !value)) { m.el.remove(); continue; } // a canonical, an og:* or a robots built from nothing would say something wrong: it is left out
      m.el.setAttribute('data-xo-source', m.source);
      if (m.kind === 'title') m.el.textContent = value;
      else if (m.kind === 'link') m.el.setAttribute('href', absoluteUrl(value, url));
      else m.el.setAttribute('content', /^og:(url|image)$/.test(m.el.getAttribute('property') ?? '') && value.startsWith('/') ? absoluteUrl(value, url) : value); // a shared link needs the full address
    }
    if (status !== 200 && !parsed.head.querySelector('meta[name="robots"]')) { // an error page is not for the index; its links are still followed
      const robots = parsed.createElement('meta'); robots.setAttribute('name', 'robots'); robots.setAttribute('content', 'noindex,follow'); parsed.head.append(robots);
    }
    body.querySelectorAll('[data-xo-meta]').forEach((n) => n.remove());
    if (failOnError && failures.length) throw Object.assign(new Error(`xoong ssr: ${failures.length} API call(s) failed: ${failures.map((e) => e.operation ?? e.message).join(', ')}`), { errors: failures });
    originals.forEach((markup, i) => {
      const view = body.querySelector(`xo-view[data-xo-ssr="${i}"]`);
      if (!view) return;
      view.removeAttribute('data-xo-ssr');
      const tpl = parsed.createElement('template');
      tpl.setAttribute('data-xo-template', '');
      tpl.innerHTML = markup;
      view.prepend(tpl);
    });
    const live = /** @type {any} */ (globalThis).document; // a router (or anything else) may have set the title and description
    if (live.title && live.title !== parsed.title) parsed.title = live.title;
    const description = live.head.querySelector('meta[name="description"]')?.getAttribute('content');
    if (description !== undefined && description !== null) {
      let meta = parsed.head.querySelector('meta[name="description"]');
      if (!meta) { meta = parsed.createElement('meta'); meta.setAttribute('name', 'description'); parsed.head.append(meta); }
      meta.setAttribute('content', description);
    }
    const head = headText(parsed);
    return { html: head + bodyText(parsed, body.innerHTML), status, tags, tail: shell && head === shell ? bodyText(parsed, body.innerHTML) : null };
  } finally {
    body.innerHTML = ''; // disconnect the views so nothing keeps running
  }
}

const attrsOf = (el) => [...el.attributes].map((a) => ` ${a.name}="${escapeAttr(a.value)}"`).join('');
const headText = (parsed) => `<!doctype html>\n<html${attrsOf(parsed.documentElement)}>\n<head>${parsed.head.innerHTML}</head>\n`;
const bodyText = (parsed, bodyHtml) => `<body${attrsOf(parsed.body)}>${bodyHtml}</body>\n</html>\n`;
