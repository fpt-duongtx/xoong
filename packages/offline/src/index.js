// @ts-check
/**
 * @xoong/offline (ADR-0025): the browser side of working offline.
 *
 *   createClient({ api, baseUrl: '/api', offline });  // createClient: @xoong/data; offline: this package   // a write with no network is queued, if the operation has an idempotency key
 *   offline.register();                                // the service worker `xoong build --offline` wrote (/sw.js)
 *
 * What is safe is read from the contract. A GET is served from the last answer when the network does not answer (the service worker does that).
 * A mutation is kept and sent again later only when the operation has an idempotency key (the hint `idempotencyKeys`, filled with a fresh UUID per
 * call): the server then knows a second delivery is the same call. Any other mutation fails at once, saying which hint to add. The queue is sent
 * in order when the network is back; an answer in the 4xx range drops that item, takes its optimistic change back and shows the error.
 *
 * `offline.status` ('online' | 'offline' | 'syncing') and `offline.pending` (items waiting) are signals; `<xo-offline-status>` shows them.
 */
import { signal, text, XoElement, define } from '@xoong/core';
import { openStore } from './queue.js';

export { memoryStore, indexedDbStore } from './queue.js';

/** The cache the service worker keeps answers in (also named in worker.js). */
export const DATA_CACHE = 'xoong-data';

/** Answers that mean "not now" rather than "no": the item stays in the queue and the queue waits. */
const retryable = (/** @type {any} */ e) => !e?.status || e.status >= 500 || e.status === 401 || e.status === 408 || e.status === 425 || e.status === 429;

/**
 * @param {{ store?: import('./queue.js').QueueStore, sw?: string, scope?: string, retryMs?: number }} [options]
 *   `store`: where the queue is kept (IndexedDB by default); `sw`: the URL of the worker (`/sw.js`); `retryMs`: how long to wait before sending again after a failure (15 s)
 */
export function createOffline({ store = openStore(), sw = '/sw.js', scope, retryMs = 15_000 } = {}) {
  const nav = () => globalThis.navigator;
  const down = () => nav()?.onLine === false;
  const status = signal(/** @type {'online' | 'offline' | 'syncing'} */ (down() ? 'offline' : 'online'));
  const pending = signal(0);
  /** @type {any} */ let client;
  /** @type {any} */ let XoongError = Error;
  let failing = false; // the last try did not reach the server although the browser thinks it is online
  let flushing = false;
  /** @type {any} */ let timer;
  /** What only this page knows about an item: how to take its optimistic change back, and the element that made it. */
  const local = new Map();

  const show = () => { status.value = flushing ? 'syncing' : down() || failing ? 'offline' : 'online'; };
  const count = async () => { pending.value = await store.count(); show(); };
  const later = () => { clearTimeout(timer); if (pending.peek() > 0) { timer = setTimeout(flush, retryMs); timer.unref?.(); } };

  function report(/** @type {any} */ item, /** @type {any} */ error) {
    const origin = local.get(item.id)?.origin;
    const target = origin?.isConnected ? origin : globalThis.document; // the screen that made it, or the page when that screen is gone (<xo-toast> hears it there)
    target?.dispatchEvent?.(new CustomEvent('xo-error', { detail: error, bubbles: true, composed: true, cancelable: true }));
  }

  /** Send the queue in order. Stops at the first answer that means "not now"; an item the server refuses (4xx) is dropped, its change taken back. */
  async function flush() {
    if (flushing || !client) return;
    clearTimeout(timer);
    flushing = true;
    show();
    try {
      for (const item of await store.all()) {
        try {
          await client.mutate(item.operation, item.params, item.body, { replay: true });
          await store.remove(/** @type {number} */ (item.id));
          failing = false;
        } catch (error) {
          if (retryable(error)) { failing = !(/** @type {any} */ (error)?.status); break; }
          await store.remove(/** @type {number} */ (item.id));
          local.get(item.id)?.rollback();
          report(item, error);
        }
        local.delete(item.id);
        await count();
      }
    } finally {
      flushing = false;
      await count();
      later();
    }
  }

  const adapter = {
    status, pending,

    /** Called by `createClient({ offline })`. */
    attach(/** @type {any} */ c, /** @type {any} */ errorClass) {
      client = c;
      XoongError = errorClass ?? Error;
      void count().then(() => { if (!down() && pending.peek() > 0) flush(); });
    },

    isOffline: down,

    /** Keep a call that got no answer. Throws, saying what to do, when the operation cannot be sent twice. */
    async queue(/** @type {{ operation: any, params: any, body: any, optimistic: any[], origin?: Element }} */ entry, /** @type {() => void} */ rollback) {
      const { operation: o, params, body, optimistic, origin } = entry;
      const refuse = (/** @type {string} */ detail) => Object.assign(new XoongError({ operation: o.id, detail, code: 'offline' }), { status: 0, title: 'Offline' });
      if (!o.uuid?.length) throw refuse(`You are offline, and "${o.id}" cannot be sent again safely: nothing is replayed that could happen twice. Name a body field as its idempotency key in xoong.hints.json ("idempotencyKeys": { "${o.id}": "<field>" }) and run xoong sync, or wait for the network.`);
      if (typeof FormData !== 'undefined' && body instanceof FormData) throw refuse(`You are offline, and "${o.id}" sends a file upload, which is not kept for later. Try again when the network is back.`);
      const id = await store.add({ operation: o.id, params, body, optimistic, at: Date.now() });
      local.set(id, { rollback, origin });
      failing = !down();
      await count();
      later();
    },

    /** Send what is waiting now (it also runs when the browser says it is online again, and every `retryMs` after a failure). */
    flush,

    /** Register the service worker. Resolves with the registration, or null where service workers do not exist. */
    async register(/** @type {{ url?: string, scope?: string }} */ options = {}) {
      if (!nav()?.serviceWorker) return null;
      return nav().serviceWorker.register(options.url ?? sw, { scope: options.scope ?? scope });
    },

    /** Use a new version of the app now: the waiting worker takes over and the page reloads. Resolves false when there is nothing newer. */
    async update() {
      const registration = await nav()?.serviceWorker?.getRegistration();
      if (!registration) return false;
      await registration.update();
      if (!registration.waiting) return false;
      nav().serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
      registration.waiting.postMessage({ type: 'skip-waiting' });
      return true;
    },

    /** Forget everything kept for this person: the queue and the answers the worker saved. Call it when someone signs out. */
    async clear() {
      clearTimeout(timer);
      local.clear();
      await store.clear();
      if (globalThis.caches) await caches.delete(DATA_CACHE);
      failing = false;
      await count();
    },
  };

  // @xoong/auth says when the person is gone. Their saved answers always go (the next person must not see them). Their queued writes go on a
  // sign-out; on an expired session they stay, because they could not be sent and would be lost, and are sent after the next sign-in.
  globalThis.addEventListener?.('xo-signed-out', (/** @type {any} */ e) => {
    if (e?.detail?.reason === 'sign-out') { void adapter.clear(); return; }
    if (globalThis.caches) void caches.delete(DATA_CACHE);
  });
  globalThis.addEventListener?.('online', () => { failing = false; show(); flush(); });
  globalThis.addEventListener?.('offline', show);
  return adapter;
}

/** The one shared instance: pass it to `createClient({ offline })`. */
export const offline = createOffline();

/**
 * <xo-offline-status></xo-offline-status>: a small banner that is there while the app is offline or sending what it kept.
 * `role="status"`, hidden when online. Style `xo-offline-status` (and `[data-status="offline"]`) with your tokens.
 */
class XoOfflineStatus extends XoElement {
  connected() {
    this.setAttribute('role', 'status');
    this.effect(() => {
      const state = offline.status.value;
      const n = offline.pending.value;
      this.dataset.status = state;
      this.hidden = state === 'online' && n === 0;
      this.textContent = state === 'syncing' ? text('xoong.offline.syncing', 'Sending your changes…')
        : state === 'offline' ? (n ? text('xoong.offline.waiting', 'You are offline. {n, plural, one {# change} other {# changes}} will be sent when the network is back.', { n }) : text('xoong.offline.offline', 'You are offline. What you have seen is still here.'))
        : '';
    });
  }
}
if (typeof customElements !== 'undefined') define('xo-offline-status', XoOfflineStatus); // not in Node (tests, server rendering)
