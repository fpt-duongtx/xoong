// The shared observers and frame loop of @xoong/core/internals and the xo-inview attribute, with the observers replaced by fakes the test drives.
// The real-browser behaviour (scrolling, real intersections) is in inview.test.mjs.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/** A fake observer: records what it observes and lets the test deliver entries. */
const fakeObserver = (list) => class {
  constructor(cb, opts) { this.cb = cb; this.opts = opts; this.els = new Set(); this.disconnected = false; list.push(this); }
  observe(el) { this.els.add(el); }
  unobserve(el) { this.els.delete(el); }
  disconnect() { this.disconnected = true; this.els.clear(); }
  fire(entries) { this.cb(entries); }
};

let ios, ros, frames;
beforeEach(() => {
  vi.resetModules();
  ios = []; ros = []; frames = new Map();
  let id = 0;
  vi.stubGlobal('IntersectionObserver', fakeObserver(ios));
  vi.stubGlobal('ResizeObserver', fakeObserver(ros));
  vi.stubGlobal('requestAnimationFrame', (fn) => { frames.set(++id, fn); return id; });
  vi.stubGlobal('cancelAnimationFrame', (n) => frames.delete(n));
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const runFrames = (time) => { const due = [...frames.values()]; frames.clear(); due.forEach((fn) => fn(time)); };
const hide = (hidden) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden }); document.dispatchEvent(new Event('visibilitychange')); };

describe('intersect', () => {
  it('shares one observer per root margin, calls each subscriber with its element\'s entries, and disconnects when the last one stops', async () => {
    const { intersect } = await import('../src/internals.js');
    const a = document.createElement('div'), b = document.createElement('div');
    const seen = [];
    const stopA1 = intersect(a, (e) => seen.push(['a1', e.isIntersecting]));
    const stopA2 = intersect(a, (e) => seen.push(['a2', e.isIntersecting]));
    const stopB = intersect(b, (e) => seen.push(['b', e.isIntersecting]), { margin: '10px' });
    expect(ios).toHaveLength(2);
    expect(ios[0].opts).toEqual({ rootMargin: '0px' });
    ios[0].fire([{ target: a, isIntersecting: true }]);
    ios[1].fire([{ target: b, isIntersecting: false }]);
    expect(seen).toEqual([['a1', true], ['a2', true], ['b', false]]);

    stopA1();
    expect(ios[0].els.has(a)).toBe(true); // a2 still listens
    stopA1(); // twice is harmless
    stopA2();
    expect(ios[0].disconnected).toBe(true);
    intersect(a, () => {}); // a new observer for the margin after the old one went away
    expect(ios).toHaveLength(3);
    stopB();
    expect(ios[1].disconnected).toBe(true);
  });

  it('stops with the abort signal, does nothing for an aborted signal, and does nothing without IntersectionObserver', async () => {
    const { intersect } = await import('../src/internals.js');
    const el = document.createElement('div');
    const ctl = new AbortController();
    intersect(el, () => {}, { signal: ctl.signal });
    ctl.abort();
    expect(ios[0].disconnected).toBe(true);
    expect(intersect(el, () => {}, { signal: ctl.signal })()).toBeUndefined();
    expect(ios).toHaveLength(1);
    vi.stubGlobal('IntersectionObserver', undefined);
    expect(typeof intersect(el, () => {})).toBe('function');
    expect(ios).toHaveLength(1);
  });
});

describe('resized', () => {
  it('uses one ResizeObserver for every element and unobserves an element when its last subscriber stops', async () => {
    const { resized } = await import('../src/internals.js');
    const el = document.createElement('div');
    const sizes = [];
    const ctl = new AbortController();
    const stop1 = resized(el, (e) => sizes.push(['one', e.contentRect.width]));
    resized(el, (e) => sizes.push(['two', e.contentRect.width]), ctl.signal);
    expect(ros).toHaveLength(1);
    ros[0].fire([{ target: el, contentRect: { width: 40 } }]);
    expect(sizes).toEqual([['one', 40], ['two', 40]]);
    stop1();
    expect(ros[0].els.has(el)).toBe(true);
    ctl.abort();
    expect(ros[0].els.has(el)).toBe(false);
    expect(resized(el, () => {}, ctl.signal)()).toBeUndefined();
    vi.stubGlobal('ResizeObserver', undefined);
    expect(typeof resized(document.createElement('p'), () => {})).toBe('function');
  });
});

describe('frame', () => {
  it('runs every subscriber from one loop, pauses while the document is hidden, and stops when nothing listens', async () => {
    hide(false);
    const { frame } = await import('../src/internals.js');
    const times = [];
    const ctl = new AbortController();
    const stop = frame((t) => times.push(['a', t]));
    frame((t) => times.push(['b', t]), ctl.signal);
    expect(frames.size).toBe(1); // one loop for both
    runFrames(16);
    expect(times).toEqual([['a', 16], ['b', 16]]);
    expect(frames.size).toBe(1); // scheduled again

    hide(true);
    expect(frames.size).toBe(0); // cancelled while hidden
    hide(false);
    expect(frames.size).toBe(1);

    stop(); ctl.abort();
    runFrames(32);
    expect(times).toHaveLength(2);
    expect(frames.size).toBe(0); // nothing listens: the loop ends
    expect(frame(() => {}, ctl.signal)()).toBeUndefined();
    expect(frames.size).toBe(0);
  });
});

describe('cssNumber', () => {
  it('reads a number from a custom property, NaN when it is missing', async () => {
    const { cssNumber } = await import('../src/internals.js');
    const el = document.body.appendChild(document.createElement('div'));
    el.style.setProperty('--xo-items', '3');
    expect(cssNumber(el, '--xo-items')).toBe(3);
    expect(cssNumber(el, '--xo-none')).toBeNaN();
  });
});

describe('xo-inview', () => {
  it('sets data-inview once (and stops watching), follows the element with toggle, takes a root margin, and finds elements added later', async () => {
    const once = document.body.appendChild(document.createElement('p')); once.setAttribute('xo-inview', '');
    const tog = document.body.appendChild(document.createElement('p')); tog.setAttribute('xo-inview', 'toggle');
    const early = document.body.appendChild(document.createElement('p')); early.setAttribute('xo-inview', '0px 0px -20% 0px');
    await import('../src/inview.js');
    const byMargin = (m) => ios.find((o) => o.opts.rootMargin === m);
    expect(byMargin('0px').els).toEqual(new Set([once, tog]));
    expect(byMargin('0px 0px -20% 0px').els).toEqual(new Set([early]));

    byMargin('0px').fire([{ target: once, isIntersecting: true }, { target: tog, isIntersecting: true }]);
    expect(once.hasAttribute('data-inview')).toBe(true);
    expect(tog.hasAttribute('data-inview')).toBe(true);
    expect(byMargin('0px').els.has(once)).toBe(false); // once: watching ended
    byMargin('0px').fire([{ target: tog, isIntersecting: false }]);
    expect(tog.hasAttribute('data-inview')).toBe(false);

    const box = document.createElement('section');
    box.setAttribute('xo-inview', 'toggle');
    box.innerHTML = '<p xo-inview></p>';
    document.body.append(box);
    await new Promise((r) => setTimeout(r, 0)); // the MutationObserver delivers
    expect(byMargin('0px').els.has(box)).toBe(true);
    expect(byMargin('0px').els.has(box.firstElementChild)).toBe(true);
    document.body.append(box); // moved, not new: watched once
    await new Promise((r) => setTimeout(r, 0));
    expect([...byMargin('0px').els].filter((e) => e === box)).toHaveLength(1);
  });
});
