// @ts-check
/**
 * Shared observers and the frame loop (ADR-0022). Internal: `@xoong/core/internals`, not the public API.
 * One IntersectionObserver per root margin, one ResizeObserver, one requestAnimationFrame loop that stops while the document is hidden.
 * Each function takes an optional AbortSignal (an element's `this.signal`) and returns a function that stops it.
 */

/** @type {Map<string, { io: IntersectionObserver, subs: Map<Element, Set<(e: IntersectionObserverEntry) => void>> }>} */
const margins = new Map();

/**
 * Call `fn` with each intersection entry of `el` (when it enters and when it leaves).
 * @param {Element} el
 * @param {(entry: IntersectionObserverEntry) => void} fn
 * @param {{ margin?: string, signal?: AbortSignal }} [opts]
 */
export function intersect(el, fn, { margin = '0px', signal } = {}) {
  if (typeof IntersectionObserver === 'undefined' || signal?.aborted) return () => {};
  let group = margins.get(margin);
  if (!group) {
    const subs = new Map();
    const io = new IntersectionObserver((entries) => entries.forEach((e) => subs.get(e.target)?.forEach((f) => f(e))), { rootMargin: margin });
    margins.set(margin, (group = { io, subs }));
  }
  const { io, subs } = group;
  if (!subs.has(el)) { subs.set(el, new Set()); io.observe(el); }
  subs.get(el)?.add(fn);
  const stop = () => {
    signal?.removeEventListener('abort', stop);
    const set = subs.get(el);
    if (!set?.delete(fn) || set.size) return;
    subs.delete(el);
    io.unobserve(el);
    if (!subs.size) { io.disconnect(); margins.delete(margin); }
  };
  signal?.addEventListener('abort', stop, { once: true });
  return stop;
}

/** @type {ResizeObserver | undefined} */
let ro;
/** @type {Map<Element, Set<(e: ResizeObserverEntry) => void>>} */
const sized = new Map();

/**
 * Call `fn` when `el` changes size (and once when observing starts), at most once per frame.
 * @param {Element} el
 * @param {(entry: ResizeObserverEntry) => void} fn
 * @param {AbortSignal} [signal]
 */
export function resized(el, fn, signal) {
  if (typeof ResizeObserver === 'undefined' || signal?.aborted) return () => {};
  ro ??= new ResizeObserver((entries) => entries.forEach((e) => sized.get(e.target)?.forEach((f) => f(e))));
  if (!sized.has(el)) { sized.set(el, new Set()); ro.observe(el); }
  sized.get(el)?.add(fn);
  const stop = () => {
    signal?.removeEventListener('abort', stop);
    const set = sized.get(el);
    if (!set?.delete(fn) || set.size) return;
    sized.delete(el);
    ro?.unobserve(el);
  };
  signal?.addEventListener('abort', stop, { once: true });
  return stop;
}

/** @type {Set<(time: number) => void>} */
const tickers = new Set();
let raf = 0;

function tick(/** @type {number} */ time) {
  raf = 0;
  for (const fn of [...tickers]) fn(time);
  schedule();
}

function schedule() {
  if (!raf && tickers.size && !document.hidden) raf = requestAnimationFrame(tick);
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (raf) cancelAnimationFrame(raf); raf = 0; } else schedule();
  });
}

/**
 * Call `fn(time)` on every animation frame, from the one shared loop. The loop runs only while something subscribes and the document is visible.
 * @param {(time: number) => void} fn
 * @param {AbortSignal} [signal]
 */
export function frame(fn, signal) {
  if (signal?.aborted) return () => {};
  tickers.add(fn);
  schedule();
  const stop = () => { signal?.removeEventListener('abort', stop); tickers.delete(fn); };
  signal?.addEventListener('abort', stop, { once: true });
  return stop;
}

/** @param {Element} el @param {string} name @returns {number} the number in the custom property (NaN when it is not set or not a number) */
export function cssNumber(el, name) {
  const raw = getComputedStyle(el).getPropertyValue(name).trim();
  return raw === '' ? NaN : Number(raw);
}
