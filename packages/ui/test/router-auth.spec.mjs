// ADR-0023: auth="required" on a route, or on <xo-router> for all of them.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mount, mockApi } from '@xoong/test';
import { router } from '@xoong/ui';
import { configureAuth, auth } from '@xoong/auth';

const table = {
  version: 1, entities: {},
  securitySchemes: { s: { kind: 'cookie', name: 'sid' } }, auth: { me: 'getMe' },
  operations: { getMe: { id: 'getMe', method: 'GET', path: '/me', security: [{ s: [] }] } },
};
let screen;
const until = async (fn, ms = 1000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await new Promise((r) => setTimeout(r, 5)); } throw new Error(`condition not met: ${fn}`); };
const go = async (path) => { const ok = await router.navigate(path); await screen.settle(); return ok; };
const signedOut = async () => { configureAuth({ api: table, fetch: async () => new Response('{}', { status: 401 }) }); await auth.ready; };

beforeEach(() => history.replaceState(null, '', '/'));
afterEach(() => { screen?.unmount(); history.replaceState(null, '', '/'); });

const APP = (attrs = '') => `<xo-router ${attrs}>
  <template xo-route="/"><h1>Home</h1></template>
  <template xo-route="/orders" auth="required"><h1>Orders</h1></template>
  <template xo-route="/login" auth="none"><h1>Login</h1></template>
  <template xo-route="/profile"><h1>Profile</h1></template>
  <template xo-route="*"><h1>Not found</h1></template>
</xo-router>`;
const open = async (html) => { screen = await mount(html, { api: mockApi(table, { getMe: () => ({}) }) }); await until(() => router.current); await screen.settle(); };

describe('auth="required"', () => {
  it('sends a signed-out person to the sign-in route with returnTo, and a signed-in one through', async () => {
    await signedOut();
    await open(APP());
    expect(screen.text('h1')).toBe('Home'); // a route without auth is open
    await go('/orders?page=2');
    expect(screen.text('h1')).toBe('Login');
    expect(router.current.path).toBe('/login');
    expect(router.current.query.get('returnTo')).toBe('/orders?page=2');
    auth.status.value = 'signed-in';
    await go('/orders');
    expect(screen.text('h1')).toBe('Orders');
  });

  it('on <xo-router> it covers every route, and auth="none" opts one out', async () => {
    await signedOut();
    await open(APP('auth="required"'));
    expect(screen.text('h1')).toBe('Login'); // the first render was "/" and it needs a sign-in too
    await go('/profile');
    expect(router.current.path).toBe('/login');
    await go('/login');
    expect(screen.text('h1')).toBe('Login');
  });

  it('waits until the status is known', async () => {
    let answer;
    configureAuth({ api: table, fetch: () => new Promise((r) => { answer = r; }) });
    history.replaceState(null, '', '/orders');
    const pending = mount(APP(), { api: mockApi(table, { getMe: () => ({}) }) }).then((s) => { screen = s; });
    await new Promise((r) => setTimeout(r, 30));
    expect(document.querySelector('h1')).toBe(null); // nothing is drawn while the person is not known
    answer(new Response(JSON.stringify({ id: 1 }), { status: 200 }));
    await pending;
    await until(() => router.current);
    await screen.settle();
    expect(screen.text('h1')).toBe('Orders');
  });

  it('says what is missing when auth was never configured', async () => {
    auth.configured = false;
    await open(APP()).catch(() => {});
    await expect(router.navigate('/orders')).rejects.toThrow(/configureAuth/);
  });

  it('a sign-in route that needs a sign-in is reported, not looped on', async () => {
    await signedOut();
    auth.status.value = 'signed-in';
    await open(APP('auth="required"').replace('auth="none"', ''));
    auth.status.value = 'signed-out';
    await expect(router.navigate('/orders')).rejects.toThrow(/auth="none"/);
  });
});
