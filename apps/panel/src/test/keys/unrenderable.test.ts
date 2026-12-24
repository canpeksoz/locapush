/**
 * The "won't render" filter — the way back to a string an import only warned about.
 *
 * WHAT THIS IS FOR. The import preview's warning lives in the PLAN, and `lib/import/commit.ts`
 * persists nothing about it: measured 2026-09-12, it has no reference to any warning field. So the
 * moment the dialog closes the warning is gone, and a warning nobody can find again is a warning
 * nobody acts on.
 *
 * WHY IT IS DERIVED AND NOT A STORED MIRROR. `KeyDoc.mtUnroutable` exists because
 * `firestore.rules` denies clients every read of `mtQueue`, so the browser has no other way to
 * learn that state. That reason does not apply here: the translation text IS the evidence, the
 * panel already holds every key of the project (the standing rule that a fully loaded collection
 * is queried with a single `where`), and `brokenIcuQuoting` is a pure function of the string. No
 * field, no write, no migration, and — unlike `mtUnroutable`, which documents its own staleness
 * direction — nothing that can go stale.
 */
import { describe, expect, it } from 'vitest';
import type { KeyRecord } from '@/lib/keys';
import {
  DEFAULT_FILTERS,
  countUnrenderableKeys,
  filterByFacets,
  hasActiveFilters,
  unrenderableLocales,
} from '@/routes/keys/filtering';

const TARGETS = ['tr', 'fr'];
const SOURCE = 'en';

function keyWith(id: string, translations: Record<string, string>): KeyRecord {
  return {
    id,
    name: id,
    namespace: 'app',
    description: '',
    tags: [],
    type: 'plural',
    placeholders: [],
    translations,
    status: Object.fromEntries(
      Object.keys(translations).map((locale) => [locale, locale === SOURCE ? 'source' : 'machine']),
    ),
    dirty: false,
    updatedBy: 'uid',
  };
}

const BROKEN = "{count, plural, one{l'{name} #} other{l'{name} #}}";
const SOUND = '{count, plural, one{# item} other{# items}}';

describe('unrenderableLocales', () => {
  it('finds a target whose apostrophes stop it rendering', () => {
    const key = keyWith('app.items', { en: SOUND, tr: SOUND, fr: BROKEN });
    expect(unrenderableLocales(key, TARGETS, SOURCE)).toEqual(['fr']);
  });

  it('INCLUDES THE SOURCE, where the damage is worst', () => {
    // One broken source cell breaks every locale that falls back to it, so it is
    // the opposite of an exempt case. `unroutableLocales` excludes the source;
    // this deliberately does not, and that difference is the test.
    const key = keyWith('app.items', { en: BROKEN, tr: '', fr: '' });
    expect(unrenderableLocales(key, TARGETS, SOURCE)).toEqual(['en']);
  });

  it('reports the source once even though it is prepended to the target list', () => {
    const key = keyWith('app.items', { en: BROKEN });
    expect(unrenderableLocales(key, ['en', 'tr'], SOURCE)).toEqual(['en']);
  });

  it('says nothing about an apostrophe in plain text', () => {
    // Rendered by simple substitution on the device, never by MessageFormat.
    const key = keyWith('app.welcome', { en: 'Welcome to {app}', fr: "Bienvenue dans l'{app}" });
    expect(unrenderableLocales(key, TARGETS, SOURCE)).toEqual([]);
  });

  it('says nothing about the correct escaping', () => {
    const key = keyWith('app.items', {
      en: SOUND,
      fr: "{count, plural, one{l''{name} #} many{l''{name} #} other{l''{name} #}}",
    });
    expect(unrenderableLocales(key, TARGETS, SOURCE)).toEqual([]);
  });
});

describe('the filter', () => {
  const broken = keyWith('app.items', { en: SOUND, fr: BROKEN });
  const sound = keyWith('app.other', { en: SOUND, fr: SOUND });

  it('keeps only the keys that carry one', () => {
    const filtered = filterByFacets(
      [broken, sound],
      { ...DEFAULT_FILTERS, unrenderable: true },
      [SOURCE, ...TARGETS],
      TARGETS,
      SOURCE,
    );
    expect(filtered.map((key) => key.id)).toEqual(['app.items']);
  });

  it('is off by default and changes nothing when off', () => {
    expect(DEFAULT_FILTERS.unrenderable).toBe(false);
    const filtered = filterByFacets(
      [broken, sound],
      DEFAULT_FILTERS,
      [SOURCE, ...TARGETS],
      TARGETS,
      SOURCE,
    );
    expect(filtered).toHaveLength(2);
  });

  it('counts as an active filter, so the "clear filters" affordance appears', () => {
    expect(hasActiveFilters({ ...DEFAULT_FILTERS, unrenderable: true })).toBe(true);
    expect(hasActiveFilters(DEFAULT_FILTERS)).toBe(false);
  });

  it('counts over the keys given, which is what the button number means', () => {
    expect(countUnrenderableKeys([broken, sound], TARGETS, SOURCE)).toBe(1);
    expect(countUnrenderableKeys([sound], TARGETS, SOURCE)).toBe(0);
  });

  it('FINDS A HAND-TYPED ONE, which a flag written at import time would miss', () => {
    // The reason this is derived rather than stored, as a test rather than as a
    // comment: a person who types the apostrophe into the plural editor and saves
    // past the red warning never went through an import at all.
    const typed = keyWith('app.typed', { en: SOUND, tr: BROKEN });
    expect(countUnrenderableKeys([typed], TARGETS, SOURCE)).toBe(1);
  });
});
