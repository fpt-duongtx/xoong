import { build } from '@xoong/cli/build';

await build({ out: 'dist', inlineScripts: 'keep' });
await build({ out: 'other', inlineScripts: "error" });
