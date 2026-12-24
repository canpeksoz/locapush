/**
 * The one allowed sign-in domain, and the anchored pattern that enforces it.
 *
 * WHY THIS FILE EXISTS. `locapush.com` was written in four places: `firestore.rules`,
 * `functions/src/publish/membership.ts`, `functions/src/mt/enqueue.ts` and
 * `apps/panel/.env`. It is a security boundary, and a boundary with four copies has four
 * chances to drift — quietly, because nothing anywhere fails when only one copy moves.
 * Three of those four now read this module. The fourth cannot: Firestore rules are not
 * TypeScript and can import nothing at all. So `packages/shared/test/allowed-domain.test.ts`
 * reads `firestore.rules` off disk, extracts the pattern the rules ACTUALLY enforce, and
 * asserts it equals {@link ALLOWED_EMAIL_PATTERN_SOURCE}. That test is the join, and it is
 * what makes "one constant" true rather than aspirational: editing either side alone turns
 * it red.
 *
 * NOTHING HERE IS CONFIGURABLE AT RUN TIME, AND THAT IS THE DESIGN. No `process.env`, no
 * `import.meta.env`. The value itself comes from `deployment.ts` (the operator's domain, a
 * neutral `locapush.com` until `pnpm setup:project --allowed-domain` writes the real one into
 * that file AND into `firestore.rules`), which is a source edit, not a boot-time override. A second domain is a change to the access model — the one written
 * down in `docs/ARCHITECTURE.md` under "Who may do what" — not a value to be supplied at boot. An
 * environment variable would also reintroduce exactly what this file removes: a copy that
 * can be set to something the rules do not enforce, in a deployment nobody is testing.
 *
 * The package stays dependency-free (see `index.ts`): this module reaches for neither the
 * web SDK nor firebase-admin, which is what lets the panel and the Functions share it.
 */

import { OPERATOR_EMAIL_DOMAIN } from './deployment';

/**
 * The single Google Workspace domain allowed to sign in.
 *
 * Lower case, because it is compared against a lowercased address — see {@link
 * isAllowedEmail}.
 */
export const ALLOWED_EMAIL_DOMAIN: string = OPERATOR_EMAIL_DOMAIN;

/**
 * The RE2 source `firestore.rules` passes to `matches()`, built from the domain.
 *
 * THE ANCHORING IS THE POINT, and it is a measured finding rather than a style: `evil@
 * locapush.com.attacker.com` is a domain an attacker can own, and any pattern that lets the
 * address continue past the allowed domain — `.*@locapush[.]com.*` — admits it. Measured in
 * `rules-tests/`: that variant turns the lookalike-domain test red while this one keeps it
 * green. `[^@]+` stops the local part swallowing a second `@`, so `a@evil.com@locapush.com`
 * is refused too.
 *
 * `[.]` rather than `\.` because this string has to be legal in BOTH dialects: RE2, where
 * the rules engine reads it, and JavaScript, where {@link ALLOWED_EMAIL_PATTERN} compiles
 * it. A character class means the same thing in both, and it survives being written inside
 * a single-quoted rules literal without a backslash that a reader has to count.
 *
 * `replaceAll`, not `replace`: `functions/src/mt/enqueue.ts` used to build this with
 * `.replace('.', '[.]')`, which escapes only the FIRST dot. It happened to be correct for a
 * one-dot domain and would have silently produced an under-escaped pattern for anything
 * like `locapush.com.uk` — a dot that matches any character is a wildcard in a security
 * boundary.
 */
export const ALLOWED_EMAIL_PATTERN_SOURCE = `^[^@]+@${ALLOWED_EMAIL_DOMAIN.replaceAll('.', '[.]')}$`;

/**
 * {@link ALLOWED_EMAIL_PATTERN_SOURCE}, compiled.
 *
 * No `g` flag on purpose: `RegExp.prototype.test` on a global regex carries `lastIndex`
 * between calls, and this object is shared by every call site in the repo.
 */
export const ALLOWED_EMAIL_PATTERN = new RegExp(ALLOWED_EMAIL_PATTERN_SOURCE);

/**
 * Whether an address belongs to the allowed domain.
 *
 * Absent and non-string addresses are refused rather than thrown on: every caller is
 * reading an address off a token, and a token that carries no `email` claim is not an
 * error condition, it is a denial. That is the same shape `firestore.rules` uses —
 * `request.auth.token.get('email', '')` — which defaults the claim instead of erroring the
 * rule out.
 *
 * Lowercased first, because domains are case-insensitive; the rules do the same with
 * `.lower()`. Note this checks the DOMAIN only: `email_verified` and project membership are
 * separate conditions, checked by each caller in the same order the rules apply them.
 */
export function isAllowedEmail(email: string | null | undefined): boolean {
  if (typeof email !== 'string') return false;
  return ALLOWED_EMAIL_PATTERN.test(email.toLowerCase());
}
