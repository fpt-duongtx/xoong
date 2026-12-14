// @ts-check
/**
 * `xoong build --offline` (ADR-0025): the service worker. It is `@xoong/offline`'s worker.js with one line in front, made from the build:
 * the shell (every file the build wrote, versioned by their content), the GET operations to answer from the last copy when the network does not
 * answer, and the ones the hints exclude (`offline.exclude`).
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const escape = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A path template as a pattern for the end of a URL path: `/users/{id}` matches `/api/users/7`. */
export const pathPattern = (/** @type {string} */ template) => `^(?:.*)${template.split('/').filter(Boolean).map((s) => '/' + (/^\{[^}]+\}$/.test(s) ? '[^/]+' : escape(s))).join('')}/?$`;

async function workerSource() {
  let file;
  try { file = fileURLToPath(import.meta.resolve('@xoong/offline/worker.js')); } catch { file = fileURLToPath(new URL('../../offline/src/worker.js', import.meta.url)); } // not installed: this repository
  return readFile(file, 'utf8');
}

/**
 * @param {Map<string, Buffer | string>} written output path -> content (not changed)
 * @param {string} basePath
 * @param {{ operations?: Record<string, { method: string, path: string, stream?: boolean, offline?: boolean }> } | null} table the operations table of the app, if it has one
 * @returns {Promise<{ source: string, version: string, files: number, warnings: string[] }>}
 */
export async function offlineWorker(written, basePath, table) {
  /** @type {string[]} */ const warnings = [];
  const hash = createHash('sha256');
  /** @type {string[]} */ const shell = [];
  for (const [path, content] of [...written].sort(([a], [b]) => a.localeCompare(b))) {
    if (path === '/sw.js' || path === '/build-report.json' || path.endsWith('.map')) continue;
    hash.update(path).update('\0').update(content);
    shell.push(`${basePath}${path}`);
    if (/\/index\.html$/.test(path)) shell.push(`${basePath}${path.slice(0, -'index.html'.length)}`); // the folder URL a link or the address bar uses
  }
  if (!shell.includes(`${basePath}/index.html`)) warnings.push('--offline: there is no index.html at the root, so a route that is not a file cannot start the app offline');
  const operations = Object.values(table?.operations ?? {}).filter((o) => o.method.toUpperCase() === 'GET' && !o.stream);
  if (!table) warnings.push('--offline: no .xoong/operations.json (run xoong sync): only the app shell is kept, not the answers of the API');
  const config = {
    version: hash.digest('hex').slice(0, 12),
    base: basePath,
    shell,
    reads: operations.filter((o) => o.offline !== false).map((o) => pathPattern(o.path)),
    never: operations.filter((o) => o.offline === false).map((o) => pathPattern(o.path)),
    timeout: 4000,
  };
  return { source: `self.XOONG_OFFLINE = ${JSON.stringify(config)};\n${await workerSource()}`, version: config.version, files: shell.length, warnings };
}
