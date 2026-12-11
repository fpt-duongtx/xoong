// Injected into HTML pages by `xoong dev` (never by `xoong build`). Listens on /_xoong/reload (server-sent events):
//   css      a stylesheet changed: the <link> is swapped in place, no reload
//   reload   anything else changed: the page reloads
//   error    sync (the model or the OpenAPI document) failed: an overlay shows the message, until the next change that works
// Not HMR: module state is not kept, by design.
const source = new EventSource(new URL('reload', import.meta.url));
let opened = false;
let overlay = null;

const clear = () => { overlay?.remove(); overlay = null; };

function show(message) {
  clear();
  overlay = document.createElement('div');
  overlay.id = 'xoong-dev-error';
  overlay.setAttribute('role', 'alert');
  Object.assign(overlay.style, { position: 'fixed', inset: '0', zIndex: '2147483647', overflow: 'auto', padding: '2rem', background: 'rgb(20 22 26 / 0.94)', color: '#ffd9d6', font: '14px/1.5 ui-monospace, Menlo, monospace', whiteSpace: 'pre-wrap' });
  const title = document.createElement('strong');
  title.textContent = 'xoong dev: the model did not apply\n\n';
  const body = document.createElement('span');
  body.textContent = message;
  const hint = document.createElement('div');
  hint.textContent = '\nFix the file and save; this closes by itself.';
  hint.style.opacity = '0.7';
  overlay.append(title, body, hint);
  document.body.append(overlay);
}

function swapCss(path) {
  for (const link of document.querySelectorAll('link[rel~="stylesheet"][href]')) {
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin || !(url.pathname === path || url.pathname.endsWith(path))) continue;
    url.searchParams.set('xoong-reload', String(Date.now()));
    const fresh = link.cloneNode();
    fresh.href = url.href;
    fresh.addEventListener('load', () => link.remove(), { once: true });
    fresh.addEventListener('error', () => link.remove(), { once: true });
    link.after(fresh);
  }
}

source.addEventListener('open', () => { if (opened) location.reload(); opened = true; }); // the dev server restarted
source.addEventListener('message', (e) => {
  const event = JSON.parse(e.data);
  if (event.type === 'css') swapCss(event.path);
  else if (event.type === 'reload') location.reload();
  else if (event.type === 'error') show(event.message);
  else if (event.type === 'ok') clear();
});
