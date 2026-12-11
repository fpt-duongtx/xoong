// @ts-check
/**
 * Sets `--xo-scrollbar-width` on :root (ADR-0022): the width of the page's classic scrollbar, 0px for overlay scrollbars.
 * Full-bleed layouts use `calc(100vw - var(--xo-scrollbar-width))`; the scroll lock under a dialog pads by it so nothing shifts.
 * It is measured with a probe, not from the window, so it is right while the scrollbar is hidden by the lock.
 */
import { resized } from '@xoong/core/internals';

function measure() {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;top:-9999px;width:100px;height:100px;overflow:scroll;visibility:hidden';
  document.body.append(probe);
  const width = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  document.documentElement.style.setProperty('--xo-scrollbar-width', `${width}px`);
}

if (typeof document !== 'undefined') {
  const start = () => { measure(); resized(document.documentElement, measure); }; // a zoom or a resize can change it; the observer fires once per frame at most
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start, { once: true });
}
