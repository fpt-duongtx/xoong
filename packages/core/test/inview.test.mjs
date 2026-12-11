import { test } from 'vitest';
import assert from 'node:assert/strict';
import { withBrowser } from '../../../tools/browser.mjs';

const run = (body) => withBrowser(async (page, base, errors) => {
  const result = await page.evaluate(`(async () => {
    await import('/packages/core/src/index.js');
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (fn) => { for (let i = 0; i < 40 && !fn(); i++) await wait(50); };
    ${body}
  })()`);
  assert.deepEqual(errors, []);
  return result;
});

test('xo-inview sets data-inview once, and toggle follows the element; elements added later are found', async () => {
  const r = await run(`
    document.body.style.margin = '0';
    const spacer = document.body.appendChild(document.createElement('div')); spacer.style.height = '3000px';
    const once = document.body.appendChild(document.createElement('p')); once.setAttribute('xo-inview', ''); once.textContent = 'once';
    const tog = document.body.appendChild(document.createElement('p')); tog.setAttribute('xo-inview', 'toggle'); tog.textContent = 'toggle';
    const top = document.body.insertBefore(document.createElement('p'), spacer); top.setAttribute('xo-inview', 'toggle'); top.textContent = 'top';
    await wait(150);
    const initial = [once.hasAttribute('data-inview'), tog.hasAttribute('data-inview'), top.hasAttribute('data-inview')];
    once.scrollIntoView(); await until(() => once.hasAttribute('data-inview') && !top.hasAttribute('data-inview'));
    const scrolled = [once.hasAttribute('data-inview'), tog.hasAttribute('data-inview'), top.hasAttribute('data-inview')];
    scrollTo(0, 0); await until(() => top.hasAttribute('data-inview'));
    const back = [once.hasAttribute('data-inview'), top.hasAttribute('data-inview')];
    return { initial, scrolled, back };
  `);
  assert.deepEqual(r.initial, [false, false, true]);
  assert.deepEqual(r.scrolled, [true, true, false]);
  assert.deepEqual(r.back, [true, true]); // once keeps it; the toggle follows
});
