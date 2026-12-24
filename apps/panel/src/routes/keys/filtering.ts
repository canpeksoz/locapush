/**
 * The grid's filter model, kept pure so the invariant the design's numbers rest
 * on can be tested without a DOM.
 *
 * The order matters. Search, tag and namespace narrow the key set; the status
 * chips are counted over THAT set; only then does the status filter narrow it
 * further. That is what makes the design's four chips sum to the number of keys
 * shown while no status is selected, and makes the selected chip's count equal
 * the number of rows once one is — see `docs/design-conflict-report.md` A5.
 */

import { brokenIcuQuoting, rollupStatus, type TranslationStatus } from '@locapush/shared';
import type { KeyRecord } from '@/lib/keys';

/** The segmented control's five positions; `all` is the absence of a filter. */
export type StatusFilter = 'all' | TargetStatusFilter;

/** The four buckets a key can be counted in — `source` is never one of them. */
export type TargetStatusFilter = 'empty' | 'machine' | 'outdated' | 'reviewed';

/** Left to right as the design's segmented control reads. */
export const TARGET_STATUS_FILTERS: readonly TargetStatusFilter[] = [
  'empty',
  'machine',
  'outdated',
  'reviewed',
];

export interface KeyFilters {
  search: string;
  status: StatusFilter;
  /** `null` is "any tag"; the design's button reads `Tag ▾` in that state. */
  tag: string | null;
  namespace: string | null;
  /**
   * Show only keys with a cell no engine in the chain could translate.
   *
   * NOT A SIXTH STATUS SEGMENT, and that is the reason it is a boolean of its
   * own. The four segments partition the keys on screen — their counts sum to
   * the number of rows, which is the invariant this file's header is about — and
   * unroutability is orthogonal to all of them: an unroutable cell is still
   * `empty` or `outdated`, and counting it in a fifth bucket would break the sum
   * the design's numbers rest on.
   */
  unroutable: boolean;
  /**
   * Show only keys carrying a string that will not render on the device.
   *
   * DERIVED, NOT STORED, and that is the whole design. `mtUnroutable` had to be
   * mirrored onto `KeyDoc` because `firestore.rules` denies clients every read of
   * `mtQueue`, so the browser could not otherwise know. That reason does not
   * apply here: the translation text IS the evidence, the panel already has
   * every key of the project in memory (the standing rule that a fully loaded
   * collection is queried with a single `where`), and `brokenIcuQuoting` is a
   * pure function of the string. So this costs no field, no write, no migration,
   * and it cannot go stale — `mtUnroutable` documents its own staleness
   * direction, and this has none.
   *
   * It also catches strings the import lane never saw. A person who types
   * `l'{name}` into the plural editor and saves past the red warning is found by
   * the same filter, which a flag written at import time would have missed.
   */
  unrenderable: boolean;
  /**
   * Show only keys with a cell whose last machine translation FAILED — `KeyDoc.mtFailed`.
   *
   * A boolean beside `unroutable` and not a status segment, for the same reason: a failed cell is
   * still `empty` or `outdated`, so it already sits in one of the four buckets, and a fifth would
   * break the sum the chips rest on. Added 2026-11-04 because "some keys translate and some do
   * not" had no answer on screen: the cells that did not were failed, and nothing said so.
   */
  failed: boolean;
}

export const DEFAULT_FILTERS: KeyFilters = {
  search: '',
  status: 'all',
  tag: null,
  namespace: null,
  unroutable: false,
  unrenderable: false,
  failed: false,
};

export function hasActiveFilters(filters: KeyFilters): boolean {
  return (
    filters.unrenderable ||
    filters.search.trim() !== '' ||
    filters.status !== 'all' ||
    filters.tag !== null ||
    filters.namespace !== null ||
    filters.unroutable ||
    filters.failed
  );
}

/**
 * The locales of one key that machine translation could not route, and still
 * cannot.
 *
 * TWO CONDITIONS, AND THE SECOND IS WHAT KEEPS THE MARK HONEST.
 * `KeyDoc.mtUnroutable` is written by the worker when a cell is given the
 * queue's terminal `unroutable` state, and cleared when a machine translation
 * lands in that locale — but a PERSON filling the cell by hand clears nothing,
 * because no worker run is involved. So a mark is read as spent unless the
 * locale is still a hole (`empty` or `outdated`, which is exactly what
 * `localesNeedingMachineTranslation` considers owed). Reading the status map
 * beside the mark costs nothing; a write per human edit, to a document the
 * worker is not otherwise touching, would cost one per keystroke's commit.
 *
 * Scoped to the locales given for the same reason the status chips are: the
 * screen's numbers must describe the columns the screen is showing.
 */
export function unroutableLocales(key: KeyRecord, locales: readonly string[]): string[] {
  return liveMarks(key, key.mtUnroutable, locales);
}

/**
 * The locales of one key whose last machine translation failed, and that are still holes.
 *
 * THE SAME TWO CONDITIONS AS `unroutableLocales`, through the same helper, because `mtFailed` has
 * the same lifetime: the worker clears a mark when a machine translation lands, and a person
 * filling the cell by hand clears nothing.
 */
export function failedLocales(key: KeyRecord, locales: readonly string[]): string[] {
  return liveMarks(key, key.mtFailed, locales);
}

/** A per-locale worker mark, read as spent unless that locale is still `empty` or `outdated`. */
function liveMarks(
  key: KeyRecord,
  marks: Record<string, string> | undefined,
  locales: readonly string[],
): string[] {
  if (marks === undefined) return [];
  return locales.filter((locale) => {
    if (marks[locale] === undefined) return false;
    const status = key.status[locale];
    return status === 'empty' || status === 'outdated';
  });
}

/** How many of these keys carry a live failure mark in these locales. */
export function countFailedKeys(keys: readonly KeyRecord[], locales: readonly string[]): number {
  return keys.filter((key) => failedLocales(key, locales).length > 0).length;
}

/** Every distinct failure reason on these keys, in the order met, for the button's tooltip. */
export function failedReasons(keys: readonly KeyRecord[], locales: readonly string[]): string[] {
  const reasons: string[] = [];
  for (const key of keys) {
    for (const locale of failedLocales(key, locales)) {
      const reason = key.mtFailed?.[locale];
      if (reason !== undefined && !reasons.includes(reason)) reasons.push(reason);
    }
  }
  return reasons;
}

/** Every distinct reason on the loaded keys, in the order met; the filter's tooltip prints them. */
export function unroutableReasons(
  keys: readonly KeyRecord[],
  locales: readonly string[],
): string[] {
  const reasons: string[] = [];
  for (const key of keys) {
    for (const locale of unroutableLocales(key, locales)) {
      const reason = key.mtUnroutable?.[locale];
      if (reason !== undefined && !reasons.includes(reason)) reasons.push(reason);
    }
  }
  return reasons;
}

/** How many of these keys have at least one cell nothing could translate. */
/**
 * The locales on this key whose text will not render as ICU.
 *
 * INCLUDES THE SOURCE LOCALE, deliberately and unlike `unroutableLocales`. A broken source string
 * is the worst case rather than an exempt one: every locale that falls back to it shows the key
 * name, so it is one cell that breaks 55 columns.
 *
 * The rule is `brokenIcuQuoting` in `@locapush/shared` — the SAME function the machine-translation gate
 * repairs on, the import preview warns on and the plural editor refuses on. Four lanes, one
 * implementation, which is what stops a string the grid calls fine from being one the worker would
 * have rewritten.
 */
export function unrenderableLocales(
  key: KeyRecord,
  locales: readonly string[],
  sourceLocale: string,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const locale of [sourceLocale, ...locales]) {
    if (seen.has(locale)) continue;
    seen.add(locale);
    const text = key.translations[locale];
    if (text !== undefined && brokenIcuQuoting(text)) out.push(locale);
  }
  return out;
}

export function countUnrenderableKeys(
  keys: readonly KeyRecord[],
  locales: readonly string[],
  sourceLocale: string,
): number {
  return keys.filter((key) => unrenderableLocales(key, locales, sourceLocale).length > 0).length;
}

export function countUnroutableKeys(
  keys: readonly KeyRecord[],
  locales: readonly string[],
): number {
  return keys.filter((key) => unroutableLocales(key, locales).length > 0).length;
}

/**
 * Name, description and the text of every locale on screen.
 *
 * The source column is on screen too, so the locales searched are the source
 * locale plus the visible targets: typing the English string has to find the
 * row, or "Search keys and translations" is a lie about the column the user is
 * looking at.
 */
export function matchesSearch(
  key: KeyRecord,
  searchedLocales: readonly string[],
  needle: string,
): boolean {
  const trimmed = needle.trim().toLowerCase();
  if (trimmed === '') return true;
  if (key.name.toLowerCase().includes(trimmed)) return true;
  if (key.description.toLowerCase().includes(trimmed)) return true;
  for (const locale of searchedLocales) {
    const text = key.translations[locale];
    if (text !== undefined && text.toLowerCase().includes(trimmed)) return true;
  }
  return false;
}

/**
 * Everything except the status filter — the set the status chips count over.
 *
 * The unroutable filter belongs HERE and not beside the status filter, even
 * though both narrow rows: the chips are counted over what this returns, so a
 * filter applied after it would leave four counts describing keys that are no
 * longer on screen.
 *
 * TWO LOCALE LISTS, because the two questions are asked of different columns.
 * The search reads every column the user can see, source included — typing the
 * English string has to find the row. Unroutability is a property of TARGETS
 * only; the source locale is never machine-translated and can never carry a
 * mark.
 */
export function filterByFacets(
  keys: readonly KeyRecord[],
  filters: KeyFilters,
  searchedLocales: readonly string[],
  targetLocales: readonly string[],
  sourceLocale: string,
): KeyRecord[] {
  return keys.filter((key) => {
    if (filters.tag !== null && !key.tags.includes(filters.tag)) return false;
    if (filters.namespace !== null && key.namespace !== filters.namespace) return false;
    if (filters.unroutable && unroutableLocales(key, targetLocales).length === 0) return false;
    if (filters.failed && failedLocales(key, targetLocales).length === 0) return false;
    if (
      filters.unrenderable &&
      unrenderableLocales(key, targetLocales, sourceLocale).length === 0
    ) {
      return false;
    }
    return matchesSearch(key, searchedLocales, filters.search);
  });
}

export interface RollupScope {
  sourceLocale: string;
  /** The target locales the grid is showing; the rollup is over exactly these. */
  visibleLocales: readonly string[];
}

/**
 * The status filter, applied with the same rollup the chips are counted with —
 * one function, so a key can never be filtered into a bucket it was not counted
 * in.
 */
export function filterByStatus(
  keys: readonly KeyRecord[],
  status: StatusFilter,
  scope: RollupScope,
): KeyRecord[] {
  if (status === 'all') return [...keys];
  return keys.filter((key) => rollupStatus(key, scope) === status);
}

/** The rolled-up status of one key, for the row tint and for tests. */
export function keyRollupStatus(key: KeyRecord, scope: RollupScope): TranslationStatus {
  return rollupStatus(key, scope);
}

/** Every tag on any loaded key, sorted, so the menu is built from the data. */
export function collectTags(keys: readonly KeyRecord[]): string[] {
  const tags = new Set<string>();
  for (const key of keys) {
    for (const tag of key.tags) tags.add(tag);
  }
  return [...tags].sort((a, b) => a.localeCompare(b));
}

/** Every namespace on any loaded key, sorted. */
export function collectNamespaces(keys: readonly KeyRecord[]): string[] {
  const namespaces = new Set<string>();
  for (const key of keys) {
    if (key.namespace !== '') namespaces.add(key.namespace);
  }
  return [...namespaces].sort((a, b) => a.localeCompare(b));
}

/** One entry of the new-key row's namespace popover: the prefix and what lives under it. */
export interface NamespacePrefix {
  /** Dot-terminated, e.g. `app.home.` — what typing it would commit to. */
  prefix: string;
  keyCount: number;
}

/**
 * Every dot-terminated prefix the loaded keys form, with the number of keys under
 * each.
 *
 * This is deliberately NOT `namespaceOf`. That function answers "which namespace
 * does this key belong to" — the first segment, which is the field the grid
 * filters on — while the popover in `2b` lists `app.stats.` and `screens.stats.`,
 * i.e. every path a new key could be filed under. `app.home.title` therefore
 * contributes both `app.` and `app.home.`.
 */
export function collectNamespacePrefixes(keys: readonly KeyRecord[]): NamespacePrefix[] {
  const counts = new Map<string, number>();
  for (const key of keys) {
    for (let i = 0; i < key.name.length; i += 1) {
      if (key.name[i] !== '.') continue;
      const prefix = key.name.slice(0, i + 1);
      counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([prefix, keyCount]) => ({ prefix, keyCount }))
    .sort((a, b) => b.keyCount - a.keyCount || a.prefix.localeCompare(b.prefix));
}

/**
 * The prefixes worth offering for what has been typed so far.
 *
 * Substring rather than "starts with", because the useful suggestion for a
 * half-typed `app.stats.` is often `screens.stats.` — the same leaf under another
 * root, which a prefix match would never surface. An exact prefix of what has
 * been typed sorts first so the obvious completion stays on top.
 */
export function matchNamespacePrefixes(
  prefixes: readonly NamespacePrefix[],
  typed: string,
): NamespacePrefix[] {
  const needle = typed.trim().toLowerCase();
  if (needle === '') return [...prefixes];
  const matched = prefixes.filter((entry) => entry.prefix.toLowerCase().includes(needle));
  return matched.sort((a, b) => {
    const aStarts = needle.startsWith(a.prefix.toLowerCase()) ? 0 : 1;
    const bStarts = needle.startsWith(b.prefix.toLowerCase()) ? 0 : 1;
    return aStarts - bStarts || b.keyCount - a.keyCount || a.prefix.localeCompare(b.prefix);
  });
}
