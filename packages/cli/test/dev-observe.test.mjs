// ADR-0030: `xoong dev` accepts the batches of @xoong/observe when the backend has no operation for them, and prints a line per event.
import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDev } from '../src/dev.js';
import { checkBatch, describe as line, withObserve } from '../src/dev-observe.js';

const repo = new URL('../../..', import.meta.url).pathname;
const cleanup = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()(); });

const batch = [
  { type: 'vital', view: 'abcdef1234', t: 1, name: 'LCP', value: 1200, route: '/users/:id' },
  { type: 'vital', view: 'abcdef1234', t: 1, name: 'CLS', value: 0.02 },
  { type: 'error', view: 'abcdef1234', t: 1, message: 'boom', route: '/' },
  { type: 'api', view: 'abcdef1234', t: 1, operation: 'getUser', method: 'GET', path: '/users/{id}', status: 500, code: 'oops', route: '/users/:id' },
  { type: 'api', view: 'abcdef1234', t: 1, operation: 'ping', status: 0 },
];
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });

describe('a line per event', () => {
  it('says what happened and where', () => {
    expect(batch.map(line)).toEqual([
      'LCP 1200 ms  /users/:id abcdef12',
      'CLS 0.02  - abcdef12',
      'error "boom"  / abcdef12',
      'api getUser GET /users/{id} -> 500 oops  /users/:id abcdef12',
      'api ping -> no answer  - abcdef12',
    ]);
  });
});

describe('checkBatch', () => {
  it('knows a batch from anything else', () => {
    expect(checkBatch(batch)).toBeNull();
    expect(checkBatch([])).toMatch(/at least one/);
    expect(checkBatch({})).toMatch(/JSON array/);
    expect(checkBatch(Array(101).fill(batch[0]))).toMatch(/at most 100/);
    expect(checkBatch([{ type: 'click' }])).toMatch(/"type" must be/);
    expect(checkBatch([null])).toMatch(/"type" must be/);
    expect(checkBatch([{ type: 'api', view: 'v', t: 1, operation: 'x' }])).toMatch(/"status" is missing/);
  });
});

describe('xoong dev', () => {
  async function dev(config = {}, backend) {
    const root = await mkdtemp(join(tmpdir(), 'xoong-observe-'));
    await writeFile(join(root, 'index.html'), '<h1>app</h1>');
    const proxy = {};
    if (backend) {
      const server = http.createServer(backend);
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      cleanup.push(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
      proxy['/api'] = `http://127.0.0.1:${server.address().port}`;
    }
    await writeFile(join(root, 'xoong.config.json'), JSON.stringify({ ...config, proxy: { ...proxy, ...config.proxy } }));
    const running = await startDev({ root, resolveFrom: repo, port: 0, quiet: true });
    cleanup.push(() => running.close());
    return running;
  }

  it('accepts a batch at /api/observe with no backend, answers 204 and refuses what is not a batch', async () => {
    const { url } = await dev();
    expect((await post(`${url}/api/observe`, batch)).status).toBe(204);
    const bad = await post(`${url}/api/observe`, { nope: 1 });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ title: 'Not an observe batch' });
    expect((await post(`${url}/api/observe`, 'not json')).status).toBe(400);
  });

  it('leaves the endpoint to a backend that has it, and fills in when the backend answers 404 or is not running', async () => {
    const seen = [];
    const { url } = await dev({}, (req, res) => {
      if (req.url === '/observe') { seen.push(req.method); res.writeHead(202); return res.end(); }
      res.writeHead(404); res.end();
    });
    expect((await post(`${url}/api/observe`, batch)).status).toBe(202); // the backend has the operation: the dev server keeps out of it
    expect(seen).toEqual(['POST']);
    const down = await dev({ proxy: { '/api': 'http://127.0.0.1:9' } }); // a proxy target nobody listens on answers 502
    expect((await post(`${down.url}/api/observe`, batch)).status).toBe(204);
  });

  it('a backend that answers 404 for the endpoint is the same as none', async () => {
    const { url } = await dev({ observe: '/api/elsewhere' }, (req, res) => { res.writeHead(404); res.end(); });
    expect((await post(`${url}/api/elsewhere`, batch)).status).toBe(204);
  });

  it('observe in the config names another path, and false turns it off', async () => {
    const other = await dev({ observe: '/_observe' });
    expect((await post(`${other.url}/_observe`, batch)).status).toBe(204);
    expect((await post(`${other.url}/api/observe`, batch)).status).not.toBe(204);
    const off = await dev({ observe: false });
    expect((await post(`${off.url}/api/observe`, batch)).status).not.toBe(204);
  });
});

describe('withObserve', () => {
  it('prints one line per event, and only for the path, the method and the status it fills in', async () => {
    const lines = [];
    const handler = async (request) => new Response('', { status: new URL(request.url).pathname === '/taken' ? 202 : 404 });
    const wrapped = withObserve(handler, { path: '/o', log: (l) => lines.push(l) });
    const send = (path, method = 'POST') => wrapped(new Request(`http://x${path}`, { method, ...(method === 'POST' ? { body: JSON.stringify(batch) } : {}) }));
    expect((await send('/o')).status).toBe(204);
    expect(lines).toHaveLength(5);
    expect(lines[0]).toBe('observe  LCP 1200 ms  /users/:id abcdef12');
    expect((await send('/o', 'GET')).status).toBe(404);
    expect((await send('/other')).status).toBe(404);
    expect(lines).toHaveLength(5);
  });
});
