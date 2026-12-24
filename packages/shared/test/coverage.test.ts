import { describe, expect, it } from 'vitest';

import type { LocaleCoverage } from '../src/coverage';
import {
  coverageBreakdown,
  coverageBreakdownLabel,
  coverageByLocale,
  coveragePercent,
  fullyTranslatedLocales,
  lowestCoverage,
  reviewedPercent,
} from '../src/coverage';
import type { KeyState, TranslationStatus } from '../src/status';

const SOURCE = 'en';

/** A key carrying exactly the locales named, so a missing locale is a real absence. */
function keyWith(status: Record<string, TranslationStatus>): KeyState {
  const translations: Record<string, string> = {};
  for (const [locale, value] of Object.entries(status)) {
    translations[locale] = value === 'empty' ? '' : `${locale} text`;
  }
  return { translations, status };
}

/** Freezing an input proves a function counts rather than writes through. */
function deepFreeze(state: KeyState): KeyState {
  Object.freeze(state.translations);
  Object.freeze(state.status);
  return Object.freeze(state);
}

function coverage(partial: Partial<LocaleCoverage>): LocaleCoverage {
  const filled = {
    reviewed: partial.reviewed ?? 0,
    machine: partial.machine ?? 0,
    outdated: partial.outdated ?? 0,
    empty: partial.empty ?? 0,
  };
  return {
    ...filled,
    total: filled.reviewed + filled.machine + filled.outdated + filled.empty,
  };
}

describe('coverageByLocale', () => {
  it('never counts the source locale, even when it is listed among the locales', () => {
    const keys = [keyWith({ en: 'source', tr: 'reviewed' })];
    const byLocale = coverageByLocale(keys, { sourceLocale: SOURCE, locales: ['en', 'tr'] });
    expect(Object.keys(byLocale)).toEqual(['tr']);
  });

  it('reports a zeroed row for a locale no key carries', () => {
    const keys = [keyWith({ en: 'source', tr: 'reviewed' })];
    const byLocale = coverageByLocale(keys, { sourceLocale: SOURCE, locales: ['tr', 'de'] });
    expect(byLocale.de).toEqual({ reviewed: 0, machine: 0, outdated: 0, empty: 0, total: 0 });
  });

  it('does not inflate a locale total with keys that do not carry the locale', () => {
    const keys = [
      keyWith({ en: 'source', tr: 'reviewed', de: 'empty' }),
      keyWith({ en: 'source', tr: 'machine' }), // no 'de' at all
    ];
    const byLocale = coverageByLocale(keys, { sourceLocale: SOURCE, locales: ['tr', 'de'] });
    expect(byLocale.tr?.total).toBe(2);
    expect(byLocale.de?.total).toBe(1);
  });

  it('keeps the four counts summing to total for every locale', () => {
    const keys = [
      keyWith({ en: 'source', tr: 'reviewed', de: 'machine', ar: 'empty' }),
      keyWith({ en: 'source', tr: 'outdated', de: 'empty' }),
      keyWith({ en: 'source', tr: 'empty', de: 'reviewed', ar: 'machine' }),
      keyWith({ en: 'source', tr: 'machine' }),
    ];
    const byLocale = coverageByLocale(keys, { sourceLocale: SOURCE, locales: ['tr', 'de', 'ar'] });
    for (const [locale, row] of Object.entries(byLocale)) {
      expect(row.reviewed + row.machine + row.outdated + row.empty, locale).toBe(row.total);
    }
  });

  it('does not mutate the keys it counts', () => {
    const keys = [deepFreeze(keyWith({ en: 'source', tr: 'reviewed' }))];
    expect(() =>
      coverageByLocale(keys, { sourceLocale: SOURCE, locales: ['tr', 'de'] }),
    ).not.toThrow();
    expect(keys[0]?.status).toEqual({ en: 'source', tr: 'reviewed' });
  });
});

describe('coveragePercent', () => {
  it('counts machine and outdated strings as rendering, because they ship', () => {
    expect(coveragePercent(coverage({ machine: 10 }))).toBe(100);
    expect(coveragePercent(coverage({ outdated: 10 }))).toBe(100);
    expect(coveragePercent(coverage({ machine: 5, outdated: 3, reviewed: 2 }))).toBe(100);
  });

  it('counts only empty cells against the total', () => {
    // 8 of 10 render; the 2 empty ones fall back to the source locale.
    expect(coveragePercent(coverage({ reviewed: 4, machine: 3, outdated: 1, empty: 2 }))).toBe(80);
  });

  it('rounds to the nearest whole percent', () => {
    expect(coveragePercent(coverage({ reviewed: 2, empty: 1 }))).toBe(67);
  });

  it('is 100 for an empty project, because nothing is missing', () => {
    expect(coveragePercent(coverage({}))).toBe(100);
  });
});

describe('reviewedPercent', () => {
  it('is stricter than coveragePercent on the same data', () => {
    const row = coverage({ reviewed: 2, machine: 6, outdated: 1, empty: 1 });
    expect(coveragePercent(row)).toBe(90);
    expect(reviewedPercent(row)).toBe(20);
  });

  it('agrees with coveragePercent only when every string is reviewed', () => {
    const row = coverage({ reviewed: 10 });
    expect(reviewedPercent(row)).toBe(coveragePercent(row));
  });
});

describe('coverageBreakdown', () => {
  /** All four statuses at once, over a round 100 cells so every share is exact. */
  const mixed = coverage({ reviewed: 41, machine: 37, outdated: 6, empty: 16 });

  it('splits a mixed locale into what ships, what a human approved and what is stale', () => {
    expect(mixed.total).toBe(100);
    expect(coverageBreakdown(mixed)).toEqual({ translated: 84, reviewed: 41, outdated: 6 });
  });

  it('reports translated as exactly coveragePercent on the same input', () => {
    // The header displays coveragePercent and the tooltip explains it; a tooltip that quoted a
    // different number for the same thing would be worse than no tooltip.
    expect(coverageBreakdown(mixed).translated).toBe(coveragePercent(mixed));
    expect(coverageBreakdown(mixed).reviewed).toBe(reviewedPercent(mixed));

    const rounded = coverage({ reviewed: 1, machine: 1, empty: 1 });
    expect(coverageBreakdown(rounded).translated).toBe(coveragePercent(rounded));
    expect(coverageBreakdown(rounded).translated).toBe(67);
  });

  it('reads 100 / 100 / 0 for a locale a human has reviewed end to end', () => {
    const row = coverage({ reviewed: 12 });
    expect(coverageBreakdown(row)).toEqual({ translated: 100, reviewed: 100, outdated: 0 });
    expect(coverageBreakdownLabel(row)).toBe('100% translated · 100% reviewed · 0% outdated');
  });

  it('reads zeros for a locale whose every cell is empty', () => {
    const row = coverage({ empty: 9 });
    expect(coverageBreakdown(row)).toEqual({ translated: 0, reviewed: 0, outdated: 0 });
    expect(coverageBreakdownLabel(row)).toBe('0% translated · 0% reviewed · 0% outdated');
  });

  it('has nothing stale in a locale that carries no cells at all', () => {
    // Nothing missing and nothing unapproved, on coveragePercent's own rule for an empty set --
    // but nothing outdated either, because `outdated` measures a fault and there are no cells to
    // be at fault.
    expect(coverageBreakdown(coverage({}))).toEqual({
      translated: 100,
      reviewed: 100,
      outdated: 0,
    });
  });

  it('rounds each share on the same rule the other percentages use', () => {
    // 2 of 3 non-empty, 1 of 3 reviewed, 1 of 3 outdated.
    const row = coverage({ reviewed: 1, outdated: 1, empty: 1 });
    expect(coverageBreakdown(row)).toEqual({ translated: 67, reviewed: 33, outdated: 33 });
  });
});

describe('coverageBreakdownLabel', () => {
  it('spells the tooltip in that order, with that separator and no others', () => {
    expect(
      coverageBreakdownLabel(coverage({ reviewed: 41, machine: 37, outdated: 6, empty: 16 })),
    ).toBe('84% translated · 41% reviewed · 6% outdated');
  });

  it('separates the three parts with a middle dot and puts translated first', () => {
    const label = coverageBreakdownLabel(
      coverage({ reviewed: 41, machine: 37, outdated: 6, empty: 16 }),
    );
    expect(label.split(' · ')).toEqual(['84% translated', '41% reviewed', '6% outdated']);
    // Not a comma, not a bullet, not an en dash: the design's separator is U+00B7.
    expect(label).toContain('\u00b7');
    expect(label).not.toMatch(/[,|\u2022\u2013]/);
  });
});

describe('fullyTranslatedLocales', () => {
  it('returns exactly the locales with no empty cells, sorted', () => {
    const byLocale = {
      tr: coverage({ reviewed: 3 }),
      de: coverage({ machine: 2, empty: 1 }),
      ar: coverage({ machine: 3 }),
      fr: coverage({ empty: 4 }),
    };
    expect(fullyTranslatedLocales(byLocale)).toEqual(['ar', 'tr']);
  });

  it('counts a locale nothing carries as fully translated, like coveragePercent does', () => {
    expect(fullyTranslatedLocales({ tr: coverage({}) })).toEqual(['tr']);
  });
});

describe('lowestCoverage', () => {
  it('orders ascending by coverage and breaks ties by locale code', () => {
    const byLocale = {
      tr: coverage({ reviewed: 1, empty: 1 }), // 50
      de: coverage({ reviewed: 1, empty: 1 }), // 50
      ar: coverage({ reviewed: 9, empty: 1 }), // 90
      fr: coverage({ empty: 4 }), // 0
    };
    expect(lowestCoverage(byLocale, 10)).toEqual([
      { locale: 'fr', percent: 0 },
      { locale: 'de', percent: 50 },
      { locale: 'tr', percent: 50 },
      { locale: 'ar', percent: 90 },
    ]);
  });

  it('caps the list at limit, keeping the worst', () => {
    const byLocale = {
      tr: coverage({ reviewed: 1, empty: 1 }), // 50
      ar: coverage({ reviewed: 9, empty: 1 }), // 90
      fr: coverage({ empty: 4 }), // 0
    };
    expect(lowestCoverage(byLocale, 2)).toEqual([
      { locale: 'fr', percent: 0 },
      { locale: 'tr', percent: 50 },
    ]);
    expect(lowestCoverage(byLocale, 0)).toEqual([]);
  });

  it('excludes fully covered locales, so the list can come back empty', () => {
    const byLocale = {
      tr: coverage({ reviewed: 4 }),
      de: coverage({ machine: 4 }), // still 100%: machine strings render
      ar: coverage({}),
    };
    expect(lowestCoverage(byLocale, 5)).toEqual([]);
  });
});
