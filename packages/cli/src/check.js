// @ts-check
/**
 * `xoong check`: static checks for HTML screens against the synced operations table.
 * Every finding has a stable code, a location and a fix, in the same shape as `xoong doctor`.
 *
 *   XO201 unknown operation (with the closest match)
 *   XO202 xo-click calls a GET operation (reads belong on <xo-view get>)
 *   XO203 <xo-view get> uses an operation that is not GET
 *   XO210 <xo-view get> path parameter has no p-<name> attribute
 *   XO220 xo-submit is not on a <form>
 *   XO222 <form xo-submit> outside an <xo-view> (it never binds)
 *   XO221 empty xo-each / xo-if / xo-body expression
 *   XO230 unknown xo-* attribute or element (with the closest match)
 *   XO243 <img src="{path}"> inside an <xo-view> (the browser requests the literal text before binding)
 *   XO242 <xo-image> without an alt attribute (alt="" is a decorative image)
 *   XO240 button/link triggered by xo-click has no accessible name
 *   XO241 xo-click on a non-interactive element (not reachable by keyboard)
 *   XO250 <xo-table sortable|page-size> but the view's operation lacks the query parameters (sort | limit, offset)
 *   XO204 client.load/query on a non-GET operation, or client.mutate/stream on a GET (JavaScript and TypeScript files)
 *   XO254 xo-selected not on an xo-click element, or xo-select not on a checkbox
 *   XO255 <xo-form op> operation has no request schema (multipart) and required body fields the flat generator cannot draw: the form cannot succeed
 *   XO260 route path missing, not starting with "/", or declared twice
 *   XO261 layout="x" names a layout the router does not declare
 *   XO262 a layout template without an xo-outlet
 *   XO263 p-x=":name" outside a route and a <meta name="xo-pattern">, or naming a parameter the route or pattern does not have
 *   XO265 xo-from names an id that no <xo-view> in the file has, or sits on an element other than <title>, <meta>, <link> and <script type="application/ld+json"> in <head>
 *   XO264 <meta name="xo-pattern"> that does not start with "/", or on a page with an <xo-router> (the router's routes win), or declared twice
 *   XO256 <xo-table export> but the view's list operation has no limit/offset query parameters: only the loaded page can be exported
 *   XO257 an export hint (or <xo-table export>) names an operation that is not in the document or does not answer text/csv (also reported while reading the hints)
 *   XO253 <xo-table filters="f"> but the view's operation has no query parameter "f"
 *   XO251 <xo-table> outside an <xo-view get>
 *   XO252 <xo-form op> operation has no simple request fields to generate a form from
 *   XO270 an attribute that does nothing without another on the same element: xo-then, xo-notice, xo-confirm, xo-body, xo-optimistic, xo-with, xo-keep without xo-click/xo-submit, xo-confirm-* without xo-confirm, <xo-dialog size> without heading
 *   XO271 an attribute that takes one of a fixed set of values (xo-confirm-kind, <xo-dialog size>, ...) has another value
 *   XO272 a malformed value: a `field=value` list (xo-with, xo-optimistic), xo-param, xo-move or xo-select
 *   XO273 xo-open names an element that is not an <xo-dialog> or <xo-drawer> (or none in this file), or xo-close is outside one
 *   XO274 xo-with / xo-selected names a field the request body of the operation does not have
 *   XO275 xo-param sets a parameter the view's operation does not take (it will not filter the data)
 *   XO276 an attribute outside the element that gives it meaning (xo-route/xo-layout off a router template, xo-tab, xo-menu-trigger, xo-guard, the array buttons)
 *   XO277 <xo-form>, xo-click, xo-param or xo-refresh outside an <xo-view>: nothing handles it, and nothing says so at run time
 *   XO278 xo-each (the first of a view) does not match the response of the view's operation: an array is repeated with ".", an object's array field by its name
 *   XO279 {...} in an attribute holds an expression (`hidden="{!flag}"`), not a path: it stays as written
 *   XO281 xo-use="name" (a fixed name) with no <template xo-define="name"> in the file and nothing inside to show instead
 *   XO282 xo-define not on a <template>, or the same template name defined twice in one file
 *   XO280 a form that edits a record ({id} in its operation) inside an <xo-view> that has no get and no p-id: nested around the form, that view has neither the record nor the id
 *   (XO250 and XO251 apply to <xo-pager> as they do to <xo-table>)
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { excluder } from './exclude.js';
import { join, extname, relative, dirname, resolve } from 'node:path';
import { parse } from 'parse5';
import { nearest } from '@xoong/core/closest';
import { XO_ATTRIBUTES, XO_ELEMENTS, XO_UI_ATTRIBUTES, XO_UI_ELEMENTS, XO_LAYOUT_ELEMENTS, XO_CONTROL_ATTRIBUTES, XO_CONTROL_ELEMENTS, XO_CORE_ATTRIBUTES } from '@xoong/core/syntax';
import { VALUE_SETS } from './html-data.js';

const ATTRS = new Set([...XO_ATTRIBUTES, ...XO_UI_ATTRIBUTES, ...XO_CONTROL_ATTRIBUTES, ...XO_CORE_ATTRIBUTES]);
const TAGS = new Set([...XO_ELEMENTS, ...XO_UI_ELEMENTS, ...XO_LAYOUT_ELEMENTS, ...XO_CONTROL_ELEMENTS]);
const INTERACTIVE = new Set(['button', 'a', 'input', 'select', 'textarea', 'summary']);
/** Attributes that tune an action: they do nothing unless xo-click or xo-submit is on the same element. */
const NEEDS_ACTION = ['xo-then', 'xo-notice', 'xo-confirm', 'xo-body', 'xo-optimistic'];
const CONFIRM_DETAILS = ['xo-confirm-title', 'xo-confirm-ok', 'xo-confirm-cancel', 'xo-confirm-kind'];
/** A value is required (an empty one is a mistake). `xo-keep`, `xo-close`, `xo-selected` and the like are fine without one. */
const NEEDS_VALUE = ['xo-each', 'xo-if', 'xo-use', 'xo-define', 'xo-body', 'xo-then', 'xo-confirm', 'xo-with', 'xo-optimistic', 'xo-open', 'xo-add', 'xo-remove', 'xo-move', 'xo-drag'];
/** Values the runtime also accepts, but the documentation does not offer. */
const VALUE_ALIASES = { 'xo-confirm-kind': ['error'] };

/** @typedef {{ level: 'error'|'warn', code: string, file: string, line: number, column: number, message: string, fix: string }} Finding */

/** @param {{ operations: Record<string, any> }} table */
function operationIndex(table) {
  const byRef = new Map();
  for (const op of Object.values(table.operations)) {
    byRef.set(op.id, op);
    byRef.set(`${op.method} ${op.path}`, op);
  }
  return byRef;
}

/**
 * The shape of an operation's response in a few words, for an assistant that has to write `xo-each`: "Post[]" (the response is an array: xo-each="."),
 * "{ items: User[], total: number }" (an object: xo-each="items"), "User" (one record). Empty when the response is unknown or empty.
 * @param {any} node the `response` of an operation in operations.json
 * @returns {string}
 */
export function describeResponse(node, depth = 0) {
  if (!node || typeof node !== 'object') return '';
  if (node.t === 'entity') return String(node.name ?? 'record');
  if (node.t === 'array') return `${describeResponse(node.items, depth + 1) || 'item'}[]`;
  if (node.t === 'object') {
    const entries = Object.entries(node.props ?? {});
    if (!entries.length || depth > 1) return 'object';
    return `{ ${entries.slice(0, 8).map(([k, v]) => `${k}: ${describeResponse(v, depth + 1) || 'any'}`).join(', ')}${entries.length > 8 ? ', ...' : ''} }`;
  }
  return typeof node.t === 'string' ? node.t : '';
}

const attr = (node, name) => node.attrs?.find((a) => a.name === name);
/** A path as `{...}` and `xo-each` read it: `name`, `a.b`, `$loading`, `items[0].x`, `.`, with an optional `| format`. */
const PATH_ONLY = /^(\.|\$?[A-Za-z_][\w.[\]-]*(\s*\|\s*[A-Za-z]+(:[\w-]+)?)?)$/;
/** The text a screen reader would announce for an element: its text, plus alt/aria-label of descendants. */
const text = (node) => (node.childNodes ?? []).map((c) => {
  if (c.nodeName === '#text') return c.value;
  const label = attr(c, 'aria-label')?.value ?? (c.tagName === 'img' ? attr(c, 'alt')?.value : '') ?? '';
  return label.trim() ? label : text(c);
}).join('').trim();
const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

/**
 * Check one HTML document.
 * @param {string} source
 * @param {{ operations: Record<string, any> }} table
 * @param {string} [file]
 * @param {{ fragment?: boolean }} [options] `fragment`: the source is a piece of a page (an html`...` template), so what may live elsewhere (the dialog an xo-open points at) is not reported
 * @returns {Finding[]}
 */
export function checkHtml(source, table, file = '<input>', { fragment = false } = {}) {
  /** @type {Finding[]} */
  const findings = [];
  const ops = operationIndex(table);
  const known = [...ops.keys()];
  const document = parse(source, { sourceCodeLocationInfo: true });
  /** The operation a reference names ("/users", "GET /users", an operationId), or undefined. */
  const opOf = (ref) => { const key = ref.trim(); return ops.get(key.startsWith('/') ? `GET ${key}` : key.replace(/\s+/g, ' ')); };
  /** id -> tag name of every element that has one (inside templates too): what xo-open="#id" can find. */
  const ids = new Map();
  (function collect(node) {
    for (const child of node.nodeName === 'template' ? node.content?.childNodes ?? [] : node.childNodes ?? []) {
      const id = attr(child, 'id')?.value;
      if (id && !ids.has(id)) ids.set(id, child.tagName);
      collect(child);
    }
  })(document);
  /** name -> how many `<template xo-define="name">` the file has (what xo-use="name" can find). */
  const defined = new Map();
  (function collectDefs(node) {
    for (const child of node.nodeName === 'template' ? node.content?.childNodes ?? [] : node.childNodes ?? []) {
      const name = child.tagName === 'template' ? attr(child, 'xo-define')?.value.trim() : undefined;
      if (name) defined.set(name, (defined.get(name) ?? 0) + 1);
      collectDefs(child);
    }
  })(document);

  const report = (level, code, node, name, message, fix) => {
    const loc = (name && node.sourceCodeLocation?.attrs?.[name]) || node.sourceCodeLocation;
    findings.push({ level, code, file, line: loc?.startLine ?? 1, column: loc?.startCol ?? 1, message, fix });
  };
  const lookup = (node, name, ref, what) => {
    const key = ref.trim();
    const op = opOf(ref);
    if (!op) {
      const hint = nearest(key.startsWith('/') ? `GET ${key}` : key, known);
      report('error', 'XO201', node, name, `unknown operation "${key}"${hint ? ` (closest: "${hint}")` : ''}`, hint ? `Use "${hint}"` : 'Run `xoong sync` if the API changed, or fix the operation');
    }
    // XO194: a screen of a route that is open to everyone calls an operation that needs a credential (ADR-0023)
    if (op?.security && open.route && !open.noted.has(`${open.route}:${op.id}`)) {
      open.noted.add(`${open.route}:${op.id}`);
      report('warn', 'XO194', node, name, `${op.method} ${op.path} needs a signed-in person, but the route "${open.route}" has no auth="required"`, `Add auth="required" to the <template xo-route="${open.route}"> (or to <xo-router> for all routes), or give the route auth="none" when it is meant to be open`);
    }
    return op;
  };
  /** The route template being walked when it is open to everyone (no auth="required" on it or on the router): XO194. */
  const open = { route: '', noted: new Set() };

  /** The rules of one attribute that depend on its element: what it needs beside it, which values it takes, what it names. */
  function attributeRules(node, tag, a, view, ctx) {
    const n = a.name;
    const has = (name) => attr(node, name) !== undefined;
    const acts = has('xo-click') || has('xo-submit') || (tag === 'xo-form' && has('op')); // <xo-form op> is a submitting form: it passes these on to the form it draws
    const value = a.value.trim();
    // XO270: modifiers of an action do nothing without it
    if ((NEEDS_ACTION.includes(n) || (n === 'xo-with' && !has('xo-add'))) && !acts) report('error', 'XO270', node, n, `${n} does nothing here: there is no xo-click or xo-submit on the same element`, `Put ${n} on the button or form that has xo-click / xo-submit, or remove it`);
    if (n === 'xo-keep' && !has('xo-submit')) report('error', 'XO270', node, n, 'xo-keep only applies to xo-submit (a form keeps its fields after sending)', 'Put xo-keep on the <form xo-submit>, or remove it');
    if (CONFIRM_DETAILS.includes(n) && !has('xo-confirm')) report('error', 'XO270', node, n, `${n} does nothing without xo-confirm on the same element`, 'Add xo-confirm="Question?" beside it, or remove it');
    if (tag === 'xo-dialog' && n === 'size' && !has('heading')) report('warn', 'XO270', node, n, '<xo-dialog size> only applies to a titled modal: there is no heading', 'Add heading="Title" (the width then follows size), or remove size');
    // XO276: attributes that need their container
    // in a fragment the router may be outside it: only the wrong element is certain
    if ((n === 'xo-route' || n === 'xo-layout') && (tag !== 'template' || (!fragment && node.parentNode?.tagName !== 'xo-router'))) {
      report('error', 'XO276', node, n, `${n} must be on a <template> that is a direct child of <xo-router>; here it is ${tag === 'template' ? 'a template elsewhere' : `on <${tag}>`}, so the router never sees it`, `Write <xo-router><template ${n}="..."> ... </template></xo-router>`);
    }
    if (n === 'xo-guard' && !((tag === 'form' && has('xo-submit')) || (tag === 'xo-form' && has('op')))) report('warn', 'XO276', node, n, 'xo-guard only applies to a <form xo-submit> (it guards unsaved changes of that form)', 'Put xo-guard on the <form xo-submit>, or remove it');
    if (!fragment) {
      if (n === 'xo-tab' && !ctx.tabs) report('warn', 'XO276', node, n, 'xo-tab is not inside an <xo-tabs>, so it is not a tab', 'Wrap the sections in <xo-tabs>');
      if (n === 'xo-menu-trigger' && !ctx.menu) report('warn', 'XO276', node, n, 'xo-menu-trigger is not inside an <xo-menu>', 'Put the trigger button inside <xo-menu>');
      if (['xo-add', 'xo-remove', 'xo-move', 'xo-drag'].includes(n) && !ctx.form) report('warn', 'XO276', node, n, `${n} edits the array of a form, but this is not inside a <form xo-submit>`, 'Put it inside the <form xo-submit> whose array it edits');
    }
    // XO271: a fixed set of values
    const set = VALUE_SETS[n] ?? VALUE_SETS[`${tag} ${n}`];
    if (set && value && !/\{[^}]*\}/.test(value) && !set.includes(value) && !(VALUE_ALIASES[n] ?? []).includes(value)) {
      const hint = nearest(value, set);
      report('warn', 'XO271', node, n, `${VALUE_SETS[n] ? n : `${tag} ${n}`}="${a.value}" is not one of ${set.map((v) => `"${v}"`).join(', ')}${hint ? ` (closest: "${hint}")` : ''}`, hint ? `Use ${n}="${hint}"` : `Use one of ${set.join(', ')}, or remove it`);
    }
    // XO272: values with a syntax of their own
    const pairs = (n === 'xo-with' || n === 'xo-optimistic') ? value.split(',').map((x) => x.trim()).filter(Boolean) : [];
    for (const pair of pairs) if (!/^[\w.-]+\s*=/.test(pair)) report('error', 'XO272', node, n, `${n}="${a.value}": "${pair}" is not "field=value"; the runtime ignores it`, `Write ${n}="field=value,other={path}"`);
    if (n === 'xo-move' && value && !/^.*:(up|down|-?\d+)$/.test(value)) report('error', 'XO272', node, n, `xo-move="${a.value}" is not "path:up" or "path:down"`, 'Write xo-move="blocks[{$index}]:up"');
    if (n === 'xo-select' && tag === 'input' && value && !/^all:\S/.test(value)) report('error', 'XO272', node, n, `xo-select="${a.value}" takes no value on a row checkbox, or "all:<list>" on the header one`, 'Write xo-select (a row) or xo-select="all:items" (every row of the list)');
    if (n === 'xo-param' && value) {
      const control = ['input', 'select', 'textarea'].includes(tag);
      const name = control && /^[\w-]+$/.test(value) ? value : /^([\w-]*\w)\s*(\+=|-=|~=|=)/.exec(value)?.[1];
      if (!name) report('error', 'XO272', node, n, `xo-param="${a.value}" is not "name=value", "name+=n", "name-=n" or "name~=value"${control ? ' (or just the name, on a field)' : ''}`, control ? 'Write xo-param="q" on the field' : 'Write xo-param="status=draft" (or "offset+=10", "sort~=name")');
      else {
        // XO275: the view's operation has to take the parameter, or nothing filters
        const op = view && attr(view, 'get') ? opOf(attr(view, 'get').value) : undefined;
        if (op) {
          const taken = [...(op.query ?? []), ...[...op.path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1])];
          if (!taken.some((q) => camel(q) === camel(name))) report('warn', 'XO275', node, n, `${op.method} ${op.path} takes no parameter "${name}", so xo-param="${a.value}" changes nothing in the request`, `Add "${name}" to the operation's query parameters, or remove xo-param (it is still available as {${camel(name)}} in the view)`);
        }
      }
    }
    // XO274: fields that join the request body must exist in it
    const field = n === 'xo-with' && !has('xo-add') ? pairs.map((x) => /^([\w.-]+)\s*=/.exec(x)?.[1]).filter(Boolean) : n === 'xo-selected' && value ? [value] : [];
    const opRef = attr(node, 'xo-click') ?? attr(node, 'xo-submit');
    const bodyOp = field.length && opRef ? opOf(opRef.value) : undefined;
    if (bodyOp) {
      const names = new Set([...(bodyOp.bodyFields ?? []), ...(bodyOp.bodySkipped ?? [])].map((f) => f.name));
      if (bodyOp.bodySchema?.t === 'object') for (const k of Object.keys(bodyOp.bodySchema.props ?? {})) names.add(k);
      const fields = bodyOp.bodySchema && bodyOp.bodySchema.t !== 'object' ? undefined : names; // a union body: the names are not known up front
      for (const f of field) {
        if (!bodyOp.body) report('warn', 'XO274', node, n, `${n} adds "${f}" to the request body, but ${bodyOp.method} ${bodyOp.path} has no request body`, `Remove ${n}, or use an operation that takes a body`);
        else if (fields?.size && !fields.has(f.split('.')[0])) {
          const hint = nearest(f.split('.')[0], [...fields]);
          report('warn', 'XO274', node, n, `${n} sets "${f}", which is not a field of the request body of ${bodyOp.method} ${bodyOp.path}${hint ? ` (closest: "${hint}")` : ''}`, hint ? `Use "${hint}"` : 'Name a field of the request body, or remove it');
        }
      }
    }
    // XO273: dialogs
    if (n === 'xo-open') {
      const id = /^#([\w-]+)$/.exec(value)?.[1];
      const found = id ? ids.get(id) : undefined;
      if (id && found && found !== 'xo-dialog' && found !== 'xo-drawer') report('error', 'XO273', node, n, `xo-open="${value}" matches a <${found}>, not an <xo-dialog>`, 'Put the id on the <xo-dialog>');
      else if (id && !found && !fragment) report('warn', 'XO273', node, n, `xo-open="${value}" matches no element in this file`, `Add <xo-dialog id="${id}"> to this page (or ignore this when the dialog is in another file)`);
    }
    // XO195 / XO196: xo-can names an operation, and only an operation with `security` (or a permissions list) can ever hide anything
    if (n === 'xo-can') {
      const ref = value || attr(node, 'xo-click')?.value.trim() || attr(node, 'xo-submit')?.value.trim() || attr(node, 'op')?.value.trim() || '';
      if (!ref) report('warn', 'XO196', node, n, 'xo-can names no operation: it has no value and no xo-click, xo-submit or op on the same element', 'Write xo-can="operationId", or put xo-can on the element that has xo-click');
      else {
        const op = value ? lookup(node, n, value) : opOf(ref);
        if (op && !op.security && !table.auth?.permissions) report('warn', 'XO195', node, n, `${op.method} ${op.path} has no security in the document, so xo-can always shows the element`, 'Add security to the operation in the OpenAPI document (the scopes it needs), or name an operation that lists permissions in the hints: "auth": { "permissions": "operationId" }');
      }
    }
    if (n === 'xo-can-else' && !has('xo-can')) report('warn', 'XO196', node, n, 'xo-can-else does nothing without xo-can on the same element', 'Add xo-can, or remove xo-can-else');
    if (n === 'xo-close' && !fragment && !ctx.dialog) report('warn', 'XO273', node, n, 'xo-close is not inside an <xo-dialog>, so it closes nothing', 'Put the button inside the <xo-dialog> it should close');
  }

  /** @param {any} node @param {{ view?: any }} ctx */
  function walk(node, ctx) {
    const children = node.nodeName === 'template' ? node.content?.childNodes ?? [] : node.childNodes ?? [];
    if (node.tagName) {
      const tag = node.tagName;
      let view = ctx.view;
      if (tag.startsWith('xo-') && !TAGS.has(tag)) {
        const hint = nearest(tag, [...TAGS]);
        report('warn', 'XO230', node, undefined, `unknown element <${tag}>${hint ? ` (closest: <${hint}>)` : ''}`, hint ? `Use <${hint}>` : 'Check the spelling or register the element with define()');
      }
      const from = attr(node, 'xo-from');
      if (from) { // ADR-0019: head data from a view
        const id = from.value.trim();
        const ok = tag === 'title' || tag === 'meta' || tag === 'link' || (tag === 'script' && /^application\/ld\+json$/i.test(attr(node, 'type')?.value ?? ''));
        if (!ok) report('error', 'XO265', node, 'xo-from', `xo-from works on <title>, <meta>, <link> and <script type="application/ld+json"> in <head>, not on <${tag}>`, 'Move it to one of those, or remove it');
        else if (!viewIds.has(id)) {
          const hint = nearest(id, [...viewIds]);
          report('error', 'XO265', node, 'xo-from', `xo-from="${id}" names no <xo-view id="${id}"> in this file${hint ? ` (closest: "${hint}")` : ''}`, hint ? `Use xo-from="${hint}"` : `Give the view an id: <xo-view id="${id}" get="...">`);
        }
      }
      if (tag === 'xo-view') {
        view = node;
        const get = attr(node, 'get');
        if (get) {
          const op = lookup(node, 'get', get.value);
          if (op) {
            if (op.method !== 'GET') report('error', 'XO203', node, 'get', `<xo-view get> uses ${op.method} ${op.path}, which is not a GET operation`, 'Use a GET operation for reading, and xo-click/xo-submit for mutations');
            const provided = new Set(node.attrs.filter((a) => a.name.startsWith('p-')).map((a) => camel(a.name.slice(2))));
            for (const m of op.path.matchAll(/\{([^}]+)\}/g)) {
              if (!provided.has(m[1])) report('warn', 'XO210', node, 'get', `path parameter "${m[1]}" of ${op.method} ${op.path} has no p-${m[1]} attribute`, `Add p-${m[1]}="..." (or set view.params at runtime and ignore this)`);
            }
          }
        }
      }
      if (tag === 'img' && view && !ctx.inert) for (const n of ['src', 'srcset']) { const a = attr(node, n); if (a && /\{[^}]+\}/.test(a.value)) report('warn', 'XO243', node, n, `<img ${n}="${a.value}"> inside an <xo-view>: the browser requests the literal text before the data is bound`, 'Use <img xo-src="{path}"> (the address is set when the row is bound, nothing is requested early; prerendered HTML has the real src), or <xo-image src="..." alt="..."> (it waits for the data). An xo-if on the <img> or a wrapper does not help: the element is in the page before it is bound'); }
      if (tag === 'xo-image' && attr(node, 'alt') === undefined) report('warn', 'XO242', node, undefined, '<xo-image> has no alt attribute', 'Describe the image in alt, or write alt="" when it is decorative');
      if (tag === 'xo-table' || tag === 'xo-pager') { // both read the enclosing view's data; both page through `limit` and `offset`
        const viewGet = view ? attr(view, 'get') : undefined;
        const op = viewGet ? opOf(viewGet.value) : undefined;
        if (!viewGet) report('error', 'XO251', node, undefined, `<${tag}> is not inside an <xo-view get="...">`, `Wrap it: <xo-view get="/things"><${tag} ...></${tag}></xo-view>`);
        else if (op) {
          const paging = tag === 'xo-pager' || attr(node, 'page-size'); // a pager always pages (page-size defaults to 25)
          const need = [...(attr(node, 'sortable') ? ['sort'] : []), ...(paging ? ['limit', 'offset'] : [])];
          const lacking = need.filter((q) => !(op.query ?? []).includes(q));
          for (const f of (attr(node, 'filters')?.value ?? '').split(',').map((x) => x.trim().split(':')[0]).filter(Boolean)) { // "q:Search": the part before the colon is the query parameter
            if (!(op.query ?? []).includes(f)) report('error', 'XO253', node, 'filters', `${op.method} ${op.path} has no query parameter "${f}", which the filter box for "${f}" sets`, `Add "${f}" to the operation's parameters, or remove it from filters`);
          }
          if (tag === 'xo-table' && attr(node, 'export') !== undefined) {
            if (!['limit', 'offset'].every((q) => (op.query ?? []).includes(q))) report('warn', 'XO256', node, 'export', `${op.method} ${op.path} has no "limit" and "offset" query parameters, so the Export button can only export the rows that are loaded`, 'Add limit and offset to the operation (the export then fetches every page), or name a server export in the hints: "export": { "' + op.id + '": "exportOperationId" }');
            if (op.export && !ops.get(op.export)?.csv) report('warn', 'XO257', node, 'export', `the export hint of ${op.id} names "${op.export}", which ${ops.get(op.export) ? 'does not answer text/csv' : 'is not an operation of the document'}, so the button exports the loaded pages instead`, 'Name an operation whose 2xx response has content "text/csv", or remove the hint');
          }
          if (lacking.length) report('error', 'XO250', node, attr(node, 'sortable') && lacking.includes('sort') ? 'sortable' : 'page-size', `${op.method} ${op.path} has no query parameter ${lacking.map((q) => `"${q}"`).join(', ')}, which <${tag}> needs for ${attr(node, 'sortable') && lacking.includes('sort') ? 'sorting' : 'paging'}`, `Add ${lacking.join(', ')} to the operation's parameters, or remove ${tag === 'xo-pager' ? 'the pager' : lacking.includes('sort') ? 'sortable' : 'page-size'}`);
        }
      }
      // XO277: what reads or writes through a view only works inside one. Outside, the element stays as written: no form, no click, no parameter, and no error at run time.
      if (!fragment && !view) {
        if (tag === 'xo-form') report('error', 'XO277', node, undefined, '<xo-form> is not inside an <xo-view>, so it is never expanded: the page shows no form and no error', 'Wrap it: <xo-view><xo-form op="POST /things" submit="Add"></xo-form></xo-view> (an <xo-view> without get is fine for a form)');
        for (const n of ctx.define ? ['xo-click', 'xo-param', 'xo-refresh'] : ['xo-click', 'xo-param', 'xo-refresh', 'xo-use']) {
          if (attr(node, n) !== undefined) report('error', 'XO277', node, n, `${n} is not inside an <xo-view>, so nothing handles it: the element does nothing`, 'Put it inside the <xo-view> whose data it acts on (a button that sets xo-param or calls an operation lives in that view)');
        }
      }
      // XO281 / XO282: a template is defined once, on a <template>, and xo-use names one that exists
      const defName = attr(node, 'xo-define');
      if (defName) {
        if (tag !== 'template') report('error', 'XO282', node, 'xo-define', `xo-define must be on a <template>, found <${tag}>`, 'Move xo-define to a <template> that holds the markup to reuse');
        else if (defined.get(defName.value.trim()) > 1) report('warn', 'XO282', node, 'xo-define', `the template name "${defName.value.trim()}" is defined ${defined.get(defName.value.trim())} times in this file: the first one in the view wins`, 'Give each template its own name');
      }
      const useName = attr(node, 'xo-use');
      if (useName && !fragment && useName.value.trim() && !/[{}]/.test(useName.value) && !defined.has(useName.value.trim()) && !node.childNodes?.length && !node.content?.childNodes?.length) {
        const hint = nearest(useName.value.trim(), [...defined.keys()]);
        report('warn', 'XO281', node, 'xo-use', `no <template xo-define="${useName.value.trim()}"> in this file${hint ? ` (closest: "${hint}")` : ''}, and the element holds nothing to show instead`, hint ? `Use xo-use="${hint}"` : 'Add <template xo-define="' + useName.value.trim() + '">...</template> (in the view, or once in the page), or fix the name');
      }
      if (tag === 'xo-form') {
        const ref = attr(node, 'op');
        const op = ref ? lookup(node, 'op', ref.value) : undefined;
        const missing = op?.bodySchema ? [] : (op?.bodySkipped ?? []).filter((s) => s.required); // with a request schema the generator draws nested fields too
        if (op && missing.length) report('warn', 'XO255', node, 'op', `${op.method} ${op.path} requires ${missing.map((m) => `${m.name} (${m.type})`).join(', ')}, which <xo-form> cannot generate yet, so the generated form can never succeed`, 'Write this form by hand (<form xo-submit>), or make the field optional in the API');
        if (op && !(op.bodyFields ?? []).length) report('warn', 'XO252', node, 'op', `${op.method} ${op.path} has no simple request fields, so <xo-form> would be empty`, 'Write the <form xo-submit> by hand, or describe the request body as an object of strings, numbers and booleans');
      }
      for (const a of node.attrs ?? []) {
        if (a.name.startsWith('xo-') && !ATTRS.has(a.name)) {
          const hint = nearest(a.name, [...ATTRS]);
          report('error', 'XO230', node, a.name, `unknown attribute ${a.name}${hint ? ` (closest: ${hint})` : ''}`, hint ? `Use ${hint}` : 'Remove it; xoong has no such attribute');
        }
        if (a.name === 'xo-selected' && !attr(node, 'xo-click')) report('error', 'XO254', node, a.name, 'xo-selected needs xo-click on the same element', 'Add xo-click="METHOD /path/{id}" to run once per ticked row');
        if (a.name === 'xo-select' && (tag !== 'input' || attr(node, 'type')?.value !== 'checkbox')) report('error', 'XO254', node, a.name, `xo-select must be on <input type="checkbox">, found <${tag}>`, 'Use a checkbox, or <xo-table selectable>');
        if (NEEDS_VALUE.includes(a.name) && !a.value.trim()) {
          report('error', 'XO221', node, a.name, `${a.name} is empty`, a.name === 'xo-confirm' ? 'Write the question: xo-confirm="Delete {title}?"' : a.name === 'xo-then' ? 'Write the path to go to: xo-then="/articles/{id}"' : a.name === 'xo-open' ? 'Name the dialog: xo-open="#add"' : `Give ${a.name} a value, for example ${a.name}="${a.name === 'xo-with' || a.name === 'xo-optimistic' ? 'status=done' : 'items'}"`);
        }
        attributeRules(node, tag, a, view, ctx);
        // XO278 (not inside a named template: it is drawn against another item): the first xo-each of a view repeats the response of the view's operation: an array response is repeated with ".", an object's array field by its name
        if (a.name === 'xo-each' && view && !ctx.each && !ctx.define && a.value.trim() && !a.value.trim().startsWith('$')) {
          const viewOp = attr(view, 'get') ? opOf(attr(view, 'get').value) : undefined;
          const resp = viewOp?.response;
          const path = a.value.trim();
          const shape = viewOp ? describeResponse(resp) : '';
          if (resp?.t === 'array' && path !== '.') report('error', 'XO278', node, a.name, `${viewOp.method} ${viewOp.path} returns an array (${shape}), so xo-each="${path}" finds nothing`, 'Repeat the response itself: xo-each="."');
          else if (resp?.t === 'object' && resp.props && Object.keys(resp.props).length) {
            const first = path.split(/[.[]/)[0];
            const arrays = Object.entries(resp.props).filter(([, v]) => /** @type {any} */ (v)?.t === 'array').map(([k]) => k);
            if (path === '.') report('error', 'XO278', node, a.name, `${viewOp.method} ${viewOp.path} returns an object (${shape}), not an array, so xo-each="." finds nothing`, arrays.length ? `Repeat its array field: xo-each="${arrays[0]}"` : 'Use a path to an array field of the response');
            else if (!Object.hasOwn(resp.props, first)) {
              const hint = nearest(first, Object.keys(resp.props));
              report('error', 'XO278', node, a.name, `${viewOp.method} ${viewOp.path} returns ${shape}, which has no field "${first}"${hint ? ` (closest: "${hint}")` : ''}`, arrays.length ? `Repeat an array field: xo-each="${arrays[0]}"` : 'Use a path to an array field of the response');
            }
          }
        }
        // XO279: {...} reads a path, optionally with a format: it is not an expression. Anything else stays as written, so `hidden="{!flag}"` is a hidden element, always.
        if (view && !a.name.startsWith('xo-') && /^\{[^{}]*\}$/.test(a.value.trim())) {
          const inner = a.value.trim().slice(1, -1).trim();
          if (inner && !PATH_ONLY.test(inner) && !/["':]/.test(inner) && /[!&|?=<>+*/(]/.test(inner)) {
            report('warn', 'XO279', node, a.name, `${a.name}="${a.value}": {...} reads a path (optionally "| format"), not an expression, so it stays as written and the attribute is always set`, 'Bind a path that holds the boolean; to show or hide an element use xo-if="path" or xo-if="!path"');
          }
        }
        if (a.name === 'xo-click' || a.name === 'xo-submit') {
          const op = lookup(node, a.name, a.value);
          if (op && op.method === 'GET' && a.name === 'xo-click') report('warn', 'XO202', node, a.name, `${a.name} calls the GET operation ${op.path}`, 'Reads are declared with <xo-view get="...">; xo-click is for mutations');
          if (a.name === 'xo-submit' && tag === 'form' && !view) report('error', 'XO222', node, a.name, '<form xo-submit> is not inside an <xo-view>, so it never binds: no model, the inputs stay empty', 'Wrap it in <xo-view> (an <xo-view> without get is enough)');
          // XO280: a form that edits a record (its operation has a path parameter such as {id}) needs the view that loads the record. A view without `get` nested around it has neither the record nor the id.
          if (a.name === 'xo-submit' && tag === 'form' && op && view && !attr(view, 'get') && !ctx.each) {
            const provided = new Set(view.attrs.filter((x) => x.name.startsWith('p-')).map((x) => camel(x.name.slice(2))));
            const lacking = [...op.path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]).filter((p) => !provided.has(p));
            if (lacking.length) report('warn', 'XO280', node, a.name, `${op.method} ${op.path} needs ${lacking.map((p) => `"${p}"`).join(', ')}, but the <xo-view> around this form has no get and no p-${lacking[0]}: the form is not filled with the record and the call has no ${lacking[0]}`, 'Put the form directly inside the <xo-view get="..."> that loads the record (do not nest another <xo-view> around it), or give its <xo-view> p-' + lacking[0] + '="..."');
          }
          if (a.name === 'xo-submit' && tag !== 'form') report('error', 'XO220', node, a.name, `xo-submit must be on a <form>, found <${tag}>`, 'Move xo-submit to the form element');
          if (a.name === 'xo-click') {
            if (!INTERACTIVE.has(tag) && !attr(node, 'role') && !attr(node, 'tabindex')) {
              report('warn', 'XO241', node, a.name, `xo-click on <${tag}> is not reachable by keyboard`, 'Use a <button>, or add role="button" and tabindex="0"');
            }
            if ((tag === 'button' || tag === 'a') && !text(node) && !attr(node, 'aria-label') && !attr(node, 'aria-labelledby') && !attr(node, 'title')) {
              report('warn', 'XO240', node, a.name, `<${tag}> has no accessible name`, 'Add visible text or aria-label');
            }
          }
        }
      }
      // --- <xo-router>: routes, layouts, and route parameters used by views
      let router = ctx.router;
      let route = ctx.route;
      if (tag === 'xo-router') {
        const templates = (node.childNodes ?? []).filter((c) => c.tagName === 'template');
        const layouts = new Set(templates.map((t) => attr(t, 'xo-layout')?.value).filter(Boolean));
        router = { layouts, auth: attr(node, 'auth')?.value.trim() };
        const seen = new Set();
        const hasOutlet = (n) => (n.childNodes ?? []).some((c) => attr(c, 'xo-outlet') || hasOutlet(c)) || (n.content?.childNodes ?? []).some((c) => attr(c, 'xo-outlet') || hasOutlet(c));
        for (const t of templates) {
          const path = attr(t, 'xo-route');
          const layoutName = attr(t, 'xo-layout');
          if (path) {
            const p = path.value.trim();
            if (!p || (p !== '*' && !p.startsWith('/'))) report('error', 'XO260', t, 'xo-route', `route path "${p}" must start with "/" (or be "*" for not found)`, 'Write xo-route="/users/:id"');
            else if (seen.has(p)) report('error', 'XO260', t, 'xo-route', `route "${p}" is declared twice`, 'Remove the duplicate; the first one wins at runtime');
            seen.add(p);
          }
          const uses = attr(t, 'layout');
          if (uses && !layouts.has(uses.value)) {
            const hint = nearest(uses.value, [...layouts]);
            report('error', 'XO261', t, 'layout', `layout "${uses.value}" is not declared${hint ? ` (closest: "${hint}")` : ''}`, hint ? `Use layout="${hint}"` : `Add <template xo-layout="${uses.value}"> with an element that has xo-outlet`);
          }
          if (layoutName && !hasOutlet(t)) report('error', 'XO262', t, 'xo-layout', `layout "${layoutName.value}" has no element with xo-outlet`, 'Put xo-outlet on the element where the route content should appear, for example <main xo-outlet>');
        }
      }
      if (tag === 'template' && attr(node, 'xo-route') && router) route = attr(node, 'xo-route').value.trim();
      for (const a of node.attrs ?? []) {
        if (a.name.startsWith('p-') && a.value.startsWith(':')) {
          const name = a.value.slice(1);
          const where = route ?? (!router ? pagePattern : null); // a route of a router, else the URL pattern the page declares
          const names = where ? [...where.matchAll(/:([\w-]+)/g)].map((m) => m[1]) : null;
          if (!names) report('error', 'XO263', node, a.name, `${a.name}="${a.value}" reads a route parameter, but this is not inside a <template xo-route> and the page declares no URL pattern`, 'Use it inside a route template, declare the page\'s URL with <meta name="xo-pattern" content="/day/:date">, or write a fixed value or p-x="?query"');
          else if (!names.includes(name)) {
            const hint = nearest(name, names);
            report('error', 'XO263', node, a.name, `${route ? 'route' : 'pattern'} "${where}" has no parameter ":${name}"${hint ? ` (closest: ":${hint}")` : ''}`, hint ? `Use ${a.name}=":${hint}"` : `Add :${name} to the ${route ? 'route path' : 'xo-pattern'}`);
          }
        }
      }
      ctx = { view, router, route, dialog: ctx.dialog || tag === 'xo-dialog' || tag === 'xo-drawer', tabs: ctx.tabs || tag === 'xo-tabs', menu: ctx.menu || tag === 'xo-menu', form: ctx.form || (tag === 'form' && attr(node, 'xo-submit') !== undefined), inert: ctx.inert || tag === 'template', define: ctx.define || (tag === 'template' && attr(node, 'xo-define') !== undefined), each: (ctx.each && tag !== 'xo-view') || attr(node, 'xo-each') !== undefined };
    }
    const wasOpen = open.route;
    if (node.tagName === 'template' && attr(node, 'xo-route') && ctx.router) { // XO194: the route is open unless it, or the router, says auth="required"
      const mode = attr(node, 'auth')?.value.trim() ?? ctx.router.auth;
      open.route = mode === 'required' || mode === 'none' ? '' : attr(node, 'xo-route').value.trim();
    }
    for (const child of children) walk(child, ctx);
    open.route = wasOpen;
  }
  // The URL pattern a page declares for itself: <meta name="xo-pattern" content="/day/:date"> (ADR-0035). Its :names are what p-x=":name" may read outside a router.
  /** @type {any[]} */ const patterns = [];
  const viewIds = new Set();
  const hasRouter = { value: false };
  (function scan(n) { if (n.tagName === 'meta' && attr(n, 'name')?.value === 'xo-pattern') patterns.push(n); if (n.tagName === 'xo-router') hasRouter.value = true; if (n.tagName === 'xo-view' && attr(n, 'id')) viewIds.add(attr(n, 'id').value.trim()); for (const c of n.nodeName === 'template' ? n.content?.childNodes ?? [] : n.childNodes ?? []) scan(c); })(document);
  const pagePattern = patterns.length ? (attr(patterns[0], 'content')?.value ?? '').trim() : null;
  patterns.forEach((meta, i) => {
    const content = (attr(meta, 'content')?.value ?? '').trim();
    if (!content.startsWith('/')) report('error', 'XO264', meta, 'content', `xo-pattern "${content}" must be a URL path that starts with "/"`, 'Write <meta name="xo-pattern" content="/day/:date">');
    else if (hasRouter.value) report('warn', 'XO264', meta, 'content', 'this page has an <xo-router>: its routes decide the parameters, and xo-pattern is ignored', 'Remove the <meta name="xo-pattern">, or the router');
    if (i > 0) report('error', 'XO264', meta, 'content', 'xo-pattern is declared twice on this page', 'Keep one <meta name="xo-pattern">');
  });
  walk(document, {});
  findings.sort((a, b) => a.line - b.line || a.column - b.column);
  return findings;
}

/**
 * Template literals tagged `html` in a script: [{ text, line, column }]. `text` has the same shape as the source (same line
 * breaks, same widths): each `${...}` hole becomes "x" followed by spaces and keeps its newlines, so line and column of any
 * finding inside the template map straight back to the file. `line`/`column` point at the first character of the template.
 *
 * A small scanner, not a parser: it skips comments, strings, nested templates and regex literals, so `html\`` inside a comment or
 * string is not a template and braces inside strings do not end a hole. Anything it cannot read is skipped, never guessed.
 */
export function htmlTemplates(source) {
  const out = [];
  const n = source.length;
  let i = 0;
  let prevSignificant = ''; // last non-space code character: tells a regex literal from a division

  /** Skip a quoted string starting at i (the quote); returns the index after it. */
  const skipString = (q) => { for (i++; i < n && source[i] !== q && source[i] !== '\n'; i++) if (source[i] === '\\') i++; return i + 1; };
  /** Skip a template literal (any tag) starting at i (the backtick), including its holes; returns the index after it. */
  const skipTemplate = () => {
    for (i++; i < n && source[i] !== '`'; i++) {
      if (source[i] === '\\') i++;
      else if (source[i] === '$' && source[i + 1] === '{') { i += 2; skipCode('}'); i--; }
    }
    return i + 1;
  };
  /** Skip code until the closing brace of a hole (depth 0), starting after the opening one. Leaves i after the brace. */
  const skipCode = (until) => {
    let depth = 0;
    while (i < n) {
      const c = source[i];
      if (c === '"' || c === "'") { i = skipString(c); continue; }
      if (c === '`') { i = skipTemplate(); continue; }
      if (c === '/' && source[i + 1] === '/') { while (i < n && source[i] !== '\n') i++; continue; }
      if (c === '/' && source[i + 1] === '*') { const e = source.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
      if (c === '{') depth++;
      else if (c === '}') { if (depth === 0 && until === '}') { i++; return; } depth--; }
      i++;
    }
  };

  while (i < n) {
    const c = source[i];
    if (c === '"' || c === "'") { i = skipString(c); prevSignificant = c; continue; }
    if (c === '/' && source[i + 1] === '/') { while (i < n && source[i] !== '\n') i++; continue; }
    if (c === '/' && source[i + 1] === '*') { const e = source.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if (c === '/' && /[(,=:[!&|?{};]|^$/.test(prevSignificant)) { // regex literal
      let inClass = false;
      for (i++; i < n && source[i] !== '\n'; i++) {
        if (source[i] === '\\') i++; else if (source[i] === '[') inClass = true; else if (source[i] === ']') inClass = false; else if (source[i] === '/' && !inClass) break;
      }
      i++; prevSignificant = '/'; continue;
    }
    if (c === '`') {
      const tagged = /(?:^|[^\w$.])html\s*$/.test(source.slice(Math.max(0, i - 40), i));
      if (!tagged) { i = skipTemplate(); prevSignificant = '`'; continue; }
      const start = i + 1;
      let code = '';
      for (i++; i < n && source[i] !== '`'; i++) {
        if (source[i] === '\\') { code += source.slice(i, i + 2); i++; continue; }
        if (source[i] === '$' && source[i + 1] === '{') {
          const from = i;
          i += 2; skipCode('}'); i--; // i is now on the closing brace
          const hole = source.slice(from, i + 1);
          code += 'x' + hole.slice(1).replace(/[^\n]/g, ' ');
          continue;
        }
        code += source[i];
      }
      const before = source.slice(0, start).split('\n');
      out.push({ text: code, line: before.length, column: before[before.length - 1].length + 1 });
      i++; prevSignificant = '`'; continue;
    }
    if (!/\s/.test(c)) prevSignificant = c;
    i++;
  }
  return out;
}

/**
 * Check a JavaScript or TypeScript file: HTML inside html`...` templates, and the first argument of
 * client.load / query / mutate / stream when it is a string literal.
 * @param {string} source
 * @param {{ operations: Record<string, any> }} table
 * @param {string} [file]
 * @returns {Finding[]}
 */
export function checkScript(source, table, file = '<input>') {
  /** @type {Finding[]} */
  const findings = [];
  for (const t of htmlTemplates(source)) {
    for (const f of checkHtml(t.text, table, file, { fragment: true })) {
      findings.push({ ...f, line: t.line + f.line - 1, column: f.line === 1 ? t.column + f.column - 1 : f.column }); // text has the source's shape
    }
  }
  const ops = operationIndex(table);
  const known = [...ops.keys()];
  const lineCol = (index) => { const lines = source.slice(0, index).split('\n'); return { line: lines.length, column: lines[lines.length - 1].length + 1 }; };
  // Only calls on something that looks like a xoong client: `client`, `xoongClient`, `getClient()`, `xo` (so `db.query('SELECT 1')` is left alone).
  for (const m of source.matchAll(/(?:\b\w*[cC]lient|\bxo|\bgetClient\(\))\s*\.(load|query|mutate|stream)\(\s*(['"])([^'"\n]+)\2/g)) {
    const [, method, , ref] = m;
    const key = ref.startsWith('/') ? `GET ${ref}` : ref.replace(/\s+/g, ' ').trim();
    const at = lineCol(m.index + m[0].indexOf(ref));
    const op = ops.get(key);
    if (!op) {
      const hint = nearest(key, known);
      findings.push({ level: 'error', code: 'XO201', file, ...at, message: `unknown operation "${ref}"${hint ? ` (closest: "${hint}")` : ''}`, fix: hint ? `Use "${hint}"` : 'Run `xoong sync` if the API changed, or fix the operation' });
    } else if ((method === 'load' || method === 'query') && op.method !== 'GET') {
      findings.push({ level: 'error', code: 'XO204', file, ...at, message: `client.${method}() reads, but ${op.method} ${op.path} is not a GET operation`, fix: 'Use client.mutate() for writes' });
    } else if (method === 'mutate' && op.method === 'GET') {
      findings.push({ level: 'error', code: 'XO204', file, ...at, message: `client.mutate() writes, but ${op.path} is a GET operation`, fix: 'Use client.load() or client.query() for reads' });
    }
  }
  findings.sort((a, b) => a.line - b.line || a.column - b.column);
  return findings;
}

/** Collect .html files from files and folders (skips node_modules and dot folders). */
export async function collectHtml(paths, { exclude } = {}) {
  const out = [];
  const skip = excluder(exclude);
  const visit = async (p) => {
    if (skip(relative('.', p))) return;
    const s = await stat(p);
    if (s.isDirectory()) {
      for (const name of await readdir(p)) if (!['node_modules', 'dist', 'build', 'coverage'].includes(name) && !name.startsWith('.')) await visit(join(p, name));
    } else if (['.html', '.htm', '.js', '.mjs', '.ts', '.mts'].includes(extname(p).toLowerCase()) && !p.endsWith('.d.ts') && !p.endsWith('.min.js')) out.push(p);
  };
  for (const p of paths) await visit(p);
  return out.sort();
}

/**
 * The route files of the pages: `<template xo-route="/users/:id" src="/screens/users/detail.html">` maps that file to its route, so the file is
 * checked as the content of that route (its `:id`, its `auth`), not as a page of its own. A root-absolute src is relative to the current folder.
 * @param {string[]} pages @returns {Promise<Map<string, { route: string, auth: string }>>}
 */
async function routeFiles(pages) {
  /** @type {Map<string, { route: string, auth: string }>} */ const out = new Map();
  for (const page of pages) {
    const source = await readFile(page, 'utf8').catch(() => '');
    if (!/<xo-router[\s>]/i.test(source)) continue;
    for (const m of source.matchAll(/<template\b[^>]*>/gi)) {
      const get = (/** @type {string} */ n) => new RegExp(`\\s${n}="([^"]*)"`, 'i').exec(m[0])?.[1];
      const route = get('xo-route'), src = get('src');
      if (route === undefined || !src || /^[a-z]+:|^\/\//i.test(src)) continue;
      const file = src.startsWith('/') ? resolve(src.slice(1)) : resolve(dirname(page), src);
      out.set(file, { route, auth: get('auth') ?? (/<xo-router\b[^>]*\sauth="required"/i.test(source) ? 'required' : '') });
    }
  }
  return out;
}

/**
 * Check the file of a route (`<template xo-route src>`) as the content of that route, on the same lines (the wrapper is put in front of the first line).
 * @param {string} source @param {any} table @param {string} file @param {{ route: string, auth?: string }} where @returns {Finding[]}
 */
export function checkRouteFile(source, table, file, { route, auth }) {
  return checkHtml(`<xo-router><template xo-route="${route.replace(/"/g, '&quot;')}"${auth ? ` auth="${auth}"` : ''}>${source}</template></xo-router>`, table, file, { fragment: true });
}

/** @returns {Promise<{ findings: Finding[], files: number }>} */
export async function checkFiles(paths, table, options = {}) {
  const files = await collectHtml(paths, options);
  const pages = files.filter((f) => /\.html?$/i.test(f));
  const routes = await routeFiles([...new Set([...pages, ...(await stat('index.html').then(() => ['index.html'], () => []))])]);
  const findings = [];
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    const own = routes.get(resolve(file));
    if (own) findings.push(...checkRouteFile(source, table, file, own));
    else findings.push(...(/\.html?$/i.test(file) ? checkHtml(source, table, file) : checkScript(source, table, file)));
  }
  return { findings, files: files.length };
}

/** Human-readable report. */
export function formatFindings(findings, { files = 0 } = {}) {
  const lines = findings.map((f) => `${f.file}:${f.line}:${f.column}  ${f.level} ${f.code}  ${f.message}\n    fix: ${f.fix}`);
  const errors = findings.filter((f) => f.level === 'error').length;
  lines.push(`\n${files} files, ${errors} errors, ${findings.length - errors} warnings`);
  return lines.join('\n');
}
