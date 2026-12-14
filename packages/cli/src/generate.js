// @ts-check
/**
 * `xoong generate` (ADR-0028): plain HTML screens (list, detail, new, edit) for each resource of the contract, and the router that joins them.
 * The document is read the way `xoong sync` reads it (loadSource + analyze with the hints), so there is no second reader of OpenAPI.
 * Only existing syntax is written; the files belong to the project afterwards and are never overwritten without `force`.
 */
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { analyze, collectProps, runtimeTable } from './openapi.js';
import { loadSource, readHints } from './commands.js';
import { checkHtml, checkRouteFile } from './check.js';

const SIMPLE = new Set(['string', 'integer', 'number', 'boolean']);
const FORMATS = { 'date-time': 'datetime', date: 'date', time: 'time' };
const refName = (/** @type {string} */ r) => r.slice(r.lastIndexOf('/') + 1);
const esc = (/** @type {any} */ s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
/** `createdAt` is "Created at", `first_name` is "First name": the same words `<xo-table>` and `<xo-form>` use. */
export const words = (/** @type {string} */ name) => String(name).replace(/[_-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().replace(/^./, (c) => c.toUpperCase());
/** `users` is "user", `categories` is "category": only for the sentences of the screens ("New user"). */
const singular = (/** @type {string} */ w) => (/ies$/.test(w) ? w.slice(0, -3) + 'y' : /(ss|us)$/.test(w) ? w : /(x|ch|sh|ss)es$/.test(w) ? w.slice(0, -2) : w.replace(/s$/, ''));
const isParam = (/** @type {string} */ seg) => /^\{[^}]+\}$/.test(seg);

/**
 * @typedef {{ name: string, label: string, format?: string }} Field
 * @typedef {{ id: string, method: string, path: string, security?: any }} Op
 * @typedef {{ slug: string, title: string, one: string, path: string, list: Op, of: string, query: string[], total: boolean, fields: Field[],
 *   create?: Op, read?: Op, update?: Op, remove?: Op, param?: string, actions: { op: Op, word: string }[], children: { res: Resource, param: string }[], parent?: Resource }} Resource
 */

/** The schema a list answers with, and where the array is: `.` for an array, else the property that holds it. */
function listShape(okSchema, schemas) {
  const deref = (s) => (s?.$ref ? schemas[refName(s.$ref)] : s);
  const root = deref(okSchema);
  if (!root) return null;
  if (root.type === 'array') return { of: '.', item: root.items, total: false };
  const props = collectProps(root, schemas);
  const arrays = Object.entries(props).filter(([, v]) => deref(v)?.type === 'array' && deref(deref(v).items)?.type !== 'string');
  if (arrays.length !== 1) return null;
  const [key, v] = arrays[0];
  return { of: key, item: deref(v).items, total: 'total' in props };
}

/** Simple fields of the item schema, in schema order; the id and secrets are left out of the columns, not of the detail. */
function fieldsOf(item, schemas) {
  const props = collectProps(item, schemas);
  /** @type {Field[]} */ const out = [];
  for (const [name, raw] of Object.entries(props)) {
    const s = raw?.$ref ? schemas[refName(raw.$ref)] : raw;
    const type = Array.isArray(s?.type) ? s.type.find((t) => t !== 'null') : s?.type;
    if (!s || !SIMPLE.has(type) || s.writeOnly || s.format === 'password') continue;
    out.push({ name, label: words(name), ...(FORMATS[s.format] ? { format: FORMATS[s.format] } : {}) });
  }
  return out;
}

/**
 * The resources of an analysed document: a collection path with a list operation, and the operations on its items.
 * @param {any} a the result of `analyze`
 * @returns {{ resources: Resource[], notDrawn: Op[] }}
 */
export function findResources(a) {
  const ops = /** @type {[string, any][]} */ (Object.entries(a.operations));
  /** @type {Map<string, Resource>} */ const byPath = new Map();
  const used = new Set();
  for (const [id, op] of ops) {
    if (op.method !== 'GET' || isParam(op.path.split('/').pop() ?? '')) continue;
    const shape = listShape(op._types?.okSchema, a.schemas);
    if (!shape) continue;
    const fields = fieldsOf(shape.item, a.schemas);
    if (!fields.length) continue;
    const segs = op.path.split('/').filter(Boolean);
    const slug = segs[segs.length - 1].toLowerCase().replace(/[^a-z0-9]+/g, '-');
    byPath.set(op.path, { slug, title: words(slug), one: singular(words(slug).toLowerCase()), path: op.path, list: { id, method: op.method, path: op.path, security: op.security }, of: shape.of,
      query: op.query ?? [], total: shape.total, fields, actions: [], children: [] });
    used.add(id);
  }
  const ref = (id, op) => ({ id, method: op.method, path: op.path, security: op.security });
  for (const res of byPath.values()) {
    for (const [id, op] of ops) {
      if (used.has(id)) continue;
      const rest = op.path.startsWith(res.path + '/') ? op.path.slice(res.path.length + 1).split('/') : op.path === res.path ? [] : null;
      if (!rest) continue;
      if (rest.length === 0 && op.method === 'POST') { res.create = ref(id, op); used.add(id); continue; }
      if (rest.length < 1 || !isParam(rest[0])) continue;
      const param = rest[0].slice(1, -1);
      if (res.param && res.param !== param) continue;
      if (rest.length === 1) {
        const slot = op.method === 'GET' ? 'read' : op.method === 'DELETE' ? 'remove' : op.method === 'PATCH' || (op.method === 'PUT' && !res.update) ? 'update' : null;
        if (!slot || (res[slot] && !(slot === 'update' && op.method === 'PATCH'))) continue;
        res[slot] = ref(id, op); res.param = param; used.add(id);
      } else if (rest.length === 2 && op.method === 'POST' && !isParam(rest[1])) {
        res.actions.push({ op: ref(id, op), word: rest[1] }); res.param = param; used.add(id);
      }
    }
  }
  // a collection under an item (/users/{id}/keys) is a table on the parent's detail screen
  for (const res of byPath.values()) {
    for (const parent of byPath.values()) {
      if (parent === res || !parent.param || !parent.read) continue;
      const prefix = `${parent.path}/{${parent.param}}/`;
      if (res.path.startsWith(prefix) && !res.path.slice(prefix.length).includes('/')) { parent.children.push({ res, param: parent.param }); res.parent = parent; }
    }
  }
  // a collection whose path has a parameter is drawn only on its parent's detail screen: on its own it would have no value for the parameter
  const resources = [...byPath.values()].filter((r) => !r.parent && !r.path.includes('{'));
  const orphans = new Set([...byPath.values()].filter((r) => !r.parent && r.path.includes('{')).flatMap((r) => [r.list, r.create, r.read, r.update, r.remove, ...r.actions.map((x) => x.op)]).filter(Boolean).map((o) => /** @type {Op} */ (o).id));
  for (const id of orphans) used.delete(id);
  const slugs = new Map();
  for (const r of resources) slugs.set(r.slug, (slugs.get(r.slug) ?? 0) + 1);
  for (const r of resources) if ((slugs.get(r.slug) ?? 0) > 1) r.slug = r.path.split('/').filter((s) => s && !isParam(s)).join('-').toLowerCase().replace(/[^a-z0-9-]+/g, '-');
  const notDrawn = ops.filter(([id]) => !used.has(id)).map(([id, op]) => ref(id, op));
  return { resources, notDrawn };
}

const call = (/** @type {Op} */ op) => `${op.method} ${op.path}`;
const can = (/** @type {Op | undefined} */ op) => (op?.security ? ' xo-can' : '');
const route = (/** @type {Resource} */ r, /** @type {string} */ rest = '') => `/${r.slug}${rest}`;
const cell = (/** @type {Field} */ f) => (f.format ? `{${f.name} | ${f.format}}` : `{${f.name}}`);
const columnsOf = (/** @type {Resource} */ r) => r.fields.filter((f) => f.name !== r.param && f.name !== 'id').slice(0, 5)
  .map((f) => (f.format ? `${f.name}:${f.label}:${f.format}` : f.name)).join(',');
const loading = (indent) => `${indent}<p xo-if="$loading">Loading…</p>\n${indent}<p xo-if="$error" class="xo-error" role="alert">{$error.code}: {$error.detail}</p>`;

/** The `<xo-table>` of a list, with its row actions. `link` is the path of a row's detail screen (with `{param}`), when there is one. */
function table(/** @type {Resource} */ r, /** @type {string} */ indent, /** @type {string | undefined} */ link) {
  const attrs = [r.of !== '.' && r.of !== 'items' ? ` of="${esc(r.of)}"` : '', ` columns="${esc(columnsOf(r))}"`,
    r.query.includes('sort') ? ' sortable' : '', r.total && r.query.includes('limit') && r.query.includes('offset') ? ' page-size="25"' : '',
    r.query.includes('q') ? ' filters="q:Search"' : '', ` empty="No ${esc(r.title.toLowerCase())} yet"`].join('');
  const rows = [];
  if (link && r.read) rows.push(`<a href="${link}">Open</a>`);
  if (link && r.update) rows.push(`<a href="${link}/edit"${can(r.update)}>Edit</a>`);
  if (r.remove) rows.push(`<button xo-click="${esc(call(r.remove))}" xo-confirm="Delete this ${esc(r.one)}?" xo-confirm-kind="danger" class="danger"${can(r.remove)}>Delete</button>`);
  const inner = rows.map((x) => `${indent}  ${x}\n`).join('');
  return `${indent}<xo-table${attrs}>\n${inner}${indent}</xo-table>`;
}

/** The four screens of a resource, as route files: { 'screens/users/list.html': '...' }. */
export function screensOf(/** @type {Resource} */ r) {
  /** @type {Record<string, string>} */ const files = {};
  const dir = `screens/${r.slug}`;
  const p = r.param ?? 'id';
  const detail = r.read ? route(r, `/{${p}}`) : undefined;
  files[`${dir}/list.html`] = [
    `<h1>${esc(r.title)}</h1>`,
    ...(r.create ? [`<p><a href="${route(r, '/new')}" class="xo-button"${can(r.create)}>New ${esc(r.one)}</a></p>`] : []),
    `<xo-view get="${esc(r.list.id)}">`, loading('  '), table(r, '  ', detail), '</xo-view>', '',
  ].join('\n');
  if (r.read) {
    const actions = [
      ...(r.update ? [`<a href="${route(r, `/{${p}}/edit`)}" class="xo-button"${can(r.update)}>Edit</a>`] : []),
      ...r.actions.map(({ op, word }) => `<button xo-click="${esc(call(op))}" xo-notice="${esc(words(word))}: done"${can(op)}>${esc(words(word))}</button>`),
      ...(r.remove ? [`<button xo-click="${esc(call(r.remove))}" xo-confirm="Delete this ${esc(r.one)}?" xo-confirm-kind="danger" xo-then="${route(r)}" class="danger"${can(r.remove)}>Delete</button>`] : []),
    ];
    const children = r.children.map(({ res, param }) => [
      `  <h2>${esc(res.title)}</h2>`,
      `  <xo-view get="${esc(res.list.id)}" p-${esc(param)}=":${esc(p)}">`, loading('    '), table(res, '    ', undefined), '  </xo-view>',
    ].join('\n'));
    files[`${dir}/detail.html`] = [
      `<p><a href="${route(r)}">${esc(r.title)}</a></p>`,
      `<xo-view get="${esc(r.read.id)}" p-${esc(p)}=":${esc(p)}">`, loading('  '),
      (() => { const named = r.fields.find((f) => /^(name|title|label|email)$/.test(f.name))?.name; return named ? `  <h1>{${esc(named)}}</h1>` : `  <h1>${esc(words(r.one))} {${esc(p)}}</h1>`; })(),
      '  <dl>', ...r.fields.map((f) => `    <dt>${esc(f.label)}</dt><dd>${cell(f)}</dd>`), '  </dl>',
      ...(actions.length ? ['  <p>', ...actions.map((x) => `    ${x}`), '  </p>'] : []),
      '</xo-view>', ...children, '',
    ].join('\n');
  }
  if (r.create) files[`${dir}/new.html`] = [
    `<p><a href="${route(r)}">${esc(r.title)}</a></p>`, `<h1>New ${esc(r.one)}</h1>`,
    '<xo-view>', `  <xo-form op="${esc(call(r.create))}" submit="Create" xo-then="${r.read ? route(r, `/{${p}}`) : route(r)}" xo-notice="${esc(words(r.one))} created"></xo-form>`, '</xo-view>', '',
  ].join('\n');
  if (r.update && r.read) files[`${dir}/edit.html`] = [
    `<p><a href="${route(r, `/{${p}}`)}">Back</a></p>`, `<h1>Edit ${esc(r.one)}</h1>`,
    `<xo-view get="${esc(r.read.id)}" p-${esc(p)}=":${esc(p)}">`, loading('  '),
    `  <xo-form op="${esc(call(r.update))}" submit="Save" xo-then="${route(r, `/{${p}}`)}" xo-notice="Saved"></xo-form>`, '</xo-view>', '',
  ].join('\n');
  return files;
}

/** The route templates of a resource, in the order the router needs none (static segments beat parameters). */
export function routesOf(/** @type {Resource} */ r, /** @type {string} */ indent = '    ') {
  const auth = r.list.security ? ' auth="required"' : '';
  const p = r.param ?? 'id';
  const line = (path, title, file) => `${indent}<template xo-route="${path}" layout="shell" title="${esc(title)}"${auth} src="/screens/${r.slug}/${file}.html"></template>`;
  return [
    line(route(r), r.title, 'list'),
    ...(r.create ? [line(route(r, '/new'), `New ${r.one}`, 'new')] : []),
    ...(r.read ? [line(route(r, `/:${p}`), words(r.one), 'detail')] : []),
    ...(r.update && r.read ? [line(route(r, `/:${p}/edit`), `Edit ${r.one}`, 'edit')] : []),
  ];
}

const navLink = (/** @type {Resource} */ r) => `<a href="${route(r)}"${can(r.list)}>${esc(r.title)}</a>`;

/** A whole `index.html` with the router, for a project that has none. */
export function indexHtml(/** @type {Resource[]} */ resources, /** @type {{ title: string, login?: string, script?: string }} */ { title, login, script = '/src/main.ts' }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)}</title>
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="/@xoong/ui/src/xoong.css">
  <link rel="stylesheet" href="/src/app.css">
  <script type="module" src="${esc(script)}"></script>
</head>
<body class="xo-admin">
  <xo-router>
    <template xo-layout="shell">
      <header><strong>${esc(title)}</strong></header>
      <nav aria-label="Main">
${resources.map((r) => `        ${navLink(r)}`).join('\n')}
      </nav>
      <main xo-outlet></main>
    </template>
    <template xo-route="/" layout="shell" title="${esc(title)}">
      <h1>${esc(title)}</h1>
      <ul>
${resources.map((r) => `        <li>${navLink(r)}</li>`).join('\n')}
      </ul>
    </template>
${resources.flatMap((r) => routesOf(r)).join('\n')}
${login ? `    <template xo-route="/login" title="Sign in" auth="none">
      <h1>Sign in</h1>
      <xo-view><xo-form op="${esc(login)}" submit="Sign in"></xo-form></xo-view>
    </template>\n` : ''}    <template xo-route="*" layout="shell" title="Not found"><h1>Not found</h1><p><a href="/">Home</a></p></template>
  </xo-router>
</body>
</html>
`;
}

/** Add what is missing to an existing page: routes before `</xo-router>`, nav links at the end of the first `<nav>` of a layout. */
export function addToIndex(/** @type {string} */ html, /** @type {Resource[]} */ resources) {
  /** @type {string[]} */ const notes = [];
  let out = html;
  const routes = resources.flatMap((r) => routesOf(r)).filter((line) => !out.includes(/xo-route="([^"]+)"/.exec(line)?.[0] ?? '\u0000'));
  const close = out.lastIndexOf('</xo-router>');
  if (routes.length) {
    if (close < 0) notes.push(`index.html has no <xo-router>: add one with these routes:\n${routes.join('\n')}`);
    else { const at = out.lastIndexOf('\n', close) + 1; out = out.slice(0, at) + routes.join('\n') + '\n' + out.slice(at); }
  }
  const links = resources.filter((r) => !new RegExp(`href="${route(r)}"`).test(out)).map(navLink);
  if (links.length) {
    const layout = /<template[^>]*xo-layout[^>]*>[\s\S]*?<\/nav>/.exec(out);
    if (!layout) notes.push(`index.html has no <nav> in an xo-layout: add these links:\n${links.join('\n')}`);
    else { const at = layout.index + layout[0].length - '</nav>'.length; const pad = /\n([ \t]*)<\/nav>$/.exec(layout[0])?.[1] ?? ''; out = out.slice(0, at).replace(/[ \t]*$/, '') + links.map((l) => `${pad}  ${l}\n`).join('') + pad + out.slice(at); }
  }
  return { html: out, notes };
}

const exists = (/** @type {string} */ f) => access(f).then(() => true, () => false);

/**
 * Plan (and write, unless `dry`) the screens of a document.
 * @param {string} source an OpenAPI document (or any format `xoong sync` converts)
 * @param {{ dir?: string, hints?: string | object, only?: string[], dry?: boolean, force?: boolean, title?: string, format?: string, origin?: string, protoPath?: string[] }} [options]
 */
export async function generate(source, { dir = '.', hints, only = [], dry = false, force = false, title, format, origin, protoPath } = {}) {
  const hintObject = typeof hints === 'string' ? await readHints(hints) : hints;
  const { document, problems } = await loadSource(source, { format, origin, protoPath, hints: hintObject });
  if (!document) throw new Error(`xoong generate: ${problems[0].message}. ${problems[0].fix}`);
  const a = analyze(document, { hints: hintObject });
  const contract = runtimeTable(a);
  const found = findResources(a);
  const unknown = only.filter((s) => !found.resources.some((r) => r.slug === s));
  if (unknown.length) throw new Error(`xoong generate: no resource named ${unknown.join(', ')}. The document has: ${found.resources.map((r) => r.slug).join(', ') || 'none'}`);
  const resources = only.length ? found.resources.filter((r) => only.includes(r.slug)) : found.resources;
  /** @type {{ path: string, content: string, action: 'write' | 'skip' | 'update' }[]} */ const files = [];
  for (const r of resources) for (const [path, content] of Object.entries(screensOf(r))) files.push({ path, content, action: !force && (await exists(join(dir, path))) ? 'skip' : 'write' });
  /** @type {string[]} */ const notes = [];
  const indexPath = join(dir, 'index.html');
  const login = a.auth?.login && contract.operations[a.auth.login] ? a.auth.login : undefined;
  if (!(await exists(indexPath)) || (force && !only.length)) files.push({ path: 'index.html', content: indexHtml(resources, { title: title ?? document.info?.title ?? 'App', login }), action: 'write' });
  else {
    const before = await readFile(indexPath, 'utf8');
    const { html, notes: n } = addToIndex(before, resources);
    notes.push(...n);
    if (html !== before) files.push({ path: 'index.html', content: html, action: 'update' });
  }
  // the routes are addresses of their own: the dev server must answer them with index.html (a reload, a shared link)
  const config = await readFile(join(dir, 'xoong.config.json'), 'utf8').then(JSON.parse, () => null);
  if (resources.length && config?.spa !== true) notes.push('xoong.config.json: set "spa": true, so `xoong dev` answers a route address such as /' + resources[0].slug + ' with index.html (reloads and shared links)');
  // every file written must pass `xoong check`: a finding here is a bug of the generator, reported rather than hidden
  const routeOf = new Map(resources.flatMap((r) => routesOf(r).map((line) => [/src="\/([^"]+)"/.exec(line)?.[1], { route: /xo-route="([^"]+)"/.exec(line)?.[1] ?? '/', auth: r.list.security ? 'required' : '' }])));
  const findings = files.filter((f) => f.action !== 'skip').flatMap((f) => {
    const where = routeOf.get(f.path);
    return (where ? checkRouteFile(f.content, contract, f.path, where) : checkHtml(f.content, contract, f.path)).filter((x) => x.level === 'error');
  });
  if (!dry) for (const f of files) if (f.action !== 'skip') { await mkdir(dirname(join(dir, f.path)), { recursive: true }); await writeFile(join(dir, f.path), f.content); }
  return { resources: resources.map((r) => ({ slug: r.slug, path: r.path, screens: Object.keys(screensOf(r)), auth: !!r.list.security })), files, notes, notDrawn: found.notDrawn, findings, written: !dry };
}
