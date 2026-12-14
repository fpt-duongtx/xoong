import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSource, sync } from '../src/commands.js';
import { readLocal, parseText, mergeExpansion, MAX_YAML_MERGE_EXPANSION } from '../src/load-files.js';
import { parseDocument } from 'yaml';

const write = async (dir, files) => {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(join(dir, name, '..'), { recursive: true });
    await writeFile(join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
  }
};
const folder = () => mkdtemp(join(tmpdir(), 'xoong-load-'));

const entry = {
  openapi: '3.0.3', info: { title: 'Split', version: '1' },
  paths: {
    '/pets': { $ref: './paths/pets.yaml' },
    '/owners': { get: { operationId: 'listOwners', parameters: [{ $ref: './params.json#/limit' }], responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'array', items: { $ref: './schemas/owner.yaml' } } } } } } } },
  },
};

describe('a document of several files', () => {
  it('follows relative $refs: schemas become named components, path items and parameters are copied in', async () => {
    const dir = await folder();
    await write(dir, {
      'openapi.json': entry,
      'paths/pets.yaml': `get:\n  operationId: listPets\n  responses:\n    '200':\n      description: ok\n      content:\n        application/json:\n          schema:\n            type: array\n            items:\n              $ref: ../schemas/pet.yaml\n`,
      'schemas/pet.yaml': `type: object\nrequired: [id]\nproperties:\n  id: { type: integer }\n  owner:\n    $ref: ./owner.yaml\n  friends:\n    type: array\n    items:\n      $ref: '#'\n  address:\n    $ref: './common.yaml#/definitions/Address'\n`,
      'schemas/owner.yaml': `type: object\nproperties:\n  id: { type: integer }\n  name: { type: string }\n`,
      'schemas/common.yaml': `definitions:\n  Address:\n    type: object\n    properties:\n      city: { type: string }\n      owner:\n        $ref: '#/definitions/Owner'\n  Owner:\n    type: object\n    properties:\n      id: { type: integer }\n`,
      'params.json': { limit: { name: 'limit', in: 'query', schema: { type: 'integer' } } },
    });
    const { document, problems } = await loadSource(dir);
    expect(problems).toEqual([]);
    expect(document.paths['/pets'].get.operationId).toBe('listPets');
    expect(document.paths['/owners'].get.parameters[0]).toEqual({ name: 'limit', in: 'query', schema: { type: 'integer' } });
    const schemas = document.components.schemas;
    expect(document.paths['/pets'].get.responses[200].content['application/json'].schema.items).toEqual({ $ref: '#/components/schemas/pet' });
    expect(schemas.pet.properties.owner).toEqual({ $ref: '#/components/schemas/owner' }); // one schema for one file, however it is reached
    expect(document.paths['/owners'].get.responses[200].content['application/json'].schema.items).toEqual({ $ref: '#/components/schemas/owner' });
    expect(schemas.pet.properties.friends.items).toEqual({ $ref: '#/components/schemas/pet' }); // a schema that holds itself ends
    expect(schemas.pet.properties.address).toEqual({ $ref: '#/components/schemas/Address' });
    expect(schemas.Address.properties.owner).toEqual({ $ref: '#/components/schemas/Owner' }); // "#/..." inside a file points into that file
    expect(Object.keys(schemas).sort()).toEqual(['Address', 'Owner', 'owner', 'pet']);
  });

  it('is what xoong sync reads: no XO151, and the entities are found', async () => {
    const dir = await folder();
    await write(dir, { 'api.json': { ...entry, paths: { '/pets': { get: { operationId: 'listPets', responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'array', items: { $ref: './pet.json' } } } } } } } } } }, 'pet.json': { type: 'object', properties: { id: { type: 'integer' } } } });
    const out = join(dir, '.xoong');
    const a = await sync(dir, { out });
    expect(a.problems.filter((p) => p.code === 'XO151')).toEqual([]);
    expect(Object.keys(a.entities)).toEqual(['pet']);
  });

  it('keeps the schema name of a slot in components.schemas that is a $ref to a file', async () => {
    const dir = await folder();
    await write(dir, { 'openapi.json': { openapi: '3.0.3', info: { title: 't', version: '1' }, paths: {}, components: { schemas: { Pet: { $ref: './pet.json' } } } }, 'pet.json': { type: 'object', properties: { id: { type: 'integer' } } } });
    const { document } = await loadSource(join(dir, 'openapi.json'));
    expect(document.components.schemas.Pet.properties.id.type).toBe('integer');
  });

  it('says what it could not follow, as warnings with the place, and never reads outside the folder or from the network', async () => {
    const dir = await folder();
    await mkdir(join(dir, 'spec'));
    await write(dir, {
      'spec/openapi.json': { openapi: '3.0.3', info: { title: 't', version: '1' }, paths: {}, components: { schemas: {
        Gone: { type: 'object', properties: { a: { $ref: './missing.json' } } },
        Outside: { type: 'object', properties: { a: { $ref: '../secret.json' } } },
        Part: { type: 'object', properties: { a: { $ref: './other.json#/nope' } } },
        Remote: { type: 'object', properties: { a: { $ref: 'https://example.com/x.json' } } },
      } } },
      'secret.json': { type: 'string' }, 'spec/other.json': { type: 'object' },
    });
    const { document, problems } = await loadSource(join(dir, 'spec/openapi.json'));
    expect(problems.map((p) => [p.code, p.level])).toEqual([['XO190', 'warn'], ['XO190', 'warn'], ['XO190', 'warn']]);
    expect(problems[0].message).toMatch(/does not exist/);
    expect(problems[1].message).toMatch(/outside the folder/);
    expect(problems[2].message).toMatch(/does not exist in other.json/);
    expect(problems[0].where).toMatch(/#\/components\/schemas\/Gone\/properties\/a/);
    expect(document.components.schemas.Remote.properties.a.$ref).toBe('https://example.com/x.json'); // left for XO151, never fetched
    expect(document.components.schemas.Outside.properties.a).toEqual({ $ref: '../secret.json' }); // left as it was, the file was not read
  });

  it('ends a cycle of files between schemas, and reports one that is not between schemas', async () => {
    const dir = await folder();
    await write(dir, {
      'openapi.json': { openapi: '3.0.3', info: { title: 't', version: '1' }, paths: { '/a': { $ref: './a.json' } } },
      'a.json': { get: { responses: { 200: { description: 'ok', content: { 'application/json': { schema: { $ref: './s1.json' } } } } } }, post: { $ref: './a.json#/get' } },
      's1.json': { type: 'object', properties: { next: { $ref: './s2.json' } } },
      's2.json': { type: 'object', properties: { back: { $ref: './s1.json' } } },
    });
    const { document, problems } = await loadSource(dir);
    expect(document.components.schemas.s1.properties.next).toEqual({ $ref: '#/components/schemas/s2' });
    expect(document.components.schemas.s2.properties.back).toEqual({ $ref: '#/components/schemas/s1' });
    expect(problems.map((p) => p.code)).toEqual([]); // post -> get is a copy, not a cycle
  });

  it('picks the entry of a folder by its usual names, and says when it cannot', async () => {
    const dir = await folder();
    await write(dir, { 'one.json': {}, 'two.json': {} });
    const none = await readLocal(dir);
    expect(none.problems[0].code).toBe('XO192');
    expect(none.problems[0].message).toMatch(/one.json, two.json/);
    const empty = await folder();
    expect((await readLocal(empty)).problems[0].message).toMatch(/no OpenAPI file/);
    const both = await folder();
    await write(both, { 'openapi.yaml': 'openapi: 3.0.3', 'openapi.json': '{}' });
    expect((await readLocal(both)).problems[0].message).toMatch(/openapi.yaml, openapi.json/);
    const ok = await folder();
    await write(ok, { 'swagger.json': entry, 'notes.json': {} });
    expect((await readLocal(ok)).filename).toBe(join(ok, 'swagger.json'));
    await expect(loadSource(none.filename === '' ? dir : dir)).resolves.toMatchObject({ document: undefined, format: 'unknown' });
  });
});

describe('YAML merge keys', () => {
  const doc = `openapi: 3.0.3
info: { title: t, version: '1' }
x-base: &base
  type: object
  properties:
    id: { type: integer }
paths: {}
components:
  schemas:
    Pet:
      <<: *base
      required: [id]
`;
  it('are expanded', async () => {
    const dir = await folder();
    await write(dir, { 'openapi.yaml': doc });
    const { document } = await loadSource(join(dir, 'openapi.yaml'));
    expect(document.components.schemas.Pet).toEqual({ type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] });
  });

  it('are counted before they are expanded, and a document that would grow past the limit is refused', async () => {
    // each level merges the one before it twice: the library would build 2^30 values
    const levels = Array.from({ length: 30 }, (_, i) => `l${i}: &l${i}\n  <<: [*${i === 0 ? 'l0' : `l${i - 1}`}, *${i === 0 ? 'l0' : `l${i - 1}`}]\n  k${i}: 1`).join('\n');
    const bomb = `openapi: 3.0.3\ninfo: { title: t, version: '1' }\nbase: &l0\n  a: 1\n${levels.split('\n').slice(2).join('\n')}\npaths: {}\n`;
    expect(mergeExpansion(parseDocument(bomb, { merge: true }))).toBeGreaterThan(MAX_YAML_MERGE_EXPANSION);
    const dir = await folder();
    await write(dir, { 'openapi.yaml': bomb });
    const started = Date.now();
    const { document, problems } = await loadSource(join(dir, 'openapi.yaml'));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(document).toBeUndefined();
    expect(problems[0].code).toBe('XO191');
    expect(problems[0].message).toMatch(/limit of 250000/);
  });

  it('count nothing for a document without them, and an ordinary use costs only what it adds', () => {
    expect(mergeExpansion(parseDocument('a: 1\nb: [1, 2]\n', { merge: true }))).toBe(0);
    expect(mergeExpansion(parseDocument('base: &b\n  x: 1\n  y: 2\nn:\n  <<: *b\n  z: 3\n', { merge: true }))).toBeGreaterThan(0);
    expect(mergeExpansion(parseDocument('base: &b\n  x: 1\nn:\n  <<: *b\n', { merge: true }))).toBeLessThan(10);
  });

  it('parseText reads JSON and YAML, and reports a syntax error with the file name', () => {
    expect(parseText('{"a":1}', 'x.json').value).toEqual({ a: 1 });
    expect(parseText('a: [1,', 'x.yaml').problem.code).toBe('XO190');
    expect(parseText('{"a":', 'x.json').problem.message).toMatch(/x.json is not valid JSON/);
  });
});
