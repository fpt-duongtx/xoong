// ADR-0035: <meta name="xo-pattern"> gives p-x=":name" its value on a page without a router.
import { describe, it, expect, afterEach } from 'vitest';
import { patternParams, routeParam, hasParamSource, setParamSource } from '../src/state.js';

const page = ({ pattern, router = false, path = '/' }) => {
  globalThis.location = { pathname: path };
  globalThis.document = { querySelector: (sel) => (sel === 'xo-router' ? (router ? {} : null) : sel === 'meta[name="xo-pattern"]' && pattern ? { getAttribute: () => pattern } : null) };
};
afterEach(() => { delete globalThis.document; delete globalThis.location; setParamSource(null); });

describe('patternParams', () => {
  it('reads :names, decodes them, and takes the rest for *', () => {
    expect(patternParams('/ngay/:date', '/ngay/2026-01-05')).toEqual({ date: '2026-01-05' });
    expect(patternParams('/a/:x/b/:y', '/a/1%202/b/z')).toEqual({ x: '1 2', y: 'z' });
    expect(patternParams('/docs/*', '/docs/a/b')).toEqual({});
    expect(patternParams('/ngay/:date', '/ngay')).toBeNull();
    expect(patternParams('/ngay/:date', '/khac/1')).toBeNull();
    expect(patternParams('/ngay/:date', '/ngay/%E0%A4%A')).toBeNull();
  });
});

describe('the page pattern as a parameter source', () => {
  it('p-date=":date" reads the URL through the meta, with no router', () => {
    page({ pattern: '/ngay/:date', path: '/ngay/2026-01-05' });
    expect(hasParamSource()).toBe(true);
    expect(routeParam('date')).toBe('2026-01-05');
    expect(routeParam('other')).toBeUndefined();
  });
  it('without the meta there is no source, and a page that is not at the pattern gives nothing', () => {
    page({ path: '/ngay/2026-01-05' });
    expect(hasParamSource()).toBe(false);
    expect(routeParam('date')).toBeUndefined();
    page({ pattern: '/ngay/:date', path: '/elsewhere' });
    expect(routeParam('date')).toBeUndefined();
  });
  it('a page with an <xo-router> ignores the meta; the router\'s own source wins', () => {
    page({ pattern: '/ngay/:date', router: true, path: '/ngay/2026-01-05' });
    expect(hasParamSource()).toBe(false);
    setParamSource((n) => (n === 'date' ? 'from-router' : undefined));
    expect(routeParam('date')).toBe('from-router');
  });
});
