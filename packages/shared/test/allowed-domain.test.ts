/**
 * The join between `firestore.rules` and {@link ALLOWED_EMAIL_DOMAIN}.
 *
 * WHAT THIS FILE IS. Firestore rules cannot import TypeScript, so the allowed sign-in
 * domain is enforced twice: once by `firestore.rules` for everything a browser touches
 * directly, and once by `@locapush/shared` for the Cloud Functions (which run on the Admin SDK
 * and are not covered by rules at all) and for the panel's fast-fail. Two enforcement
 * points that must agree, with no compiler able to check that they do, is a drift waiting
 * to happen. So this test READS THE RULES FILE OFF DISK, extracts the pattern it actually
 * enforces, and asserts it is character-for-character the one the constant builds. Editing
 * either side alone turns this red. That is the whole purpose of the file.
 *
 * WHY IT LIVES HERE AND NOT IN `rules-tests/`. `rules-tests/` is the emulator suite: the
 * root `pnpm test:rules` wraps it in `firebase emulators:exec`, so nothing in it runs
 * unless Firestore and Storage emulators come up, and a developer whose ports are busy
 * simply does not get the answer. This check needs no emulator — it is a string read and a
 * comparison — and it defends a constant that lives in this package, so it belongs beside
 * that constant, in the suite that runs offline on every `pnpm test`.
 *
 * WHY THE LIVENESS CONTROLS BELOW EXIST. The natural failure of a test shaped like this is
 * that its extraction quietly finds nothing and then compares nothing to nothing, passing
 * forever while measuring nothing. Three controls stand against that, and they are as much
 * the point as the equality assertion is:
 *
 *   1. the rules file is proved to have been read, and to be the real one;
 *   2. the extractor is proved SENSITIVE — handed a source naming a different domain it
 *      returns that different domain, so it is reading the file rather than echoing the
 *      constant;
 *   3. the count is asserted before the value, so an empty extraction fails on the count
 *      rather than passing vacuously.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  ALLOWED_EMAIL_DOMAIN,
  ALLOWED_EMAIL_PATTERN,
  ALLOWED_EMAIL_PATTERN_SOURCE,
  isAllowedEmail,
} from '../src/auth-domain';

/**
 * Resolved from this file, not from `process.cwd()`.
 *
 * `pnpm test` runs this package's vitest with the package as its root, but the same suite
 * is also runnable from the repo root; a cwd-relative path would read the rules in one and
 * throw in the other.
 */
const RULES_PATH = fileURLToPath(new URL('../../../firestore.rules', import.meta.url));

function readRules(): string {
  return readFileSync(RULES_PATH, 'utf8');
}

/**
 * Every single-quoted argument to a `.matches(...)` call in a rules source.
 *
 * `matches()` is the ONLY way `firestore.rules` can test an address against a pattern, so
 * enumerating its arguments enumerates every email pattern the rules can be enforcing —
 * which is what lets the assertion below be "there is exactly one, and it is ours" rather
 * than the weaker "one of them is ours". A second `matches()` appearing anywhere in the
 * file is a change to the access model, and it should stop this test until somebody says
 * what it is for.
 */
const MATCHES_CALL = /\.matches\(\s*'([^']*)'\s*\)/g;

function matchPatternsIn(rulesSource: string): string[] {
  return [...rulesSource.matchAll(MATCHES_CALL)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  );
}

describe('the extractor itself', () => {
  it('reads a firestore.rules that is really there', () => {
    // Control 1. Everything below is a claim about the contents of this file. If the path
    // were wrong `readFileSync` would throw, but a path that resolved to some other file —
    // or to a rules file emptied by a bad edit — would let the extraction come back empty
    // and every assertion after it turn vacuous.
    const source = readRules();
    expect(source).toContain('service cloud.firestore');
    expect(source).toContain('function isDomainUser()');
    expect(source.length).toBeGreaterThan(1000);
  });

  it('returns what the SOURCE says, not what the constant says', () => {
    // Control 2, and the important one. An extractor that always returned the shared
    // pattern would make the equality test below unfalsifiable. Handed a rules fragment
    // naming a different domain, it must come back with that different domain.
    const foreign = matchPatternsIn(
      "return request.auth.token.get('email', '').lower().matches('^[^@]+@example[.]org$');",
    );

    expect(foreign).toEqual(['^[^@]+@example[.]org$']);
    expect(foreign[0]).not.toBe(ALLOWED_EMAIL_PATTERN_SOURCE);
  });

  it('finds nothing in a source that enforces nothing, so silence cannot pass for agreement', () => {
    expect(matchPatternsIn('allow read, write: if false;')).toEqual([]);
    // A call that is not `matches()` must not be mistaken for one.
    expect(matchPatternsIn('match /projects/{projectId} { allow get: if true; }')).toEqual([]);
  });
});

describe('firestore.rules and @locapush/shared enforce the same domain', () => {
  it('the rules carry exactly one email pattern, and it is the shared one', () => {
    const found = matchPatternsIn(readRules());

    // Control 3: the COUNT is asserted first. An extraction that found nothing fails here,
    // loudly, instead of sliding past an equality that was never evaluated.
    expect(found, `no pattern extracted from ${RULES_PATH}`).toHaveLength(1);
    // The join. If either side is edited alone, this is the line that goes red.
    expect(found[0]).toBe(ALLOWED_EMAIL_PATTERN_SOURCE);
  });

  it('the pattern in the rules names the shared domain', () => {
    const [pattern] = matchPatternsIn(readRules());

    expect(pattern).toBeDefined();
    // Stated separately from the equality above because this is the thing a human reading
    // the failure needs told: it is the DOMAIN that disagrees.
    expect(pattern).toContain(ALLOWED_EMAIL_DOMAIN.replaceAll('.', '[.]'));
  });

  it('the pattern in the rules is anchored at both ends', () => {
    const [pattern] = matchPatternsIn(readRules());

    expect(pattern).toBeDefined();
    // An unanchored pattern would still contain the domain and still satisfy a naive
    // "does it mention locapush.com" check, while admitting every lookalike domain there is.
    expect(pattern?.startsWith('^')).toBe(true);
    expect(pattern?.endsWith('$')).toBe(true);
  });

  it('the pattern in the rules, run as a regex, admits a member and refuses every lookalike', () => {
    const [pattern] = matchPatternsIn(readRules());
    expect(pattern).toBeDefined();
    // `(?!)` never matches, so a missing pattern fails the first assertion rather than
    // throwing an unreadable RegExp error. RE2 and JavaScript agree on this subset —
    // `^`, `$`, `[^@]`, `[.]` and `+` mean the same in both — which is why the literal can
    // be compiled here at all.
    const asRegExp = new RegExp(pattern ?? '(?!)');

    expect(asRegExp.test(`cem@${ALLOWED_EMAIL_DOMAIN}`)).toBe(true);
    // The measured finding the rules record: a domain an attacker can own.
    expect(asRegExp.test(`evil@${ALLOWED_EMAIL_DOMAIN}.attacker.com`)).toBe(false);
    expect(asRegExp.test(`a@evil.com@${ALLOWED_EMAIL_DOMAIN}`)).toBe(false);
    expect(asRegExp.test(`cem@not${ALLOWED_EMAIL_DOMAIN}`)).toBe(false);
    expect(asRegExp.test(`cem@${ALLOWED_EMAIL_DOMAIN}x`)).toBe(false);
  });
});

describe('isAllowedEmail', () => {
  it('accepts a verified-looking address in the domain', () => {
    // The control. Without it every refusal below could be a broken function rather than a
    // working check.
    expect(isAllowedEmail(`cem@${ALLOWED_EMAIL_DOMAIN}`)).toBe(true);
  });

  it('lowercases first, because domains are case-insensitive', () => {
    expect(isAllowedEmail('Cem@LocaPush.COM')).toBe(true);
  });

  it('refuses the lookalike domain, a second @, and a suffixed domain', () => {
    expect(isAllowedEmail(`evil@${ALLOWED_EMAIL_DOMAIN}.attacker.com`)).toBe(false);
    expect(isAllowedEmail(`a@evil.com@${ALLOWED_EMAIL_DOMAIN}`)).toBe(false);
    expect(isAllowedEmail('someone@gmail.com')).toBe(false);
    // `[.]` is a character class, not a wildcard: the dot cannot match anything else.
    expect(isAllowedEmail('cem@locapushxcom')).toBe(false);
  });

  it('refuses a missing address instead of throwing, because a token without the claim is a denial', () => {
    expect(isAllowedEmail(undefined)).toBe(false);
    expect(isAllowedEmail(null)).toBe(false);
    expect(isAllowedEmail('')).toBe(false);
  });

  it('does not carry state between calls', () => {
    // A `g` flag on the shared pattern would make every second call on the same address
    // fail, and nothing else in the repo would show it.
    const address = `cem@${ALLOWED_EMAIL_DOMAIN}`;
    expect(ALLOWED_EMAIL_PATTERN.test(address)).toBe(true);
    expect(ALLOWED_EMAIL_PATTERN.test(address)).toBe(true);
    expect(ALLOWED_EMAIL_PATTERN.lastIndex).toBe(0);
  });
});

/**
 * Company domains (2026-11-09): `isInvitableAddress()` in the rules names the built-in domain as a
 * plain string literal (`parts[1] == 'locapush.com'`), a second spelling of the same constant. It is
 * joined to {@link ALLOWED_EMAIL_DOMAIN} the same way the pattern is: read off disk, counted first,
 * with an extractor shown to return what the source says.
 */
const BUILT_IN_DOMAIN_LITERAL = /parts\[1\]\s*==\s*'([^']*)'/g;

function builtInDomainLiteralsIn(rulesSource: string): string[] {
  return [...rulesSource.matchAll(BUILT_IN_DOMAIN_LITERAL)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  );
}

describe('the invite rule names the shared built-in domain', () => {
  it('the extractor returns what the source says (control)', () => {
    expect(builtInDomainLiteralsIn("&& (parts[1] == 'example.org'")).toEqual(['example.org']);
    expect(builtInDomainLiteralsIn('allow read, write: if false;')).toEqual([]);
  });

  it('exactly one literal, equal to ALLOWED_EMAIL_DOMAIN', () => {
    const found = builtInDomainLiteralsIn(readRules());
    expect(found, `no built-in domain literal extracted from ${RULES_PATH}`).toHaveLength(1);
    expect(found[0]).toBe(ALLOWED_EMAIL_DOMAIN);
  });
});
