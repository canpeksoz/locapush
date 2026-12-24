import { describe, expect, it } from 'vitest';

import { ROLLUP_PRECEDENCE, rollupCounts, rollupStatus } from '../src/rollup';
import type { KeyState, TranslationStatus } from '../src/status';

const SOURCE = 'en';
const VISIBLE = ['tr', 'de', 'ar'];

/** A key carrying exactly the locales named, so a missing locale is a real absence. */
function keyWith(status: Record<string, TranslationStatus>): KeyState {
  const translations: Record<string, string> = {};
  for (const [locale, value] of Object.entries(status)) {
    translations[locale] = value === 'empty' ? '' : `${locale} text`;
  }
  return { translations, status };
}

/** Freezing an input proves a rollup reads rather than writes through. */
function deepFreeze(state: KeyState): KeyState {
  Object.freeze(state.translations);
  Object.freeze(state.status);
  return Object.freeze(state);
}

describe('ROLLUP_PRECEDENCE', () => {
  it('is worst first and excludes the source locale status', () => {
    expect(ROLLUP_PRECEDENCE).toEqual(['empty', 'outdated', 'machine', 'reviewed']);
    expect(ROLLUP_PRECEDENCE).not.toContain('source');
  });
});

describe('rollupStatus', () => {
  it('lets one empty locale outrank every reviewed one', () => {
    const key = keyWith({ en: 'source', tr: 'reviewed', de: 'reviewed', ar: 'empty' });
    expect(rollupStatus(key, { sourceLocale: SOURCE, visibleLocales: VISIBLE })).toBe('empty');
  });

  it('ranks outdated above machine', () => {
    const key = keyWith({ en: 'source', tr: 'machine', de: 'outdated', ar: 'machine' });
    expect(rollupStatus(key, { sourceLocale: SOURCE, visibleLocales: VISIBLE })).toBe('outdated');
  });

  it('ranks machine above reviewed', () => {
    const key = keyWith({ en: 'source', tr: 'reviewed', de: 'machine', ar: 'reviewed' });
    expect(rollupStatus(key, { sourceLocale: SOURCE, visibleLocales: VISIBLE })).toBe('machine');
  });

  it('ranks empty above outdated', () => {
    const key = keyWith({ en: 'source', tr: 'outdated', de: 'empty', ar: 'reviewed' });
    expect(rollupStatus(key, { sourceLocale: SOURCE, visibleLocales: VISIBLE })).toBe('empty');
  });

  it('is reviewed only when every visible target is reviewed', () => {
    const key = keyWith({ en: 'source', tr: 'reviewed', de: 'reviewed', ar: 'reviewed' });
    expect(rollupStatus(key, { sourceLocale: SOURCE, visibleLocales: VISIBLE })).toBe('reviewed');
  });

  it('treats a visible locale the key does not carry as empty', () => {
    const key = keyWith({ en: 'source', tr: 'reviewed', de: 'reviewed' }); // no 'ar'
    expect(rollupStatus(key, { sourceLocale: SOURCE, visibleLocales: VISIBLE })).toBe('empty');
    expect(rollupStatus(key, { sourceLocale: SOURCE, visibleLocales: ['tr', 'de'] })).toBe(
      'reviewed',
    );
  });

  it('ignores the source locale even when it is visible', () => {
    const key = keyWith({ en: 'source', tr: 'machine' });
    expect(rollupStatus(key, { sourceLocale: SOURCE, visibleLocales: ['en', 'tr'] })).toBe(
      'machine',
    );
  });

  it('is empty when the visible set holds no target locale at all', () => {
    const key = keyWith({ en: 'source', tr: 'reviewed' });
    expect(rollupStatus(key, { sourceLocale: SOURCE, visibleLocales: [] })).toBe('empty');
    expect(rollupStatus(key, { sourceLocale: SOURCE, visibleLocales: ['en'] })).toBe('empty');
  });

  it('follows the visible set, so hiding the worst locale improves the rollup', () => {
    const key = keyWith({ en: 'source', tr: 'reviewed', de: 'reviewed', ar: 'empty' });
    expect(rollupStatus(key, { sourceLocale: SOURCE, visibleLocales: ['tr', 'de'] })).toBe(
      'reviewed',
    );
  });

  it('does not mutate the key it reads', () => {
    const key = deepFreeze(keyWith({ en: 'source', tr: 'reviewed' }));
    expect(() =>
      rollupStatus(key, { sourceLocale: SOURCE, visibleLocales: VISIBLE }),
    ).not.toThrow();
    expect(key.status).toEqual({ en: 'source', tr: 'reviewed' });
  });
});

describe('rollupCounts', () => {
  const keys = [
    keyWith({ en: 'source', tr: 'reviewed', de: 'reviewed', ar: 'reviewed' }),
    keyWith({ en: 'source', tr: 'reviewed', de: 'machine', ar: 'reviewed' }),
    keyWith({ en: 'source', tr: 'outdated', de: 'machine', ar: 'reviewed' }),
    keyWith({ en: 'source', tr: 'empty', de: 'machine', ar: 'reviewed' }),
    keyWith({ en: 'source', tr: 'machine', de: 'machine', ar: 'machine' }),
    keyWith({ en: 'source', tr: 'reviewed', de: 'reviewed' }), // no 'ar': counts as empty
    keyWith({ en: 'source', tr: 'outdated', de: 'empty', ar: 'machine' }),
  ];

  it('counts every key exactly once, so the four target buckets sum to the key count', () => {
    const counts = rollupCounts(keys, { sourceLocale: SOURCE, visibleLocales: VISIBLE });
    expect(counts.empty + counts.machine + counts.reviewed + counts.outdated).toBe(keys.length);
    expect(counts.source).toBe(0);
  });

  it('buckets each key under its own rollup status', () => {
    const counts = rollupCounts(keys, { sourceLocale: SOURCE, visibleLocales: VISIBLE });
    expect(counts).toEqual({
      source: 0,
      empty: 3,
      outdated: 1,
      machine: 2,
      reviewed: 1,
    });
  });

  it('still sums to the key count when no target locale is visible', () => {
    const counts = rollupCounts(keys, { sourceLocale: SOURCE, visibleLocales: ['en'] });
    expect(counts.empty).toBe(keys.length);
    expect(counts.empty + counts.machine + counts.reviewed + counts.outdated).toBe(keys.length);
  });

  it('returns an all-zero record for no keys', () => {
    const counts = rollupCounts([], { sourceLocale: SOURCE, visibleLocales: VISIBLE });
    expect(counts).toEqual({ source: 0, empty: 0, outdated: 0, machine: 0, reviewed: 0 });
  });

  it('does not mutate the keys it counts', () => {
    const frozen = keys.map(deepFreeze);
    expect(() =>
      rollupCounts(frozen, { sourceLocale: SOURCE, visibleLocales: VISIBLE }),
    ).not.toThrow();
    expect(frozen[0]?.status.tr).toBe('reviewed');
  });
});
