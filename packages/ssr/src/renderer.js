// @ts-check
/**
 * Request-time rendering ([ADR-0019](../../../docs/decisions/0019-request-time-rendering.md)): a pool of worker threads, each with its own
 * happy-dom window, so DOM globals never touch the server's process and two visitors never share a DOM or credentials.
 *
 *   const renderer = createRenderer({ operations, baseUrl: 'http://backend', workers: 2, timeoutMs: 3000 });
 *   const { html, status, tags } = await renderer.render(pageHtml, { url: 'http://site/products/7', pattern: '/products/:id', headers: { cookie } });
 *   await renderer.close();
 *
 * The API is called with `fetch` inside the worker; the headers you pass are sent with every API call of that one render and nothing else is.
 * A render that takes longer than `timeoutMs` rejects with `error.code === 'XO_RENDER_TIMEOUT'`; the caller serves the client-rendered page then.
 */
import { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';

/**
 * @param {{ operations: any, baseUrl?: string, api?: (request: Request) => Response | Promise<Response>, workers?: number, timeoutMs?: number }} options
 *   `api`: answers the page's API calls inside this process instead of `baseUrl` over the network (`dataApi` builds one). It runs on the main thread; the workers only ask it.
 */
export function createRenderer({ operations, baseUrl = '', api, workers = Math.max(1, availableParallelism() - 1), timeoutMs = 3000 }) {
  const size = Math.max(1, Math.floor(workers));
  /** @type {{ worker: Worker, job: any }[]} */
  const slots = [];
  /** @type {any[]} */
  const waiting = [];
  let nextId = 1;
  let closed = false;

  function spawn(slot) {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { workerData: { operations, baseUrl, bridge: !!api } });
    slot.worker = worker;
    slot.job = null;
    worker.unref(); // an idle pool does not keep the process alive
    worker.on('message', (m) => {
      const job = slot.job;
      if (!job || job.id !== m.id) return;
      if (m.type === 'shell') { job.onShell?.(m.shell); return; }
      if (m.type === 'fetch') { answer(slot, m); return; }
      finish(slot, job);
      if (m.type === 'done') job.resolve({ html: m.html, status: m.status, tags: m.tags, tail: m.tail });
      else job.reject(Object.assign(new Error(m.message), m.timeout ? { code: 'XO_RENDER_TIMEOUT' } : {}));
    });
    worker.on('error', (e) => { const job = slot.job; if (!closed) { spawn(slot); } if (job) { clearTimeout(job.timer); job.reject(e); } });
    worker.on('exit', () => { /* replaced by the error or timeout path, or closed */ });
  }

  /** A page asked for data: ask the app's `api`, send the answer back to the worker. */
  async function answer(slot, m) {
    const worker = slot.worker;
    try {
      const res = await api(new Request(m.url, { method: m.method, headers: m.headers }));
      worker.postMessage({ type: 'fetched', fid: m.fid, status: res.status, headers: [...res.headers], body: await res.text() });
    } catch (e) {
      worker.postMessage({ type: 'fetched', fid: m.fid, error: String(/** @type {any} */ (e)?.message ?? e) });
    }
  }

  function finish(slot, job) {
    clearTimeout(job.timer);
    slot.job = null;
    pump();
  }
  function pump() {
    for (const slot of slots) {
      if (slot.job || !waiting.length) continue;
      const job = waiting.shift();
      slot.job = job;
      slot.worker.ref();
      slot.worker.postMessage({ id: job.id, html: job.html, url: job.url, headers: job.headers, pattern: job.pattern, params: job.params, timeoutMs: job.timeoutMs });
    }
    for (const slot of slots) if (!slot.job) slot.worker.unref();
  }

  /** A render that is still running when its time is up: the worker is stopped and replaced, and the caller gets a timeout. */
  function expire(job) {
    const slot = slots.find((s) => s.job === job);
    const err = Object.assign(new Error(`xoong ssr: the page was not rendered within ${job.timeoutMs} ms`), { code: 'XO_RENDER_TIMEOUT' });
    if (slot) { slot.worker.removeAllListeners(); slot.worker.terminate(); spawn(slot); pump(); } else waiting.splice(waiting.indexOf(job), 1);
    job.reject(err);
  }

  return {
    /**
     * @param {string} html the page
     * @param {{ url?: string, headers?: Record<string, string>, pattern?: string, params?: Record<string, string>, timeoutMs?: number, onShell?: (shell: string) => void }} [options]
     *   `headers`: sent to the API with every call of this render (the visitor's credentials, if you chose to forward them).
     * @returns {Promise<import('./render.js').Rendered>}
     */
    render(html, { url = 'http://xoong.local/', headers = {}, pattern, params, timeoutMs: own = timeoutMs, onShell } = {}) {
      if (closed) return Promise.reject(new Error('xoong ssr: the renderer is closed'));
      if (!slots.length) for (let i = 0; i < size; i++) { const slot = { worker: /** @type {any} */ (null), job: null }; slots.push(slot); spawn(slot); }
      return new Promise((resolve, reject) => {
        const job = { id: nextId++, html, url, headers, pattern, params, timeoutMs: own, onShell, resolve, reject, timer: /** @type {any} */ (null) };
        job.timer = setTimeout(() => expire(job), own + 1000); // the worker answers first when it can; this stops one that is stuck
        job.timer.unref?.();
        waiting.push(job);
        pump();
      });
    },
    /** Stop the workers. Renders in flight are rejected. */
    async close() {
      closed = true;
      for (const job of waiting.splice(0)) { clearTimeout(job.timer); job.reject(new Error('xoong ssr: the renderer is closed')); }
      await Promise.all(slots.map(async (s) => { if (s.job) { clearTimeout(s.job.timer); s.job.reject(new Error('xoong ssr: the renderer is closed')); } s.worker.removeAllListeners(); await s.worker.terminate(); }));
      slots.length = 0;
    },
    get workers() { return size; },
  };
}
