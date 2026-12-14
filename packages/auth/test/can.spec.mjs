// ADR-0024: xo-can shows an element only when the person may call the operation.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { configureAuth, auth } from '@xoong/auth';

const api = {
  version: 1, entities: {}, securitySchemes: { s: { kind: 'cookie', name: 'sid' } }, auth: { me: 'getMe' },
  operations: {
    getMe: { id: 'getMe', method: 'GET', path: '/me', security: [{ s: [] }] },
    listAudit: { id: 'listAudit', method: 'GET', path: '/audit', security: [{ s: ['audit:read'] }] },
    deleteUser: { id: 'deleteUser', method: 'DELETE', path: '/users/{id}', security: [{ s: ['users:write'] }] },
    news: { id: 'news', method: 'GET', path: '/news' },
  },
};
const wait = (ms = 15) => new Promise((r) => setTimeout(r, ms));
const me = (scopes) => async () => new Response(JSON.stringify({ id: 1, scopes }), { status: 200 });
let host;
beforeEach(() => { auth.status.value = 'unknown'; host = document.createElement('div'); document.body.append(host); });
afterEach(() => host.remove());

describe('xo-can', () => {
  it('is hidden while the person is not known, then follows the scopes', async () => {
    host.innerHTML = '<a id="a" href="/admin" xo-can="listAudit">Audit</a><button id="d" xo-click="DELETE /users/{id}" xo-can>Delete</button><p id="n" xo-can="news">News</p>';
    await wait();
    configureAuth({ api, fetch: me(['audit:read']) });
    expect(host.querySelector('#a').hidden).toBe(true); // unknown
    await wait();
    expect(host.querySelector('#a').hidden).toBe(false);
    expect(host.querySelector('#d').hidden).toBe(true); // no users:write
    expect(host.querySelector('#n').hidden).toBe(false); // an operation with no security
  });

  it('reacts when the person changes, and for elements added later', async () => {
    configureAuth({ api, fetch: me([]) });
    await wait();
    host.insertAdjacentHTML('beforeend', '<a id="a" xo-can="listAudit">x</a>');
    await wait();
    expect(host.querySelector('#a').hidden).toBe(true);
    auth.scopes.value = ['audit:read'];
    expect(host.querySelector('#a').hidden).toBe(false);
    auth.status.value = 'signed-out';
    expect(host.querySelector('#a').hidden).toBe(true);
  });

  it('xo-can-else="disable" disables instead of hiding', async () => {
    configureAuth({ api, fetch: me([]) });
    await wait();
    host.innerHTML = '<button id="b" xo-can="deleteUser" xo-can-else="disable">Delete</button>';
    await wait();
    const b = host.querySelector('#b');
    expect(b.hidden).toBe(false);
    expect(b.disabled).toBe(true);
    expect(b.getAttribute('aria-disabled')).toBe('true');
    auth.scopes.value = ['users:write'];
    expect(b.disabled).toBe(false);
    expect(b.hasAttribute('aria-disabled')).toBe(false);
  });

  it('an operation the document does not know is left alone (xoong check reports it)', async () => {
    configureAuth({ api, fetch: me([]) });
    await wait();
    host.innerHTML = '<a id="a" xo-can="nope">x</a>';
    await wait();
    expect(host.querySelector('#a').hidden).toBe(false);
  });
});
