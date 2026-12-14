// @ts-check
/**
 * OpenAPI security -> what the client needs (ADR-0023). `components.securitySchemes` becomes a small table (kind, names, URLs, scopes;
 * never a secret), `security` of each operation (the document default applied) becomes `security` in operations.json.
 * Findings: XO190 (an operation names a scheme the document does not define), XO191 (operations need a credential and nothing says how to
 * get one), XO192 (an OAuth flow the client refuses: implicit, password), XO193 (the `auth` hints name something that does not exist).
 */
import { nearest } from '@xoong/core/closest';

/** The keys of the `auth` hint: the operations the client calls to sign in, renew, sign out, read the person and read the permissions. */
export const AUTH_HINT_KEYS = ['login', 'refresh', 'logout', 'me', 'permissions'];

const deref = (doc, node) => {
  if (!node?.$ref || !String(node.$ref).startsWith('#/')) return node;
  let n = doc;
  for (const seg of node.$ref.slice(2).split('/')) n = n?.[decodeURIComponent(seg).replace(/~1/g, '/').replace(/~0/g, '~')];
  return n;
};

/** One security scheme as the client needs it, or undefined for one it cannot use. */
function schemeOf(s) {
  if (!s || typeof s !== 'object') return undefined;
  if (s.type === 'http') return /^bearer$/i.test(s.scheme ?? '') ? { kind: 'bearer' } : /^basic$/i.test(s.scheme ?? '') ? { kind: 'basic' } : { kind: 'other', scheme: String(s.scheme ?? '') };
  if (s.type === 'apiKey') return { kind: s.in === 'cookie' ? 'cookie' : s.in === 'header' ? 'header' : 'query', name: String(s.name ?? '') };
  if (s.type === 'openIdConnect') return { kind: 'openid', url: String(s.openIdConnectUrl ?? '') };
  if (s.type === 'oauth2') {
    const flows = s.flows ?? {};
    const code = flows.authorizationCode;
    const scopes = [...new Set(Object.values(flows).flatMap((f) => Object.keys(/** @type {any} */ (f)?.scopes ?? {})))];
    return {
      kind: 'oauth2',
      flows: Object.keys(flows),
      ...(code ? { authorizationUrl: code.authorizationUrl, tokenUrl: code.tokenUrl, ...(code.refreshUrl ? { refreshUrl: code.refreshUrl } : {}) } : {}),
      ...(scopes.length ? { scopes } : {}),
    };
  }
  return undefined;
}

/**
 * @param {any} doc
 * @param {{ auth?: Record<string, string> } | undefined} hints
 * @param {Iterable<string>} operationIds
 * @returns {{ schemes: Record<string, any>, requirements: (op: any) => any[] | undefined, problems: any[], auth: Record<string, string> | undefined }}
 */
export function analyzeSecurity(doc, hints, operationIds) {
  /** @type {any[]} */
  const problems = [];
  const schemes = {};
  const defined = doc.components?.securitySchemes ?? {};
  for (const [name, raw] of Object.entries(defined)) {
    const s = schemeOf(deref(doc, raw));
    if (s) schemes[name] = s;
    if (s?.kind === 'oauth2' && !s.authorizationUrl) {
      problems.push({ level: 'warn', code: 'XO192', where: `#/components/securitySchemes/${name}`, message: `the oauth2 scheme "${name}" has no authorizationCode flow (it has ${s.flows.join(', ') || 'none'}); the browser client signs in with the authorization code and PKCE only`, fix: 'Add an authorizationCode flow with authorizationUrl and tokenUrl, or use a cookie session' });
    } else if (s?.kind === 'oauth2' && s.flows.some((f) => f === 'implicit' || f === 'password')) {
      problems.push({ level: 'warn', code: 'XO192', where: `#/components/securitySchemes/${name}`, message: `the oauth2 scheme "${name}" also offers the ${s.flows.filter((f) => f === 'implicit' || f === 'password').join(' and ')} flow, which the client never uses`, fix: 'Nothing to do for xoong: it signs in with the authorization code and PKCE. Remove the flow from the document if the server no longer needs it' });
    }
  }
  const ids = new Set(operationIds);
  const hintAuth = hints?.auth && typeof hints.auth === 'object' ? hints.auth : undefined;
  if (hintAuth) {
    for (const [key, id] of Object.entries(hintAuth)) {
      if (!AUTH_HINT_KEYS.includes(key)) { const h = nearest(key, AUTH_HINT_KEYS); problems.push({ level: 'warn', code: 'XO193', where: `hints.auth.${key}`, message: `the auth hint has no key "${key}"${h ? ` (closest: "${h}")` : ''}`, fix: `Use one of ${AUTH_HINT_KEYS.join(', ')}` }); }
      else if (!ids.has(id)) { const h = nearest(String(id), [...ids]); problems.push({ level: 'warn', code: 'XO193', where: `hints.auth.${key}`, message: `there is no operation "${id}"`, fix: h ? `Use "${h}"` : 'Name an operationId of the document or remove the hint' }); }
    }
  }
  const usesDefault = (op) => (op.security !== undefined ? op.security : doc.security);
  /** The requirement alternatives of an operation: `[{ bearerAuth: ['read'] }]`; undefined for a public one (none, or an empty alternative `{}` that makes the credential optional). */
  const requirements = (op) => {
    const list = usesDefault(op);
    if (!Array.isArray(list) || !list.length || list.some((r) => !r || !Object.keys(r).length)) return undefined;
    return list.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Array.isArray(v) ? v : []])));
  };
  return { schemes, requirements, problems, auth: hintAuth && Object.keys(hintAuth).length ? Object.fromEntries(Object.entries(hintAuth).filter(([k, id]) => AUTH_HINT_KEYS.includes(k) && ids.has(id))) : undefined };
}

/** XO190 and XO191: called once the operations are known. */
export function securityProblems(security, secured, mentioned) {
  /** @type {any[]} */
  const out = [];
  const names = Object.keys(security.schemes);
  for (const [name, where] of mentioned) {
    if (names.includes(name)) continue;
    const h = nearest(name, names);
    out.push({ level: 'error', code: 'XO190', where, message: `security names "${name}", which components.securitySchemes does not define`, fix: h ? `Use "${h}"` : 'Define the scheme under components.securitySchemes or remove it from security' });
  }
  if (secured.length) {
    const kinds = new Set(Object.values(security.schemes).map((s) => s.kind));
    const canSignIn = kinds.has('cookie') || [...Object.values(security.schemes)].some((s) => (s.kind === 'oauth2' && s.authorizationUrl) || s.kind === 'openid') || !!security.auth?.login;
    if (!canSignIn) out.push({ level: 'warn', code: 'XO191', where: '#/security', message: `${secured.length} ${secured.length === 1 ? 'operation needs' : 'operations need'} a credential, but nothing tells the client how to get one (no cookie session, no OAuth authorization code flow, and no "auth.login" hint)`, fix: 'Use a cookie session (apiKey in cookie), an oauth2 authorizationCode flow, or name the sign-in operation: "auth": { "login": "operationId" } in the hints file; or send the credential yourself with headers()' });
  }
  return out;
}
