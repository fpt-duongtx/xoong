# ADR-0021: Fast navigation from the platform: speculation rules, view transitions, live reload

Status: Accepted (implemented; the speculation block needed a CSP hash, see decision 1).

## Context

Next.js makes navigation feel instant with `<Link>` prefetching and client-side transitions, and its dev server reloads on every save. xoong has
none of the three: `xoong build` writes plain links, `<xo-router>` swaps the route's content without a transition, and `xoong dev` does not reload
([server.md](../server.md): "Not done yet: live reload").

The browser now does the first two itself. The Speculation Rules API prefetches or prerenders same-origin documents the user is likely to open,
and `document.startViewTransition` animates a DOM change, both with no library. Principle 2 says to use them instead of inventing a prefetch
component or an animation layer.

With assistants writing most of the code, live reload matters for the person who reviews it: they look at the result after every change.

## Decision

1. **Speculation rules in multi-page builds.** `xoong build` adds one `<script type="speculationrules">` to each HTML page it writes, with
   `prefetch` for same-origin document links at `eagerness: "moderate"` (on hover or press), excluding links with `rel="nofollow"`, `download`,
   a `target`, or a path in `build.noPrefetch` (default `["/logout", "/api/*"]`). `build.speculation: false` turns it off; `"prerender"` asks for
   prerendering instead. The script is a JSON data block, but Chromium and WebKit still check an inline block against `script-src` (verified in the three engines:
   `script-src 'self'` alone reports a violation in both; Firefox ignores the block). So the build adds the block's `'sha256-…'` hash to the policy it
   reports (`csp` in the result and in `build-report.json`); every page carries the same JSON, so one hash covers the site. The `'inline-speculation-rules'`
   keyword is not used: WebKit still reported a violation with it, while a hash works in all three. Browsers without the API ignore the block.
2. **View transitions in `<xo-router>`.** A route change runs inside `document.startViewTransition` when the API exists and the user has not asked
   for reduced motion (not for the first render, and not for Back/Forward, where the browser has already moved the address and restores the scroll). The default animation is the browser's cross-fade; a project styles it with plain CSS (`::view-transition-old(root)`,
   `view-transition-name` on an element). The router adds no class names and no JavaScript options; `<xo-router transition="none">` turns it off.
   Multi-page sites get `@view-transition { navigation: auto; }` in the `xoong.css` tokens, so the same CSS works across documents.
3. **Live reload in `xoong dev`.** The dev server injects one small module into HTML pages (as it injects the import map) that listens on
   `/_xoong/reload` (server-sent events, already proven in the proxy). A changed `.css` file is swapped in place (the `<link>` gets a new query
   string, no reload); any other change reloads the page; a change of the model re-runs sync first (the OpenAPI source of ADR-0018 point 7 is not followed yet), and a
   sync error is shown as an overlay with the doctor message instead of a reload. Not HMR: module state is not preserved, by design (the light DOM
   and the URL hold the state worth keeping). `--no-reload` turns it off.

## Why this way

* Each piece is a web standard the browser runs; xoong writes a JSON block, wraps one call, and adds one event stream. No `<xo-link>`, no
  animation API, no bundler-coupled HMR runtime.
* A browser that lacks an API still works, only without the speed-up.

## Consequences

+ Multi-page sites feel like an SPA for the common case, with no router.
+ The admin router gets transitions with zero configuration.
- Prefetching costs requests. `moderate` eagerness keeps it to links the user hovers, and the exclusion list keeps it off logout and API links.
- Live reload adds an injected script in development only; `xoong build` never writes it, and a test checks that.

## Not in this decision

Hot module replacement, prefetching API data for the next page (the next page's views fetch on their own; prerendering covers it), and a
transition vocabulary in HTML attributes.
