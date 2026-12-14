// @ts-check
import { batch } from '@xoong/core/signals';
import { getClient } from '@xoong/data';
import { auth } from './state.js';
import './can.js';

export { auth };

const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));
const form = (o) => new URLSearchParams(o).toString();
/** A path that stays on this site: "/orders", never "//evil.example", "https://..." or "/\t/evil.example" (the URL parser drops tabs and newlines). */
const safe = (p) => (typeof p === 'string' && /^\/(?![/\\])/.test(p) && !/[\x00-\x1f\x7f\\]/.test(p) ? p : '/');
const claims = (jwt) => { try { return JSON.parse(atob(String(jwt).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch { return null; } };
const words = (v) => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(/[\s,]+/).filter(Boolean) : []);
const IDEMPOTENT = ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE'];

/**
 * Sign-in on the client, configured from the document's security schemes (ADR-0023). Returns the options to give the client, which carry the
 * credential, renew it once for all the requests that wait, and send the person to sign in when that fails:
 *
 *   const { client } = configureAuth({ api, clientId: '...' });   // or: configure({ api, ...configureAuth({ api }).client })
 *
 * @param {{ api: any, baseUrl?: string, fetch?: typeof fetch, headers?: () => Record<string,string>, credentials?: RequestCredentials, onUnauthorized?: (e: any) => void,
 *   clientId?: string, redirectUri?: string, callbackPath?: string, signInPath?: string, scopes?: string[], persist?: 'memory' | 'session', storage?: Storage, client?: { reset(): void } }} options
 */
export function configureAuth(options) {
  const { api, baseUrl = '', callbackPath = '/auth/callback', persist = 'memory' } = options;
  const base = options.fetch ?? globalThis.fetch.bind(globalThis);
  const schemes = Object.values(api.securitySchemes ?? {});
  const oauth = /** @type {any} */ (schemes.find((s) => /** @type {any} */ (s).kind === 'oauth2' || /** @type {any} */ (s).kind === 'openid'));
  const hint = api.auth ?? {};
  const opOf = (name) => (hint[name] ? api.operations[hint[name]] : undefined);
  const cookie = schemes.some((s) => /** @type {any} */ (s).kind === 'cookie') || (!oauth && !hint.login);
  const store = options.storage ?? globalThis.sessionStorage;
  const KEY = 'xoong.auth';
  auth.configured = true;
  auth.signInPath = options.signInPath ?? '/login';
  /** @type {{ access?: string, refresh?: string, expires?: number } } */
  let token = {};
  try { if (persist === 'session') token = JSON.parse(store.getItem(KEY) ?? '{}'); } catch { /* none */ }
  let refreshing = null;
  let done;
  batch(() => { auth.status.value = 'unknown'; auth.user.value = null; auth.scopes.value = []; auth.permissions.value = null; });
  auth.ready = new Promise((r) => { done = r; });
  auth.settle = () => done();

  const keep = () => { try { if (persist === 'session') store.setItem(KEY, JSON.stringify(token)); } catch { /* storage refused: the token stays in memory */ } };
  const status = (s) => { batch(() => { auth.status.value = s; if (s !== 'signed-in') { auth.user.value = null; auth.scopes.value = []; auth.permissions.value = null; } }); if (s !== 'unknown') done(); };
  const go = (path) => { const r = /** @type {any} */ (globalThis.document?.querySelector('xo-router')); if (r?.navigate) r.navigate(path).catch?.(() => {}); else globalThis.location?.assign(path); };
  const pattern = new Map();
  /** The operation a request is: its method and the path of the document ("/users/{id}"). */
  const find = (method, url) => {
    let path = String(url instanceof Request ? url.url : url);
    if (path.startsWith(baseUrl)) path = path.slice(baseUrl.length);
    path = path.replace(/^[a-z]+:\/\/[^/]+/i, '').split(/[?#]/)[0];
    return Object.values(api.operations).find((o) => {
      const op = /** @type {any} */ (o);
      if (op.method !== method) return false;
      let re = pattern.get(op.path);
      if (!re) pattern.set(op.path, re = new RegExp('^' + op.path.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^}]+\}/g, '[^/]+') + '/?$'));
      return re.test(path);
    });
  };
  const call = async (op, body) => {
    const res = await base(baseUrl + op.path, { method: op.method, credentials: options.credentials, headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...headers() }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return res;
  };
  const headers = () => ({ ...(token.access ? { authorization: `Bearer ${token.access}` } : {}), ...(options.headers?.() ?? {}) });
  /** Keep what a token answer holds (the app's own login: access_token / accessToken / token; OAuth: access_token). */
  const take = (j, op) => {
    const o = op?.unwrap && j?.[op.unwrap] ? j[op.unwrap] : j;
    const access = o?.access_token ?? o?.accessToken ?? o?.token;
    if (!access) return false;
    token = { access, refresh: o.refresh_token ?? o.refreshToken ?? token.refresh, expires: (o.expires_in ?? o.expiresIn) ? Date.now() + 1000 * (o.expires_in ?? o.expiresIn) : undefined };
    keep();
    const c = claims(o.id_token);
    batch(() => { auth.scopes.value = words(o.scope ?? o.scopes ?? claims(access)?.scope ?? claims(access)?.scp ?? options.scopes); if (c) auth.user.value = c; });
    return true;
  };
  /** The person: the `auth.me` operation. A 401 means signed out. */
  async function load() {
    const me = opOf('me');
    if (!me) { status(token.access || cookie ? 'signed-in' : 'signed-out'); return; }
    try {
      const res = await call(me);
      if (!res.ok) return status('signed-out');
      const j = await res.json();
      const u = me.unwrap && j?.[me.unwrap] ? j[me.unwrap] : j;
      status('signed-in');
      batch(() => { auth.user.value = u; if (u?.scopes ?? u?.scope) auth.scopes.value = words(u.scopes ?? u.scope); });
    } catch { status('signed-out'); return; }
    const p = opOf('permissions');
    if (p) try {
      const j = await (await call(p)).json();
      const l = j?.[p.unwrap] ?? j;
      const names = Array.isArray(l) ? l : Array.isArray(l?.permissions) ? l.permissions : Array.isArray(l?.can) ? l.can : Object.entries(l ?? {}).filter(([, v]) => v === true).map(([k]) => k);
      auth.permissions.value = new Set(names.map((n) => String(n).replace(/\s+/g, ' ')));
    } catch { /* no list: scopes decide */ }
  }
  /** Renew the credential: one request, whoever is waiting. */
  const refresh = () => (refreshing ??= (async () => {
    try {
      const op = opOf('refresh');
      if (oauth && token.refresh) {
        const res = await base(await endpoint('tokenUrl'), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ grant_type: 'refresh_token', refresh_token: token.refresh, client_id: options.clientId ?? '' }) });
        return res.ok && take(await res.json());
      }
      if (!op) return false;
      const field = (op.bodyFields ?? []).map((f) => f.name).find((n) => /refresh/i.test(n)) ?? 'refresh_token';
      const res = await call(op, op.body && token.refresh ? { [field]: token.refresh } : undefined);
      if (!res.ok) return false;
      const j = await res.json().catch(() => null);
      return j ? take(j, op) || cookie : cookie;
    } catch { return false; }
  })().then((ok) => { if (!ok) lose('expired'); return ok; }).finally(() => { refreshing = null; }));
  const canRefresh = () => !!opOf('refresh') || !!(oauth && token.refresh);
  /** The credential is gone: forget the person and what was loaded for them. */
  /** @param {'sign-out' | 'expired'} reason the person signed out, or the credential could not be renewed */
  function lose(reason) {
    token = {}; keep();
    status('signed-out');
    try { (options.client ?? getClient()).reset(); } catch { /* no client yet: nothing was loaded */ }
    // for what keeps data outside the client (@xoong/offline clears its saved answers, and on a sign-out its queue): an event, so neither package needs the other
    globalThis.dispatchEvent?.(new CustomEvent('xo-signed-out', { detail: { reason } }));
  }

  // the client's hooks
  const wrapped = async (url, init = {}) => {
    const method = String(init.method ?? 'GET').toUpperCase();
    const op = /** @type {any} */ (find(method, url));
    const res = await base(url, init);
    if (res.status === 401 && op && op !== opOf('login') && op !== opOf('refresh') && canRefresh() && (IDEMPOTENT.includes(method) || op.uuid)) {
      // the retry goes straight to `base`, not through this wrapper, so it is tried once; no marker header (it would force a CORS preflight)
      if (await refresh()) return base(url, { ...init, headers: { ...init.headers, ...headers() } });
      return res;
    }
    if (res.ok && op && (op === opOf('login') || op === opOf('refresh'))) {
      const j = await res.clone().json().catch(() => null);
      if (j) take(j, op);
      if (op === opOf('login')) { status('signed-in'); load(); auth.afterSignIn(); }
    } else if (res.ok && op === opOf('logout')) lose('sign-out');
    return res;
  };
  const onUnauthorized = (err) => {
    options.onUnauthorized?.(err);
    if (refreshing || (err.operation && (err.operation === hint.login || err.operation === hint.me))) return;
    const was = auth.status.peek();
    lose('expired');
    if (was !== 'signed-out' && globalThis.location?.pathname !== auth.signInPath) auth.signIn(globalThis.location?.pathname + globalThis.location?.search).catch(() => {});
  };

  /** An endpoint of the identity provider: OAuth 2 has it in the document, OpenID Connect in its discovery document. */
  async function endpoint(name) {
    if (oauth.kind === 'oauth2') return oauth[name === 'tokenUrl' ? 'tokenUrl' : 'authorizationUrl'];
    const d = await (await base(oauth.url)).json();
    return d[name === 'tokenUrl' ? 'token_endpoint' : 'authorization_endpoint'];
  }
  const redirectUri = () => options.redirectUri ?? `${location.origin}${callbackPath}`;

  auth.signIn = async (returnTo = location.pathname + location.search) => {
    if (!oauth) { go(`${auth.signInPath}?returnTo=${encodeURIComponent(safe(returnTo))}`); return; }
    if (oauth.kind === 'oauth2' && !oauth.authorizationUrl) throw new Error('xoong auth: this API offers no OAuth authorization code flow, and xoong signs in with the authorization code and PKCE only (no implicit or password flow). Use a cookie session, or ask the backend for the authorization code flow');
    if (!options.clientId) throw new Error('xoong auth: configureAuth({ clientId }) is needed to sign in with OAuth (the document never holds one)');
    const verifier = random();
    const state = random();
    store.setItem('xoong.auth.pkce', JSON.stringify({ verifier, state, returnTo: safe(returnTo) }));
    const challenge = b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const scope = (options.scopes ?? oauth.scopes ?? []).join(' ');
    location.assign(`${await endpoint('authorizationUrl')}?${form({ response_type: 'code', client_id: options.clientId, redirect_uri: redirectUri(), ...(scope ? { scope } : {}), state, code_challenge: challenge, code_challenge_method: 'S256' })}`);
  };
  auth.signOut = async () => {
    const op = opOf('logout');
    if (op) await call(op).catch(() => {});
    lose('sign-out');
    go(auth.signInPath);
  };
  auth.enter = (returnTo) => {
    if (auth.status.peek() === 'signed-in') return undefined;
    if (oauth) { auth.signIn(returnTo).catch((e) => console.error(e)); return false; }
    return `${auth.signInPath}?returnTo=${encodeURIComponent(safe(returnTo))}`;
  };
  auth.afterSignIn = () => { const to = new URLSearchParams(globalThis.location?.search).get('returnTo'); if (to) go(safe(to)); };

  const byRef = (ref) => api.operations[ref] ?? Object.values(api.operations).find((o) => `${/** @type {any} */ (o).method} ${/** @type {any} */ (o).path}` === ref.replace(/\s+/g, ' ').trim());
  auth.allows = (ref, record) => {
    const op = /** @type {any} */ (byRef(ref));
    if (!op) return undefined;
    const s = auth.status.value;
    const mine = record?.can?.[op.id] ?? record?.['x-xoong-can']?.[op.id];
    if (typeof mine === 'boolean' && s === 'signed-in') return mine;
    if (!op.security) return s !== 'unknown'; // public: shown as soon as the status is known
    if (s !== 'signed-in') return false;
    const list = auth.permissions.value;
    if (list) return list.has(op.id) || list.has(`${op.method} ${op.path}`);
    const have = auth.scopes.value;
    return op.security.some((alt) => Object.values(alt).every((need) => /** @type {string[]} */ (need).every((x) => have.includes(x))));
  };

  // the authorization code comes back to the callback path: exchange it for tokens, then go on to where the person was going
  (async () => {
    const q = new URLSearchParams(location.search);
    if (oauth && location.pathname === callbackPath && q.get('code')) {
      let saved = {};
      try { saved = JSON.parse(store.getItem('xoong.auth.pkce') ?? '{}'); } catch { /* none */ }
      store.removeItem('xoong.auth.pkce');
      const to = safe(/** @type {any} */ (saved).returnTo);
      history.replaceState(null, '', to);
      if (q.get('state') !== /** @type {any} */ (saved).state) { console.error('xoong auth: the sign-in answer does not match the request (state), so it was ignored'); return status('signed-out'); }
      const res = await base(await endpoint('tokenUrl'), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ grant_type: 'authorization_code', code: q.get('code') ?? '', redirect_uri: redirectUri(), client_id: options.clientId ?? '', code_verifier: /** @type {any} */ (saved).verifier ?? '' }) });
      if (res.ok && take(await res.json())) { status('signed-in'); if (opOf('me')) await load(); return; }
      return status('signed-out');
    }
    if (token.access || !oauth) await load(); else status('signed-out');
  })().catch(() => status('signed-out'));

  const out = { ...options, fetch: wrapped, headers, onUnauthorized, credentials: options.credentials ?? (cookie ? 'include' : undefined) };
  delete out.clientId; delete out.redirectUri; delete out.callbackPath; delete out.signInPath; delete out.scopes; delete out.persist; delete out.storage; delete out.client;
  return { auth, client: out };
}
