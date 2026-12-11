import { describe, it, expect } from 'vitest';
import { XoElement, define } from '../src/index.js';
import { frame, cssNumber, intersect, resized } from '../src/internals.js';

class Probe extends XoElement { connected() { this.seen = this.signal; } }
define('x-probe', Probe);

describe('this.signal', () => {
  it('is live while connected and aborted on disconnect', () => {
    const el = document.createElement('x-probe');
    document.body.append(el);
    const first = el.signal;
    expect(first.aborted).toBe(false);
    let calls = 0;
    el.addEventListener('ping', () => calls++, { signal: first });
    el.dispatchEvent(new Event('ping'));
    el.remove();
    expect(first.aborted).toBe(true);
    el.dispatchEvent(new Event('ping'));
    expect(calls).toBe(1);
  });

  it('is a new signal on the next connect', () => {
    const el = document.createElement('x-probe');
    document.body.append(el);
    const first = el.signal;
    el.remove();
    document.body.append(el);
    expect(el.signal).not.toBe(first);
    expect(el.signal.aborted).toBe(false);
    expect(el.seen).toBe(el.signal);
    el.remove();
  });

  it('is already there before the first connect, and survives it', () => {
    const el = document.createElement('x-probe');
    const early = el.signal;
    document.body.append(el);
    expect(el.signal).toBe(early);
    el.remove();
    expect(early.aborted).toBe(true);
  });
});

describe('internals', () => {
  it('frame calls from one loop and stops with the signal', async () => {
    const ctl = new AbortController();
    let n = 0;
    frame(() => n++, ctl.signal);
    await new Promise((r) => setTimeout(r, 60));
    const seen = n;
    expect(seen).toBeGreaterThan(0);
    ctl.abort();
    await new Promise((r) => setTimeout(r, 60));
    expect(n).toBe(seen);
  });

  it('frame does nothing for a signal that is already aborted', () => {
    let n = 0;
    frame(() => n++, AbortSignal.abort());
    expect(n).toBe(0);
  });

  it('cssNumber reads a custom property and gives NaN when it is not set', () => {
    const el = document.createElement('div');
    el.style.setProperty('--x-n', ' 3 ');
    document.body.append(el);
    expect(cssNumber(el, '--x-n')).toBe(3);
    expect(cssNumber(el, '--x-missing')).toBeNaN();
    el.remove();
  });

  it('intersect and resized return a stop function (also where the observers do not exist)', () => {
    const el = document.createElement('div');
    expect(typeof intersect(el, () => {})).toBe('function');
    expect(typeof resized(el, () => {})).toBe('function');
  });
});
