import { test } from 'vitest';
import assert from 'node:assert/strict';
import http from 'node:http';
import { sync } from '../src/index.js';
import { checkBackend } from '../src/check-backend.js';
import { startBackend } from '../../../examples/admin/backend.mjs';

const spec = new URL('../../../examples/admin/openapi.json', import.meta.url).pathname;
const table = async () => {
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const out = await mkdtemp(join(tmpdir(), 'xo-cb-'));
  const r = await sync(spec, { out });
  return { operations: r.operations, entities: r.entities };
};
const serve = (handler) => new Promise((resolve) => {
  const s = http.createServer(handler).listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${s.address().port}`, close: () => { s.closeAllConnections?.(); return new Promise((r) => s.close(r)); } }));
});

test('the example backend follows the contract, GET only, including its stream', async () => {
  const b = await startBackend();
  try {
    const before = { ...b.hits };
    const { findings } = await checkBackend(b.url, await table(), { stream: '/events' });
    assert.deepEqual(findings.filter((f) => f.level === 'error'), []);
    assert.deepEqual(b.hits.create + b.hits.disable + b.hits.delete, before.create + before.disable + before.delete, 'nothing was written');
  } finally { await b.close(); }
});

test('a backend that breaks the contract is told what to fix', async () => {
  const s = await serve((req, res) => {
    if (req.url.startsWith('/users')) { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ items: [{ name: 'no id' }, { name: 'b' }, { name: 'c' }] })); }
    res.setHeader('content-type', 'text/html'); res.end('<h1>not found</h1>');
  });
  try {
    const { findings } = await checkBackend(s.url, await table());
    const codes = findings.map((f) => f.code);
    for (const c of ['XB11', 'XB12', 'XB13', 'XB14', 'XB20']) assert.ok(codes.includes(c), `${c} in ${codes}`);
    assert.ok(findings.every((f) => f.fix));
  } finally { await s.close(); }
});

test('an unreachable backend and a protected one are reported, not thrown', async () => {
  const t = await table();
  assert.ok((await checkBackend('http://127.0.0.1:1', t, { timeout: 500 })).findings.some((f) => f.code === 'XB02'));
  const s = await serve((req, res) => { res.statusCode = req.headers.authorization ? 200 : 401; res.setHeader('content-type', 'application/json'); res.end('{"items":[],"total":0}'); });
  try {
    assert.ok((await checkBackend(s.url, t)).findings.some((f) => f.code === 'XB03'));
    assert.equal((await checkBackend(s.url, t, { headers: { authorization: 'x' } })).findings.some((f) => f.code === 'XB03'), false);
  } finally { await s.close(); }
});

test('a stream with the wrong content type or event is reported', async () => {
  const s = await serve((req, res) => { res.setHeader('content-type', 'text/plain'); res.write('data: {"type":"boom"}\n\n'); });
  try {
    const codes = (await checkBackend(s.url, { operations: {} }, { stream: '/', timeout: 1500 })).findings.map((f) => f.code);
    assert.ok(codes.includes('XB31') && codes.includes('XB33'), String(codes));
  } finally { await s.close(); }
});

test('every code the check can report is in BACKEND_CODES, and every listed code is reported somewhere', async () => {
  const { readFile } = await import('node:fs/promises');
  const { BACKEND_CODES } = await import('../src/check-backend.js');
  const src = await readFile(new URL('../src/check-backend.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('const EVENT_TYPES')); // after the table itself
  const used = new Set(body.match(/XB\d\d/g));
  assert.deepEqual([...used].sort(), Object.keys(BACKEND_CODES).sort());
});

test('a read that needs a parameter (400) is a warning, not an error', async () => {
  const s = await serve((req, res) => { res.statusCode = 400; res.setHeader('content-type', 'application/json'); res.end('{"error":{"code":"x","message":"q is required"}}'); });
  try {
    const { findings } = await checkBackend(s.url, await table());
    assert.ok(findings.some((f) => f.code === 'XB07'));
    assert.equal(findings.some((f) => f.code === 'XB04'), false);
  } finally { await s.close(); }
});
