// Head data from a view: canonical, JSON-LD and og:* beside <title> and <meta>, and robots for an error page.
import { describe, it, expect } from 'vitest';
import { renderDocument, dataApi } from '../src/index.js';

const operations = { version: 1, entities: {}, operations: { getDay: { id: 'getDay', method: 'GET', path: '/days/{date}', response: { t: 'object', props: { title: { t: 'string' } } } } } };
const days = {
  '2026-01-05': { title: 'Tết "Dương" </script><b>', date: '2026-01-05' },
  '2026-01-06': { title: 'Plain', date: '2026-01-06' },
};
const fetch = async (input) => dataApi({ '/days/:date': ({ params }) => days[params.date] ?? null })(new Request(new URL(String(input.url ?? input), 'http://x')));
const head = `<title xo-from="day">{title}</title>
<link rel="canonical" xo-from="day" href="/ngay/{date}">
<meta property="og:title" xo-from="day" content="{title}">
<meta property="og:url" xo-from="day" content="https://hom-nay.example/ngay/{date}">
<meta name="robots" xo-from="day" content="{robots}">
<script type="application/ld+json" xo-from="day">{"@context":"https://schema.org","@type":"Article","headline":"{title}","datePublished":"{date}"}</script>`;
const page = `<!doctype html><html><head>${head}</head><body><xo-view id="day" get="getDay" p-date=":date"><h1>{title}</h1></xo-view></body></html>`;
const render = (date) => renderDocument(page, { operations, fetch, url: `https://hom-nay.example/ngay/${date}`, pattern: '/ngay/:date' });

describe('head data', () => {
  it('fills canonical, og:* and JSON-LD from the record', async () => {
    const out = await render('2026-01-06');
    expect(out.status).toBe(200);
    expect(out.html).toMatch(/<link rel="canonical"[^>]*href="https:\/\/hom-nay\.example\/ngay\/2026-01-06"/);
    expect(out.html).toMatch(/property="og:title"[^>]*content="Plain"/);
    expect(out.html).toMatch(/property="og:url"[^>]*content="https:\/\/hom-nay\.example\/ngay\/2026-01-06"/);
    const ld = /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/.exec(out.html)[1];
    expect(JSON.parse(ld)).toEqual({ '@context': 'https://schema.org', '@type': 'Article', headline: 'Plain', datePublished: '2026-01-06' });
    expect(out.html).not.toMatch(/name="robots"/); // no robots field in the record: the tag is left out, not sent empty
  });
  it('escapes values for JSON and cannot close the script element', async () => {
    const out = await render('2026-01-05');
    const ld = /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/.exec(out.html)[1];
    expect(JSON.parse(ld).headline).toBe('Tết "Dương" </script><b>');
    expect(ld).not.toMatch(/<\/script|<b>/);
    expect(out.html.match(/<script/g).length).toBe(1); // the value did not open or close a script element
  });
  it('a missing record: 404, noindex,follow, and no canonical or JSON-LD', async () => {
    const out = await render('1999-01-01');
    expect(out.status).toBe(404);
    expect(out.html).toMatch(/<meta name="robots" content="noindex,follow">/);
    expect(out.html).not.toMatch(/rel="canonical"/);
    expect(out.html).not.toMatch(/ld\+json/);
  });
  it('robots can come from the data and is not overridden', async () => {
    days['2026-02-01'] = { title: 'Draft', date: '2026-02-01', robots: 'noindex,nofollow' };
    const out = await render('2026-02-01');
    expect(out.html).toMatch(/name="robots"[^>]*content="noindex,nofollow"/);
    expect((out.html.match(/name="robots"/g) ?? []).length).toBe(1);
  });
});

describe('the page declares its URL pattern (ADR-0035)', () => {
  const shell = '<!doctype html><html><head><meta name="xo-pattern" content="/ngay/:date"><title xo-from="day">{title}</title></head><body><xo-view id="day" get="getDay" p-date=":date"><h1>{title}</h1></xo-view></body></html>';
  it('p-date=":date" is read from the URL with no pattern option; the option still wins', async () => {
    const out = await renderDocument(shell, { operations, fetch, url: 'https://hom-nay.example/ngay/2026-01-06' });
    expect(out.html).toContain('<h1>Plain</h1>');
    expect(out.status).toBe(200);
    expect((await renderDocument(shell, { operations, fetch, url: 'https://hom-nay.example/ngay/1999-01-01' })).status).toBe(404);
    const own = await renderDocument(shell, { operations, fetch, url: 'https://hom-nay.example/x/2026-01-06', pattern: '/x/:date' });
    expect(own.html).toContain('<h1>Plain</h1>');
  });
});

describe('og:url and og:image are made absolute', () => {
  it('a path is completed with the origin of the request; an absolute value stays', async () => {
    const html = '<!doctype html><html><head><meta property="og:url" xo-from="day" content="/ngay/{date}"><meta property="og:image" xo-from="day" content="/img/{date}.png"><meta property="og:image:alt" xo-from="day" content="/x {title}"></head><body><xo-view id="day" get="getDay" p-date=":date">x</xo-view></body></html>';
    const out = await renderDocument(html, { operations, fetch, url: 'https://hom-nay.example/ngay/2026-01-06', pattern: '/ngay/:date' });
    expect(out.html).toMatch(/property="og:url"[^>]*content="https:\/\/hom-nay\.example\/ngay\/2026-01-06"/);
    expect(out.html).toMatch(/property="og:image"[^>]*content="https:\/\/hom-nay\.example\/img\/2026-01-06\.png"/);
    expect(out.html).toMatch(/property="og:image:alt"[^>]*content="\/x Plain"/);
  });
});
