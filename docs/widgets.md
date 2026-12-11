# Widgets: wrapping a vanilla library in a custom element

xoong ships a small set of controls and no component marketplace ([ADR-0022](decisions/0022-runtime-primitives-and-widgets.md)). Data
visualisation, maps, text effects and smooth scrolling come from libraries that work on the real DOM. Light DOM makes that easy: the library
gets an element of your page, not a shadow tree.

`xoong add widget <name>` writes the file from this pattern (`marquee`, `split-text`, `chart`, `map`, or any name; it installs nothing and
prints the `npm install` line). No xoong package depends on any of these libraries.

## The pattern

```js
import { XoElement, define } from '@xoong/core';
import { Thing } from 'the-library';

class AppThing extends XoElement {
  static props = { speed: Number };           // attributes <-> properties <-> signals

  connected() {
    const thing = new Thing({ container: this, speed: this.speed });
    this.signal.addEventListener('abort', () => thing.destroy());   // the library's own cleanup
    this.effect(() => thing.setSpeed(this.speed));                  // an attribute change reaches the library (signal effect)
  }
}
define('app-thing', AppThing);
```

1. **Create in `connected()`**, not in the constructor: the element is in the page and its children are there (`await this.ready()` when
   they come from the parser).
2. **Tie the end to `this.signal`**. It aborts when the element leaves the page, and a new one is made when it comes back. Pass it where the
   library or the platform takes one (`addEventListener(type, fn, { signal: this.signal })`, `fetch(url, { signal: this.signal })`), and call
   the library's `destroy()` from an `abort` listener where it has one. Nothing leaks when a router swaps the screen.
3. **Attributes are the options.** `static props` makes them properties and signals; `this.effect()` pushes a change into the library.
4. **Responsive options come from CSS**, as for the built-in controls: read a custom property with `getComputedStyle` and let a media or
   container query change it. The attribute is the default, the CSS wins:

   ```js
   const per = () => Number(getComputedStyle(this).getPropertyValue('--app-thing-per-view')) || this.perView || 1;
   new ResizeObserver(() => thing.update({ perView: per() })).observe(this);   // and disconnect it on abort
   ```
   ```css
   app-thing { --app-thing-per-view: 1 }
   @media (min-width: 60rem) { app-thing { --app-thing-per-view: 3 } }
   ```
5. **Reveal on scroll without the library**: put `xo-inview` on the element (or inside the widget) and animate `[data-inview]` in CSS.

## Vevet: Marquee

[Vevet](https://vevetjs.com) (`npm install vevet`, v5) is a vanilla library whose modules have a `destroy()`.

```js
import { XoElement, define } from '@xoong/core';
import { Marquee } from 'vevet';

class AppMarquee extends XoElement {
  static props = { speed: Number, gap: Number };
  connected() {
    const marquee = new Marquee({ container: this, speed: this.speed || 1, gap: this.gap || 32 });
    this.signal.addEventListener('abort', () => marquee.destroy());
  }
}
define('app-marquee', AppMarquee);
```
```html
<app-marquee speed="2"><span>Fast</span><span>Accessible</span><span>No build step</span></app-marquee>
```

Under `prefers-reduced-motion`, do not start it: `if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;` at the top of `connected()`.

## Vevet: SplitText

```js
import { XoElement, define } from '@xoong/core';
import { SplitText } from 'vevet';

class AppSplit extends XoElement {
  static props = { lines: Boolean, words: Boolean, letters: Boolean };
  connected() {
    const split = new SplitText({ container: this, lines: this.lines, words: this.words || !this.lines && !this.letters, letters: this.letters });
    this.signal.addEventListener('abort', () => split.destroy());
  }
}
define('app-split', AppSplit);
```
```html
<app-split words xo-inview><h2>Plain HTML, then animated</h2></app-split>
```
```css
app-split .v-split-text__word { display: inline-block; opacity: 0; translate: 0 .5em; transition: opacity .5s, translate .5s; }
app-split[data-inview] .v-split-text__word { opacity: 1; translate: 0; }
```

The text is in the HTML before the script runs, so it is there for search engines and screen readers. Check the option and class names against the
Vevet version you install: they are the library's, not xoong's.

## A chart library (Chart.js)

```js
import { XoElement, define } from '@xoong/core';
import { Chart } from 'chart.js/auto';

class AppChart extends XoElement {
  static props = { type: String, src: String };
  connected() {
    const canvas = this.appendChild(document.createElement('canvas'));
    const chart = new Chart(canvas, { type: this.type || 'line', data: { labels: [], datasets: [] } });
    this.signal.addEventListener('abort', () => chart.destroy());
    if (this.src) fetch(this.src, { signal: this.signal }).then((r) => r.json()).then((data) => { chart.data = data; chart.update(); });
  }
}
define('app-chart', AppChart);
```

The `fetch` is cancelled when the element leaves. For a simple bar or line chart, the built-in `<xo-chart>` needs no library. To animate a chart
when it is first seen, create it in an `xo-inview` callback or give the element `xo-inview` and start the chart when `data-inview` appears.

## A map (MapLibre GL)

```js
import { XoElement, define } from '@xoong/core';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

class AppMap extends XoElement {
  static props = { lat: Number, lng: Number, zoom: Number, mapStyle: String };
  connected() {
    const map = new maplibregl.Map({ container: this, style: this.mapStyle || 'https://demotiles.maplibre.org/style.json', center: [this.lng, this.lat], zoom: this.zoom || 8 });
    this.signal.addEventListener('abort', () => map.remove());
    this.effect(() => map.setCenter([this.lng, this.lat]));
  }
}
define('app-map', AppMap);
```
```css
app-map { display: block; height: 24rem; }
```

## What xoong gives the pattern

| Need | Use |
| --- | --- |
| End of life | `this.signal` (aborts on disconnect) |
| Option from an attribute | `static props`, `this.effect()` |
| Responsive option | a custom property read with `getComputedStyle`, set in CSS media or container queries |
| Appear on scroll | `xo-inview` and `[data-inview]` in CSS |
| Scrollbar width (full-bleed layouts, scroll lock) | `var(--xo-scrollbar-width)` from `@xoong/ui` |
