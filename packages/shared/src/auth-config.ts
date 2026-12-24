/**
 * The sign-in domain allow-list as CONFIGURATION (redesign brief 3.1, "Auth").
 *
 * THE DESIGN, IN ONE PARAGRAPH. The brief asks for `ALLOWED_EMAIL_DOMAINS` to be readable at run
 * time "from Remote Config or an env var so it can be opened later without a deploy". Firestore
 * rules can read neither — they can only read Firestore documents. So the configurable list is a
 * Firestore document, {@link AUTH_CONFIG_DOC_PATH}, which the rules read with `get()`, the
 * Functions read with the Admin SDK, and the panel reads after sign-in. The HARD LOCK stays
 * exactly where it was: `isDomainUser()` in `firestore.rules` and {@link ALLOWED_EMAIL_DOMAIN} in
 * `auth-domain.ts` are untouched and still admit `locapush.com` only. The configured list is an
 * ADDITIONAL, OR'd admission that only the new workspace branches honour, and an absent document
 * admits nobody extra — so today's behaviour is the default, byte for byte.
 *
 * ANCHORING WITHOUT A PATTERN. The hard lock is an anchored RE2 expression because it is a
 * constant. A configured list cannot be spliced into a regex safely (a domain is data, and data in
 * a pattern is an injection), so the rules split the address on `@`, require exactly two
 * non-empty parts, and test the domain part for EXACT membership in the list. `evil@locapush.com.
 * attacker.com` has domain part `locapush.com.attacker.com`, which equals no listed domain; `a@b@c`
 * has three parts and is refused. {@link isAllowedEmailFor} is the same three clauses in
 * TypeScript, and `test/auth-config.test.ts` runs both attacks against it.
 *
 * Who writes the document: nobody from a client (the rules grant no write). The operator opens a domain by
 * writing `config/auth` in the console — no deploy.
 */

import { ALLOWED_EMAIL_DOMAIN, isAllowedEmail } from './auth-domain';

/** Where the configured allow-list lives. Read by rules, Functions and the panel. */
export const AUTH_CONFIG_DOC_PATH = 'config/auth';

/** `config/auth` */
export interface AuthConfigDoc {
  /** Extra domains admitted to the WORKSPACE branches, lowercase, no `@`. */
  allowedDomains: string[];
}

/** What is admitted when `config/auth` is absent: the hard-locked domain and nothing else. */
export const DEFAULT_ALLOWED_EMAIL_DOMAINS: readonly string[] = [ALLOWED_EMAIL_DOMAIN];

/**
 * A plausible lowercase DNS name: dot-separated labels of letters, digits and inner hyphens, at
 * least two labels. Deliberately strict — an entry this refuses is dropped, never "repaired",
 * because a repaired security setting is one nobody typed.
 */
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** True for a string that is a well-formed lowercase domain. */
export function isValidDomain(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 253 && DOMAIN.test(value);
}

/**
 * The effective allow-list from whatever `config/auth.allowedDomains` holds.
 *
 * Always starts with the hard-locked domain, because the rules admit it whatever the document
 * says. Entries that are not strings or not well-formed lowercase domains are DROPPED: the rules
 * compare exactly, so an uppercase or padded entry would never match there either, and accepting
 * it here would make the server more permissive than the rules.
 */
export function effectiveAllowedDomains(configured: unknown): string[] {
  const result = [...DEFAULT_ALLOWED_EMAIL_DOMAINS];
  if (!Array.isArray(configured)) return result;
  for (const entry of configured as unknown[]) {
    if (isValidDomain(entry) && !result.includes(entry)) result.push(entry);
  }
  return result;
}

/** The domain part of an address under the rules' split, or `undefined` when it has none. */
export function emailDomain(email: string | null | undefined): string | undefined {
  if (typeof email !== 'string') return undefined;
  const parts = email.toLowerCase().split('@');
  if (parts.length !== 2) return undefined;
  const [local, domain] = parts;
  if (local === undefined || local === '' || domain === undefined || domain === '')
    return undefined;
  return domain;
}

/**
 * Whether an address is admitted by the hard lock OR by `domains` (exact, lowercased).
 *
 * Mirrors `isAllowedUser()` in `firestore.rules`: the hard-lock pattern first, then exactly two
 * `@`-separated parts with a non-empty local part and a domain part that EQUALS a listed one.
 */
export function isAllowedEmailFor(
  email: string | null | undefined,
  domains: readonly string[],
): boolean {
  if (isAllowedEmail(email)) return true;
  const domain = emailDomain(email);
  return domain !== undefined && domains.includes(domain);
}
