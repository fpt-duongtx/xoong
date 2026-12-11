// @ts-check
import { intersect } from './internals.js';

/**
 * `xo-inview` (ADR-0022): on any element, `data-inview` is set when it enters the viewport and stays; with `xo-inview="toggle"` it follows
 * the element in and out. The value can also be a root margin (`xo-inview="0px 0px -20% 0px"`). CSS does the animation.
 * Elements are found when the document is parsed and when they are added later.
 */
const seen = new WeakSet();

/** @param {Element} el */
function watch(el) {
  if (seen.has(el)) return;
  seen.add(el);
  const value = el.getAttribute('xo-inview') ?? '';
  const toggle = value === 'toggle';
  const stop = intersect(el, (e) => {
    if (e.isIntersecting) { el.setAttribute('data-inview', ''); if (!toggle) stop(); } else if (toggle) el.removeAttribute('data-inview');
  }, { margin: !toggle && /\d/.test(value) ? value : '0px' });
}

/** @param {ParentNode} root */
const scan = (root) => { if (root instanceof Element && root.hasAttribute('xo-inview')) watch(root); root.querySelectorAll?.('[xo-inview]').forEach(watch); };

if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
  const start = () => {
    scan(document);
    new MutationObserver((records) => records.forEach((r) => r.addedNodes.forEach((n) => n instanceof Element && scan(n)))).observe(document, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
}
