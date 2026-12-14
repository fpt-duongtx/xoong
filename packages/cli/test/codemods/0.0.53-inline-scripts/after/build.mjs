import { build } from '@xoong/cli/build';

await build({ out: 'dist', inlineScripts: 'remove' });
await build({ out: 'other', inlineScripts: "error" });
