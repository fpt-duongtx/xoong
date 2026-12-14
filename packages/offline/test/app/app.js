import { createClient } from '@xoong/data';
import { offline } from '@xoong/offline';

const api = await (await fetch('/operations.json')).json();
const client = createClient({ api, baseUrl: '/api', offline, retry: 0, onError: () => {} });
window.app = { client, offline };
await offline.register();
const items = await client.load('listItems');
document.querySelector('#items').replaceChildren(...items.map((i) => Object.assign(document.createElement('li'), { textContent: i.name })));
document.documentElement.dataset.ready = client.query('listItems').cached.value ? 'stale' : 'fresh';
