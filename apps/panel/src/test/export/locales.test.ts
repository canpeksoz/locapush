import { describe, expect, it } from 'vitest';
import { LOCALES, findLocale, isRtlLocale } from '@locapush/shared';
import { localeCodeList, localeNameList, orderLocales } from '@/lib/export/locales';

/** The registry's own order, so the expectations are derived and not transcribed. */
const REGISTRY_CODES = LOCALES.map((locale) => locale.code);

describe('orderLocales', () => {
  it('puts known codes in registry order, whatever order they arrive in', () => {
    // `project.locales` is stored in the order locales were added, which would
    // put column 40 beside column 3 for no reason a translator could see.
    expect(orderLocales(['tr', 'de', 'ar', 'en'])).toEqual(['en', 'ar', 'de', 'tr']);
  });

  it('gives the same column order for every permutation of the same set', () => {
    // The promise is the same file twice for the same project; a sort that
    // depended on input order would break that between two exports.
    const set = ['ja', 'en', 'pt-BR', 'ar', 'fr'];
    const permutations = [
      set,
      [...set].reverse(),
      ['fr', 'ar', 'ja', 'en', 'pt-BR'],
      ['pt-BR', 'ja', 'fr', 'en', 'ar'],
    ];
    const ordered = permutations.map((codes) => orderLocales(codes));
    for (const result of ordered) expect(result).toEqual(ordered[0]);
    expect(ordered[0]).toEqual(REGISTRY_CODES.filter((code) => set.includes(code)));
  });

  it('keeps the source locale first, which is where the registry puts it', () => {
    expect(REGISTRY_CODES[0]).toBe('en');
    expect(orderLocales(['tr', 'ar', 'en'])[0]).toBe('en');
  });

  it('keeps a code the registry does not know, at the end, in the order given', () => {
    // An unknown code is in the project document, so it has translations, and
    // dropping its column would lose them.
    expect(orderLocales(['zz-ZZ', 'tr', 'qq', 'en'])).toEqual(['en', 'tr', 'zz-ZZ', 'qq']);
    expect(orderLocales(['qq', 'zz-ZZ'])).toEqual(['qq', 'zz-ZZ']);
  });

  it('returns a new array rather than sorting the one it was handed', () => {
    // The caller is holding `project.locales`, which is React state.
    const input = ['tr', 'en'];
    const output = orderLocales(input);
    expect(input).toEqual(['tr', 'en']);
    expect(output).not.toBe(input);
  });

  it('keeps every code it was given, and no more', () => {
    const codes = ['tr', 'en', 'qq', 'ar'];
    expect(orderLocales(codes)).toHaveLength(codes.length);
    expect([...orderLocales(codes)].sort()).toEqual([...codes].sort());
  });

  it('is the identity on an empty list', () => {
    expect(orderLocales([])).toEqual([]);
  });
});

describe('localeCodeList', () => {
  it('is the codes as the scope card prints them', () => {
    expect(localeCodeList(['en', 'tr', 'ar'])).toBe('en, tr, ar');
  });

  it('is empty for no locales', () => {
    expect(localeCodeList([])).toBe('');
  });
});

describe('localeNameList', () => {
  it('spells the codes out in English, in the order given', () => {
    // Three codes are not self-explanatory to everyone who opens the dialog.
    expect(localeNameList(['en', 'tr', 'ar'])).toBe('English, Turkish, Arabic (RTL)');
  });

  it('marks every right-to-left locale and no left-to-right one', () => {
    // The mark is why the list exists in the title attribute at all: an RTL
    // column is the one a reviewer has to look at differently.
    expect(isRtlLocale('he')).toBe(true);
    expect(localeNameList(['he', 'fa', 'de'])).toBe('Hebrew (RTL), Persian (RTL), German');
    expect(localeNameList(['de'])).not.toContain('RTL');
  });

  it('falls back to the bare code for a locale the registry does not know', () => {
    // Same reason the ordering keeps it: it is in the project document.
    expect(findLocale('qq')).toBeUndefined();
    expect(localeNameList(['en', 'qq'])).toBe('English, qq');
  });
});
