// @ts-check
/**
 * What every deploy adapter shares (ADR-0029): the handler of one host is `createHandler` with the build's Content-Security-Policy and
 * the cache headers of a built site added to what it answers. This file imports no host API, so it runs on every host.
 */
import { createHandler } from './handler.js';

/**
 * A file whose name carries a content hash (`app.3f9a1c7e.js`, `chunk-QWERTY12.js`, `font-9a8b7c6d5e.woff2`): its content never changes under that name.
 * The hash is a run of 8 or more letters and digits after a `.` or `-`, with both a digit and a letter in it, followed by the extension.
 * @param {string} path
 */
export function isHashedAsset(path) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const m = /[.-]([A-Za-z0-9_]{8,})\.[A-Za-z0-9]+$/.exec(name);
  return !!m && /\d/.test(m[1]) && /[A-Za-z]/.test(m[1]); // digits only is a date or a version, letters only is a word
}

/** The value of `Cache-Control` for hashed assets. */
export const IMMUTABLE = 'public, max-age=31536000, immutable';

/**
 * A path under a folder root: `root` and `path` joined, or null when the path could leave the root (`..`, a backslash, a drive letter, NUL).
 * For hosts without node:path (Bun, Deno); `root` has no trailing slash.
 * @param {string} root
 * @param {string} path  a URL path ("/a/b.js")
 */
export function rootedPath(root, path) {
  if (path.includes('\\') || path.includes('\0') || path.split('/').some((s) => s === '..' || /^[A-Za-z]:/.test(s))) return null;
  return root.replace(/\/+$/, '') + ('/' + path).replace(/\/{2,}/g, '/');
}

/**
 * `createHandler` with what a deployed build needs.
 * @param {Parameters<typeof createHandler>[0] & { csp?: string }} options
 *   `csp`: the Content-Security-Policy of build-report.json, sent with every answer that is not a proxied one.
 *   The cache headers: `no-cache` for HTML pages and `sw.js`, long-lived and immutable for hashed assets, `no-cache` for the rest.
 * @returns {(request: Request) => Promise<Response>}
 */
export function deployHandler({ csp, ...options }) {
  const handler = createHandler(options);
  const prefixes = Object.keys(options.proxy ?? {});
  const base = (options.base ?? '').replace(/\/+$/, '');
  return async (request) => {
    const response = await handler(request);
    const path = new URL(request.url).pathname;
    const rest = base && path.startsWith(base + '/') ? path.slice(base.length) : path;
    if (prefixes.some((p) => rest === p || rest.startsWith(p + '/'))) return response; // the backend's answer is the backend's
    const headers = new Headers(response.headers);
    if (csp) headers.set('content-security-policy', csp);
    if (response.status === 200) {
      const type = headers.get('content-type') ?? '';
      if (/\/sw\.js$/.test(path) || (/^text\/html/i.test(type) && !headers.has('cache-control'))) headers.set('cache-control', 'no-cache'); // a rendered page keeps the policy it chose
      else if (isHashedAsset(path)) headers.set('cache-control', IMMUTABLE);
    }
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };
}
