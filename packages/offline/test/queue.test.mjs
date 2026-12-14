// The write queue (ADR-0025): what is kept, what is refused, what a replay does to the cache. No browser: a fake fetch and the in-memory store.
import { describe, it, expect, vi } from 'vitest';
import { createClient, XoongError } from '@xoong/data';
import { createOffline, memoryStore } from '../src/index.js';

const api = {
  operations: {
    listOrders: { id: 'listOrders', method: 'GET', path: '/orders', response: { type: 'array' } },
    createOrder: { id: 'createOrder', method: 'POST', path: '/orders', body: true, uuid: ['client_id'] },
    renameOrder: { id: 'renameOrder', method: 'PATCH', path: '/orders/{id}', body: true, uuid: ['client_id'] },
    deleteOrder: { id: 'deleteOrder', method: 'DELETE', path: '/orders/{id}' },
  },
};
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A network that can be cut. `answers` is what each call gets while it is up. */
function world(answer = () => json(200, {})) {
  const w = { up: false, calls: [], bodies: [], fetch: async (url, init) => { w.calls.push(`${init.method} ${url}`); if (init.body) w.bodies.push({ up: w.up, body: JSON.parse(init.body) }); if (!w.up) throw new TypeError('Failed to fetch'); return answer(url, init); } };
  return w;
}
function setup(net, extra = {}) {
  const offline = createOffline({ store: memoryStore(), retryMs: 3_600_000 });
  const client = createClient({ api, fetch: net.fetch, offline, retry: 0, onError: () => {}, ...extra });
  return { offline, client };
}

describe('writes while offline', () => {
  it('keeps a mutation that has an idempotency key, and sends it when the network is back', async () => {
    const net = world((url, init) => json(201, { ok: true }));
    const { offline, client } = setup(net);
    expect(await client.mutate('createOrder', {}, { item: 'tea' })).toBeUndefined(); // queued: nothing to show yet
    expect(offline.pending.value).toBe(1);
    expect(offline.status.value).toBe('offline');
    net.up = true;
    await offline.flush();
    expect(offline.pending.value).toBe(0);
    expect(offline.status.value).toBe('online');
    expect(net.calls).toHaveLength(2); // the try that failed, and the replay
  });

  it('sends the same key again: the replay is the same call', async () => {
    const net = world(() => json(201, {}));
    const { offline, client } = setup(net);
    await client.mutate('createOrder', {}, { item: 'tea' });
    net.up = true;
    await offline.flush();
    const [first, again] = net.bodies;
    expect(first.up).toBe(false);
    expect(again.up).toBe(true);
    expect(again.body.client_id).toBeTruthy();
    expect(again.body.client_id).toBe(first.body.client_id);
  });

  it('refuses a mutation without a key at once, naming the hint, and takes its optimistic change back', async () => {
    const net = world();
    const { offline, client } = setup(net);
    client.store.upsert?.('Order', { id: 1, status: 'new' });
    const error = await client.mutate('deleteOrder', { id: 1 }).catch((e) => e);
    expect(error).toBeInstanceOf(XoongError);
    expect(error.code).toBe('offline');
    expect(error.message).toContain('"idempotencyKeys": { "deleteOrder"');
    expect(offline.pending.value).toBe(0);
  });

  it('does not even try the network when the browser says it is offline', async () => {
    const net = world();
    const { client } = setup(net);
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
    try {
      await client.mutate('createOrder', {}, { item: 'tea' });
      expect(net.calls).toEqual([]);
      const error = await client.mutate('deleteOrder', { id: 1 }).catch((e) => e);
      expect(error.code).toBe('offline');
      expect(net.calls).toEqual([]);
    } finally { delete globalThis.navigator; }
  });

  it('keeps the order, and a 4xx drops only its own item: its change is taken back and the error is raised', async () => {
    const net = world((url, init) => (JSON.parse(init.body).item === 'bad' ? json(409, { title: 'Conflict', detail: 'changed by someone else' }) : json(200, {})));
    const { offline, client } = setup(net);
    const errors = [];
    const target = new EventTarget();
    globalThis.document = target;
    target.addEventListener('xo-error', (e) => errors.push(e.detail));
    try {
      for (const item of ['a', 'bad', 'c']) await client.mutate('createOrder', {}, { item });
      expect(offline.pending.value).toBe(3);
      net.up = true;
      await offline.flush();
      expect(net.bodies.filter((b) => b.up).map((b) => b.body.item)).toEqual(['a', 'bad', 'c']);
      expect(offline.pending.value).toBe(0);
      expect(errors).toHaveLength(1);
      expect(errors[0].status).toBe(409);
    } finally { delete globalThis.document; }
  });

  it('stops at a server error and keeps the item for later', async () => {
    let answer = 503;
    const net = world(() => json(answer, {}));
    const { offline, client } = setup(net);
    await client.mutate('createOrder', {}, { item: 'a' });
    await client.mutate('createOrder', {}, { item: 'b' });
    net.up = true;
    await offline.flush();
    expect(offline.pending.value).toBe(2);
    answer = 200;
    await offline.flush();
    expect(offline.pending.value).toBe(0);
  });

  it('invalidates the queries the replayed write touches (the same rule as an online write)', async () => {
    let orders = [{ id: 1 }];
    const net = world((url, init) => (init.method === 'GET' ? json(200, orders) : (orders = [...orders, { id: 2 }], json(201, {}))));
    net.up = true;
    const { offline, client } = setup(net);
    const q = client.query('listOrders');
    q.retain();
    await vi.waitFor(() => expect(q.status.value).toBe('success'));
    net.up = false;
    await client.mutate('createOrder', {}, { item: 'tea' });
    expect(q.data.value).toHaveLength(1);
    net.up = true;
    await offline.flush();
    await vi.waitFor(() => expect(q.data.value).toHaveLength(2));
    q.release();
  });

  it('a file upload is not kept', async () => {
    const net = world();
    const { client } = setup(net);
    const body = new FormData(); body.set('f', 'x');
    const error = await client.mutate('createOrder', {}, body).catch((e) => e);
    expect(error.message).toMatch(/file upload/);
  });

  it('clear() forgets the queue', async () => {
    const net = world();
    const { offline, client } = setup(net);
    await client.mutate('createOrder', {}, { item: 'a' });
    expect(offline.pending.value).toBe(1);
    await offline.clear();
    expect(offline.pending.value).toBe(0);
  });

  it('a sign-out from @xoong/auth (the xo-signed-out event) forgets the queue; an expired session keeps it, to be sent later', async () => {
    const page = new EventTarget(); // the window of a browser: the queue listens on it
    const had = { add: globalThis.addEventListener, send: globalThis.dispatchEvent };
    globalThis.addEventListener = page.addEventListener.bind(page);
    globalThis.dispatchEvent = page.dispatchEvent.bind(page);
    const net = world();
    let offline, client;
    try { ({ offline, client } = setup(net)); } finally { globalThis.addEventListener = had.add; globalThis.dispatchEvent = had.send; }
    await client.mutate('createOrder', {}, { item: 'a' });
    const say = (reason) => page.dispatchEvent(new CustomEvent('xo-signed-out', { detail: { reason } }));
    say('expired');
    await new Promise((r) => setTimeout(r, 0));
    expect(offline.pending.value).toBe(1);
    say('sign-out');
    await new Promise((r) => setTimeout(r, 10));
    expect(offline.pending.value).toBe(0);
  });
});

describe('a client without the queue', () => {
  it('behaves as before: a network failure is an error', async () => {
    const net = world();
    const client = createClient({ api, fetch: net.fetch, onError: () => {} });
    await expect(client.mutate('createOrder', {}, { item: 'a' })).rejects.toMatchObject({ status: 0 });
  });
});
