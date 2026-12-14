import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { createSqliteStore, createBackendHandler } from '@xoong/cli/backend';
import model from './model.json' with { type: 'json' };

const db = new DatabaseSync('.xoong/dev.db');
// createBackendHandler(model, db) in a comment stays
const { handler, close } = createBackendHandler(model, createSqliteStore(model, db), { basePath: '/api' });
const other = createBackendHandler(model, createSqliteStore(model, new DatabaseSync(':memory:')));
const kept = createBackendHandler(model, store, { hooks: {} });
const unknown = createBackendHandler(model, somethingElse());
createServer(handler).listen(8787);
