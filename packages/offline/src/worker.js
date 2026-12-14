// The service worker `xoong build --offline` writes as sw.js (ADR-0025). The build puts one line in front of this file:
//
//   self.XOONG_OFFLINE = { version, base, shell: [urls], reads: ["regex source of a GET path", ...], never: ["regex source", ...], timeout };
//
// shell:  what a visit needs, cached when this version installs, answered from the cache (a new build is a new `version`, so a stale file never survives).
// reads:  the GET operations of the contract: network first, the last answer when the network does not answer within `timeout` ms.
// never:  GET operations the hints exclude (`offline.exclude`): always the network.
// Anything else (a write, another site) is not touched. A worker is a file, so a strict CSP needs nothing more than `script-src 'self'`.
const CONFIG = self.XOONG_OFFLINE;
const SHELL = `xoong-shell-${CONFIG.version}`;
const DATA = 'xoong-data'; // survives a new version: the last answers are still the last answers. @xoong/offline clears it on sign-out
const reads = CONFIG.reads.map((s) => new RegExp(s));
const never = CONFIG.never.map((s) => new RegExp(s));

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.addAll(CONFIG.shell))); // no skipWaiting: the new version is used on the next load (offline.update() for now)
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('xoong-shell-') && key !== SHELL) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => { if (event.data?.type === 'skip-waiting') self.skipWaiting(); });

/** The last answer, marked so the client can tell: `$stale` in a view. */
async function lastAnswer(request) {
  const hit = await (await caches.open(DATA)).match(request);
  if (!hit) return null;
  const headers = new Headers(hit.headers);
  headers.set('x-xoong-stale', '1');
  return new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers });
}

async function networkFirst(request) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), CONFIG.timeout);
  try {
    const response = await fetch(request, { signal: abort.signal });
    clearTimeout(timer); // the network answered: a long body must not be cut off by the timeout while it is read and saved
    if (response.ok && !/no-store/i.test(response.headers.get('cache-control') ?? '')) {
      const copy = response.clone();
      await (await caches.open(DATA)).put(request, copy);
    }
    return response;
  } catch (error) {
    return (await lastAnswer(request)) ?? Promise.reject(error);
  } finally {
    clearTimeout(timer);
  }
}

async function shell(request) {
  const cache = await caches.open(SHELL);
  const hit = (await cache.match(request, { ignoreSearch: true })) ?? (request.mode === 'navigate' ? await cache.match(new URL(request.url).pathname.replace(/\/?$/, '/'), { ignoreSearch: true }) : undefined);
  if (hit) return hit;
  try { return await fetch(request); } catch (error) {
    if (request.mode === 'navigate') { const page = await cache.match(`${CONFIG.base}/index.html`); if (page) return page; } // a route of the router: the app starts and the router shows it
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (CONFIG.shell.includes(url.pathname) || request.mode === 'navigate') { event.respondWith(shell(request)); return; }
  if (never.some((re) => re.test(url.pathname))) return;
  if (reads.some((re) => re.test(url.pathname))) event.respondWith(networkFirst(request));
});
