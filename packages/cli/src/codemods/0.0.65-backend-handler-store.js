// @ts-check
import { findCalls, lineOf, splice } from './scan.js';

/**
 * 0.0.65: `createBackendHandler(model, store, options)` takes a store and returns a Web handler. The 0.0.64 form `createBackendHandler(model, db)`
 * with a `node:sqlite` database becomes `createBackendHandler(model, createSqliteStore(model, db))`, and `createSqliteStore` is imported.
 * What the result was used for (`{ handler, close }` against a function) is the author's code: a note says so.
 */
const STORE = /^(?:createSqliteStore|createMemoryStore)\s*\(|(?:^|[.\w$])\w*[sS]tore$/;
const DB = /^new\s+DatabaseSync\s*\(|^(?:[\w$.]*\.)?\w*(?:db|Db|DB|database|Database|sqlite|Sqlite)\w*$/;

/** @type {import('./index.js').Codemod} */
export default {
  version: '0.0.65',
  slug: 'backend-handler-store',
  title: '`createBackendHandler(model, db)` becomes `createBackendHandler(model, createSqliteStore(model, db))`',
  changelog: '`createBackendHandler` takes a store and returns a Web handler.',
  files: ['**/*.{js,mjs,cjs,ts,mts}'],
  transform(source, { path }) {
    if (!source.includes('createBackendHandler')) return { source, notes: [] };
    /** @type {{ start: number, end: number, text: string }[]} */ const edits = [];
    /** @type {string[]} */ const notes = [];
    let changed = false;
    for (const call of findCalls(source, 'createBackendHandler')) {
      const [model, second] = call.args;
      if (!model || !second || STORE.test(second.text)) continue; // already the new form
      const line = lineOf(source, call.start);
      if (!DB.test(second.text)) { notes.push(`${path}:${line}: createBackendHandler(model, ${second.text}): not recognised as a node:sqlite database; wrap it by hand if it is one: createSqliteStore(model, db)`); continue; }
      edits.push({ start: second.start, end: second.end, text: `createSqliteStore(${model.text}, ${second.text})` });
      changed = true;
      notes.push(`${path}:${line}: the result is now a handler \`(request) => Promise<Response | null>\`, no longer \`{ handler, close }\`; mount it in your server and call \`db.close()\` yourself`);
    }
    if (!changed) return { source, notes };
    let out = splice(source, edits);
    if (!/import\s*\{[^}]*\bcreateSqliteStore\b[^}]*\}\s*from/.test(out)) {
      const named = /import\s*\{(\s*)([^}]*)\}\s*from\s*(['"])@xoong\/cli\/backend\3/.exec(out);
      if (named) {
        const at = named.index + named[0].indexOf('{') + 1 + named[1].length;
        out = `${out.slice(0, at)}createSqliteStore, ${out.slice(at)}`;
      } else {
        notes.push(`${path}: add \`import { createSqliteStore } from '@xoong/cli/backend'\``);
      }
    }
    return { source: out, notes };
  },
};
