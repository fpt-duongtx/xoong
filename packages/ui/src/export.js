// @ts-check
/**
 * `<xo-table export>`: the CSV encoder and the loop that fetches the pages. table.js loads this module on the first click of the button (ADR-0031),
 * so a table without `export` pays nothing for it.
 */

/** The text of one cell: raw values (a number stays a number, an ISO date stays as the server wrote it), objects as JSON, null as nothing. A text that a spreadsheet would run as a formula gets a `'` first. */
export function cellText(/** @type {any} */ v) {
  if (v == null) return '';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /^[=+\-@\t\r]/.test(s) && typeof v !== 'number' ? `'${s}` : s; // a number such as -5 is data, not a formula
}

/** One field of RFC 4180: quoted when it holds a comma, a quote or a line break (a quote is doubled). */
export function csvField(/** @type {any} */ v) {
  const s = cellText(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** RFC 4180 text: `\r\n` line ends, a header row first, no BOM (the download adds it). `rows` are records, `columns` are `{ field, label }`. */
export function toCsv(/** @type {{ field: string, label: string }[]} */ columns, /** @type {any[]} */ rows) {
  const line = (/** @type {any[]} */ cells) => cells.map(csvField).join(',');
  return [line(columns.map((c) => c.label)), ...rows.map((r) => line(columns.map((c) => pick(r, c.field))))].join('\r\n') + '\r\n';
}

/** A dotted path of a record (`author.name`). */
export function pick(/** @type {any} */ row, /** @type {string} */ path) {
  let v = row;
  for (const k of path.split('.')) { if (v == null) return undefined; v = v[k]; }
  return v;
}

/** Hand a text to the browser as a file: UTF-8 with a byte order mark (Excel then reads accents correctly). */
export function download(/** @type {string} */ text, /** @type {string} */ name, /** @type {string} [type] */ type = 'text/csv') {
  const blob = new Blob(['﻿', text], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Export what the person looks at. `ctx`: the view (`host`), the client, the rows of the list in the response (`of`), the visible columns, the options.
 * `progress(text)` tells how far it is; `signal` cancels. Resolves with a message to show (the file is cut), or '' .
 * @param {{ host: any, client: any, of: string, columns: { field: string, label: string }[], name: string, limit: number, signal: AbortSignal, progress: (text: string) => void }} ctx
 */
export async function run({ host, client, of, columns, name, limit, signal, progress }) {
  const store = client.store;
  const ticked = host.selectedRefs().map((r) => store.denormalize(r));
  if (ticked.length) { download(toCsv(columns, ticked), name); return ''; }

  const op = client.op(host.get.startsWith('/') ? `GET ${host.get}` : host.get);
  const server = op.export; // hint: { "export": { "listUsers": "exportUsers" } }
  const params = { ...host.params };
  delete params.limit; delete params.offset;
  if (server) {
    const { text } = await client.download(server, params, { signal });
    download(text, name);
    return '';
  }
  const pageSize = Number(client.api?.export?.pageSize) || 200;
  const rows = [];
  let total = Infinity, cut = false;
  const paged = (op.query ?? []).includes('limit') && (op.query ?? []).includes('offset');
  for (let offset = 0; rows.length < total && !signal.aborted; ) {
    const page = await client.load(op.id, paged ? { ...params, limit: pageSize, offset } : params);
    if (signal.aborted) break;
    const list = Array.isArray(page) ? page : pick(page, of) ?? [];
    if (typeof page?.total === 'number') total = page.total;
    rows.push(...list);
    offset += list.length;
    progress(Number.isFinite(total) ? `${Math.min(rows.length, limit)} / ${Math.min(total, limit)}` : String(rows.length));
    if (!paged || !list.length || (!Number.isFinite(total) && list.length < pageSize)) break; // not paged, the end, or no total to count to: a short page is the last
    if (rows.length >= limit) { cut = rows.length < total || (!Number.isFinite(total) && list.length === pageSize); break; }
  }
  if (signal.aborted) return 'cancelled';
  const out = rows.slice(0, limit);
  download(toCsv(columns, out), name);
  const lost = !paged && Number.isFinite(total) && rows.length < total;
  if (cut || rows.length > limit) return `The file is cut: it holds the first ${out.length} rows.`;
  return lost ? `Only the ${rows.length} rows that are loaded were exported.` : '';
}
