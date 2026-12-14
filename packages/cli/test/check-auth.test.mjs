// ADR-0023 / ADR-0024: xoong check on routes without auth (XO194) and on xo-can (XO195, XO196).
import { describe, it, expect } from 'vitest';
import { checkHtml } from '../src/check.js';

const table = { operations: {
  login: { id: 'login', method: 'POST', path: '/login', body: true },
  listOrders: { id: 'listOrders', method: 'GET', path: '/orders', security: [{ session: [] }] },
  cancel: { id: 'cancel', method: 'POST', path: '/orders/{id}/cancel', security: [{ session: [] }] },
  listNews: { id: 'listNews', method: 'GET', path: '/news' },
} };
const codes = (html, t = table) => checkHtml(html, t).map((f) => f.code);

describe('XO194: a secured operation on a route that is open to everyone', () => {
  it('warns once per route and operation', () => {
    const f = checkHtml('<xo-router><template xo-route="/orders"><xo-view get="listOrders"><p>x</p></xo-view><xo-view get="listOrders"></xo-view></template></xo-router>', table).filter((x) => x.code === 'XO194');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ level: 'warn' });
    expect(f[0].fix).toContain('auth="required"');
  });
  it('is quiet with auth="required" on the route or on the router, with auth="none", and for public operations', () => {
    expect(codes('<xo-router><template xo-route="/orders" auth="required"><xo-view get="listOrders"></xo-view></template></xo-router>')).not.toContain('XO194');
    expect(codes('<xo-router auth="required"><template xo-route="/orders"><xo-view get="listOrders"></xo-view></template></xo-router>')).not.toContain('XO194');
    expect(codes('<xo-router auth="required"><template xo-route="/x" auth="none"><xo-view get="listOrders"></xo-view></template></xo-router>')).not.toContain('XO194');
    expect(codes('<xo-router><template xo-route="/news"><xo-view get="listNews"></xo-view></template></xo-router>')).not.toContain('XO194');
  });
  it('reports a secured action in the route as well', () => {
    expect(codes('<xo-router><template xo-route="/o"><xo-view><button xo-click="cancel" p-id="1">x</button></xo-view></template></xo-router>')).toContain('XO194');
  });
});

describe('xo-can', () => {
  it('is a known attribute, with xo-can-else', () => {
    expect(codes('<xo-view><button xo-click="cancel" xo-can xo-can-else="disable">x</button></xo-view>')).toEqual([]);
  });
  it('XO201 for an operation the document does not have', () => {
    expect(codes('<a xo-can="listOrdres">x</a>')).toContain('XO201');
  });
  it('XO195: the operation has no security, so the element always shows', () => {
    const f = checkHtml('<a xo-can="listNews">x</a>', table).find((x) => x.code === 'XO195');
    expect(f).toMatchObject({ level: 'warn' });
    expect(f.fix).toContain('security');
    expect(codes('<a xo-can="listNews">x</a>', { ...table, auth: { permissions: 'perms' } })).not.toContain('XO195'); // the backend's list decides
  });
  it('XO196: no operation to judge, or xo-can-else alone', () => {
    expect(codes('<button xo-can>x</button>')).toContain('XO196');
    expect(codes('<button xo-click="cancel" xo-can-else="disable">x</button>')).toContain('XO196');
  });
  it('XO271: xo-can-else takes "disable" only', () => {
    expect(codes('<button xo-click="cancel" xo-can xo-can-else="hide">x</button>')).toContain('XO271');
  });
});
