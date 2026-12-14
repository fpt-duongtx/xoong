// @ts-check
/**
 * HAR 1.2 to OpenAPI 3.1. The requests to one origin (`options.origin`, else the most common) are grouped by method and path template.
 * Ids in a path are found by shape (numbers, UUIDs, long hex, ULIDs) and hyphenated slugs that vary; a value that cannot be told apart
 * from an id (`/users/me` next to `/users/12`) stays a path of its own and is reported (XO182). Only JSON is kept. No header, cookie or
 * example value is copied into the document: only the shapes.
 */
import { schemaOfText } from './infer.js';
import { buildDocument } from './build.js';

const parseJson = (/** @type {string} */ text) => { try { return JSON.parse(text); } catch { return undefined; } };
const ID_SHAPES = [/^\d+$/, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, /^[0-9a-f]{16,}$/i, /^[0-9A-HJKMNP-TV-Z]{26}$/];
const isId = (/** @type {string} */ s) => ID_SHAPES.some((re) => re.test(s));
const isSlug = (/** @type {string} */ s) => /^[a-z0-9]+(-[a-z0-9]+)+$/i.test(s);
const STATIC_TYPES = new Set(['document', 'stylesheet', 'script', 'image', 'font', 'media', 'manifest', 'texttrack', 'other', 'ping']);
const singularOf = (/** @type {string} */ s) => (/ies$/.test(s) ? s.replace(/ies$/, 'y') : /(ss|us)$/.test(s) ? s : s.replace(/s$/, ''));

const body = (/** @type {any} */ content) => {
  if (!content || typeof content.text !== 'string' || !content.text) return undefined;
  const text = content.encoding === 'base64' ? Buffer.from(content.text, 'base64').toString('utf8') : content.text;
  return parseJson(text);
};
const isJsonMime = (/** @type {any} */ m) => /json/i.test(String(m ?? ''));

/** The template of segments, with the parameters named by what comes before them. */
function nameParams(/** @type {string[]} */ segs, /** @type {boolean[]} */ isParam) {
  const total = isParam.filter(Boolean).length;
  const taken = new Set();
  return segs.map((s, i) => {
    if (!isParam[i]) return s;
    let name = total === 1 ? 'id' : i > 0 && !isParam[i - 1] ? singularOf(segs[i - 1].toLowerCase()).replace(/[^a-z0-9]/g, '') + 'Id' : 'id';
    if (/^\{/.test(name) || name === 'Id') name = 'id';
    if (isSlug(s) && !isId(s)) name = total === 1 ? 'slug' : name;
    for (let n = 2; taken.has(name); n++) name = name.replace(/\d+$/, '') + n;
    taken.add(name);
    return `{${name}}`;
  });
}

export const har = {
  name: 'har',
  detect(/** @type {string} */ text, /** @type {string} */ filename = '') {
    if (/\.har$/i.test(filename) && text.trimStart()[0] === '{') return true;
    if (text.trimStart()[0] !== '{' || !text.includes('"entries"')) return false;
    return Array.isArray(parseJson(text)?.log?.entries);
  },
  convert(/** @type {string} */ text, /** @type {any} */ options = {}) {
    const archive = parseJson(text);
    if (!Array.isArray(archive?.log?.entries)) throw new Error('not a HAR file (no "log.entries")');
    /** @type {any[]} */ const problems = [];
    const entries = archive.log.entries.filter((e) => e?.request?.url && e?.request?.method);
    const originOf = (/** @type {string} */ u) => { try { return new URL(u).origin; } catch { return ''; } };
    const counts = new Map();
    for (const e of entries) counts.set(originOf(e.request.url), (counts.get(originOf(e.request.url)) ?? 0) + 1);
    const origin = options.origin ?? [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!origin) throw new Error('the HAR file has no requests');
    if (options.origin && !counts.has(options.origin)) throw new Error(`no request goes to ${options.origin} (the origins in the file: ${[...counts.keys()].join(', ')})`);

    let other = 0; let notJson = 0;
    const kept = [];
    for (const e of entries) {
      if (originOf(e.request.url) !== origin) { other++; continue; }
      if (e.request.method.toUpperCase() === 'OPTIONS') continue;
      const mime = e.response?.content?.mimeType;
      const sent = e.request.postData?.mimeType;
      if ((e._resourceType && STATIC_TYPES.has(String(e._resourceType).toLowerCase())) || !(isJsonMime(mime) || isJsonMime(sent) || (!e.response?.content?.text && e.request.method.toUpperCase() !== 'GET'))) { notJson++; continue; }
      kept.push(e);
    }
    if (other) problems.push({ level: 'warn', code: 'XO184', where: 'origins', message: `${other} ${other === 1 ? 'request' : 'requests'} to other origins than ${origin} ${other === 1 ? 'was' : 'were'} left out`, fix: 'Pass --origin <origin> to describe another one' });
    if (notJson) problems.push({ level: 'warn', code: 'XO184', where: 'content', message: `${notJson} ${notJson === 1 ? 'request' : 'requests'} whose content is not JSON (pages, scripts, styles, images, fonts) ${notJson === 1 ? 'was' : 'were'} left out`, fix: 'Nothing to do: xoong describes the JSON API' });

    // 1. paths: by hint, else by shape
    const hintPaths = options.hints?.paths ?? {};
    const concrete = [...new Set(kept.map((e) => new URL(e.request.url).pathname))];
    /** @type {Map<string, { segs: string[], isParam: boolean[], fixed: boolean }>} */
    const plan = new Map();
    for (const p of concrete) {
      const segs = p.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
      const hint = hintPaths[p];
      if (hint === 'literal') plan.set(p, { segs, isParam: segs.map(() => false), fixed: true });
      else if (typeof hint === 'string' && hint.startsWith('/')) {
        const t = hint.split('/').filter(Boolean);
        plan.set(p, t.length === segs.length ? { segs: t, isParam: t.map((s) => /^\{.*\}$/.test(s)), fixed: true } : { segs, isParam: segs.map(isId), fixed: false });
      } else plan.set(p, { segs, isParam: segs.map(isId), fixed: false });
    }
    // 2. slugs that vary: a hyphenated segment with several values where the rest of the path is the same
    const groups = new Map();
    for (const [p, v] of plan) {
      if (v.fixed) continue;
      v.segs.forEach((s, i) => {
        if (v.isParam[i] || !isSlug(s)) return;
        const key = v.segs.map((x, j) => (j === i ? '*' : v.isParam[j] ? '#' : x)).join('/');
        const g = groups.get(key) ?? groups.set(key, { i, values: new Set(), paths: [] }).get(key);
        g.values.add(s); g.paths.push(p);
      });
    }
    for (const g of groups.values()) if (g.values.size > 1) for (const p of g.paths) /** @type {any} */ (plan.get(p)).isParam[g.i] = true;

    /** @type {Map<string, { template: string, values: Record<string, string> }>} */
    const resolved = new Map();
    for (const [p, v] of plan) {
      const named = v.fixed ? v.segs : nameParams(v.segs, v.isParam);
      let template = '/' + named.join('/');
      const override = hintPaths[template];
      if (!v.fixed && typeof override === 'string' && override.startsWith('/') && override.split('/').filter(Boolean).length === named.length) template = override;
      const tsegs = template.split('/').filter(Boolean);
      const values = {};
      tsegs.forEach((s, i) => { const m = /^\{(.+)\}$/.exec(s); if (m) values[m[1]] = v.segs[i]; });
      resolved.set(p, { template, values });
    }
    // XO182: a literal path that could be a value of a templated one
    const templates = [...new Set([...resolved.values()].map((r) => r.template))].filter((t) => t.includes('{'));
    for (const [p, v] of plan) {
      if (v.fixed || resolved.get(p)?.template.includes('{')) continue;
      for (const t of templates) {
        const ts = t.split('/').filter(Boolean);
        if (ts.length === v.segs.length && ts.every((s, i) => /^\{/.test(s) || s === v.segs[i])) {
          problems.push({ level: 'warn', code: 'XO182', where: p, message: `"${p}" could be a value of the parameter in "${t}" or a path of its own; it is kept as its own path`, fix: `Add "paths": { "${p}": "literal" } to the hints file to confirm it, or { "${p}": "${t}" } to make it one operation` });
          break;
        }
      }
    }

    // 3. operations
    const operations = new Map();
    for (const e of kept) {
      const p = new URL(e.request.url).pathname;
      const { template, values } = /** @type {any} */ (resolved.get(p));
      const method = e.request.method.toUpperCase();
      const key = `${method} ${template}`;
      const op = operations.get(key) ?? operations.set(key, { method, path: template, tags: [], query: [], responses: {}, pathValues: {}, queryRuns: [] }).get(key);
      for (const [n, v] of Object.entries(values)) (op.pathValues[n] ??= []).push(v);
      const q = {};
      for (const { name, value } of e.request.queryString ?? []) (q[name] ??= []).push(String(value ?? ''));
      op.queryRuns.push(q);
      const sentJson = isJsonMime(e.request.postData?.mimeType) ? parseJson(e.request.postData?.text ?? '') : undefined;
      if (sentJson !== undefined) (op.body ??= { json: [] }).json.push(sentJson);
      else if (e.request.postData?.params?.length && /x-www-form-urlencoded/.test(e.request.postData.mimeType ?? '')) op.body ??= { form: Object.fromEntries(e.request.postData.params.map((x) => [x.name, schemaOfText([String(x.value ?? '')])])) };
      const status = String(e.response?.status ?? 200);
      if (status === '0' || status === '304') continue;
      const r = op.responses[status] ?? (op.responses[status] = { description: e.response?.statusText ?? '', examples: [] });
      const json = isJsonMime(e.response?.content?.mimeType) ? body(e.response.content) : undefined;
      if (json !== undefined) r.examples.push(json);
    }
    const ops = [...operations.values()].map((op) => {
      const names = [...new Set(op.queryRuns.flatMap((q) => Object.keys(q)))];
      const query = names.map((name) => {
        const values = op.queryRuns.flatMap((q) => q[name] ?? []);
        const many = op.queryRuns.some((q) => (q[name]?.length ?? 0) > 1);
        const schema = schemaOfText(values);
        return { name, schema: many ? { type: 'array', items: schema } : schema, required: op.queryRuns.every((q) => name in q) };
      });
      const pathTypes = Object.fromEntries(Object.entries(op.pathValues).map(([n, v]) => [n, schemaOfText(/** @type {string[]} */ (v))]));
      const { pathValues, queryRuns, ...rest } = op;
      return { ...rest, query, pathTypes };
    });
    const built = buildDocument({ title: `API recorded from ${origin}`, description: `Converted from a HAR file; the requests were sent to ${origin}.`, operations: ops, hints: options.hints, keepExamples: options.keepExamples });
    return { document: built.document, problems: [...problems, ...built.problems] };
  },
};
