// ADR-0028: `xoong generate` writes list, detail, new and edit screens per resource and the router; every file passes `xoong check`.
import { describe, it, expect } from 'vitest';
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyze, runtimeTable } from '../src/openapi.js';
import { findResources, generate, addToIndex, words } from '../src/generate.js';
import { checkFiles } from '../src/check.js';

const User = { type: 'object', required: ['id', 'name'], properties: { id: { type: 'integer' }, name: { type: 'string' }, email: { type: 'string', format: 'email' }, createdAt: { type: 'string', format: 'date-time' }, password: { type: 'string', format: 'password', writeOnly: true } } };
const Key = { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' } } };
const ok = (schema) => ({ 200: { description: 'ok', content: { 'application/json': { schema } } } });
const body = (schema) => ({ required: true, content: { 'application/json': { schema } } });
const doc = (security) => ({
  openapi: '3.0.3', info: { title: 'Team', version: '1' },
  ...(security ? { security: [{ session: [] }], components: { securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'sid' } }, schemas: { User, Key } } } : { components: { schemas: { User, Key } } }),
  paths: {
    '/users': {
      get: { operationId: 'listUsers', parameters: ['sort', 'limit', 'offset'].map((name) => ({ name, in: 'query', schema: { type: 'string' } })), responses: ok({ type: 'object', properties: { items: { type: 'array', items: { $ref: '#/components/schemas/User' } }, total: { type: 'integer' } } }) },
      post: { operationId: 'createUser', requestBody: body({ type: 'object', properties: { name: { type: 'string' } } }), responses: ok({ $ref: '#/components/schemas/User' }) },
    },
    '/users/{id}': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
      get: { operationId: 'getUser', responses: ok({ $ref: '#/components/schemas/User' }) },
      patch: { operationId: 'updateUser', requestBody: body({ type: 'object', properties: { name: { type: 'string' } } }), responses: ok({ $ref: '#/components/schemas/User' }) },
      delete: { operationId: 'deleteUser', responses: { 204: { description: 'gone' } } },
    },
    '/users/{id}/disable': { parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], post: { operationId: 'disableUser', responses: ok({ $ref: '#/components/schemas/User' }) } },
    '/users/{id}/keys': { parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }], get: { operationId: 'listKeys', responses: ok({ type: 'array', items: { $ref: '#/components/schemas/Key' } }) } },
    '/login': { post: { operationId: 'login', security: [], requestBody: body({ type: 'object', properties: { email: { type: 'string' }, password: { type: 'string', format: 'password' } } }), responses: ok({ $ref: '#/components/schemas/User' }) } },
    '/health': { get: { operationId: 'health', security: [], responses: ok({ type: 'object', properties: { up: { type: 'boolean' } } }) } },
  },
});

const project = async (d, hints) => {
  const dir = await mkdtemp(join(tmpdir(), 'xoong-generate-'));
  await writeFile(join(dir, 'openapi.json'), JSON.stringify(d));
  if (hints) await writeFile(join(dir, 'xoong.hints.json'), JSON.stringify(hints));
  return dir;
};

describe('resources', () => {
  it('groups a collection, its item operations, its actions and the collection under an item', () => {
    const { resources, notDrawn } = findResources(analyze(doc(false)));
    expect(resources.map((r) => r.slug)).toEqual(['users']);
    const [r] = resources;
    expect([r.list.id, r.create?.id, r.read?.id, r.update?.id, r.remove?.id, r.param]).toEqual(['listUsers', 'createUser', 'getUser', 'updateUser', 'deleteUser', 'id']);
    expect(r.actions.map((x) => x.op.id)).toEqual(['disableUser']);
    expect(r.children.map((c) => c.res.list.id)).toEqual(['listKeys']);
    expect(r.fields.map((f) => f.name)).toEqual(['id', 'name', 'email', 'createdAt']); // a password is never drawn
    expect(notDrawn.map((o) => o.id).sort()).toEqual(['health', 'login']);
  });
  it('words: the labels the table and form use', () => {
    expect(words('createdAt')).toBe('Created at');
    expect(words('first_name')).toBe('First name');
  });
});

describe('xoong generate', () => {
  it('writes the four screens and the router, and xoong check finds no error in them', async () => {
    const dir = await project(doc(false));
    const r = await generate(join(dir, 'openapi.json'), { dir });
    expect(r.findings).toEqual([]);
    expect(r.files.map((f) => f.path).sort()).toEqual(['index.html', 'screens/users/detail.html', 'screens/users/edit.html', 'screens/users/list.html', 'screens/users/new.html']);
    const list = await readFile(join(dir, 'screens/users/list.html'), 'utf8');
    expect(list).toContain('<xo-table columns="name,email,createdAt:Created at:datetime" sortable page-size="25"');
    expect(list).toContain('<button xo-click="DELETE /users/{id}" xo-confirm=');
    const detail = await readFile(join(dir, 'screens/users/detail.html'), 'utf8');
    expect(detail).toContain('<xo-view get="getUser" p-id=":id">');
    expect(detail).toContain('<h1>{name}</h1>');
    expect(r.notes.join('\n')).toMatch(/"spa": true/);
    expect(detail).toContain('<xo-view get="listKeys" p-id=":id">');
    expect(detail).toContain('xo-click="POST /users/{id}/disable"');
    const index = await readFile(join(dir, 'index.html'), 'utf8');
    expect(index).toContain('<template xo-route="/users/:id/edit" layout="shell" title="Edit user" src="/screens/users/edit.html"></template>');
    // the command's own check is the one users run: the page and its route files
    const table = runtimeTable(analyze(doc(false)));
    const cwd = process.cwd();
    process.chdir(dir);
    try { expect((await checkFiles(['.'], table)).findings.filter((f) => f.level === 'error')).toEqual([]); } finally { process.chdir(cwd); }
  });

  it('with security: auth="required" on the routes, xo-can on what needs a credential, and a sign-in route from the auth hint', async () => {
    const dir = await project(doc(true), { auth: { login: 'login' } });
    const r = await generate(join(dir, 'openapi.json'), { dir, hints: join(dir, 'xoong.hints.json') });
    expect(r.findings).toEqual([]);
    const index = await readFile(join(dir, 'index.html'), 'utf8');
    expect(index).toMatch(/xo-route="\/users" layout="shell" title="Users" auth="required"/);
    expect(index).toContain('<template xo-route="/login" title="Sign in" auth="none">');
    expect(await readFile(join(dir, 'screens/users/list.html'), 'utf8')).toContain('class="danger" xo-can>Delete</button>');
  });

  it('never overwrites a screen, adds only the missing routes and links to an existing page, and --dry writes nothing', async () => {
    const dir = await project(doc(false));
    await generate(join(dir, 'openapi.json'), { dir });
    await writeFile(join(dir, 'screens/users/list.html'), '<p>mine</p>');
    const again = await generate(join(dir, 'openapi.json'), { dir });
    expect(again.files.find((f) => f.path === 'screens/users/list.html')?.action).toBe('skip');
    expect(again.files.some((f) => f.path === 'index.html')).toBe(false); // nothing missing: the page is not touched
    expect(await readFile(join(dir, 'screens/users/list.html'), 'utf8')).toBe('<p>mine</p>');

    const dry = await project(doc(false));
    const plan = await generate(join(dry, 'openapi.json'), { dir: dry, dry: true });
    expect(plan.written).toBe(false);
    expect((await readdir(dry)).sort()).toEqual(['openapi.json']);
  });

  it('addToIndex puts routes before </xo-router> and links in the layout nav, and says what it could not place', () => {
    const [r] = findResources(analyze(doc(false))).resources;
    const page = '<xo-router>\n  <template xo-layout="shell"><nav>\n    <a href="/">Home</a>\n  </nav><main xo-outlet></main></template>\n</xo-router>\n';
    const { html, notes } = addToIndex(page, [r]);
    expect(notes).toEqual([]);
    expect(html).toContain('<a href="/users">Users</a>');
    expect(html.indexOf('xo-route="/users"')).toBeLessThan(html.indexOf('</xo-router>'));
    expect(addToIndex('<p>no router</p>', [r]).notes.join('\n')).toMatch(/no <xo-router>/);
  });

  it('--only names resources, and an unknown one is refused with the list', async () => {
    const dir = await project(doc(false));
    await expect(generate(join(dir, 'openapi.json'), { dir, only: ['usrs'] })).rejects.toThrow(/no resource named usrs\. The document has: users/);
  });
});
