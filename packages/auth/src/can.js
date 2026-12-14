// @ts-check
import { effect } from '@xoong/core/signals';
import { auth } from './state.js';

/**
 * `xo-can` (ADR-0024): the element is shown only when the person may call the operation. The value names it (`xo-can="listAuditEvents"`);
 * with none, it is the operation of the element's own xo-click, xo-submit or `op`. `xo-can-else="disable"` disables instead of hiding.
 * This is presentation: the backend still refuses what the person may not do.
 */
const live = new WeakMap();

/** @param {Element} el */
function watch(el) {
  if (live.has(el)) return;
  const stop = effect(() => {
    const ref = (el.getAttribute('xo-can') || el.getAttribute('xo-click') || el.getAttribute('xo-submit') || el.getAttribute('op') || '').trim();
    const allowed = ref ? auth.allows(ref.startsWith('/') ? `GET ${ref}` : ref) : undefined;
    const show = allowed ?? (auth.status.value !== 'unknown'); // an operation the document does not know cannot be judged: it stays
    if (el.getAttribute('xo-can-else') === 'disable') {
      el.toggleAttribute('disabled', !show);
      if (show) el.removeAttribute('aria-disabled'); else el.setAttribute('aria-disabled', 'true');
    } else el.toggleAttribute('hidden', !show);
  });
  live.set(el, stop);
}

/** @param {Node} node */
const scan = (node) => {
  if (!(node instanceof Element)) return;
  if (node.hasAttribute('xo-can')) watch(node);
  node.querySelectorAll('[xo-can]').forEach(watch);
};
const forget = (/** @type {Node} */ node) => {
  if (!(node instanceof Element)) return;
  for (const el of [node, ...node.querySelectorAll('[xo-can]')]) if (!el.isConnected) { live.get(el)?.(); live.delete(el); }
};

if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
  const start = () => {
    scan(document.documentElement);
    new MutationObserver((records) => records.forEach((r) => { r.addedNodes.forEach(scan); r.removedNodes.forEach(forget); })).observe(document, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
}
