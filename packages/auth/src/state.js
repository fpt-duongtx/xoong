// @ts-check
import { signal } from '@xoong/core/signals';

/**
 * The state of the signed-in person, shared by the screens, `xo-can` and `<xo-router auth="required">` (ADR-0023). `configureAuth()` fills in
 * the behaviour; until it has run, `configured` is false and the status stays `unknown`.
 * @type {{ status: any, user: any, scopes: any, permissions: any, configured: boolean, ready: Promise<void>, settle: () => void,
 *   signInPath: string, enter: (returnTo: string) => string | false | undefined, signIn: (returnTo?: string) => Promise<void>, signOut: () => Promise<void>,
 *   allows: (ref: string, record?: any) => boolean | undefined, afterSignIn: () => void }}
 */
export const auth = {
  /** 'unknown' | 'signed-in' | 'signed-out' */
  status: signal('unknown'),
  /** The person: the answer of the `auth.me` operation, or the claims of the ID token. */
  user: signal(null),
  /** The scopes the credential carries. */
  scopes: signal(/** @type {string[]} */ ([])),
  /** The operations the backend says the person may call (the `auth.permissions` operation); null while there is no such list. */
  permissions: signal(/** @type {Set<string> | null} */ (null)),
  configured: false,
  signInPath: '/login',
  ready: Promise.resolve(),
  settle() {},
  enter: () => undefined,
  signIn: async () => { throw new Error('xoong auth: call configureAuth() before signIn()'); },
  signOut: async () => { throw new Error('xoong auth: call configureAuth() before signOut()'); },
  allows: () => undefined,
  afterSignIn() {},
};
