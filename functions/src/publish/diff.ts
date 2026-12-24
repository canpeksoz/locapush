/**
 * `ReleaseDiff`: how one release differs from the one before it.
 *
 * WHERE "THE PREVIOUS STATE" COMES FROM, AND WHY. It is read back out of
 * Storage -- the locale files the CURRENT manifest names -- not out of a stored
 * snapshot and not out of the keys collection. Three reasons, in the order they
 * decided it:
 *
 *   1. The diff is a claim about what SHIPPED, so it has to be measured against
 *      what shipped. The published bundles are that artefact. A snapshot would
 *      be a second recording of it, and the two could disagree -- and when they
 *      did, the bundle would be right and the snapshot would be the thing on
 *      screen.
 *   2. There is nowhere to put a snapshot. `ReleaseDoc` has no field for one
 *      (and this lane may not add one), and a per-release copy of every string
 *      in Storage would double the bucket for a number the release history
 *      shows once.
 *   3. It makes rollback fall out with no special case. A rollback's "previous"
 *      is the same thing -- the files the manifest currently names -- and its
 *      "next" is the copied-forward content, so `v16 · rollback to v11` gets a
 *      diff describing v15 -> v16, which is the change the apps will actually
 *      experience.
 *
 * The cost is one read per locale of the previous version, against one write
 * per locale of the new one: the same order of work the publish already does.
 *
 * THE UNIT IS KEYS, NOT CELLS. `KeyDoc.dirty` and the panel's "23 unpublished
 * changes" count keys touched (design-conflict report A3), and a release diff
 * that counted cells would show a number several times larger for the same
 * publish, right next to it. So editing eight locales of one key is one
 * `changed`, exactly as it is one unpublished change.
 */

import type { ReleaseDiff } from '@locapush/shared';

/** Locale code to that locale's `strings` map, as a published bundle carries it. */
export type LocaleStrings = ReadonlyMap<string, Readonly<Record<string, string>>>;

/**
 * Every key name that appears in any locale, and what each locale holds for it.
 *
 * A key absent from a locale is absent from its inner map rather than present
 * as `''`: absence is exactly what a bundle records (see `bundle-build.ts`
 * rule 1), and collapsing it to an empty string would make "this locale lost
 * its translation" indistinguishable from "this locale never had one".
 *
 * Exported for `dirty.ts`, which asks the same question of the same artefact --
 * "what did this key ship?" -- to decide which keys a rollback leaves
 * unpublished. One definition, so the release diff and the dirty count can
 * never disagree about what a bundle said.
 */
export function stringsByKey(bundles: LocaleStrings): Map<string, Map<string, string>> {
  const keys = new Map<string, Map<string, string>>();
  for (const [locale, strings] of bundles) {
    for (const [name, text] of Object.entries(strings)) {
      let perLocale = keys.get(name);
      if (perLocale === undefined) {
        perLocale = new Map<string, string>();
        keys.set(name, perLocale);
      }
      perLocale.set(locale, text);
    }
  }
  return keys;
}

/**
 * Two locale maps for one key are the same only if they agree locale for locale.
 *
 * Exported for the same reason as {@link stringsByKey}: `dirty.ts` compares a
 * key's current strings against the ones a rollback is restoring, and "these two
 * shipped states are identical" must mean one thing in this codebase.
 */
export function sameAcrossLocales(
  before: Map<string, string>,
  after: Map<string, string>,
): boolean {
  if (before.size !== after.size) return false;
  for (const [locale, text] of before) {
    if (after.get(locale) !== text) return false;
  }
  return true;
}

/**
 * `added` / `changed` / `removed`, counted over keys.
 *
 * A key counts as `changed` when any locale's string changed AND when a locale
 * gained or lost the key -- a translation that went from a real string to
 * `empty` is dropped from that locale's file, which is a change to what the app
 * renders (it now falls back), so it belongs in the count rather than outside
 * it. A key is `removed` only when it is gone from every locale, which is what
 * deleting the key does.
 */
export function computeReleaseDiff(previous: LocaleStrings, next: LocaleStrings): ReleaseDiff {
  const before = stringsByKey(previous);
  const after = stringsByKey(next);

  let added = 0;
  let changed = 0;
  let removed = 0;

  for (const [name, afterLocales] of after) {
    const beforeLocales = before.get(name);
    if (beforeLocales === undefined) {
      added += 1;
    } else if (!sameAcrossLocales(beforeLocales, afterLocales)) {
      changed += 1;
    }
  }
  for (const name of before.keys()) {
    if (!after.has(name)) removed += 1;
  }

  return { added, changed, removed };
}
