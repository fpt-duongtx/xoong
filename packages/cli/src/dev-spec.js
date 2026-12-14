// @ts-check
/**
 * `xoong dev` with `"spec"` in xoong.config.json (ADR-0018 point 7, ADR-0026): the API document is followed. When the document changes (or any file it is
 * made of, or the hints file), it is converted and synced again, so `.xoong/operations.json` and `api.d.ts` are never behind the source, and the open pages
 * reload. With `--mock` the mock backend (`xoong mock`) runs on the document, and restarts when it changes. A document that does not apply is printed
 * and shown on the pages, and the last good one keeps running.
 */
import { watchFile, unwatchFile } from 'node:fs';
import { join, resolve } from 'node:path';
import { sync, loadSource } from './commands.js';
import { startMock, readHintsFile } from './mock.js';

/**
 * @param {{ root: string, spec: string, hints?: string, mock?: { port?: number, db?: string, reset?: boolean, rows?: number, seed?: number }, quiet?: boolean, interval?: number, onApplied?: (problem: string | null) => void }} options
 * @returns {Promise<{ url: string | undefined, files: () => string[], applied: () => Promise<void>, close: () => Promise<void> }>}
 *   `applied()` resolves when the change that is being applied has finished (for tests and tools).
 */
export async function startSpecDev({ root, spec, hints, mock, quiet = false, interval = 200, onApplied }) {
  const remote = /^https?:\/\//.test(spec);
  const source = remote ? spec : resolve(root, spec);
  const hintsPath = hints ? resolve(root, hints) : undefined;
  const out = join(root, '.xoong');
  const log = (/** @type {string} */ m) => { if (!quiet) console.log(m); };
  /** @type {Awaited<ReturnType<typeof startMock>> | undefined} */ let running;
  /** @type {string[]} */ let watched = [];

  const syncNow = async () => { const result = await sync(source, { out, hints: hintsPath }); log(`xoong dev: ${spec} synced: ${Object.keys(result.operations).length} operations, ${Object.keys(result.entities).length} entities`); return result; };
  const followFiles = (/** @type {string[]} */ files) => {
    const next = [...new Set([...(remote ? [] : [source]), ...files, ...(hintsPath ? [hintsPath] : [])])];
    for (const f of watched) if (!next.includes(f)) unwatchFile(f);
    for (const f of next) if (!watched.includes(f)) watchFile(f, { interval, persistent: false }, (cur, prev) => { if (!closed && cur.mtimeMs !== prev.mtimeMs) change(); });
    watched = next;
  };
  let closed = false;
  /** @type {Promise<void>} */ let applying = Promise.resolve();
  const apply = async () => {
    try {
      const hintObject = await readHintsFile(hintsPath);
      let problem = null;
      if (running) problem = await running.reload(hintObject);
      await syncNow();
      followFiles(running ? running.files : (await loadSource(source, { hints: hintObject })).files ?? []); // every file the document is made of
      onApplied?.(problem);
      if (problem) log(`xoong dev: ${spec} not applied to the mock: ${problem}`);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      onApplied?.(message);
      log(`xoong dev: ${spec} not applied: ${message}\n  the last good version keeps running`);
    }
  };
  const change = () => { applying = applying.then(apply); };

  if (mock) {
    running = await startMock(source, { ...mock, hints: await readHintsFile(hintsPath), quiet });
    log(`xoong mock  ${running.url}   (document: ${spec}, data: ${running.db}; development only)`);
  }
  try { await syncNow(); } catch (e) { if (!mock) log(`xoong dev: ${spec} not synced: ${e instanceof Error ? e.message : e}`); else throw e; }
  followFiles(running ? running.files : (await loadSource(source, { hints: await readHintsFile(hintsPath) }).catch(() => ({ files: [] }))).files ?? []);
  return {
    get url() { return running?.url; },
    files: () => watched,
    applied: () => applying,
    async close() { closed = true; for (const f of watched) unwatchFile(f); await applying; await running?.close(); },
  };
}
