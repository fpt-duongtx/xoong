// Run by deploy.test.mjs under the real Bun or Deno: the adapter of that host, through the real createHandler, on a folder of files.
// Prints one JSON line: what the handler answered. No network is opened; the handler is called with Request objects.
import { deployHandler } from '../../src/deploy.js';

const bun = !!globalThis.Bun;
const dist = (bun ? globalThis.Bun.argv : globalThis.Deno.args).at(-1);
const { files } = bun ? { files: (await import('../../src/bun.js')).bunFiles(dist) } : { files: (await import('../../src/deno.js')).denoFiles(dist) };
const handler = deployHandler({ files, csp: "default-src 'none'", proxy: {}, spa: true });
const ask = async (path) => { const r = await handler(new Request(`http://x${path}`)); return { status: r.status, type: r.headers.get('content-type'), cache: r.headers.get('cache-control'), csp: r.headers.get('content-security-policy'), body: (await r.text()).slice(0, 40) }; };
console.log(JSON.stringify({ home: await ask('/'), js: await ask('/app.3f9a1c7e.js'), route: await ask('/users/7'), missing: await ask('/missing.css'), escape: await ask('/%2e%2e/etc/passwd') }));
