// @ts-check
/**
 * `xoong dev --model model.json` (ADR-0015): one terminal for a project that starts from a data model.
 * It writes the OpenAPI document and runs `sync` (so `.xoong/operations.json` and the types follow the model), runs the development
 * backend, and watches the model file: after a change that is valid it writes everything again and restarts the backend, so a field
 * added with `xoong model add-field` shows up without stopping anything. A change that is not valid is printed and the last good
 * model keeps running.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { watchFile, unwatchFile } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseModel, ModelError } from './model.js';
import { generateOpenApi } from './model-generate.js';
import { sync } from './commands.js';
import { startBackend } from './backend.js';

/**
 * @param {{ root: string, model: string, port?: number, db?: string, reset?: boolean, quiet?: boolean, interval?: number }} options
 * @returns {Promise<{ url: string, close: () => Promise<void>, reloaded: () => Promise<void> }>}
 *   `reloaded()` resolves when the reload that is running has finished (for tests and tools).
 */
export async function startModelDev({ root, model: file, port = 8787, db, reset = false, quiet = false, interval = 200, onApplied }) {
  const modelPath = resolve(root, file);
  const log = (/** @type {string} */ m) => { if (!quiet) console.log(m); };
  const load = async () => parseModel(await readFile(modelPath, 'utf8').catch(() => { throw new ModelError(`cannot read ${file}`, 'Check the path in --model or in xoong.config.json.'); }), file);

  /** Writes generated/openapi.json and runs sync on it. */
  const generate = async (/** @type {import('./model.js').Model} */ model) => {
    await mkdir(join(root, 'generated'), { recursive: true });
    const spec = join(root, 'generated', 'openapi.json');
    await writeFile(spec, JSON.stringify(generateOpenApi(model), null, 2) + '\n');
    await sync(spec, { out: join(root, '.xoong') });
  };

  const dbFile = db ?? join(root, '.xoong', 'dev.db');
  /** @type {Awaited<ReturnType<typeof startBackend>> | undefined} */ let backend;
  /** @type {import('./model.js').Model} */ let first;
  try {
    first = await load();
    await generate(first);
    backend = await startBackend(first, { port, db: dbFile, reset });
  } catch (e) {
    if (e instanceof ModelError) throw new Error(`xoong dev: ${e.message}\n  ${e.fix}`);
    throw e;
  }
  const boundPort = backend.port; // the same port after a restart, also when port 0 was asked for
  log(`xoong backend  ${backend.url}   (model: ${file}, data: ${backend.db}; development only)`);

  /** @type {Promise<void>} */ let running = Promise.resolve();
  let closed = false;
  const reload = async () => {
    try {
      const model = await load();
      await generate(model);
      if (backend) await backend.close();
      backend = undefined;
      backend = await startBackend(model, { port: boundPort, db: dbFile });
      log(`model changed: ${Object.keys(model.entities).length} entities, generated/openapi.json and .xoong written, backend restarted`);
      onApplied?.(null);
    } catch (e) {
      if (!(e instanceof ModelError)) throw e;
      onApplied?.(`${e.message}\n${e.fix}`);
      log(`model not applied: ${e.message}\n  ${e.fix}\n  ${backend ? 'the last good model keeps running' : 'the backend is stopped until the next change of the model'}`);
    }
  };
  watchFile(modelPath, { interval, persistent: false }, (cur, prev) => {
    if (closed || cur.mtimeMs === prev.mtimeMs) return;
    running = running.then(reload).catch((e) => console.error(`xoong dev: ${e instanceof Error ? e.message : e}`));
  });

  return {
    get url() { return /** @type {string} */ (backend?.url ?? `http://127.0.0.1:${port}`); },
    reloaded: () => running,
    async close() { closed = true; unwatchFile(modelPath); await running; await backend?.close(); },
  };
}
