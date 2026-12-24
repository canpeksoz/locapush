/**
 * `resolveLocale`, and the four clauses that decide what this product will target.
 *
 * WHAT IT REPLACED. The registry accepted `pt-BR` and rejected `es-MX`, `pt-PT` and `fr-CA` — and
 * that asymmetry was not a rule. Measured 2026-09-14: of 70 entries exactly four carry a second
 * subtag, only one of them is a country-level region, and no comment, commit, test or document
 * anywhere states a criterion that would admit `pt-BR` and exclude `pt-PT`. The absences were never
 * decided; they were never considered.
 *
 * THE POINT OF THIS FILE IS THE REFUSALS. Accepting `es-MX` is one line and would pass a test that
 * accepted everything. What makes the change safe is that `xx-MX`, `klingon`, `es-XX` and
 * `zh-Hans-CN` are still refused, each for its own reason, and each of those is asserted below.
 */

import { describe, expect, it } from 'vitest';
import { findLocale, isRtlLocale, localeFallbackChain, resolveLocale } from '../src/locales';
import { pluralCategories } from '../src/plural';

describe('resolveLocale accepts', () => {
  it('every registered code, unchanged and identical to findLocale', () => {
    // Control: the new function must not change any answer the old one gave.
    for (const code of ['en', 'tr', 'ar', 'pt-BR', 'es-419', 'zh-Hans']) {
      expect(resolveLocale(code), code).toEqual(findLocale(code));
    }
  });

  it('the three regional variants the product actually needs', () => {
    // The reason this change exists: without `es-MX` a Latin American device resolves `es` and
    // reads Spain Spanish, which is different vocabulary rather than an accent.
    for (const [code, english] of [
      ['es-MX', 'Mexican Spanish'],
      ['pt-PT', 'European Portuguese'],
      ['fr-CA', 'Canadian French'],
    ]) {
      const info = resolveLocale(code ?? '');
      expect(info, code).toBeDefined();
      expect(info?.code).toBe(code);
      // The name comes from the runtime's CLDR data. It is asserted here because these three are
      // the ones the product owner asked for by name; nothing else compares a name to anything.
      expect(info?.englishName).toBe(english);
      expect(info?.nativeName).not.toBe('');
    }
  });

  it('canonicalises the spelling, so one locale cannot enter twice', () => {
    // Two spellings of one locale in `ProjectDoc.locales` would make the bundle builder emit two
    // files for it. `Intl.getCanonicalLocales` is what makes that impossible.
    expect(resolveLocale('ES-mx')?.code).toBe('es-MX');
    expect(resolveLocale('es-mx')?.code).toBe('es-MX');
  });

  it('takes direction from the base language, never from the region', () => {
    const egypt = resolveLocale('ar-EG');
    expect(egypt?.rtl).toBe(true);
    expect(resolveLocale('es-MX')?.rtl).toBe(false);
    // And it agrees with `isRtlLocale`, which has always had a base-language fallback of its own —
    // two answers to one question must not be able to differ.
    expect(egypt?.rtl).toBe(isRtlLocale('ar-EG'));
  });
});

describe('resolveLocale refuses', () => {
  it('a well-formed tag whose LANGUAGE this product does not carry', () => {
    // The clause `Intl` will not enforce. Which languages this product does is a decision, and it
    // stays one: `xx` is a valid-shaped subtag and is not in the registry.
    expect(resolveLocale('xx-MX')).toBeUndefined();
    expect(resolveLocale('qq-GB')).toBeUndefined();
  });

  it('a real language with a region that does not exist', () => {
    /*
     * `Intl` alone would accept these: measured, `Intl.PluralRules.supportedLocalesOf(['es-XX'])`
     * resolves and reports `one, many, other`. The region check is what turns a typo in a pasted
     * list into a visible refusal rather than a locale nobody ever translates.
     */
    expect(resolveLocale('es-XX')).toBeUndefined();
    expect(resolveLocale('pt-QQ')).toBeUndefined();
  });

  it('anything malformed, which is what a typo usually is', () => {
    // `Intl.getCanonicalLocales` throws on all of these; that throw is the well-formedness gate.
    for (const bad of ['klingon', 'abc-DEF', 'es-MXX', 'e-MX', 'es_MX_extra', '', '   ', '-']) {
      expect(resolveLocale(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });

  it('a script subtag, and a three-part tag, deliberately', () => {
    /*
     * NOT AN OVERSIGHT. A script variant is another writing system rather than the same language
     * for another country, and the two this product ships — `zh-Hans`, `zh-Hant` — are registry
     * entries with hand-written native names. Widening here would admit `sr-Latn` and `sr-Cyrl`
     * with nobody having decided whether the product wants them.
     */
    expect(resolveLocale('sr-Latn')).toBeUndefined();
    expect(resolveLocale('zh-Hans-CN')).toBeUndefined();
    // And the two that ARE shipped still resolve, because they are in the registry.
    expect(resolveLocale('zh-Hans')?.code).toBe('zh-Hans');
  });
});

describe('what an accepted locale needs from the rest of the system', () => {
  /*
   * THE CLAIM THAT MADE THIS CHANGE SMALL, asserted rather than argued: a regional variant needs
   * nothing new beyond its base language. Plural categories come from `Intl`, direction from the
   * base, and the fallback chain is pure string work. If any of these three stopped being true,
   * accepting the locale would start shipping something wrong instead of something missing.
   */
  it('gets its own plural categories from Intl, not from the registry', () => {
    for (const code of ['es-MX', 'pt-PT', 'fr-CA']) {
      const categories = pluralCategories(code);
      // Correct for all three, and — measured — identical to the base language, which is the
      // expected answer for Spanish, Portuguese and French rather than a coincidence worth hiding.
      expect(categories, code).toEqual(pluralCategories(code.split('-')[0] ?? ''));
      expect(categories).toContain('other');
    }
    // The control: a locale the runtime has no data for falls back rather than borrowing the
    // host's default, which is what makes the line above a measurement of `es-MX` and not of Node.
    expect(pluralCategories('xx')).toEqual(['one', 'other']);
  });

  it('already walks to its base language and then to the source', () => {
    expect(localeFallbackChain('es-MX', 'en')).toEqual(['es-MX', 'es', 'en']);
    expect(localeFallbackChain('pt-PT', 'en')).toEqual(['pt-PT', 'pt', 'en']);
  });
});
