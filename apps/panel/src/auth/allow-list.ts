/**
 * Whether a signed-in account may use the panel: the hard lock OR the configured allow-list.
 *
 * THE SAME DECISION THE RULES AND THE CALLABLES MAKE. `firestore.rules` admits `isAllowedUser()`,
 * which is the hard-locked `locapush.com` pattern OR an exact entry in `config/auth.allowedDomains`
 * (DECISIONS "Item 1: membership" #6), and the callables call {@link isAllowedEmailFor} with the
 * list `loadAllowedDomains` reads. The panel used to apply only the hard lock, so a member from a
 * configured domain, whom every rule admits, was signed straight back out. This module is the
 * panel's copy of the same three clauses, built from the same `@locapush/shared` functions:
 *
 *   1. the address must be VERIFIED (the rules read `email_verified` on both branches);
 *   2. a hard-locked address is admitted WITHOUT reading anything, so `locapush.com` keeps working
 *      when `config/auth` is missing, unreadable or the network is down;
 *   3. any other address is admitted only if its domain part equals an entry of
 *      `effectiveAllowedDomains(config/auth.allowedDomains)`.
 *
 * WHO CAN READ `config/auth`. The rule is `allow get: if isAllowedUser()`: only the accounts the
 * list admits, because it names customers' domains. A `permission-denied` answer therefore means
 * "not admitted" (`AuthProvider`). It is a single `get`, never a `list`.
 *
 * A READ THAT FAILS ADMITS NOBODY EXTRA. {@link fetchAllowedDomains} falls back to
 * `DEFAULT_ALLOWED_EMAIL_DOMAINS` (the hard lock alone) on any error, the same default the shared
 * module uses for an absent document. A configured-domain account is then signed out, which is
 * fail-closed and matches what the rules would do without the document.
 *
 * STILL NOT THE SECURITY BOUNDARY. The rules and the callables enforce access; this decides only
 * whether to keep a session the server would refuse anyway, so a person gets a sentence rather
 * than a screen of permission errors.
 */

import { doc, getDoc, type Firestore } from 'firebase/firestore';
import {
  AUTH_CONFIG_DOC_PATH,
  DEFAULT_ALLOWED_EMAIL_DOMAINS,
  effectiveAllowedDomains,
  emailDomain,
  isAllowedEmail,
  isAllowedEmailFor,
} from '@locapush/shared';

/** The two fields of a Firebase `User` the decision reads. */
export interface AccountIdentity {
  email: string | null;
  emailVerified: boolean;
}

/** The effective allow-list. Throws when `config/auth` cannot be read (offline, refused). */
export async function readAllowedDomains(db: Firestore): Promise<string[]> {
  const snapshot = await getDoc(doc(db, AUTH_CONFIG_DOC_PATH));
  return effectiveAllowedDomains(snapshot.exists() ? snapshot.get('allowedDomains') : undefined);
}

/** The effective allow-list as the panel can read it; the hard lock alone when it cannot. */
export async function fetchAllowedDomains(db: Firestore): Promise<string[]> {
  try {
    return await readAllowedDomains(db);
  } catch {
    return [...DEFAULT_ALLOWED_EMAIL_DOMAINS];
  }
}

/**
 * What can be decided WITHOUT reading `config/auth`: `allow` for a verified hard-locked address,
 * `deny` for an unverified one or one with no well-formed domain part (no list could admit it),
 * and `ask-config` for everything else.
 */
export type QuickDecision = 'allow' | 'deny' | 'ask-config';

export function decideWithoutConfig(account: AccountIdentity): QuickDecision {
  if (!account.emailVerified) return 'deny';
  if (isAllowedEmail(account.email)) return 'allow';
  if (emailDomain(account.email) === undefined) return 'deny';
  return 'ask-config';
}

/** The full decision against an effective list (`effectiveAllowedDomains` output). */
export function isAllowedAccountFor(account: AccountIdentity, domains: readonly string[]): boolean {
  return account.emailVerified && isAllowedEmailFor(account.email, domains);
}

/**
 * The sentence a refused account is shown (company domains, the product ruling 2026-11-09). It names the
 * account, so a person who picked the wrong one in Google's chooser sees which; and it does not
 * name `locapush.com`, because people at a registered company may sign in too. An unverified address
 * is told to verify, since registering the company would not help it.
 */
export function refusalMessage(account: AccountIdentity): string {
  const who = account.email ?? 'That account';
  if (!account.emailVerified) {
    return `${who} can't sign in. Verify this Google account's email address, then try again.`;
  }
  return `${who} can't sign in. This Google account's company is not registered in Locapush. Ask your workspace owner.`;
}
