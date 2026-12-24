/**
 * The apostrophe rule, and the cross-language pin that keeps it honest.
 *
 * WHY THIS EXISTS. Measured 2026-09-11: `{count, plural, one{l'{name}} other{l'{name}}}` — French
 * or Italian elision before a placeholder — parses here, validates here, publishes, and THROWS on
 * the device, because ICU reads the lone apostrophe as opening a quoted literal that swallows the
 * plural's closing brace. The Locapush was producing, validating, editing and shipping a string no
 * consumer could render.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ICU_CONSTRUCT_KEYWORDS,
  brokenIcuQuoting,
  messageShowsNumber,
  normalizeIcuQuoting,
  parseIcuPlural,
  rendersAsIcu,
  validatePluralCategories,
} from '../src/plural';

describe('rendersAsIcu', () => {
  it('is the comma, not the brace', () => {
    expect(rendersAsIcu('{count, plural, one{a} other{b}}')).toBe(true);
    expect(rendersAsIcu('{gender, select, other{x}}')).toBe(true);
    expect(rendersAsIcu('  {count , plural, other{a}}')).toBe(true);
    expect(rendersAsIcu('{name}')).toBe(false);
    expect(rendersAsIcu("Bienvenue dans l'{app}")).toBe(false);
    expect(rendersAsIcu('You have {count, plural, one{a} other{b}} left')).toBe(false);
  });

  it('is not the same question as the key TYPE', () => {
    // A `select` is typed `text` because `parseIcuPlural` refuses it, and it is still rendered as
    // ICU on the device. Keying the quoting rule off the type would miss it.
    const select = '{gender, select, male{a} other{b}}';
    expect(parseIcuPlural(select)).toBeUndefined();
    expect(rendersAsIcu(select)).toBe(true);
  });
});

describe('brokenIcuQuoting', () => {
  it('catches elision before a placeholder, in both the French and Italian shapes', () => {
    expect(brokenIcuQuoting("{count, plural, one{l'{name}} other{l'{name}}}")).toBe(true);
    expect(brokenIcuQuoting("{count, plural, one{dell'{n}} other{dell'{n}}}")).toBe(true);
  });

  it('leaves the correct escaping alone', () => {
    expect(brokenIcuQuoting("{count, plural, one{l''{name}} other{l''{name}}}")).toBe(false);
  });

  it('does NOT fire on a quoted #, because that one CAN be intended', () => {
    // Measured: `'{'` is unreachable — `parseIcuPlural` refuses it — so a quoted brace is always a
    // mistake. `'#'` is reachable, parses, validates, and `messageShowsNumber` already reports it
    // correctly. Doubling that apostrophe would turn a deliberate literal # into the count.
    const literalHash = "{count, plural, other{Issue '#'42}}";
    expect(parseIcuPlural(literalHash)).toBeDefined();
    expect(messageShowsNumber("Issue '#'42")).toBe(false);
    expect(brokenIcuQuoting(literalHash)).toBe(false);
    expect(normalizeIcuQuoting(literalHash)).toBe(literalHash);
  });

  it('a literal brace is unreachable, which is what makes normalization safe', () => {
    expect(parseIcuPlural("{count, plural, one{a '{' b} other{a '{' b}}")).toBeUndefined();
    expect(parseIcuPlural("{count, plural, one{'{'x'}'} other{'{'x'}'}}")).toBeUndefined();
  });

  it('an ordinary apostrophe is ordinary', () => {
    expect(brokenIcuQuoting("{count, plural, other{don't # x}}")).toBe(false);
    expect(brokenIcuQuoting("{count, plural, other{Ali'nin # kitabı}}")).toBe(false);
  });

  it('a plain text string is never ICU, so a French apostrophe there is fine', () => {
    expect(brokenIcuQuoting("Bienvenue dans l'{app}")).toBe(false);
  });
});

describe('normalizeIcuQuoting', () => {
  it('REPAIRS EVERY CATEGORY, not just the first', () => {
    // The bug this test was written for. A quote opener hides everything up to the NEXT
    // apostrophe, so in a two-category plural the `'` in `one` swallows the `'` in `other` as its
    // terminator and a single pass reports one opener. Plurals always have at least two
    // categories, so one pass is wrong in the COMMON case, not an edge one.
    const fixed = normalizeIcuQuoting("{count, plural, one{l'{name} #} other{l'{name} #}}");
    expect(fixed).toBe("{count, plural, one{l''{name} #} other{l''{name} #}}");
    expect(brokenIcuQuoting(fixed)).toBe(false);
  });

  it('repairs all six Arabic categories', () => {
    const six =
      "{count, plural, zero{a'{x}} one{b'{x}} two{c'{x}} few{d'{x}} many{e'{x}} other{f'{x}}}";
    const fixed = normalizeIcuQuoting(six);
    expect(brokenIcuQuoting(fixed)).toBe(false);
    expect(validatePluralCategories('ar', fixed).ok).toBe(true);
  });

  it('keeps the string valid and keeps the number visible', () => {
    const fixed = normalizeIcuQuoting("{count, plural, one{l'{name} #} other{l'{name} #}}");
    const parsed = parseIcuPlural(fixed);
    expect(parsed).toBeDefined();
    expect(validatePluralCategories('en', fixed).ok).toBe(true);
    expect(messageShowsNumber(parsed!.categories.one!)).toBe(true);
  });

  it('is idempotent, and a no-op on anything sound', () => {
    const sound = '{count, plural, one{# item} other{# items}}';
    expect(normalizeIcuQuoting(sound)).toBe(sound);
    const once = normalizeIcuQuoting("{count, plural, one{l'{n}} other{l'{n}}}");
    expect(normalizeIcuQuoting(once)).toBe(once);
  });
});

describe('the SDK renders what this file validates', () => {
  /**
   * The Flutter SDK decides the same thing in Dart, and the two cannot import each other. So this
   * reads the Dart source off disk and asserts they still agree — the technique
   * `allowed-domain.test.ts` uses for `firestore.rules`, for the same reason: a boundary with two
   * copies has two chances to drift, and this one would drift silently, with the panel warning about
   * a string the device renders as plain text or validating one it routes to `MessageFormat`.
   *
   * WHAT IS COMPARED IS THE KEYWORD LIST, NOT THE REGEX. The two patterns differ on purpose: the
   * panel's looks for a construct ANYWHERE in a string, because it is warning a human; the device's
   * is ANCHORED, because routing is positional and `Format: {first, last}` must stay plain text.
   * Comparing the whole pattern would fail on a difference that is correct, and the usual end of a
   * check that fails when nothing is wrong is that someone deletes it.
   */
  const ICU_DART = fileURLToPath(
    new URL('../../locapush_flutter/lib/src/icu.dart', import.meta.url),
  );

  it('declares the same ICU constructs', () => {
    const dart = readFileSync(ICU_DART, 'utf8');
    // Liveness control first: if the path resolves elsewhere or the declaration is renamed, the
    // assertion below would pass vacuously on an empty match.
    expect(dart).toContain('bool looksLikeIcuMessage');

    const match = /const List<String> icuConstructKeywords = <String>\[([^\]]+)\]/.exec(dart);
    expect(
      match,
      'the Dart keyword list could not be found — this test is measuring nothing',
    ).not.toBeNull();

    const dartKeywords = match![1]!
      .split(',')
      .map((entry) => entry.trim().replace(/^'|'$/g, ''))
      .filter((entry) => entry !== '');
    expect(dartKeywords).toEqual([...ICU_CONSTRUCT_KEYWORDS]);
  });

  it('agrees with the device on which strings route', () => {
    // The cases that matter, stated as behaviour rather than as a pattern. `plural.test.ts` cannot
    // run Dart, so this asserts the TS side and `packages/locapush_flutter/test/icu_test.dart` asserts
    // the Dart side over the SAME list.
    expect(rendersAsIcu('{count, plural, one{a} other{b}}')).toBe(true);
    expect(rendersAsIcu('{gender, select, other{x}}')).toBe(true);
    expect(rendersAsIcu('{n, selectordinal, other{#th}}')).toBe(true);
    expect(rendersAsIcu('{first, last}')).toBe(false);
    expect(rendersAsIcu('Format: {first, last}')).toBe(false);
    expect(rendersAsIcu('{name}')).toBe(false);
  });
});
