import { describe, expect, it } from 'vitest';

import {
  LOCALES,
  findLocale,
  isRtlLocale,
  localeFallbackChain,
  searchLocales,
} from '../src/locales';

/** The RTL script set; anything flagged rtl in the registry must be one of these. */
const RTL_CODES = ['ar', 'he', 'fa', 'ur', 'ps', 'sd', 'ckb', 'yi'];

describe('LOCALES', () => {
  it('ships enough locales for a mobile app', () => {
    expect(LOCALES.length).toBeGreaterThanOrEqual(60);
  });

  it('has a unique code per entry', () => {
    const codes = LOCALES.map((info) => info.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('gives every entry a non-empty English and native name', () => {
    for (const info of LOCALES) {
      expect(info.englishName.length, info.code).toBeGreaterThan(0);
      expect(info.nativeName.length, info.code).toBeGreaterThan(0);
    }
  });

  it('flags rtl only for real right-to-left languages', () => {
    for (const info of LOCALES.filter((entry) => entry.rtl)) {
      expect(RTL_CODES, info.code).toContain(info.code.split('-')[0]);
    }
  });

  it('covers the locales the product promises', () => {
    const codes = new Set(LOCALES.map((info) => info.code));
    for (const code of [
      'en',
      'tr',
      'ar',
      'he',
      'fa',
      'ur',
      'zh-Hans',
      'zh-Hant',
      'pt-BR',
      'es-419',
    ]) {
      expect(codes, code).toContain(code);
    }
  });
});

describe('isRtlLocale', () => {
  it('is true for the right-to-left locales and false for the rest', () => {
    for (const code of ['ar', 'he', 'fa', 'ur']) {
      expect(isRtlLocale(code), code).toBe(true);
    }
    for (const code of ['tr', 'en', 'de', 'ja']) {
      expect(isRtlLocale(code), code).toBe(false);
    }
  });

  it('inherits direction from the base language of an unregistered regional code', () => {
    expect(isRtlLocale('ar-EG')).toBe(true);
    expect(isRtlLocale('en-GB')).toBe(false);
  });

  it('is false for an unknown language', () => {
    expect(isRtlLocale('zz')).toBe(false);
  });
});

describe('findLocale', () => {
  it('matches exactly, then case-insensitively', () => {
    expect(findLocale('pt-BR')?.englishName).toBe('Portuguese (Brazil)');
    expect(findLocale('PT-br')?.code).toBe('pt-BR');
    expect(findLocale('zz')).toBeUndefined();
  });
});

describe('searchLocales', () => {
  it('finds Turkish by code, English name and native name', () => {
    for (const query of ['tr', 'Turkish', 'Türkçe', 'türkçe']) {
      const codes = searchLocales(query).map((info) => info.code);
      expect(codes, query).toContain('tr');
    }
  });

  it('returns everything for an empty query and nothing for a miss', () => {
    expect(searchLocales('   ')).toHaveLength(LOCALES.length);
    expect(searchLocales('qqqqq')).toEqual([]);
  });
});

describe('localeFallbackChain', () => {
  it('walks from most specific to the source locale', () => {
    expect(localeFallbackChain('pt-BR', 'en')).toEqual(['pt-BR', 'pt', 'en']);
    expect(localeFallbackChain('es-419', 'en')).toEqual(['es-419', 'es', 'en']);
  });

  it('never repeats a locale and always ends at the source locale', () => {
    expect(localeFallbackChain('en', 'en')).toEqual(['en']);
    expect(localeFallbackChain('pt', 'pt')).toEqual(['pt']);
    const chain = localeFallbackChain('zh-Hant-TW', 'en');
    expect(chain).toEqual(['zh-Hant-TW', 'zh-Hant', 'zh', 'en']);
    expect(new Set(chain).size).toBe(chain.length);
    expect(chain.at(-1)).toBe('en');
  });
});
