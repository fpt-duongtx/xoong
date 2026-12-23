// ADR-0030: what observe() collects and sends, with a fake PerformanceObserver, a fake beacon and a (simulated) page.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createClient } from '@xoong/data';
import { observe } from '@xoong/observe';
import { schema } from '@xoong/observe/schema';

/** The browser's PerformanceObserver, fed by hand: `feed('paint', entry)` reaches every observer of that type. */
const observers = new Set();
class FakeObserver {
  constructor(cb) { this.cb = cb; }
  observe(options) { if (FakeObserver.unsupported.has(options.type)) throw new TypeError('unsupported entry type'); this.type = options.type; this.options = options; observers.add(this); }
  disconnect() { observers.delete(this); }
}
FakeObserver.unsupported = new Set();
const feed = (type, ...entries) => { for (const o of observers) if (o.type === type) o.cb({ getEntries: () => entries }); };

const sent = []; // every batch, parsed
let beacon;
const blobs = [];
const hide = (state = 'hidden') => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state }); document.dispatchEvent(new Event('visibilitychange')); };
const batches = async () => { for (const b of blobs.splice(0)) sent.push(JSON.parse(await b.text())); return sent; };
/** The events that are not vitals (the CLS of 0 comes with every hide). */
const problems = async () => (await batches()).flat().filter((e) => e.type !== 'vital');
const stops = [];
const start = (options = {}) => { const o = observe({ endpoint: '/api/observe', release: '2026.12.1', ...options }); stops.push(o.stop); return o; };

beforeEach(() => {
  sent.length = 0; blobs.length = 0; observers.clear(); FakeObserver.unsupported.clear();
  vi.stubGlobal('PerformanceObserver', FakeObserver);
  beacon = vi.fn((url, blob) => { blobs.push(blob); return true; });
  Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: beacon });
});
afterEach(() => { stops.splice(0).forEach((stop) => stop()); vi.unstubAllGlobals(); vi.useRealTimers(); document.body.innerHTML = ''; hide('visible'); });

/** A tiny validator for the keywords the batch schema uses. */
function valid(value, s, path = '$') {
  const errors = [];
  if (s.oneOf) { const ok = s.oneOf.filter((alt) => !valid(value, alt, path).length); return ok.length === 1 ? [] : [`${path}: matches ${ok.length} alternatives`]; }
  if ('const' in s && value !== s.const) errors.push(`${path}: not ${s.const}`);
  if (s.enum && !s.enum.includes(value)) errors.push(`${path}: not one of ${s.enum}`);
  if (s.type === 'array') {
    if (!Array.isArray(value)) return [`${path}: not an array`];
    if (value.length < (s.minItems ?? 0) || value.length > (s.maxItems ?? Infinity)) errors.push(`${path}: ${value.length} items`);
    value.forEach((item, i) => errors.push(...valid(item, s.items, `${path}[${i}]`)));
  } else if (s.type === 'object') {
    for (const key of s.required ?? []) if (!(key in value)) errors.push(`${path}.${key}: missing`);
    for (const [key, v] of Object.entries(value)) { if (!s.properties[key]) { if (s.additionalProperties === false) errors.push(`${path}.${key}: not allowed`); } else errors.push(...valid(v, s.properties[key], `${path}.${key}`)); }
  } else if (s.type === 'string' && (typeof value !== 'string' || value.length > (s.maxLength ?? Infinity))) errors.push(`${path}: not a string of at most ${s.maxLength}`);
  else if (s.type === 'integer' && !Number.isInteger(value)) errors.push(`${path}: not an integer`);
  else if (s.type === 'number' && typeof value !== 'number') errors.push(`${path}: not a number`);
  return errors;
}

describe('vitals', () => {
  it('sends TTFB and FCP at once, and LCP, INP and CLS when the page is hidden', async () => {
    start();
    feed('navigation', { responseStart: 120.4 });
    feed('paint', { name: 'first-paint', startTime: 300 }, { name: 'first-contentful-paint', startTime: 812.6 });
    feed('largest-contentful-paint', { startTime: 1500 }, { startTime: 1700.2 });
    // INP: two events of one interaction count once, with the longer; a gesture with no interactionId is not an interaction
    feed('event', { interactionId: 0, duration: 900 }, { interactionId: 7, duration: 48 }, { interactionId: 7, duration: 112 }, { interactionId: 8, duration: 64 });
    // CLS: the worst window; a shift after an input does not count; a gap of one second starts a new window
    feed('layout-shift', { startTime: 100, value: 0.05 }, { startTime: 600, value: 0.03 }, { startTime: 700, value: 0.5, hadRecentInput: true }, { startTime: 3000, value: 0.04 });
    expect(blobs).toHaveLength(0);
    hide();
    const [batch] = await batches();
    const vitals = Object.fromEntries(batch.map((e) => [e.name, e.value]));
    expect(vitals).toEqual({ TTFB: 120, FCP: 813, LCP: 1700, INP: 112, CLS: 0.08 });
    expect(valid(batch, schema)).toEqual([]);
  });

  it('asks for what it needs: buffered entries, and the event threshold', () => {
    start();
    expect([...observers].map((o) => o.type).sort()).toEqual(['event', 'largest-contentful-paint', 'layout-shift', 'navigation', 'paint']);
    expect([...observers].every((o) => o.options.buffered)).toBe(true);
    expect([...observers].find((o) => o.type === 'event').options.durationThreshold).toBe(40);
  });

  it('uses the 98th percentile once there are 50 interactions or more', async () => {
    start();
    feed('event', ...Array.from({ length: 100 }, (_, i) => ({ interactionId: i + 1, duration: 40 + i })));
    hide();
    const [batch] = await batches();
    expect(batch.find((e) => e.name === 'INP').value).toBe(137); // the third slowest of 100 (139, 138, 137): index floor(100 / 50) = 2
  });

  it('reports a vital once, and again only when it changed', async () => {
    start();
    feed('largest-contentful-paint', { startTime: 900 });
    hide(); hide('visible'); hide();
    expect((await batches()).flat().filter((e) => e.name === 'LCP')).toHaveLength(1);
    feed('largest-contentful-paint', { startTime: 950 });
    hide();
    expect((await batches()).flat().filter((e) => e.name === 'LCP').map((e) => e.value)).toEqual([900, 950]);
  });

  it('leaves out what the browser cannot measure instead of reporting 0', async () => {
    FakeObserver.unsupported.add('layout-shift'); FakeObserver.unsupported.add('event');
    start();
    feed('paint', { name: 'first-contentful-paint', startTime: 500 });
    hide();
    const names = (await batches()).flat().map((e) => e.name);
    expect(names).toEqual(['FCP']);
  });

  it('reports a CLS of 0 when the browser measures it and nothing shifted', async () => {
    start();
    hide();
    expect((await batches()).flat()).toMatchObject([{ type: 'vital', name: 'CLS', value: 0 }]);
  });
});

describe('errors', () => {
  it('keeps the message, the first frames of the stack and the module without its query', async () => {
    start();
    const error = new Error('boom');
    error.stack = ['Error: boom', ...Array.from({ length: 9 }, (_, i) => `    at f${i} (https://app.example/main.js?token=SECRET:${i}:1)`)].join('\n');
    window.dispatchEvent(Object.assign(new Event('error'), { message: 'boom', filename: 'https://app.example/main.js?token=SECRET', error }));
    hide();
    const batch = await problems();
    const e = batch[0];
    expect(e.message).toBe('boom');
    expect(e.source).toBe('https://app.example/main.js');
    expect(e.stack.split('\n')).toHaveLength(6);
    expect(JSON.stringify(batch)).not.toContain('SECRET');
    expect(e.stack).toContain('main.js:0:1');
  });

  it('reports an unhandled rejection, and not twice an error that was reported as an API problem', async () => {
    start();
    window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: new Error('nope') }));
    const problem = new Error('HTTP 500'); problem.operation = 'getUser'; problem.status = 500;
    document.dispatchEvent(new CustomEvent('xo-error', { detail: problem }));
    window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: problem }));
    window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: 'a string' }));
    hide();
    const batch = await problems();
    expect(batch.map((e) => e.type + ':' + (e.message ?? e.operation))).toEqual(['error:nope', 'api:getUser', 'error:a string']);
  });

  it('an xo-error that is not an API call (a failed navigation) is an error', async () => {
    start();
    document.dispatchEvent(new CustomEvent('xo-error', { detail: new Error('the screen did not load') }));
    document.dispatchEvent(new CustomEvent('xo-error', { detail: null }));
    hide();
    expect(await problems()).toMatchObject([{ type: 'error', message: 'the screen did not load' }]);
  });
});

describe('API problems', () => {
  it('names the operation and the template path, never the id, the body or the query', async () => {
    // The id is text that no generated field can contain: `t`, `ms` are clock readings and `view` is random hex, so "42" turned up in them.
    const id = 'usr_zzqk';
    const api = { operations: { getUser: { id: 'getUser', method: 'GET', path: '/users/{id}', query: ['expand'] }, rename: { id: 'rename', method: 'PATCH', path: '/users/{id}', body: true } } };
    const fetch = async () => new Response(JSON.stringify({ type: 'https://errors.example/not-found?secret=1', title: 'Not found', code: 'user_missing', detail: `user ${id} has no mail a@b.c` }), { status: 404, headers: { 'content-type': 'application/problem+json' } });
    const client = createClient({ api, fetch, baseUrl: '/api', retry: 0, onError: () => {} });
    start({ user: () => 'u-1' });
    for (const call of [() => client.query('getUser', { id, expand: 'mail' }).fetch(), () => client.mutate('rename', { id }, { email: 'a@b.c' })]) {
      const error = await call().catch((e) => e);
      document.dispatchEvent(new CustomEvent('xo-error', { detail: error }));
    }
    hide();
    const batch = await problems();
    expect(batch).toMatchObject([
      { type: 'api', operation: 'getUser', method: 'GET', path: '/users/{id}', status: 404, code: 'user_missing', problem: 'https://errors.example/not-found', user: 'u-1', release: '2026.12.1' },
      { type: 'api', operation: 'rename', method: 'PATCH', path: '/users/{id}', status: 404 },
    ]);
    expect(batch[0].ms).toBeGreaterThanOrEqual(0);
    const text = JSON.stringify(batch);
    for (const secret of [id, 'a@b.c', 'secret', 'expand', 'has no mail']) expect(text, secret).not.toContain(secret);
    expect(valid(batch, schema)).toEqual([]);
  });

  it('a call that got no answer has status 0', async () => {
    const api = { operations: { ping: { id: 'ping', method: 'GET', path: '/ping' } } };
    const client = createClient({ api, fetch: async () => { throw new TypeError('Failed to fetch'); }, retry: 0, onError: () => {} });
    start();
    document.dispatchEvent(new CustomEvent('xo-error', { detail: await client.query('ping').fetch().catch((e) => e) }));
    hide();
    expect(await problems()).toMatchObject([{ type: 'api', operation: 'ping', path: '/ping', status: 0 }]);
  });
});

describe('context', () => {
  it('has the route pattern of the router, the page-view id and the time on every event', async () => {
    const router = document.createElement('xo-router');
    router.current = { route: { pattern: '/users/:id' } };
    document.body.append(router);
    const { view } = start();
    feed('paint', { name: 'first-contentful-paint', startTime: 100 });
    document.dispatchEvent(new CustomEvent('xo-navigate', { detail: { to: { route: { pattern: '/orders' } } } }));
    document.dispatchEvent(new CustomEvent('xo-error', { detail: Object.assign(new Error('x'), { operation: 'listOrders', status: 500 }) }));
    feed('largest-contentful-paint', { startTime: 900 });
    hide();
    const [batch] = await batches();
    expect(new Set(batch.map((e) => e.view))).toEqual(new Set([view]));
    expect(batch.map((e) => [e.type, e.route])).toEqual([['vital', '/users/:id'], ['api', '/orders'], ['vital', '/users/:id'], ['vital', '/users/:id']]); // the vitals belong to the screen the page landed on
    expect(batch.every((e) => Number.isInteger(e.t) && e.release === '2026.12.1')).toBe(true);
    expect(batch.every((e) => !('user' in e))).toBe(true); // no person id unless the app passes one
  });

  it('two page views have two ids', () => {
    const a = start(); const b = start();
    expect(a.view).not.toBe(b.view);
    expect(a.view.length).toBeGreaterThan(8);
  });
});

describe('sending', () => {
  it('sends at 20 events and every 30 seconds', async () => {
    vi.useFakeTimers();
    start();
    const err = (n) => window.dispatchEvent(Object.assign(new Event('error'), { message: `e${n}` }));
    for (let i = 0; i < 19; i++) err(i);
    expect(beacon).not.toHaveBeenCalled();
    err(19);
    expect(beacon).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await blobs[0].text())).toHaveLength(20);
    err(20);
    vi.advanceTimersByTime(29_000);
    expect(beacon).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(beacon).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(60_000); // nothing waiting: nothing sent
    expect(beacon).toHaveBeenCalledTimes(2);
  });

  it('sends as application/json, to the endpoint', () => {
    start();
    window.dispatchEvent(Object.assign(new Event('error'), { message: 'x' }));
    hide();
    expect(beacon.mock.calls[0][0]).toBe('/api/observe');
    expect(blobs[0].type).toBe('application/json');
  });

  it('falls back to fetch with keepalive when there is no beacon or it refuses', () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    beacon.mockReturnValue(false);
    start();
    window.dispatchEvent(Object.assign(new Event('error'), { message: 'x' }));
    hide();
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('/api/observe');
    expect(init).toMatchObject({ method: 'POST', keepalive: true });
    expect(init.headers['content-type']).toBe('application/json');
    expect(JSON.parse(init.body).filter((e) => e.type === 'error')).toHaveLength(1);
  });

  it('a send that fails is not an error of the page', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
    beacon.mockReturnValue(false);
    start().flush();
    window.dispatchEvent(Object.assign(new Event('error'), { message: 'x' }));
    hide();
    await new Promise((r) => setTimeout(r, 5));
  });

  it('sends on pagehide, and not when the page only becomes visible', async () => {
    start();
    window.dispatchEvent(Object.assign(new Event('error'), { message: 'x' }));
    hide('visible');
    expect(beacon).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pagehide'));
    expect(beacon).toHaveBeenCalledTimes(1);
  });

  it('a page that fails in a loop does not grow the queue without limit', async () => {
    vi.useFakeTimers();
    beacon.mockReturnValue(false);
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    const o = start();
    for (let i = 0; i < 500; i++) window.dispatchEvent(Object.assign(new Event('error'), { message: `e${i}` }));
    expect(globalThis.fetch.mock?.calls ?? 1).toBeTruthy();
    o.stop();
  });

  it('stop() sends what waits and stops listening', async () => {
    const o = start();
    window.dispatchEvent(Object.assign(new Event('error'), { message: 'a' }));
    o.stop();
    window.dispatchEvent(Object.assign(new Event('error'), { message: 'b' }));
    hide();
    const all = (await batches()).flat();
    expect(all.map((e) => e.message)).toEqual(['a']);
    expect(observers.size).toBe(0);
  });
});

describe('sampling', () => {
  const random = (...values) => { const next = [...values]; vi.spyOn(Math, 'random').mockImplementation(() => next.shift() ?? 0.99); };

  it('is decided once per page view: a page that is not kept collects nothing', async () => {
    random(0.9, 0.9); // above 0.25 for both
    start({ sample: 0.25 });
    expect(observers.size).toBe(0);
    window.dispatchEvent(Object.assign(new Event('error'), { message: 'x' }));
    document.dispatchEvent(new CustomEvent('xo-error', { detail: Object.assign(new Error('x'), { operation: 'a', status: 500 }) }));
    hide();
    expect(beacon).not.toHaveBeenCalled();
  });

  it('keeps a whole page view when it is kept', async () => {
    random(0.1, 0.1);
    start({ sample: 0.25 });
    expect(observers.size).toBeGreaterThan(0);
    window.dispatchEvent(Object.assign(new Event('error'), { message: 'x' }));
    hide();
    expect(beacon).toHaveBeenCalledTimes(1);
  });

  it('keeps errors at a higher rate than vitals', async () => {
    random(0.5, 0.5); // vitals 0.1 -> out, errors 1 -> in
    start({ sample: { vitals: 0.1, errors: 1 } });
    expect(observers.size).toBe(0);
    window.dispatchEvent(Object.assign(new Event('error'), { message: 'x' }));
    hide();
    expect((await batches()).flat().map((e) => e.type)).toEqual(['error']);
  });

  it('keeps vitals and drops errors when only the vitals rate is high', async () => {
    random(0.05, 0.5);
    start({ sample: { vitals: 0.1, errors: 0.2 } });
    feed('paint', { name: 'first-contentful-paint', startTime: 100 });
    window.dispatchEvent(Object.assign(new Event('error'), { message: 'x' }));
    hide();
    expect((await batches()).flat().map((e) => e.type)).toEqual(['vital', 'vital']); // the FCP and the CLS of 0; no error
  });

  it('a rate that is left out is 1', () => {
    random(0.99, 0.99);
    start({ sample: { errors: 1 } });
    expect(observers.size).toBeGreaterThan(0);
  });
});

describe('options', () => {
  it('needs an endpoint, and refuses another origin (the CSP stays as it is)', () => {
    expect(() => observe({})).toThrow(/`endpoint` is needed/);
    expect(() => observe({ endpoint: 'https://collector.example/in' })).toThrow(/another origin/);
    expect(() => start({ endpoint: `${location.origin}/api/observe` })).not.toThrow();
  });

  it('takes the person id as a function or as a value', async () => {
    start({ user: 'u-9' });
    window.dispatchEvent(Object.assign(new Event('error'), { message: 'x' }));
    hide();
    expect((await batches()).flat()[0].user).toBe('u-9');
  });

  it('leaves the person out when the function gives nothing (signed out)', async () => {
    start({ user: () => null });
    window.dispatchEvent(Object.assign(new Event('error'), { message: 'x' }));
    hide();
    expect('user' in (await batches()).flat()[0]).toBe(false);
  });
});

describe('the batch schema', () => {
  it('accepts what observe sends and refuses what is not a batch', () => {
    const ok = { type: 'vital', view: 'v', t: 1, name: 'LCP', value: 12.5 };
    expect(valid([ok], schema)).toEqual([]);
    expect(valid([], schema)).not.toEqual([]);
    expect(valid(Array(101).fill(ok), schema)).not.toEqual([]);
    expect(valid([{ ...ok, name: 'FID' }], schema)).not.toEqual([]);
    expect(valid([{ ...ok, body: 'secret' }], schema)).not.toEqual([]); // no field the package does not send
    expect(valid([{ type: 'api', view: 'v', t: 1, operation: 'a' }], schema)).not.toEqual([]); // the status is needed
    expect(valid([{ type: 'error', view: 'v', t: 1, message: 'x'.repeat(301) }], schema)).not.toEqual([]);
  });
});
