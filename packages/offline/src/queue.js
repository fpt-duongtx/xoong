// @ts-check
/**
 * Where the queued writes wait: IndexedDB (they survive a reload and a closed tab), or memory when the browser has none
 * (private modes, tests). Items come back in the order they were added.
 *
 * @typedef {{ id?: number, operation: string, params: any, body: any, optimistic: any[], at: number }} Item
 * @typedef {{ add(item: Item): Promise<number>, all(): Promise<Item[]>, remove(id: number): Promise<void>, clear(): Promise<void>, count(): Promise<number> }} QueueStore
 */

/** @returns {QueueStore} */
export function memoryStore() {
  let next = 1;
  /** @type {Map<number, Item>} */ const items = new Map();
  return {
    async add(item) { const id = next++; items.set(id, { ...structuredClone(item), id }); return id; },
    async all() { return [...items.values()].sort((a, b) => /** @type {number} */ (a.id) - /** @type {number} */ (b.id)); },
    async remove(id) { items.delete(id); },
    async clear() { items.clear(); },
    async count() { return items.size; },
  };
}

const wrap = (/** @type {IDBRequest} */ r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

/** @param {string} [name] @returns {QueueStore} */
export function indexedDbStore(name = 'xoong-offline') {
  /** @type {Promise<IDBDatabase> | undefined} */ let opened;
  const db = () => (opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('queue', { keyPath: 'id', autoIncrement: true });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));
  const store = async (/** @type {IDBTransactionMode} */ mode) => (await db()).transaction('queue', mode).objectStore('queue');
  return {
    async add(item) { return Number(await wrap((await store('readwrite')).add(item))); },
    async all() { return /** @type {Item[]} */ (await wrap((await store('readonly')).getAll())); }, // keys ascend: that is the order they were added
    async remove(id) { await wrap((await store('readwrite')).delete(id)); },
    async clear() { await wrap((await store('readwrite')).clear()); },
    async count() { return Number(await wrap((await store('readonly')).count())); },
  };
}

/** IndexedDB when the browser has it and lets the page use it, else memory. */
export function openStore(name) {
  try { if (typeof indexedDB !== 'undefined' && indexedDB) return indexedDbStore(name); } catch { /* blocked */ }
  return memoryStore();
}
