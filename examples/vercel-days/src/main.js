import { configure } from '@xoong/data';
import '@xoong/data/view';
import '@xoong/ui';
import operations from '/.xoong/operations.json' with { type: 'json' };

// The one client of the page. The server renders with the same operations, and the browser asks the same /api.
configure({ api: operations, baseUrl: '/api' });
