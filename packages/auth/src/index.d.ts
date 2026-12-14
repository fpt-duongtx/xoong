import type { Auth } from './state.js';
export type { Auth };

/** The state of the signed-in person: status, user and scopes are signals; signIn, signOut and allows are functions. */
export const auth: Auth;

export interface AuthOptions {
  /** The contents of .xoong/operations.json (it holds `securitySchemes`, `auth` and the `security` of each operation). */
  api: any;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Headers of your own; the credential is added. Synchronous. */
  headers?: () => Record<string, string>;
  credentials?: RequestCredentials;
  onUnauthorized?: (error: any) => void;
  /** OAuth: the client id of this app (never in the document). */
  clientId?: string;
  /** OAuth: where the identity provider sends the person back (default: this origin + callbackPath). */
  redirectUri?: string;
  /** The path of this app that receives the authorization code (default "/auth/callback"). */
  callbackPath?: string;
  /** The sign-in route of this app (default "/login"). */
  signInPath?: string;
  /** OAuth: the scopes to ask for (default: every scope of the document). */
  scopes?: string[];
  /** Where a token from the app's own login or from OAuth is kept: 'memory' (default) or 'session' (sessionStorage). Never localStorage. */
  persist?: 'memory' | 'session';
  storage?: Storage;
  /** The client to reset on sign-out (default: the one `configure()` made). */
  client?: { reset(): void };
}

/** Returns `client`: the options to give `configure()` / `createClient()` (the same ones, with the credential, the shared refresh and the 401 handling added). */
export function configureAuth(options: AuthOptions): { auth: import('./state.js').Auth; client: any };
