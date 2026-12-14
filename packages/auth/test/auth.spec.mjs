// ADR-0023: configureAuth in a (simulated) page: cookie session, bearer from the app's login, OAuth with PKCE, one shared refresh, the routes.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createClient } from '@xoong/data';
import { configureAuth, auth } from '@xoong/auth';

const op = (id, method, path, extra = {}) => [id, { id, method, path, ...extra }];
const api = (extra = {}) => ({ version: 1, entities: {}, operations: Object.fromEntries([
  op('login', 'POST', '/login', { body: true }), op('refresh', 'POST', '/refresh', { body: true, bodyFields: [{ name: 'refresh_token' }] }), op('logout', 'POST', '/logout'),
  op('getMe', 'GET', '/me', { security: [{ s: [] }] }), op('listOrders', 'GET', '/orders', { security: [{ s: [] }] }), op('createOrder', 'POST', '/orders', { body: true, security: [{ s: [] }] }),
  op('createOrderKeyed', 'POST', '/orders/keyed', { body: true, uuid: ['key'], security: [{ s: [] }] }),
]), ...extra });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const wait = (ms = 15) => new Promise((r) => setTimeout(r, ms));

/** A server that knows one token: requests with it answer, others get 401. `calls` lists "METHOD /path token". */
function server({ valid = 'a1', next = 'a2' } = {}) {
  const s = { valid, calls: [], refreshes: 0, refreshAnswers: [{ access_token: next, refresh_token: 'r2' }] };
  s.fetch = async (url, init = {}) => {
    const path = new URL(url, 'http://x').pathname;
    const tok = (init.headers?.authorization ?? '').replace('Bearer ', '');
    s.calls.push(`${init.method ?? 'GET'} ${path} ${tok}`);
    if (path === '/login') return json({ access_token: 'a1', refresh_token: 'r1' });
    if (path === '/refresh') { s.refreshes++; await wait(20); const a = s.refreshAnswers.shift(); if (!a) return json({}, 401); s.valid = a.access_token; return json(a); }
    if (path === '/logout') return json(null, 204);
    if (path === '/me') return tok === s.valid ? json({ id: 1, name: 'Ada', scopes: ['orders:read'] }) : json({}, 401);
    return tok === s.valid ? json([{ id: 1 }]) : json({ title: 'no' }, 401);
  };
  return s;
}
const LOGIN = { auth: { login: 'login', refresh: 'refresh', logout: 'logout', me: 'getMe' } };
const make = (s, options = {}) => {
  const table = api(LOGIN);
  const { client } = configureAuth({ api: table, fetch: s.fetch, ...options });
  return { client, c: createClient({ ...client, api: table, retry: 0 }) };
};

beforeEach(() => { auth.status.value = 'unknown'; auth.user.value = null; history.replaceState(null, '', '/'); sessionStorage.clear(); });

describe('bearer token from the app\'s own login', () => {
  it('keeps the token of the login answer in memory and sends it', async () => {
    const s = server();
    const { c } = make(s);
    await wait();
    expect(auth.status.value).toBe('signed-out');
    await c.mutate('login', {});
    await wait();
    expect(auth.status.value).toBe('signed-in');
    await c.load('listOrders');
    expect(s.calls).toContain('GET /orders a1');
    expect(sessionStorage.length).toBe(0); // memory by default, never localStorage
    expect(localStorage.length).toBe(0);
  });

  it('persist: "session" keeps it in sessionStorage, and a reload finds it', async () => {
    const s = server();
    const { c } = make(s, { persist: 'session' });
    await c.mutate('login', {});
    expect(JSON.parse(sessionStorage.getItem('xoong.auth')).access).toBe('a1');
    const again = make(s, { persist: 'session' });
    await wait();
    expect(auth.status.value).toBe('signed-in');
    expect(auth.user.value.name).toBe('Ada');
    expect(again.c).toBeTruthy();
  });

  it('a 401 waits for one shared refresh, then every request is sent again once with the new token', async () => {
    const s = server();
    const { c } = make(s);
    await c.mutate('login', {});
    await wait();
    s.valid = 'expired'; // the token a1 stops working
    s.calls.length = 0;
    const [a, b] = await Promise.all([c.load('listOrders'), c.load('getMe')]);
    expect(a).toEqual([{ id: 1 }]);
    expect(b.name).toBe('Ada');
    expect(s.refreshes).toBe(1); // two 401s, one refresh
    expect(s.calls.filter((x) => x.endsWith(' a2')).length).toBe(2);
    expect(s.calls.filter((x) => x.startsWith('POST /refresh')).length).toBe(1);
  });

  it('a failed refresh signs the person out: no retry loop, the credential is forgotten', async () => {
    const s = server();
    s.refreshAnswers = [];
    const { c } = make(s);
    await c.mutate('login', {});
    await wait();
    s.valid = 'expired';
    await expect(c.load('listOrders')).rejects.toMatchObject({ status: 401 });
    expect(auth.status.value).toBe('signed-out');
    expect(s.refreshes).toBe(1);
    s.calls.length = 0;
    await expect(c.load('listOrders')).rejects.toMatchObject({ status: 401 });
    expect(s.calls.some((x) => x.includes('authorization') || x.endsWith(' a1'))).toBe(false); // nothing is sent with the old token
  });

  it('a write is not repeated unless its operation has an idempotency key', async () => {
    const s = server();
    const { c } = make(s);
    await c.mutate('login', {});
    await wait();
    s.valid = 'expired'; s.refreshAnswers = [{ access_token: 'a3' }];
    await expect(c.mutate('createOrder', { n: 1 })).rejects.toMatchObject({ status: 401 });
    expect(s.refreshes).toBe(0); // the 401 went back to the screen
    s.valid = 'expired2';
    const ok = await c.mutate('createOrderKeyed', { n: 1 });
    expect(ok).toBeTruthy();
    expect(s.refreshes).toBe(1);
  });

  it('signOut calls the logout operation, forgets the person and goes to the sign-in route', async () => {
    const s = server();
    const { c } = make(s);
    await c.mutate('login', {});
    await wait();
    const told = [];
    const listen = (e) => told.push(e.detail.reason);
    globalThis.addEventListener('xo-signed-out', listen);
    await auth.signOut();
    globalThis.removeEventListener('xo-signed-out', listen);
    expect(told).toEqual(['sign-out']); // @xoong/offline forgets what it kept for this person
    expect(s.calls.some((x) => x.startsWith('POST /logout'))).toBe(true);
    expect(auth.status.value).toBe('signed-out');
    expect(auth.user.value).toBe(null);
  });
});

describe('cookie session', () => {
  it('sends credentials, reads the person from auth.me, and is signed out on a 401', async () => {
    const table = api({ securitySchemes: { s: { kind: 'cookie', name: 'sid' } }, auth: { me: 'getMe' } });
    const seen = [];
    const fetch = async (url, init) => { seen.push(init.credentials); return json({ id: 1, name: 'Ada', scopes: 'orders:read orders:write' }); };
    const { client } = configureAuth({ api: table, fetch });
    expect(client.credentials).toBe('include');
    await wait();
    expect(auth.status.value).toBe('signed-in');
    expect(auth.scopes.value).toEqual(['orders:read', 'orders:write']);
    configureAuth({ api: table, fetch: async () => json({}, 401) });
    await wait();
    expect(auth.status.value).toBe('signed-out');
  });
});

describe('routes: auth.enter', () => {
  it('lets a signed-in person through and sends the others to the sign-in route with returnTo', async () => {
    const table = api({ securitySchemes: { s: { kind: 'cookie', name: 'sid' } }, auth: { me: 'getMe' } });
    configureAuth({ api: table, fetch: async () => json({}, 401), signInPath: '/signin' });
    await wait();
    expect(auth.enter('/orders?page=2')).toBe('/signin?returnTo=%2Forders%3Fpage%3D2');
    expect(auth.enter('//evil.example')).toBe('/signin?returnTo=%2F'); // only a path of this site
    expect(auth.enter('/\t/evil.example')).toBe('/signin?returnTo=%2F'); // the URL parser drops the tab, leaving //evil.example
    expect(auth.enter('/\\evil.example')).toBe('/signin?returnTo=%2F');
    auth.status.value = 'signed-in';
    expect(auth.enter('/orders')).toBeUndefined();
  });
});

describe('OAuth 2 with PKCE', () => {
  const table = () => api({ securitySchemes: { s: { kind: 'oauth2', flows: ['authorizationCode'], authorizationUrl: 'https://idp.test/authorize', tokenUrl: 'https://idp.test/token', scopes: ['orders:read'] } } });
  let assigned;
  beforeEach(() => { assigned = null; vi.spyOn(window.location, 'assign').mockImplementation((u) => { assigned = u; }); });

  it('signIn redirects with a S256 challenge, a state and the redirect URI; implicit and password are never used', async () => {
    configureAuth({ api: table(), clientId: 'app1', fetch: async () => json({}) });
    await auth.signIn('/orders');
    const url = new URL(assigned);
    expect(url.origin + url.pathname).toBe('https://idp.test/authorize');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/);
    expect(url.searchParams.get('client_id')).toBe('app1');
    expect(url.searchParams.get('redirect_uri')).toBe(`${location.origin}/auth/callback`);
    const saved = JSON.parse(sessionStorage.getItem('xoong.auth.pkce'));
    expect(url.searchParams.get('state')).toBe(saved.state);
    expect(saved.returnTo).toBe('/orders');
  });

  it('needs a client id, and says so', async () => {
    configureAuth({ api: table(), fetch: async () => json({}) });
    await expect(auth.signIn('/')).rejects.toThrow(/clientId/);
  });

  it('refuses a document without the authorization code flow, naming PKCE', async () => {
    configureAuth({ api: api({ securitySchemes: { s: { kind: 'oauth2', flows: ['implicit'] } } }), clientId: 'a', fetch: async () => json({}) });
    await expect(auth.signIn('/')).rejects.toThrow(/PKCE/);
  });

  it('the callback exchanges the code with the verifier, then continues at returnTo', async () => {
    const requests = [];
    const fetch = async (url, init) => { requests.push({ url: String(url), body: new URLSearchParams(init?.body) }); return json({ access_token: 'T', refresh_token: 'R', expires_in: 60, scope: 'orders:read' }); };
    sessionStorage.setItem('xoong.auth.pkce', JSON.stringify({ verifier: 'v'.repeat(43), state: 'st', returnTo: '/orders' }));
    history.replaceState(null, '', '/auth/callback?code=abc&state=st');
    configureAuth({ api: table(), clientId: 'app1', fetch });
    await wait();
    expect(location.pathname).toBe('/orders');
    expect(requests[0].url).toBe('https://idp.test/token');
    expect(Object.fromEntries(requests[0].body)).toMatchObject({ grant_type: 'authorization_code', code: 'abc', client_id: 'app1', code_verifier: 'v'.repeat(43) });
    expect(auth.status.value).toBe('signed-in');
    expect(auth.scopes.value).toEqual(['orders:read']);
    expect(sessionStorage.getItem('xoong.auth.pkce')).toBe(null);
  });

  it('a callback whose state does not match is ignored', async () => {
    const fetch = vi.fn(async () => json({ access_token: 'T' }));
    sessionStorage.setItem('xoong.auth.pkce', JSON.stringify({ verifier: 'v', state: 'st', returnTo: '/' }));
    history.replaceState(null, '', '/auth/callback?code=abc&state=other');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    configureAuth({ api: table(), clientId: 'a', fetch });
    await wait();
    expect(fetch).not.toHaveBeenCalled();
    expect(auth.status.value).toBe('signed-out');
  });

  it('renews with the refresh token when a request answers 401', async () => {
    const calls = [];
    let valid = 'T';
    const fetch = async (url, init = {}) => {
      const path = new URL(url, 'http://x').pathname;
      const tok = (init.headers?.authorization ?? '').replace('Bearer ', '');
      calls.push(`${path} ${tok}`);
      if (path === '/token') { const b = new URLSearchParams(init.body); if (b.get('grant_type') === 'refresh_token') { valid = 'T2'; return json({ access_token: 'T2' }); } valid = 'T'; return json({ access_token: 'T', refresh_token: 'R' }); }
      return tok === valid ? json([]) : json({}, 401);
    };
    const t = table(); t.securitySchemes.s.tokenUrl = '/token';
    sessionStorage.setItem('xoong.auth.pkce', JSON.stringify({ verifier: 'v', state: 'st', returnTo: '/' }));
    history.replaceState(null, '', '/auth/callback?code=abc&state=st');
    const { client } = configureAuth({ api: t, clientId: 'a', fetch });
    await wait();
    const c = createClient({ ...client, api: t, retry: 0 });
    valid = 'other';
    await c.load('listOrders');
    expect(calls.filter((x) => x.startsWith('/token')).length).toBe(2); // the code, then one refresh
    expect(calls.at(-1)).toBe('/orders T2');
  });
});

describe('auth.allows (xo-can)', () => {
  const t = api({ securitySchemes: { s: { kind: 'cookie' } }, auth: { me: 'getMe' } });
  t.operations.listOrders.security = [{ s: ['orders:read'] }];
  t.operations.createOrder.security = [{ s: ['orders:write'] }];
  t.operations.login.security = undefined;
  it('compares the scopes of the operation with the scopes of the person; public operations need only a known status', async () => {
    configureAuth({ api: t, fetch: async () => json({ id: 1, scopes: ['orders:read'] }) });
    expect(auth.allows('listOrders')).toBe(false); // status unknown
    await wait();
    expect(auth.allows('listOrders')).toBe(true);
    expect(auth.allows('POST /orders')).toBe(false);
    expect(auth.allows('login')).toBe(true);
    expect(auth.allows('nope')).toBeUndefined();
    expect(auth.allows('POST /orders', { can: { createOrder: true } })).toBe(true); // the record says so
  });
  it('the permissions operation of the hints decides instead of scopes', async () => {
    const t2 = { ...t, auth: { me: 'getMe', permissions: 'listOrders' } };
    configureAuth({ api: t2, fetch: async (url) => (String(url).endsWith('/me') ? json({ id: 1, scopes: ['orders:read'] }) : json(['createOrder', 'GET /orders'])) });
    await wait();
    expect(auth.allows('createOrder')).toBe(true);
    expect(auth.allows('listOrders')).toBe(true);
    expect(auth.allows('createOrderKeyed')).toBe(false);
  });
});
