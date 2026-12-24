import { describe, expect, it } from 'vitest';

import type { KeyState, TranslationStatus } from '../src/status';
import {
  BUNDLE_CACHE_CONTROL,
  BUNDLE_HASH_LENGTH,
  MANIFEST_CACHE_CONTROL,
  localeBundlePath,
  localeBundleRelativePath,
  localesWithNothingToShip,
  manifestPath,
  shipsString,
} from '../src/bundle';

describe('bundle paths', () => {
  it('puts one manifest per project at the bundle root', () => {
    expect(manifestPath('proj1')).toBe('bundles/proj1/manifest.json');
  });

  it('puts every locale file under its version', () => {
    expect(localeBundlePath('proj1', 12, 'tr')).toBe('bundles/proj1/12/tr.json');
  });

  it('states manifest entries relative to the bundle root', () => {
    expect(localeBundleRelativePath(12, 'tr')).toBe('12/tr.json');
    expect(localeBundlePath('proj1', 12, 'tr')).toBe(
      `bundles/proj1/${localeBundleRelativePath(12, 'tr')}`,
    );
  });
});

describe('cache control', () => {
  it('caches the mutable manifest briefly and the immutable locale files forever', () => {
    expect(MANIFEST_CACHE_CONTROL).toBe('public, max-age=60');
    expect(BUNDLE_CACHE_CONTROL).toBe('public, max-age=31536000, immutable');
    expect(BUNDLE_HASH_LENGTH).toBe(8);
  });
});

/**
 * The `what a key ships` block below moved here from `functions/test/publish/bundle-build.test.ts`
 * on 2026-09-15, unchanged, when `shipsString` moved out of the publisher and into this module so
 * the Publish screen's "N of M locales" row could ask the same function. Same assertions, same
 * fixtures; only the import path and the fixture's type moved.
 */
function key(
  translations: Record<string, string>,
  status: Record<string, TranslationStatus>,
): KeyState {
  return { translations, status };
}

describe('what a key ships', () => {
  const cases: { name: string; status: TranslationStatus; text: string; ships: boolean }[] = [
    { name: 'reviewed', status: 'reviewed', text: 'Merhaba', ships: true },
    { name: 'machine', status: 'machine', text: 'Merhaba', ships: true },
    { name: 'outdated', status: 'outdated', text: 'Merhaba', ships: true },
    { name: 'empty', status: 'empty', text: '', ships: false },
    // The rule is about what renders: a status that claims a translation over a
    // blank string would put an empty box on screen, which is the outcome the
    // omission rule exists to prevent.
    { name: 'reviewed but blank', status: 'reviewed', text: '', ships: false },
  ];

  for (const entry of cases) {
    it(`${entry.ships ? 'ships' : 'omits'} a ${entry.name} target`, () => {
      const subject = key({ tr: entry.text }, { tr: entry.status });
      expect(shipsString(subject, 'tr', 'en')).toBe(entry.ships);
    });
  }

  it('omits an `empty` status even when a stale string is still stored beside it', () => {
    // Without this case the `empty` branch is not measurable: every well-formed
    // `empty` cell also holds a blank string, so the blank-string check alone
    // would produce the same answer and deleting the status check would go
    // unnoticed. Measured: removing `status === 'empty'` turns ONLY this red.
    const subject = key({ tr: 'eski çeviri' }, { tr: 'empty' });
    expect(shipsString(subject, 'tr', 'en')).toBe(false);
  });

  it('omits a locale the key does not carry at all', () => {
    expect(shipsString(key({}, {}), 'tr', 'en')).toBe(false);
  });

  it('ships the source locale, whose status is `source`', () => {
    const subject = key({ en: 'Hello' }, { en: 'source' });
    expect(shipsString(subject, 'en', 'en')).toBe(true);
  });

  it('omits a `source` status found on a locale that is not the source locale', () => {
    // Malformed, and read the same way `rollup.ts` and `coverage.ts` read it.
    const subject = key({ tr: 'Merhaba' }, { tr: 'source' });
    expect(shipsString(subject, 'tr', 'en')).toBe(false);
  });
});

/**
 * The locales a publish would leave out, asked from the panel's end.
 *
 * The publisher decides this over the rendered `strings` object
 * (`functions/src/publish/bundle-build.ts`, rule 3) and the Publish screen has to say it BEFORE the
 * button is pressed, out of the keys it already holds. `bundle-build.test.ts` asserts that the two
 * answers agree over the same keys; these are the cases of this half.
 */
describe('the target locales a bundle would omit', () => {
  const project = { sourceLocale: 'en', locales: ['tr', 'nb'] };

  it('names a target no key ships a string in, and only that one', () => {
    const keys = [key({ en: 'Hello', tr: 'Merhaba' }, { en: 'source', tr: 'reviewed' })];
    expect(localesWithNothingToShip(keys, project)).toEqual(['nb']);
  });

  it('names nothing once every target carries one string, however few', () => {
    // One key of two is enough: the rule is "anything at all", not a coverage threshold.
    const keys = [
      key({ en: 'Hello', tr: 'Merhaba' }, { en: 'source', tr: 'reviewed' }),
      key({ en: 'Bye', nb: 'Ha det' }, { en: 'source', nb: 'machine' }),
    ];
    expect(localesWithNothingToShip(keys, project)).toEqual([]);
  });

  it('asks `shipsString`, so a blank string under a reviewed status still ships nothing', () => {
    // The disagreement a status-bucket count would produce: this locale reads as translated in
    // every coverage figure on the screen and puts not one byte into a locale file.
    const keys = [key({ en: 'Hello', nb: '' }, { en: 'source', nb: 'reviewed' })];
    expect(localesWithNothingToShip(keys, project)).toEqual(['tr', 'nb']);
  });

  it('never names the source locale, even when the project lists it as a target', () => {
    // It is the end of every fallback chain and always ships, empty or not.
    const keys = [key({}, {})];
    expect(localesWithNothingToShip(keys, { sourceLocale: 'en', locales: ['en', 'tr'] })).toEqual([
      'tr',
    ]);
  });

  it('keeps the project’s own order and says nothing about a project with no keys', () => {
    expect(localesWithNothingToShip([], { sourceLocale: 'en', locales: ['nb', 'tr'] })).toEqual([
      'nb',
      'tr',
    ]);
  });
});
