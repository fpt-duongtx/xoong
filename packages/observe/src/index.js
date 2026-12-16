// @ts-check
/**
 * @xoong/observe (ADR-0030): vitals, errors and API problems, in batches, to one endpoint of the app's own origin.
 *
 *   observe({ endpoint: '/api/observe', release: '2026.12.1', sample: 0.25 });
 *
 * It stores nothing and draws nothing: no cookie, no storage. The events wait in memory and go out as one JSON array when the page is hidden,
 * when 20 are waiting and every 30 seconds. Sampling is decided once per page view, so a kept view is complete.
 * An API problem carries the operation id, the method and the template path (`/users/{id}`), the status and the problem code, never a body,
 * a header, a query string or a concrete id.
 */

/** @typedef {{ type: 'vital', name: 'LCP' | 'INP' | 'CLS' | 'FCP' | 'TTFB', value: number } | { type: 'error', message: string, stack?: string, source?: string } | { type: 'api', operation: string, method?: string, path?: string, status: number, code?: string, problem?: string, ms?: number }} Detail */
/** @typedef {Detail & { t: number, view: string, release?: string, route?: string, user?: string }} ObserveEvent */
/** @typedef {Record<string, any>} Schema */

const clip = (/** @type {any} */ s, /** @type {number} */ n) => (s == null ? undefined : String(s).slice(0, n));
/** A URL (or a stack) without its query string and fragment: tokens and ids live there. */
const bare = (/** @type {string} */ s) => s.replace(/[?#][^\s):]*/g, '');

/**
 * @param {{ endpoint: string, release?: string, sample?: number | { vitals?: number, errors?: number }, user?: string | (() => string | undefined | null), batch?: number, every?: number }} options
 *   `endpoint`: a path of this origin; `release`: the version shown on every event; `sample`: the share of page views kept (1), or one rate for the vitals and one for the errors and API problems;
 *   `user`: an id, or a function that gives it (none is sent unless you pass this)
 * @returns {{ view: string, flush(): void, stop(): void }}
 */
export function observe({ endpoint, release, sample = 1, user }) {
  const here = globalThis.location;
  if (!endpoint) throw new Error('xoong observe: `endpoint` is needed, a path of this site such as "/api/observe" (docs/observe.md)');
  if (here && new URL(endpoint, here.href).origin !== here.origin) throw new Error(`xoong observe: "${endpoint}" is another origin; batches go to this site's own origin so the CSP needs no change. Forward them from your backend instead (docs/observe.md)`);
  const rate = typeof sample === 'number' ? { vitals: sample, errors: sample } : { vitals: sample.vitals ?? 1, errors: sample.errors ?? 1 };
  const keepVitals = Math.random() < rate.vitals;
  const keepErrors = Math.random() < rate.errors;
  const view = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36);
  const doc = globalThis.document;
  /** @type {ObserveEvent[]} */ let queue = [];
  /** @type {Array<() => void>} */ const undo = [];
  const on = (/** @type {any} */ target, /** @type {string} */ name, /** @type {(e: any) => void} */ fn) => { target?.addEventListener?.(name, fn); undo.push(() => target.removeEventListener(name, fn)); };
  const seen = new WeakSet(); // errors already reported as an API problem or an xo-error: not again as an unhandled rejection
  let route = pattern(); // the route pattern of <xo-router> now, and the one the page landed on (the vitals belong to it)
  let landing = route;
  function pattern() { return doc?.querySelector?.('xo-router')?.current?.route?.pattern; }

  /** Add an event with its context; send when enough are waiting. */
  function push(/** @type {Detail} */ detail, /** @type {string} */ at = route) {
    const who = typeof user === 'function' ? user() : user;
    if (queue.length >= 100) return; // a page that fails in a loop does not grow without limit
    queue.push(/** @type {ObserveEvent} */ ({ type: detail.type, t: Date.now(), view, release, route: at, user: who || undefined, ...detail }));
    if (queue.length >= 20) flush();
  }

  function flush() {
    if (!queue.length) return;
    const body = JSON.stringify(queue);
    queue = [];
    const nav = globalThis.navigator;
    if (nav?.sendBeacon?.(endpoint, new Blob([body], { type: 'application/json' }))) return;
    globalThis.fetch?.(endpoint, { method: 'POST', body, headers: { 'content-type': 'application/json' }, keepalive: true }).catch(() => {});
  }

  if (keepErrors) {
    on(globalThis, 'error', (e) => {
      const err = e.error;
      push({ type: 'error', message: clip(e.message || err?.message, 300) ?? 'error', stack: stackOf(err), source: clip(e.filename && bare(e.filename), 300) });
    });
    on(globalThis, 'unhandledrejection', (e) => {
      const err = e.reason;
      if (seen.has(err)) return;
      push({ type: 'error', message: clip(err?.message ?? err, 300) ?? 'rejection', stack: stackOf(err) });
    });
    on(doc, 'xo-error', (e) => {
      const err = e.detail;
      if (!err || seen.has(err)) return;
      seen.add(err);
      if (err.operation || 'status' in err) push({ type: 'api', operation: clip(err.operation, 100) ?? '', method: err.method, path: clip(err.path, 300), status: err.status | 0, code: clip(err.code, 100), problem: clip(err.problem?.type && bare(String(err.problem.type)), 200), ms: err.ms });
      else push({ type: 'error', message: clip(err.message ?? err, 300) ?? 'error', stack: stackOf(err) });
    });
  }
  on(doc, 'xo-navigate', (e) => { route = e.detail?.to?.route?.pattern; landing ??= route; });

  // Vitals: PerformanceObserver, the definitions of web.dev. A browser that does not know an entry type leaves that vital out.
  /** @type {Record<string, number>} */ const value = {};
  /** @type {Record<string, number>} */ const sent = {};
  const watchers = /** @type {PerformanceObserver[]} */ ([]);
  function watch(/** @type {string} */ type, /** @type {(entry: any) => void} */ fn, /** @type {object} */ extra = {}) {
    try {
      const po = new PerformanceObserver((list) => list.getEntries().forEach(fn));
      po.observe({ type, buffered: true, ...extra });
      watchers.push(po);
      return true;
    } catch { return false; }
  }
  /** Report the vitals named (or all) that have a value that was not sent yet. */
  function report(/** @type {string[]} */ names = Object.keys(value)) {
    for (const name of names) {
      const v = value[name];
      if (v === undefined || sent[name] === v) continue;
      sent[name] = v;
      push({ type: 'vital', name: /** @type {any} */ (name), value: name === 'CLS' ? Math.round(v * 1000) / 1000 : Math.round(v) }, landing);
    }
  }
  if (keepVitals) {
    watch('navigation', (e) => { value.TTFB = e.responseStart; report(['TTFB']); });
    watch('paint', (e) => { if (e.name === 'first-contentful-paint') { value.FCP = e.startTime; report(['FCP']); } });
    watch('largest-contentful-paint', (e) => { value.LCP = e.startTime; });
    // INP: the slowest interaction, or the 98th percentile once there are 50 or more (an interaction is many events with one interactionId)
    /** @type {Map<number, number>} */ const slow = new Map();
    watch('event', (e) => {
      if (!e.interactionId) return;
      slow.set(e.interactionId, Math.max(slow.get(e.interactionId) ?? 0, e.duration));
      const all = [...slow.values()].sort((a, b) => b - a);
      value.INP = all[Math.min(all.length - 1, Math.floor(all.length / 50))];
    }, { durationThreshold: 40 });
    // CLS: the worst window of shifts, a window ends after a 1 s gap or 5 s; a shift right after an input does not count
    let windowValue = 0, first = 0, last = 0;
    if (watch('layout-shift', (e) => {
      if (e.hadRecentInput) return;
      if (windowValue && e.startTime - last < 1000 && e.startTime - first < 5000) windowValue += e.value;
      else { windowValue = e.value; first = e.startTime; }
      last = e.startTime;
      value.CLS = Math.max(value.CLS, windowValue);
    })) value.CLS = 0;
  }

  const hide = () => { if (!doc || doc.visibilityState === 'hidden') { report(); flush(); } };
  on(doc, 'visibilitychange', hide);
  on(globalThis, 'pagehide', () => { report(); flush(); });
  const timer = setInterval(flush, 30_000);
  /** @type {any} */ (timer).unref?.();

  return {
    view, flush,
    stop() { clearInterval(timer); undo.forEach((f) => f()); watchers.forEach((w) => w.disconnect()); flush(); },
  };
}

/** The first frames of a stack, without query strings. */
function stackOf(/** @type {any} */ err) {
  return typeof err?.stack === 'string' ? clip(bare(err.stack.split('\n').slice(0, 6).join('\n')), 1000) : undefined;
}
