# Browser support

Decided by the owner (2026-11-08): **the latest two versions of Chrome, Edge, Firefox and Safari** (desktop and mobile
engines of the same families). Older browsers are not supported and not tested.

What that allows, and what needs a fallback:

| Platform feature | Use | Notes |
|---|---|---|
| Custom elements, ES modules, import maps, CSS custom properties, `@layer`, `<dialog>` | freely | baseline in all four |
| `ElementInternals` (form-associated custom elements), constraint validation | freely | `XoControl` relies on it |
| Popover API (`popover`, `showPopover`) | freely | |
| CSS anchor positioning | **with a fallback** (position by script or plain CSS) | not in every one of the last two versions of all four browsers |
| `command` / `commandfor` (invoker commands) | **with a fallback** | `xo-open` / `xo-close` stay until it is baseline (issue #14) |
| `light-dark()`, `:has()`, `@scope` | freely | already used by `xoong.css` |
| Customizable `<select>`, `field-sizing` | not yet | build the control or accept the default look |

Tested: **Chromium, Firefox and WebKit** through Playwright, in CI (`npm run test:browsers` with `XOONG_BROWSER=firefox|webkit`: router, shell, form
controls, build under a strict CSP, prerendering and the admin example end to end). WebKit is Playwright's build, a good proxy for Safari but not Safari itself;
Chrome and Edge share Chromium's engine. Older versions than the latest two are not tested. A feature that needs a newer browser than this matrix must have a fallback
and an entry here.

The whole browser list (139 tests in 18 files, layout elements included) passes in Chromium and WebKit. Engine differences it found, and how they are handled: Safari does not focus a button on click, so
`<xo-drawer>` gives the focus back to the element that opened it (not only to `document.activeElement`) and `<xo-popover>` (so `<xo-color>`) closes on Escape pressed anywhere on the page, not only
inside the panel; an empty `<xo-richtext>` starts in a paragraph; WebKit joins typing and the next format command into one undo step, which the undo test allows; skipping a view transition rejects `ready` with `AbortError`, which the router handles; and WebKit and Firefox fire no `focusout` when the focused node is removed, so `XoControl` and the form binder mark the field touched from the DOM change. On macOS 27 Playwright's Firefox exits at once with "Could not find profile folder": it reads `~/Library/Application Support/Firefox`, which macOS now protects, even with its own
profile (microsoft/playwright#42768). `tools/browser.mjs` starts Firefox there with `CFFIXED_USER_HOME` set to an empty temporary folder, and all 139 browser tests pass in Firefox, WebKit and Chromium.
A script of your own that launches Playwright's Firefox on macOS 27 needs the same variable.
