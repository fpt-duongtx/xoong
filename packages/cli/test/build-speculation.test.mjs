// `xoong build` adds a speculation rules block to every page: options, exclusions, and the strict CSP the build writes (real browser).
import { describe, it, expect } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, addSpeculation } from '../src/build.js';
import { launchChromium } from '../../../tools/browser.mjs';

async function app(config) {
  const root = await mkdtemp(join(tmpdir(), 'xoong-spec-'));
  const w = async (p, t) => { await mkdir(join(root, p, '..'), { recursive: true }); await writeFile(join(root, p), t); };
  await w('index.html', '<!doctype html><html><head><title>x</title></head><body><a href="/two.html">two</a></body></html>');
  await w('two.html', '<!doctype html><html><head><title>two</title></head><body></body></html>');
  if (config) await w('xoong.config.json', JSON.stringify(config));
  return root;
}
const rules = (html) => JSON.parse(/<script type="speculationrules">(.*?)<\/script>/s.exec(html)[1]);

describe('xoong build: speculation rules', () => {
  it('every page gets one moderate prefetch block that skips nofollow, download, target and the excluded paths', async () => {
    const root = await app();
    await build({ root, out: join(root, 'dist') });
    for (const page of ['index.html', 'two.html']) {
      const html = await readFile(join(root, 'dist', page), 'utf8');
      expect(html.match(/speculationrules/g)).toHaveLength(1);
      const r = rules(html);
      expect(r.prefetch[0].eagerness).toBe('moderate');
      const [inside, excluded, sel] = r.prefetch[0].where.and;
      expect(inside).toEqual({ href_matches: '/*' });
      expect(excluded.not.href_matches).toEqual(['/logout', '/api/*']);
      expect(sel.not.selector_matches).toBe('[rel~=nofollow], [download], [target]');
    }
  });

  it('build.speculation false writes none, "prerender" asks for prerender, build.noPrefetch replaces the list, --base prefixes the paths', async () => {
    let root = await app({ build: { speculation: false } });
    await build({ root, out: join(root, 'dist') });
    expect(await readFile(join(root, 'dist/index.html'), 'utf8')).not.toContain('speculationrules');
    root = await app({ build: { speculation: 'prerender', noPrefetch: ['/admin/*'] } });
    await build({ root, out: join(root, 'dist'), base: '/site' });
    const r = rules(await readFile(join(root, 'dist/index.html'), 'utf8'));
    expect(Object.keys(r)).toEqual(['prerender']);
    expect(r.prerender[0].where.and[0]).toEqual({ href_matches: '/site/*' });
    expect(r.prerender[0].where.and[1].not.href_matches).toEqual(['/site/admin/*']);
    await expect(build({ root, out: join(root, 'd2'), speculation: 'nope' })).rejects.toThrow(/speculation/);
  });

  it('leaves a page that has its own block, or no head, alone', () => {
    const own = '<head><script type="speculationrules">{}</script></head>';
    const w = new Map([['/a.html', own], ['/b.html', '<p>no head</p>']]);
    expect(addSpeculation(w, '', true, [])).toEqual({ count: 0, hash: null });
    expect(w.get('/a.html')).toBe(own);
  });

  it('a built page under the strict CSP: the data block is neither blocked nor reported, and the page works', async () => {
    const root = await app();
    const out = join(root, 'dist');
    const built = await build({ root, out });
    const server = createServer(async (req, res) => {
      res.setHeader('content-security-policy', built.csp);
      const name = new URL(req.url, 'http://x').pathname.replace(/^\/$/, '/index.html');
      try { const body = await readFile(join(out, name)); res.writeHead(200, { 'content-type': 'text/html' }); res.end(body); } catch { res.writeHead(404); res.end(); }
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const browser = await launchChromium();
    try {
      const page = await browser.newPage();
      const reports = [];
      page.on('console', (c) => { if (/Content Security Policy|Refused to|speculation/i.test(c.text())) reports.push(c.text()); });
      await page.addInitScript(() => { window.__v = []; document.addEventListener('securitypolicyviolation', (e) => window.__v.push(`${e.violatedDirective} ${e.blockedURI}`)); });
      await page.goto(`http://127.0.0.1:${server.address().port}/`);
      await page.waitForTimeout(500);
      expect(await page.evaluate(() => window.__v)).toEqual([]);
      expect(reports).toEqual([]);
    } finally { await browser.close(); server.close(); }
  }, 60000);
});
