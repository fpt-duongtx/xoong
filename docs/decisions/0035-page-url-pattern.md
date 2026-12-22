# ADR-0035: A page names its own URL pattern

Status: Accepted, implemented in 0.0.67 (`<meta name="xo-pattern">`, `xoong check` XO263 and XO264, the renderer, the browser, `pages: [{ file }]`).

## Context

`p-date=":date"` reads a route parameter. It worked inside `<template xo-route="/ngay/:date">` of an `<xo-router>`, and in server rendering when the server's `pages` list gave the pattern.
A page that is a single template, with one URL pattern and no router, had no place to say which URL it answers: `xoong check` reported XO263 for a correct page, and the browser (with no
router) could not read the parameter after the server had rendered it.

## Decision

**`<meta name="xo-pattern" content="/ngay/:date">` is the one place a page says its URL.** The same value is read by:

* `xoong check`: `p-x=":name"` is valid when the pattern has `:name` (XO263 says so in its fix); XO264 for a value that does not start with `/`, a second declaration, or a page with an `<xo-router>`
  (the router's routes win, and the meta is ignored, so the two cannot disagree silently);
* the renderer of `@xoong/ssr`, when no `pattern` is passed (a `pattern` passed by the caller wins);
* `@xoong/server`: `pages: [{ file: '/ngay.html' }]` with no `path` matches the URLs of the file's own pattern, so the server's list does not repeat what the page says;
* `@xoong/data` in the browser: without a router the parameter source is the pattern matched against `location.pathname`.

## Why this way

One declaration beats a `pages` pattern, a check option and a router for the same fact ([principle 1](../design-principles.md)). It is a `<meta>`: no new element, valid HTML, readable by any tool.

## Consequences

+ `p-date=":date"` works the same on the server and in the browser, with no router and no JavaScript to write.
- `@xoong/data` grows by about 0.12 KB gzipped (the size budget was raised to 22.2).
- A path prefix (`base`) is not stripped before matching in the browser; a site served under a prefix uses a router, or a pattern that includes it.

## Not in this decision

Query-string patterns, optional segments (`/ngay/:date?`) and regular-expression segments.
