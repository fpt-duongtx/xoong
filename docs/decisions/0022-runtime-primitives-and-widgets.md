# ADR-0022: Runtime primitives for elements, and third-party widgets instead of a component set

Status: Proposed. Implemented in 0.0.66 (`this.signal`, `@xoong/core/internals` with the shared observers and frame loop, `xo-inview`, custom properties for the carousel, `--xo-scrollbar-width`, docs/widgets.md and `xoong add widget`); it stays Proposed until accepted.

Implementation notes: the carousel's attribute sets `--xo-carousel-items-attr`, which the stylesheet uses only when `--xo-carousel-items` is not set (an inline style would have beaten the author's CSS). The custom property is `--xo-carousel-items`, the name the carousel already had, not `per-view`. `--xo-scrollbar-width` is measured with a probe element, so it is right while the scroll lock hides the scrollbar. The internals are `intersect`, `resized`, `frame` and `cssNumber` in the subpath `@xoong/core/internals`.

## Context

Two needs come up as screens grow past lists and forms.

**Lifecycle.** An element that listens to `window`, starts a timer, observes its size or fetches outside a view must undo all of it when it leaves
the page. `XoElement` has `effect()` for signal effects and the `disconnected()` hook, so each control does its own bookkeeping, and a leak is a
missed line. React solved this with effect cleanups; Vevet (a vanilla library for creative interfaces) with a `destroy()` on every module that
also clears its listeners. The platform has its own answer: an `AbortSignal` passed to `addEventListener`, `fetch` and observers.

**Behaviour that changes with the viewport.** A carousel shows three slides on a wide screen and one on a phone. Vevet does it with responsive
props in JavaScript (`{ at: 'tablet', props }`). In xoong, layout belongs to CSS (principle 5), and a second, JavaScript-only breakpoint system
would be a second way to do one thing.

**Scroll and visibility.** Reveal-on-scroll, lazy loading of tags (roadmap 0.7) and charts that animate when seen all need an
`IntersectionObserver`; animation loops need `requestAnimationFrame`. Today each control would create its own.

**Widgets xoong does not have.** Data visualisation, maps, text effects, smooth scrolling. The design principles exclude a component marketplace,
and the built-in set stays small. Libraries such as Vevet already provide these as plain JavaScript on the real DOM, which is what light DOM
makes easy to integrate.

## Decision

1. **`this.signal` on `XoElement`.** An `AbortSignal` created when the element connects and aborted when it disconnects (a new one on the next
   connect). The one way to tie anything to an element's lifetime:
   `addEventListener('resize', fn, { signal: this.signal })`, `fetch(url, { signal: this.signal })`, `new ResizeObserver(fn)` with
   `this.signal.addEventListener('abort', () => ro.disconnect())`. `effect()` stays for signals. The built-in controls move their own cleanup to it.
2. **Responsive configuration through CSS custom properties.** A control that has a numeric or keyword setting that may change with the viewport
   reads it from a documented custom property (`--xo-carousel-per-view`, `--xo-carousel-gap`), set in plain CSS media or container queries. The
   control reads it with `getComputedStyle` on connect and on resize (through the shared observer below), never with `matchMedia`. An attribute
   still sets the default; the CSS property wins when set. The MCP tool `explain_syntax` and the HTML custom data list the properties of each element.
3. **`xo-inview`.** An attribute on any element. When the element enters the viewport it gets `data-inview` (and keeps it, unless
   `xo-inview="toggle"`), so CSS animates it. One shared `IntersectionObserver` per root margin, in `@xoong/core`. The same observer drives
   per-tag lazy loading (an element module is imported when the first instance comes near the viewport) when that roadmap item is built.
   Animations themselves are CSS, including scroll-driven `animation-timeline: view()` where supported.
4. **One frame scheduler, internal.** `@xoong/core` keeps one `requestAnimationFrame` loop that controls subscribe to through `this.signal`. It is
   not public API (not in `llms.txt`); it exists so that ten animated controls cost one loop, and it pauses when the document is hidden.
5. **`--xo-scrollbar-width`** on `:root`, set once by `@xoong/ui` and on resize, for full-bleed layouts and for locking scroll under a dialog
   without a layout shift. The CSS source is the brand kit (`design/brand-kit/css`), not the generated copies. `svh`, `dvh` and `lvh` are not
   duplicated: CSS has them.
6. **Third-party widgets: a recipe, not a wrapper package.** A documented pattern (docs/widgets.md) for wrapping any vanilla library in a custom
   element: create in `connected()`, pass `this.signal` or call the library's own `destroy()` on abort, map attributes to options, read responsive
   options from custom properties as in point 2. Worked examples: Vevet (a marquee and split text), a chart library, a map. `xoong add widget
   <name>` writes the file from the pattern. No xoong package depends on any of these libraries.

## Why this way

* An `AbortSignal` is the platform's cleanup handle, understood by the DOM, `fetch` and observers. It replaces a lifecycle vocabulary with one
  property, and an assistant writes it correctly because it is the standard.
* Breakpoints stay in CSS, where the person already writes them, so a layout change and a behaviour change happen in the same rule.
* Shared observers and one frame loop are what Vevet gets right about performance; keeping them internal keeps the API surface where it is.
* A recipe lets every project use the best library for its widget without xoong choosing one.

## Consequences

+ Controls stop leaking listeners by construction, and app elements get the same tool.
+ Responsive behaviour is testable in CSS and visible in devtools as computed values.
- Reading custom properties costs a style read on resize; the shared observer batches it to one per frame.
- `llms.txt` grows by three lines (`this.signal`, `xo-inview`, the custom-property rule), within the token budget.

## Not in this decision

A motion or animation library, smooth scrolling, cursor effects, text splitting, and any built-in chart beyond the existing `xo-chart`. Those are
the widgets recipe's job.
