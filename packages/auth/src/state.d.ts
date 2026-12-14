import type { Signal } from '@xoong/core/signals';

/** The state of the signed-in person (ADR-0023). */
export interface Auth {
  status: Signal<'unknown' | 'signed-in' | 'signed-out'>;
  user: Signal<any>;
  scopes: Signal<string[]>;
  permissions: Signal<Set<string> | null>;
  configured: boolean;
  signInPath: string;
  /** Resolves once the status is known. */
  ready: Promise<void>;
  /** Where a route that needs a signed-in person sends the others: a path, or false after leaving for the identity provider; undefined when signed in. */
  enter(returnTo: string): string | false | undefined;
  signIn(returnTo?: string): Promise<void>;
  signOut(): Promise<void>;
  /** May the person call this operation? undefined when the document cannot say. A record with `can` or `x-xoong-can` answers first. */
  allows(operation: string, record?: any): boolean | undefined;
  /** Go to the `returnTo` of the address, after a sign-in. */
  afterSignIn(): void;
}
export const auth: Auth;
