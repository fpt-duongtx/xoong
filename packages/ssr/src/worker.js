// A render worker: its own thread, so its own happy-dom window and its own DOM globals. It renders one page at a time.
import { parentPort, workerData } from 'node:worker_threads';
import { renderDocument } from './render.js';

parentPort.on('message', async (job) => {
  const { id, html, url, headers, pattern, params, timeoutMs } = job;
  try {
    const out = await renderDocument(html, {
      operations: workerData.operations, baseUrl: workerData.baseUrl, url, pattern, params, timeoutMs,
      headers: () => headers, // this visitor's, for this page only
      onShell: (shell) => parentPort.postMessage({ id, type: 'shell', shell }),
    });
    parentPort.postMessage({ id, type: 'done', ...out });
  } catch (e) {
    parentPort.postMessage({ id, type: 'error', message: String(e?.message ?? e), timeout: /did not finish loading/.test(String(e?.message)) });
  }
});
