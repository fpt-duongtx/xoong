// @ts-check
/**
 * Protocol Buffers with google.api.http annotations to OpenAPI 3.1, with a small parser for the part of the language that is needed
 * (syntax, package, import, message, enum, oneof, map, service, rpc and options). Each annotated unary RPC is an operation; messages are
 * schemas in the proto3 JSON mapping (int64 as string, enums as names, Timestamp as date-time, wrappers as nullable).
 * `convert` reads no files: the text of the imported files comes in `options.imports` (`{ "path/in/import.proto": "text" }`, see resolveImports in index.js).
 */
import { camel, pascal } from './infer.js';

// ---- tokens ----
/** @typedef {{ t: 'id' | 'str' | 'num' | 'sym', v: string, line: number }} Token */
function tokenize(/** @type {string} */ text) {
  /** @type {Token[]} */ const out = [];
  let i = 0; let line = 1;
  while (i < text.length) {
    const c = text[i];
    if (c === '\n') { line++; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (text.startsWith('//', i)) { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (text.startsWith('/*', i)) { const end = text.indexOf('*/', i + 2); const stop = end < 0 ? text.length : end + 2; line += (text.slice(i, stop).match(/\n/g) ?? []).length; i = stop; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1; let s = '';
      while (j < text.length && text[j] !== c) { if (text[j] === '\\' && j + 1 < text.length) { s += text[j + 1]; j += 2; } else s += text[j++]; }
      out.push({ t: 'str', v: s, line }); i = j + 1; continue;
    }
    const rest = text.slice(i, i + 200);
    const id = /^\.?[A-Za-z_]\w*(\.[A-Za-z_]\w*)*/.exec(rest);
    if (id) { out.push({ t: 'id', v: id[0], line }); i += id[0].length; continue; }
    const num = /^-?(0[xX][0-9a-fA-F]+|\d+(\.\d+)?([eE][+-]?\d+)?)/.exec(rest);
    if (num) { out.push({ t: 'num', v: num[0], line }); i += num[0].length; continue; }
    out.push({ t: 'sym', v: c, line }); i++;
  }
  return out;
}

// ---- parser ----
/** @typedef {{ name: string, type: string, repeated: boolean, map?: { key: string, value: string }, required: boolean, jsonName?: string }} Field */
/** @typedef {{ name: string, fields: Field[], messages: Message[], enums: Enum[] }} Message */
/** @typedef {{ name: string, values: string[] }} Enum */
/** @typedef {{ name: string, request: string, response: string, stream: boolean, http?: any }} Rpc */

export function parseProto(/** @type {string} */ text, /** @type {string} */ label = 'proto') {
  const tokens = tokenize(text);
  let p = 0;
  const fail = (/** @type {string} */ m) => { throw new Error(`${label}: line ${tokens[Math.min(p, tokens.length - 1)]?.line ?? 1}: ${m}`); };
  const peek = () => tokens[p];
  const next = () => tokens[p++] ?? fail('unexpected end of file');
  const isSym = (/** @type {string} */ v) => peek()?.t === 'sym' && peek().v === v;
  const expect = (/** @type {string} */ v) => { const t = next(); if (t.v !== v) { p--; fail(`expected "${v}" but found "${t.v}"`); } };
  const skipBlock = () => { let depth = 1; while (depth && p < tokens.length) { const t = next(); if (t.t === 'sym') depth += t.v === '{' ? 1 : t.v === '}' ? -1 : 0; } };
  const skipStatement = () => { let depth = 0; while (p < tokens.length) { const t = next(); if (t.t === 'sym') { if (t.v === '{') depth++; else if (t.v === '}') depth--; else if (t.v === ';' && depth <= 0) return; } } };

  function aggregate() { // after "{": key: value pairs, nested "key { ... }", until "}"
    const o = /** @type {any} */ ({});
    while (!isSym('}')) {
      const k = next();
      if (k.t === 'sym') continue; // stray ; or ,
      if (isSym(':')) next();
      let v;
      if (isSym('{')) { next(); v = aggregate(); } else { const t = next(); v = t.v; if (t.t === 'sym' && t.v === '-') v = '-' + next().v; }
      if (k.v in o || k.v === 'additional_bindings') o[k.v] = [].concat(o[k.v] ?? [], v); else o[k.v] = v;
    }
    next();
    return o;
  }
  function optionStatement() { // after "option"
    let name = '';
    while (!isSym('=')) name += next().v;
    next();
    let value;
    if (isSym('{')) { next(); value = aggregate(); } else { const t = next(); value = t.v; if (t.t === 'sym' && t.v === '-') value = '-' + next().v; }
    while (!isSym(';')) next();
    next();
    return { name, value };
  }
  function fieldOptions() { // "[...]" after a field number
    let required = false; let jsonName; let depth = 1; let inside = '';
    next();
    while (depth && p < tokens.length) {
      const t = next();
      if (t.t === 'sym') depth += t.v === '[' ? 1 : t.v === ']' ? -1 : 0;
      if (depth) inside += t.v + ' ';
    }
    if (/field_behavior.*REQUIRED/.test(inside)) required = true;
    const m = /json_name\s*=\s*(\S+)/.exec(inside); if (m) jsonName = m[1];
    return { required, jsonName };
  }
  function parseField(/** @type {Message} */ into) {
    let repeated = false;
    while (['repeated', 'optional', 'required'].includes(peek().v) && tokens[p + 1].t !== 'sym') { repeated = next().v === 'repeated'; }
    let type = next().v; /** @type {Field['map']} */ let map;
    if (type === 'map' && isSym('<')) { next(); const key = next().v; expect(','); const value = next().v; expect('>'); map = { key, value }; type = 'map'; }
    const name = next().v; expect('='); next();
    const opts = isSym('[') ? fieldOptions() : { required: false, jsonName: undefined };
    expect(';');
    into.fields.push({ name, type, repeated, ...(map ? { map } : {}), required: opts.required, ...(opts.jsonName ? { jsonName: opts.jsonName } : {}) });
  }
  function parseMessage() {
    const name = next().v; expect('{');
    /** @type {Message} */ const m = { name, fields: [], messages: [], enums: [] };
    while (!isSym('}')) {
      const t = peek();
      if (t.t === 'sym') { next(); continue; } // ;
      if (t.v === 'message') { next(); m.messages.push(parseMessage()); }
      else if (t.v === 'enum') { next(); m.enums.push(parseEnum()); }
      else if (t.v === 'oneof') { next(); next(); expect('{'); while (!isSym('}')) { if (peek().v === 'option') skipStatement(); else if (peek().t === 'sym') next(); else parseField(m); } next(); }
      else if (['option', 'reserved', 'extensions'].includes(t.v)) skipStatement();
      else if (t.v === 'extend') { next(); next(); expect('{'); skipBlock(); }
      else parseField(m);
    }
    next();
    return m;
  }
  function parseEnum() {
    const name = next().v; expect('{');
    /** @type {Enum} */ const e = { name, values: [] };
    while (!isSym('}')) {
      const t = peek();
      if (t.t === 'sym') { next(); continue; }
      if (t.v === 'option' || t.v === 'reserved') { skipStatement(); continue; }
      e.values.push(next().v); expect('='); next(); if (isSym('[')) fieldOptions(); expect(';');
    }
    next();
    return e;
  }
  function parseService() {
    const name = next().v; expect('{');
    /** @type {Rpc[]} */ const rpcs = [];
    while (!isSym('}')) {
      const t = peek();
      if (t.t === 'sym') { next(); continue; }
      if (t.v !== 'rpc') { skipStatement(); continue; }
      next();
      const rpcName = next().v; expect('(');
      let stream = false;
      if (peek().v === 'stream') { next(); stream = true; }
      const request = next().v; expect(')');
      if (next().v !== 'returns') { p--; fail('expected "returns"'); }
      expect('(');
      if (peek().v === 'stream') { next(); stream = true; }
      const response = next().v; expect(')');
      /** @type {Rpc} */ const rpc = { name: rpcName, request, response, stream };
      if (isSym('{')) {
        next();
        while (!isSym('}')) {
          if (peek().v === 'option') { next(); const o = optionStatement(); if (o.name === '(google.api.http)' && typeof o.value === 'object') rpc.http = o.value; } else next();
        }
        next();
      } else expect(';');
      rpcs.push(rpc);
    }
    next();
    return { name, rpcs };
  }

  const file = { package: '', imports: /** @type {string[]} */ ([]), messages: /** @type {Message[]} */ ([]), enums: /** @type {Enum[]} */ ([]), services: /** @type {{ name: string, rpcs: Rpc[] }[]} */ ([]) };
  while (p < tokens.length) {
    const t = next();
    if (t.t === 'sym') continue;
    if (t.v === 'syntax' || t.v === 'edition' || t.v === 'option') { p--; skipStatement(); }
    else if (t.v === 'package') { file.package = next().v; expect(';'); }
    else if (t.v === 'import') { if (['public', 'weak'].includes(peek().v)) next(); file.imports.push(next().v); expect(';'); }
    else if (t.v === 'message') file.messages.push(parseMessage());
    else if (t.v === 'enum') file.enums.push(parseEnum());
    else if (t.v === 'service') file.services.push(parseService());
    else { p--; fail(`unexpected "${t.v}"`); }
  }
  return file;
}

// ---- conversion ----
const INT32 = new Set(['int32', 'sint32', 'sfixed32', 'uint32', 'fixed32']);
const INT64 = new Set(['int64', 'sint64', 'sfixed64', 'uint64', 'fixed64']);
/** The well-known types, as JSON schemas. */
const WELL_KNOWN = /** @type {Record<string, any>} */ ({
  'google.protobuf.Timestamp': { type: 'string', format: 'date-time' },
  'google.protobuf.Duration': { type: 'string', format: 'duration' },
  'google.protobuf.FieldMask': { type: 'string' },
  'google.protobuf.Empty': { type: 'object' },
  'google.protobuf.Struct': { type: 'object', additionalProperties: true },
  'google.protobuf.Any': { type: 'object', additionalProperties: true },
  'google.protobuf.Value': {},
  'google.protobuf.ListValue': { type: 'array', items: {} },
  'google.protobuf.StringValue': { type: ['string', 'null'] },
  'google.protobuf.BytesValue': { type: ['string', 'null'], format: 'byte' },
  'google.protobuf.BoolValue': { type: ['boolean', 'null'] },
  'google.protobuf.Int32Value': { type: ['integer', 'null'], format: 'int32' },
  'google.protobuf.UInt32Value': { type: ['integer', 'null'] },
  'google.protobuf.Int64Value': { type: ['string', 'null'], format: 'int64' },
  'google.protobuf.UInt64Value': { type: ['string', 'null'], format: 'uint64' },
  'google.protobuf.FloatValue': { type: ['number', 'null'] },
  'google.protobuf.DoubleValue': { type: ['number', 'null'] },
});
const HTTP_VERBS = ['get', 'put', 'post', 'delete', 'patch'];

export const proto = {
  name: 'proto',
  detect(/** @type {string} */ text, /** @type {string} */ filename = '') {
    if (/(^|\n)\s*syntax\s*=\s*["']proto[23]["']/.test(text) || /(^|\n)\s*edition\s*=/.test(text)) return true;
    return /\.proto$/i.test(filename) && /(^|\n)\s*(message|service)\s+\w+/.test(text);
  },
  /** The files an import list names (for the caller that reads them). */
  imports(/** @type {string} */ text) { return parseProto(text).imports; },
  convert(/** @type {string} */ text, /** @type {any} */ options = {}) {
    /** @type {any[]} */ const problems = [];
    const main = parseProto(text, options.filename ?? 'proto');
    const files = [main, ...Object.entries(options.imports ?? {}).map(([name, t]) => parseProto(/** @type {string} */ (t), name))];

    /** @type {Map<string, { kind: 'message' | 'enum', node: any }>} */
    const registry = new Map();
    const register = (/** @type {string} */ scope, /** @type {Message[]} */ messages, /** @type {Enum[]} */ enums) => {
      const qualify = (/** @type {string} */ n) => (scope ? `${scope}.${n}` : n);
      for (const e of enums) registry.set(qualify(e.name), { kind: 'enum', node: e });
      for (const m of messages) { registry.set(qualify(m.name), { kind: 'message', node: m }); register(qualify(m.name), m.messages, m.enums); }
    };
    for (const f of files) register(f.package, f.messages, f.enums);

    const resolveType = (/** @type {string} */ name, /** @type {string} */ scope) => {
      if (name.startsWith('.')) return registry.has(name.slice(1)) ? name.slice(1) : undefined;
      for (let s = scope; ; s = s.includes('.') ? s.slice(0, s.lastIndexOf('.')) : '') {
        const fqn = s ? `${s}.${name}` : name;
        if (registry.has(fqn)) return fqn;
        if (!s) break;
      }
      return undefined;
    };

    const schemas = /** @type {Record<string, any>} */ ({});
    const names = new Map(); const taken = new Map();
    const missing = new Set();
    const nameOf = (/** @type {string} */ fqn) => {
      if (names.has(fqn)) return names.get(fqn);
      const pkg = main.package;
      const short = (fqn.startsWith(pkg + '.') && pkg ? fqn.slice(pkg.length + 1) : fqn).split('.').map(pascal).join('');
      const name = taken.has(short) && taken.get(short) !== fqn ? fqn.split('.').map(pascal).join('') : short;
      names.set(fqn, name); taken.set(name, fqn);
      return name;
    };
    const scalar = (/** @type {string} */ t) => {
      if (INT32.has(t)) return { type: 'integer', format: t.startsWith('u') || t.startsWith('fixed') ? 'uint32' : 'int32' };
      if (INT64.has(t)) return { type: 'string', format: t.startsWith('u') || t === 'fixed64' ? 'uint64' : 'int64' };
      if (t === 'float' || t === 'double') return { type: 'number', format: t };
      if (t === 'bool') return { type: 'boolean' };
      if (t === 'string') return { type: 'string' };
      if (t === 'bytes') return { type: 'string', format: 'byte' };
      return undefined;
    };
    const typeSchema = (/** @type {string} */ t, /** @type {string} */ scope) => {
      const s = scalar(t); if (s) return s;
      const fqn = resolveType(t, scope) ?? (WELL_KNOWN[t.replace(/^\./, '')] ? t.replace(/^\./, '') : undefined);
      if (!fqn) { missing.add(t); return {}; }
      if (WELL_KNOWN[fqn] && !registry.has(fqn)) return structuredClone(WELL_KNOWN[fqn]);
      const entry = /** @type {any} */ (registry.get(fqn));
      if (entry.kind === 'enum') return { type: 'string', enum: entry.node.values };
      const name = nameOf(fqn);
      if (!schemas[name]) { schemas[name] = {}; schemas[name] = messageSchema(fqn); }
      return { $ref: `#/components/schemas/${name}` };
    };
    const fieldSchema = (/** @type {Field} */ f, /** @type {string} */ scope) => {
      if (f.map) return { type: 'object', additionalProperties: typeSchema(f.map.value, scope) };
      const s = typeSchema(f.type, scope);
      return f.repeated ? { type: 'array', items: s } : s;
    };
    const jsonName = (/** @type {Field} */ f) => f.jsonName ?? camel(f.name).replace(/^$/, f.name);
    function messageSchema(/** @type {string} */ fqn, /** @type {Set<string>} */ without = new Set()) {
      const m = /** @type {Message} */ (/** @type {any} */ (registry.get(fqn)).node);
      const properties = {}; const required = [];
      for (const f of m.fields) {
        if (without.has(f.name)) continue;
        properties[jsonName(f)] = fieldSchema(f, fqn);
        if (f.required) required.push(jsonName(f));
      }
      return { type: 'object', properties, ...(required.length ? { required } : {}) };
    }
    const fieldOf = (/** @type {string} */ fqn, /** @type {string} */ dotted) => {
      let scope = fqn; /** @type {Field | undefined} */ let f;
      for (const part of dotted.split('.')) {
        const m = /** @type {Message | undefined} */ (registry.get(scope)?.node);
        f = m?.fields.find((x) => x.name === part);
        if (!f) return undefined;
        const t = resolveType(f.type, scope); if (t) scope = t;
      }
      return f && { field: f, scope };
    };

    // operations
    /** @type {Record<string, any>} */ const paths = {};
    const usedIds = new Set();
    const uniqueId = (/** @type {string} */ id, /** @type {string} */ service) => { let x = id; if (usedIds.has(x)) x = camel(service) + pascal(id); for (let n = 2; usedIds.has(x); n++) x = id + n; usedIds.add(x); return x; };
    /** @type {{ $ref: string }[]} */ const errorRefs = [];
    for (const service of main.services) {
      for (const rpc of service.rpcs) {
        const where = `${service.name}.${rpc.name}`;
        if (rpc.stream) { problems.push({ level: 'warn', code: 'XO184', where, message: `${where} is a streaming RPC, which has no REST form`, fix: 'Use <xo-view> over a server-sent events route of your own, or leave it out' }); continue; }
        if (!rpc.http) { problems.push({ level: 'warn', code: 'XO184', where, message: `${where} has no google.api.http annotation, so it has no HTTP path`, fix: 'Add option (google.api.http) = { get: "/v1/..." }; to the rpc' }); continue; }
        const reqFqn = resolveType(rpc.request, `${main.package}`); const resFqn = resolveType(rpc.response, `${main.package}`) ?? (WELL_KNOWN[rpc.response] ? rpc.response : undefined);
        if (!reqFqn && !WELL_KNOWN[rpc.request]) { problems.push({ level: 'warn', code: 'XO184', where, message: `the request type ${rpc.request} of ${where} was not found`, fix: 'Pass the folder of the imported files with --proto-path' }); continue; }
        const bindings = [rpc.http, ...[].concat(rpc.http.additional_bindings ?? [])];
        bindings.forEach((b, index) => {
          const verb = HTTP_VERBS.find((v) => typeof b[v] === 'string') ?? (b.custom ? String(b.custom.kind).toLowerCase() : undefined);
          const raw = verb && (b[verb] ?? b.custom?.path);
          if (!verb || typeof raw !== 'string') return;
          /** @type {string[]} */ const bound = []; // the fields the path binds
          /** @type {string[]} */ const pathParams = []; // the parameters of the path (a field can have several wildcards)
          // {name=products/*}: the literal parts stay in the path and each * is a parameter (its value is the part the * matches)
          const path = raw.replace(/\{([^}=]+)(?:=([^}]*))?\}/g, (_, n, pattern) => {
            bound.push(n);
            let stars = 0;
            return (pattern ?? '*').split('/').map((part) => {
              if (!/^\*{1,2}$/.test(part)) return part;
              const name = stars++ ? `${n}${stars}` : n;
              pathParams.push(name);
              return `{${name}}`;
            }).join('/');
          });
          const parameters = pathParams.map((name) => { const hit = reqFqn ? fieldOf(reqFqn, name) : undefined; return { name, in: 'path', required: true, schema: hit ? typeSchema(hit.field.type, hit.scope) : { type: 'string' } }; });
          const top = new Set(bound.filter((n) => !n.includes('.')));
          const bodyRule = typeof b.body === 'string' ? b.body : '';
          const request = /** @type {Message | undefined} */ (reqFqn ? registry.get(reqFqn)?.node : undefined);
          /** @type {any} */ let requestBody;
          if (request && reqFqn && bodyRule === '*') {
            requestBody = { required: true, content: { 'application/json': { schema: top.size ? messageSchema(reqFqn, top) : typeSchema(rpc.request, main.package) } } };
          } else if (request && reqFqn && bodyRule) {
            const hit = fieldOf(reqFqn, bodyRule);
            if (hit) requestBody = { required: true, content: { 'application/json': { schema: fieldSchema(hit.field, reqFqn) } } };
          }
          if (request && reqFqn && bodyRule !== '*') {
            const skip = new Set([...bound.map((n) => n.split('.')[0]), ...(bodyRule ? [bodyRule] : [])]);
            const addQuery = (/** @type {Message} */ m, /** @type {string} */ scope, /** @type {string} */ prefix, /** @type {number} */ depth, /** @type {Set<string>} */ skipNames) => {
              for (const f of m.fields) {
                if (skipNames.has(f.name) || f.map) continue;
                const name = prefix + jsonName(f);
                const t = resolveType(f.type, scope);
                const entry = t ? registry.get(t) : undefined;
                if (entry?.kind === 'message' && !WELL_KNOWN[t ?? '']) { if (depth < 2 && !f.repeated) addQuery(entry.node, /** @type {string} */ (t), name + '.', depth + 1, new Set()); continue; }
                const s = typeSchema(f.type, scope);
                parameters.push({ name, in: 'query', schema: f.repeated ? { type: 'array', items: s } : s });
              }
            };
            addQuery(request, reqFqn, '', 0, skip);
          }
          let id = camel(rpc.name) || rpc.name;
          id = uniqueId(index ? `${id}${index + 1}` : id, service.name);
          const responses = /** @type {any} */ ({});
          const respName = typeof b.response_body === 'string' && b.response_body ? b.response_body : typeof rpc.http.response_body === 'string' ? rpc.http.response_body : '';
          const respRegistry = resFqn ? registry.get(resFqn) : undefined;
          if (rpc.response === 'google.protobuf.Empty' || resFqn === 'google.protobuf.Empty') responses['200'] = { description: 'OK' };
          else if (resFqn && respName && respRegistry) { const hit = fieldOf(resFqn, respName); responses['200'] = { description: 'OK', content: { 'application/json': { schema: hit ? fieldSchema(hit.field, resFqn) : typeSchema(rpc.response, main.package) } } }; }
          else responses['200'] = { description: 'OK', content: { 'application/json': { schema: typeSchema(rpc.response, main.package) } } };
          const errorSchema = { $ref: '' };
          errorRefs.push(errorSchema);
          responses.default = { description: 'Error', content: { 'application/json': { schema: errorSchema } } };
          const item = paths[path] ?? (paths[path] = {});
          item[verb] = { operationId: id, tags: [service.name], ...(parameters.length ? { parameters } : {}), ...(requestBody ? { requestBody } : {}), responses };
        });
      }
    }
    if (missing.size) problems.push({ level: 'warn', code: 'XO184', where: 'imports', message: `the types ${[...missing].join(', ')} were not found, so their fields are described as any value`, fix: 'Pass the folder that holds the imported .proto files with --proto-path (the google/api and google/protobuf ones are built in)' });
    if (errorRefs.length) {
      let status = 'Status'; for (let n = 2; schemas[status]; n++) status = `Status${n}`;
      schemas[status] = { type: 'object', properties: { code: { type: 'integer', format: 'int32' }, message: { type: 'string' }, details: { type: 'array', items: { type: 'object', additionalProperties: true } } } };
      for (const r of errorRefs) r.$ref = `#/components/schemas/${status}`;
    }
    return { document: { openapi: '3.1.0', info: { title: main.services[0]?.name ?? 'API', version: '0.0.0' }, paths, components: { schemas } }, problems };
  },
};
