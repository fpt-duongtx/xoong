import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { sync, doctor } from '../src/commands.js';
import { convertDescription, detectFormat, FORMAT_NAMES } from '../src/convert/index.js';
import { schemaFromExamples, mergeSchemas } from '../src/convert/infer.js';
import { parseProto } from '../src/convert/proto.js';

const dir = new URL('./convert/', import.meta.url).pathname;
const cli = new URL('../src/cli.js', import.meta.url).pathname;
const run = promisify(execFile);
const tmp = () => mkdtemp(join(tmpdir(), 'xoong-convert-'));

test('the schema merge: types per field, null, required only where every example has it, formats, no enum', () => {
  const s = schemaFromExamples([
    { id: 1, name: 'a', at: '2026-01-02T03:04:05Z', mail: 'a@b.co', tag: null, kind: 'x', n: 1, tags: ['a'] },
    { id: 2, name: 'b', at: '2026-01-02T03:04:05Z', mail: 'a@b.co', tag: 'y', kind: 'z', n: 1.5, extra: true, tags: [] },
  ]);
  assert.deepEqual(s.required, ['id', 'name', 'at', 'mail', 'tag', 'kind', 'n', 'tags']);
  assert.deepEqual(s.properties.tag, { type: ['string', 'null'] });
  assert.deepEqual(s.properties.n, { type: 'number' });
  assert.deepEqual(s.properties.at, { type: 'string', format: 'date-time' });
  assert.deepEqual(s.properties.mail, { type: 'string', format: 'email' });
  assert.deepEqual(s.properties.kind, { type: 'string' }); // never an enum
  assert.deepEqual(s.properties.extra, { type: 'boolean' });
  assert.deepEqual(s.properties.tags, { type: 'array', items: { type: 'string' } });
  assert.deepEqual(mergeSchemas({ type: 'string' }, { type: 'integer' }), {}); // a field that changes type is any value
  assert.deepEqual(schemaFromExamples([{ a: null }]).properties.a, {}); // only ever null: unknown
  assert.deepEqual(schemaFromExamples([{ d: '2026-01-02' }, { d: 'soon' }]).properties.d, { type: 'string' }); // the format needs every example
});

test('detect: content first, the file name second, and OpenAPI is not a converted format', () => {
  assert.equal(detectFormat('{"info":{"schema":"https://schema.getpostman.com/json/collection/v2.1.0/collection.json"},"item":[]}'), 'postman');
  assert.equal(detectFormat('{"log":{"entries":[]}}', 'x.json'), 'har');
  assert.equal(detectFormat('syntax = "proto3";\nmessage A {}'), 'proto');
  assert.equal(detectFormat('message A { string a = 1; }', 'a.proto'), 'proto');
  assert.equal(detectFormat('{"swagger":"2.0","paths":{}}'), 'swagger2');
  assert.equal(detectFormat('swagger: "2.0"\npaths: {}\n', 'a.yaml'), 'swagger2');
  assert.equal(detectFormat('{"openapi":"3.0.3","paths":{}}'), undefined);
  assert.deepEqual(FORMAT_NAMES, ['postman', 'har', 'proto', 'swagger2']);
});

test('XO180: an unknown format is an error that names --format and the supported formats; a broken file says what is wrong', () => {
  const r = convertDescription('hello', { filename: 'notes.txt' });
  assert.equal(r.document, undefined);
  assert.equal(r.problems[0].code, 'XO180');
  assert.equal(r.problems[0].level, 'error');
  assert.match(r.problems[0].fix, /--format \(postman, har, proto, swagger2\)/);
  const bad = convertDescription('{"log":{"entries":[]}}', { format: 'har' });
  assert.match(bad.problems[0].message, /looks like har but could not be converted: the HAR file has no requests/);
  assert.match(convertDescription('{}', { format: 'nope' }).problems[0].message, /"nope" is not a format/);
  assert.equal(convertDescription('{"openapi":"3.1.0","paths":{}}').format, 'openapi'); // nothing to convert
});

test('HAR: no header, cookie or body value reaches the document', async () => {
  const text = await readFile(join(dir, 'har/recording.har'), 'utf8');
  const out = JSON.stringify(convertDescription(text, { filename: 'r.har' }).document);
  for (const secret of ['secret', 'sid', 'abc', 'Authorization', 'ada@example.com', 'Ada']) assert.ok(!out.includes(secret), `${secret} must not be in the document`);
  assert.match(out, /api\.example\.com/); // the origin, in the description only
});

test('HAR: --origin picks the origin, an origin that is not in the file is refused with the list', async () => {
  const text = await readFile(join(dir, 'har/recording.har'), 'utf8');
  const bad = convertDescription(text, { filename: 'r.har', origin: 'https://nowhere.example.com' });
  assert.match(bad.problems[0].message, /no request goes to https:\/\/nowhere\.example\.com \(the origins in the file: https:\/\/api\.example\.com, https:\/\/cdn\.example\.com\)/);
  const cdn = convertDescription(text, { filename: 'r.har', origin: 'https://cdn.example.com' });
  assert.deepEqual(cdn.document.paths, {}); // its one request is an image: left out, and said so
  assert.match(cdn.problems.find((p) => p.where === 'content').message, /^1 request whose content is not JSON/);
});

test('HAR XO182 and the paths hint: "literal" confirms a separate path, a template merges it', async () => {
  const text = await readFile(join(dir, 'har/recording.har'), 'utf8');
  const plain = convertDescription(text, { filename: 'r.har' });
  const xo182 = plain.problems.find((p) => p.code === 'XO182');
  assert.equal(xo182.where, '/users/me');
  assert.match(xo182.fix, /"\/users\/me": "literal"/);
  assert.ok(plain.document.paths['/users/me']);
  const literal = convertDescription(text, { filename: 'r.har', hints: { paths: { '/users/me': 'literal' } } });
  assert.equal(literal.problems.find((p) => p.code === 'XO182'), undefined);
  assert.ok(literal.document.paths['/users/me']);
  const merged = convertDescription(text, { filename: 'r.har', hints: { paths: { '/users/me': '/users/{id}' } } });
  assert.equal(merged.document.paths['/users/me'], undefined);
  const get = merged.document.paths['/users/{id}'].get;
  assert.equal(get.parameters[0].name, 'id');
  const renamed = convertDescription(text, { filename: 'r.har', hints: { paths: { '/users/{id}': '/users/{userId}' } } });
  assert.ok(renamed.document.paths['/users/{userId}']);
});

test('Postman: names make operation ids (XO183), operationIds hint renames, a duplicate name gets a number, auth and scripts are findings', async () => {
  const collection = { info: { name: 'T' }, item: [
    { name: 'List', request: { method: 'GET', url: '/a' }, response: [{ code: 200, body: '{"x":1}' }] },
    { name: 'List', request: { method: 'GET', url: '/b' }, response: [{ code: 200, body: '{"x":1}' }] },
    { name: '', request: { method: 'GET', url: '/c/:id', auth: { type: 'bearer' } }, response: [] },
  ] };
  const r = convertDescription(JSON.stringify(collection), { filename: 'c.json', hints: { operationIds: { list2: 'listB' } } });
  assert.deepEqual(Object.values(r.document.paths).map((p) => p.get.operationId), ['list', 'listB', 'getCById']);
  assert.ok(r.problems.some((p) => p.code === 'XO184' && /authentication/.test(p.message)));
  assert.equal(r.problems.filter((p) => p.code === 'XO183').length, 2); // the renamed one is not a made-up id any more
});

test('Postman: a placeholder in a JSON body, form bodies and a request given as a string are read', () => {
  const collection = { info: { name: 'T' }, item: [
    { name: 'a', request: { method: 'POST', url: 'localhost:3000/a', body: { mode: 'raw', raw: '{"n": {{n}}, "s": "{{s}}"}' } } },
    { name: 'b', request: { method: 'POST', url: '{{baseUrl}}/b', body: { mode: 'formdata', formdata: [{ key: 'f', type: 'file' }, { key: 't', type: 'text', value: 'x' }] } } },
    { name: 'c', request: 'https://x.example.com/c' },
  ] };
  const doc = convertDescription(JSON.stringify(collection), { filename: 'c.json' }).document;
  assert.deepEqual(Object.keys(doc.paths), ['/a', '/b', '/c']);
  assert.deepEqual(doc.paths['/a'].post.requestBody.content['application/json'].schema, { $ref: '#/components/schemas/ARequest' });
  assert.deepEqual(doc.components.schemas.ARequest, { type: 'object', properties: { n: {}, s: { type: 'string' } }, required: ['n', 's'] });
  assert.deepEqual(Object.keys(doc.paths['/b'].post.requestBody.content), ['multipart/form-data']);
  assert.equal(doc.paths['/b'].post.requestBody.content['multipart/form-data'].schema.properties.f.format, 'binary');
});

test('proto: the parser reads comments, nested types, oneof, map, options and several bindings', () => {
  const f = parseProto(`syntax = "proto3"; package p; /* c */ import public "x.proto";
    service S { rpc A(Req) returns (stream Res); rpc B(Req) returns (Res) { option deprecated = true; option (google.api.http) = { post: "/b" body: "*" additional_bindings { put: "/b2" } }; } }
    message Req { message In { int32 a = 1; } map<string, In> m = 1; oneof o { string x = 2; bool y = 3; } repeated In list = 4 [json_name = "items"]; reserved 9; }
    message Res {} enum E { A = 0; reserved 5; }`);
  assert.deepEqual(f.imports, ['x.proto']);
  assert.equal(f.services[0].rpcs[0].stream, true);
  assert.equal(f.services[0].rpcs[1].http.additional_bindings[0].put, '/b2');
  assert.deepEqual(f.messages[0].fields.map((x) => x.name), ['m', 'x', 'y', 'list']);
  assert.equal(f.messages[0].fields[3].jsonName, 'items');
  assert.throws(() => parseProto('message { }', 'a.proto'), /a\.proto: line 1/);
});

test('proto: a type from a file that was not found is any value, with XO184 that names --proto-path', () => {
  const r = convertDescription('syntax = "proto3"; import "other.proto"; service S { rpc G(R) returns (R) { option (google.api.http) = { get: "/g" }; } } message R { other.Thing t = 1; }', { filename: 'a.proto' });
  assert.deepEqual(r.document.components.schemas.R.properties.t, {});
  assert.match(r.problems.find((p) => p.where === 'imports').fix, /--proto-path/);
});

test('sync of a Postman collection writes .xoong/openapi.json with the header, and the other files as for OpenAPI', async () => {
  const out = await tmp();
  const a = await sync(join(dir, 'postman/collection.json'), { out });
  assert.ok(a.operations.listProducts);
  assert.ok(a.problems.some((p) => p.code === 'XO181')); // the conversion's findings come with the analysis
  const doc = JSON.parse(await readFile(join(out, 'openapi.json'), 'utf8'));
  assert.equal(doc['x-xoong-converted-from'].format, 'postman');
  assert.match(doc['x-xoong-converted-from'].source, /collection\.json$/);
  assert.deepEqual((await readdir(out)).sort(), ['api.d.ts', 'openapi.json', 'operations.json', 'xoong.html-data.json']);
  const ops = JSON.parse(await readFile(join(out, 'operations.json'), 'utf8'));
  assert.equal(ops.operations.getProduct.path, '/products/{id}');
  // an OpenAPI document is not converted, so no openapi.json appears
  const plain = await tmp();
  await sync(new URL('./fixture.json', import.meta.url).pathname, { out: plain });
  assert.ok(!(await readdir(plain)).includes('openapi.json'));
});

test('sync of a .proto file reads imports from its folder and --proto-path', async () => {
  const out = await tmp();
  const a = await sync(join(dir, 'proto/shop.proto'), { out });
  assert.ok(a.operations.getProduct && a.operations.updateProduct);
  assert.equal(a.problems.filter((p) => /not found/.test(p.message)).length, 0);
  const lone = await tmp();
  await writeFile(join(lone, 'shop.proto'), (await readFile(join(dir, 'proto/shop.proto'), 'utf8')));
  const b = await sync(join(lone, 'shop.proto'), { out: join(lone, 'o') });
  assert.ok(b.problems.some((p) => p.code === 'XO184' && /Dimensions/.test(p.message))); // types.proto is not next to it
  const c = await sync(join(lone, 'shop.proto'), { out: join(lone, 'o'), protoPath: [join(dir, 'proto')] });
  assert.ok(!c.problems.some((p) => /Dimensions/.test(p.message)));
});

test('doctor prints the findings of the conversion with the others; an unknown format is XO180 and a failing exit', async () => {
  const { text, errors } = await doctor(join(dir, 'har/recording.har'));
  assert.equal(errors, 0);
  assert.match(text, /XO182 \/users\/me/);
  assert.match(text, /XO183 GET \/users/);
  const hints = join(await tmp(), 'hints.json');
  await writeFile(hints, JSON.stringify({ paths: { '/users/me': 'literal' } }));
  assert.doesNotMatch((await doctor(join(dir, 'har/recording.har'), { hints })).text, /XO182/);
  const notes = join(await tmp(), 'notes.txt');
  await writeFile(notes, 'hello');
  const bad = await doctor(notes);
  assert.equal(bad.errors, 1);
  assert.match(bad.text, /error XO180/);
  await assert.rejects(sync(notes, { out: await tmp() }), /not recognised/);
});

test('Swagger 2 goes through the layer: converted, written, and the dropped security definitions are XO184', async () => {
  const sw = { swagger: '2.0', info: { title: 'S', version: '1' }, securityDefinitions: { k: { type: 'apiKey' } }, paths: { '/p': { get: { operationId: 'getP', responses: { 200: { description: 'ok', schema: { type: 'object', properties: { a: { type: 'string' } } } } } } } } };
  const r = convertDescription(JSON.stringify(sw), { filename: 's.json' });
  assert.equal(r.format, 'swagger2');
  assert.match(r.document.openapi, /^3\./);
  assert.equal(r.problems[0].code, 'XO184');
  const out = await tmp();
  const file = join(out, 's.json');
  await writeFile(file, JSON.stringify(sw));
  await sync(file, { out: join(out, 'o') });
  assert.equal(JSON.parse(await readFile(join(out, 'o/openapi.json'), 'utf8'))['x-xoong-converted-from'].format, 'swagger2');
});

test('xoong convert writes an ordinary OpenAPI file (no generated marker), prints the findings, and refuses what it cannot read', async () => {
  const out = join(await tmp(), 'nested/api.json');
  const { stdout, stderr } = await run(process.execPath, [cli, 'convert', join(dir, 'har/recording.har'), '--out', out]);
  assert.match(stdout, /converted har to OpenAPI 3\.1: 7 operations, \d+ findings\n {2}written: .*api\.json\n {2}next: xoong sync/);
  assert.match(stderr, /warning XO182 \/users\/me/);
  const doc = JSON.parse(await readFile(out, 'utf8'));
  assert.equal(doc.openapi, '3.1.0');
  assert.equal(doc['x-xoong-converted-from'], undefined);
  const yaml = join(await tmp(), 'api.yaml');
  await run(process.execPath, [cli, 'convert', join(dir, 'postman/collection.json'), '--out', yaml]);
  assert.match(await readFile(yaml, 'utf8'), /^openapi: 3\.1\.0/);
  await assert.rejects(run(process.execPath, [cli, 'convert', new URL('./fixture.json', import.meta.url).pathname]), (e) => /already; there is nothing to convert/.test(e.stderr) && e.code === 1);
  await assert.rejects(run(process.execPath, [cli, 'convert', join(dir, 'har/recording.har'), '--format', 'nope']), (e) => /nope/.test(e.stderr));
  const notes = join(await tmp(), 'n.txt');
  await writeFile(notes, 'hello');
  await assert.rejects(run(process.execPath, [cli, 'convert', notes]), (e) => /XO180|not recognised/.test(e.stderr) && e.code === 1);
});

test('xoong sync --origin and --proto-path reach the converters', async () => {
  const out = await tmp();
  const { stdout } = await run(process.execPath, [cli, 'sync', join(dir, 'har/recording.har'), '--origin', 'https://api.example.com', '--out', out]);
  assert.match(stdout, /synced 7 operations/);
  const { stdout: p } = await run(process.execPath, [cli, 'sync', join(dir, 'proto/shop.proto'), '--proto-path', dir, '--out', out]);
  assert.match(p, /synced 6 operations/);
});
