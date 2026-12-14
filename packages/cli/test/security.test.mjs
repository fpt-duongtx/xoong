// ADR-0023: `xoong sync` reads securitySchemes and the security of each operation (operations.json, api.d.ts), and doctor reports XO190 to XO193.
import { describe, it, expect } from 'vitest';
import { analyze, runtimeTable, generateDts } from '../src/openapi.js';

const op = (id, extra = {}) => ({ operationId: id, responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'string' } } } } } }, default: { description: 'e' } }, ...extra });
const doc = (extra = {}) => ({
  openapi: '3.0.3', info: { title: 't', version: '1' },
  security: [{ session: [] }],
  paths: {
    '/login': { post: op('login', { security: [] }) },
    '/me': { get: op('getMe') },
    '/users': { get: op('listUsers', { security: [{ oauth: ['users:read'] }] }) },
    '/open': { get: op('open', { security: [{}, { session: [] }] }) },
  },
  components: { securitySchemes: {
    session: { type: 'apiKey', in: 'cookie', name: 'sid' },
    oauth: { type: 'oauth2', flows: { authorizationCode: { authorizationUrl: 'https://idp/authorize', tokenUrl: 'https://idp/token', scopes: { 'users:read': 'read', 'users:write': 'write' } } } },
  } },
  ...extra,
});

describe('security in operations.json', () => {
  const a = analyze(doc());
  it('keeps the schemes the client needs, never a secret', () => {
    expect(a.securitySchemes).toEqual({
      session: { kind: 'cookie', name: 'sid' },
      oauth: { kind: 'oauth2', flows: ['authorizationCode'], authorizationUrl: 'https://idp/authorize', tokenUrl: 'https://idp/token', scopes: ['users:read', 'users:write'] },
    });
  });
  it('applies the document default, lets an operation override it, and leaves public operations without security', () => {
    expect(a.operations.getMe.security).toEqual([{ session: [] }]);
    expect(a.operations.listUsers.security).toEqual([{ oauth: ['users:read'] }]);
    expect(a.operations.login.security).toBeUndefined();
    expect(a.operations.open.security).toBeUndefined(); // an empty alternative makes the credential optional
  });
  it('runtimeTable writes securitySchemes and the auth hints, and nothing when the document has none', () => {
    const table = runtimeTable(analyze(doc(), { hints: { auth: { login: 'login', me: 'getMe' } } }));
    expect(table.securitySchemes.session.kind).toBe('cookie');
    expect(table.auth).toEqual({ login: 'login', me: 'getMe' });
    const plain = runtimeTable(analyze({ openapi: '3.0.3', info: { title: 't', version: '1' }, paths: { '/a': { get: op('a') } } }));
    expect('securitySchemes' in plain).toBe(false);
    expect('auth' in plain).toBe(false);
  });
  it('api.d.ts names the schemes and the scopes', () => {
    const dts = generateDts(a);
    expect(dts).toContain('export type SecuritySchemeName = "session" | "oauth";');
    expect(dts).toContain('export type Scope = "users:read";');
  });
});

describe('findings', () => {
  const find = (d, hints) => analyze(d, { hints }).problems.filter((p) => /^XO19\d$/.test(p.code));
  it('XO190: an operation names a scheme the document does not define (with the closest one)', () => {
    const d = doc(); d.paths['/me'].get.security = [{ sesion: [] }];
    const [p] = find(d);
    expect(p).toMatchObject({ level: 'error', code: 'XO190', where: 'GET /me' });
    expect(p.fix).toBe('Use "session"');
  });
  it('XO191: operations need a credential and nothing says how to get one', () => {
    const d = doc(); d.components.securitySchemes = { token: { type: 'http', scheme: 'bearer' } }; d.security = [{ token: [] }]; delete d.paths['/users']; delete d.paths['/open'];
    expect(find(d)[0]).toMatchObject({ level: 'warn', code: 'XO191' });
    expect(find(d, { auth: { login: 'login' } })).toEqual([]); // the hint says where the token comes from
  });
  it('XO191 does not fire for a cookie session, or for OAuth with the authorization code flow', () => {
    expect(find(doc())).toEqual([]);
  });
  it('XO192: an OAuth scheme without the authorization code flow, or with flows the client never uses', () => {
    const d = doc(); d.components.securitySchemes.oauth = { type: 'oauth2', flows: { implicit: { authorizationUrl: 'https://idp/a', scopes: {} } } };
    const [p] = find(d);
    expect(p).toMatchObject({ level: 'warn', code: 'XO192' });
    expect(p.message).toContain('authorization code and PKCE');
    d.components.securitySchemes.oauth = { type: 'oauth2', flows: { password: { tokenUrl: 'https://idp/t', scopes: {} }, authorizationCode: { authorizationUrl: 'https://idp/a', tokenUrl: 'https://idp/t', scopes: {} } } };
    expect(find(d)[0].message).toContain('password');
  });
  it('XO193: an auth hint that is not a key, or names no operation', () => {
    const found = find(doc(), { auth: { logn: 'login', login: 'logon' } });
    expect(found.map((p) => p.where)).toEqual(['hints.auth.logn', 'hints.auth.login']);
    expect(found[0].message).toContain('closest: "login"');
    expect(found[1].fix).toBe('Use "login"');
  });
  it('a document with no security is unchanged', () => {
    expect(find({ openapi: '3.0.3', info: { title: 't', version: '1' }, paths: { '/a': { get: op('a') } } })).toEqual([]);
  });
});
