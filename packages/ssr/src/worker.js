// A render worker: its own thread, so its own happy-dom window and its own DOM globals. It renders one page at a time.
import { parentPort, workerData } from 'node:worker_threads';
import { renderDocument } from './render.js';

// With `api` (a function of the main thread, see createRenderer) every API call of the page is sent there and answered from there: functions cannot
// be passed to a worker, so the worker's `fetch` is a bridge.
const waiting = new Map();
let nextFetch = 1;
const NO_BODY = new Set([101, 204, 205, 304]);
function bridgedFetch(jobId, input, init) {
  return new Promise((resolve, reject) => {
    const target = new URL(String(input?.url ?? input), 'http://xoong.local/');
    const headers = [...new Headers(init?.headers ?? input?.headers ?? {})];
    const fid = nextFetch++;
    waiting.set(fid, { resolve, reject });
    parentPort.postMessage({ id: jobId, type: 'fetch', fid, url: target.href, method: String(init?.method ?? input?.method ?? 'GET').toUpperCase(), headers });
  });
}

parentPort.on('message', async (job) => {
  if (job.type === 'fetched') {
    const w = waiting.get(job.fid);
    waiting.delete(job.fid);
    if (!w) return;
    if (job.error) w.reject(new TypeError(job.error));
    else w.resolve(new Response(NO_BODY.has(job.status) ? null : job.body, { status: job.status, headers: job.headers }));
    return;
  }
  const { id, html, url, headers, pattern, params, timeoutMs } = job;
  try {
    const out = await renderDocument(html, {
      operations: workerData.operations, baseUrl: workerData.baseUrl, url, pattern, params, timeoutMs,
      ...(workerData.bridge ? { fetch: (input, init) => bridgedFetch(id, input, init) } : {}),
      headers: () => headers, // this visitor's, for this page only
      onShell: (shell) => parentPort.postMessage({ id, type: 'shell', shell }),
    });
    parentPort.postMessage({ id, type: 'done', ...out });
  } catch (e) {
    parentPort.postMessage({ id, type: 'error', message: String(e?.message ?? e), timeout: /did not finish loading/.test(String(e?.message)) });
  }
});
