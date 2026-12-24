/**
 * Translation coverage over a set of keys.
 *
 * THE DEFINITION, fixed by the product owner and stated here because this is where it is
 * computed: coverage is the share of target cells that are **non-empty** — reviewed, machine or
 * outdated — that is, the cells that will ship a translation instead of falling back to the
 * source locale.
 *
 * Why that, and not the share a human has approved: only an `empty` cell is omitted from a
 * published bundle, so only an `empty` cell falls back. A `machine` or an `outdated` string is
 * written into the locale file, downloaded by the app and rendered on screen — the user reads it.
 * It may read badly, or be out of step with a source string that has since changed, but it is what
 * the app shows, so it is not a hole. A locale whose every string is machine-translated therefore
 * stands at 100% coverage. How much of it a human has signed off is a different, stricter question,
 * and {@link reviewedPercent} is where it gets asked.
 *
 * `(total - empty) / total` is that definition written out, and it is what {@link coveragePercent}
 * computes.
 *
 * Pure like the status module: no clocks, no Firestore, no mutation of its inputs. Coverage is
 * counted per locale over keys the caller has already loaded, which is why every screen inside a
 * project computes it live; only the projects list and the release history, which never load the
 * keys, read the snapshot stored on a release document.
 */

import type { KeyState, TranslationStatus } from './status';

/** How one locale stands across a set of keys. */
export interface LocaleCoverage {
  reviewed: number;
  machine: number;
  outdated: number;
  empty: number;
  /** Every key that carries this locale, i.e. the sum of the four above. */
  total: number;
}

export interface CoverageByLocaleInput {
  sourceLocale: string;
  /** The locales to report on; the source locale is ignored if it appears here. */
  locales: readonly string[];
}

/** One row of the panel's "Lowest coverage" list. */
export interface LowestCoverageEntry {
  locale: string;
  percent: number;
}

/** A zeroed row, so a locale nothing carries still gets an entry rather than being absent. */
function emptyCoverage(): LocaleCoverage {
  return { reviewed: 0, machine: 0, outdated: 0, empty: 0, total: 0 };
}

/**
 * The bucket one key falls into for one target locale: the stored status, or nothing when the key
 * does not carry the locale at all. A stored `source` status on a locale that is not the project's
 * source locale is a malformed document, and is read as `empty` — the app would fall back, which
 * is what `empty` means.
 */
function targetBucket(state: KeyState, locale: string): keyof LocaleCoverage | undefined {
  const status: TranslationStatus | undefined = state.status[locale];
  if (status === undefined) return undefined;
  if (status === 'source') return 'empty';
  return status;
}

/**
 * One entry per requested locale, counting each key's status for that locale; the source locale is
 * never counted, because it is the yardstick rather than one of the things being measured, and a
 * key that does not carry a locale adds nothing to that locale's `total`.
 */
export function coverageByLocale(
  keys: readonly KeyState[],
  input: CoverageByLocaleInput,
): Record<string, LocaleCoverage> {
  const byLocale: Record<string, LocaleCoverage> = {};
  for (const locale of input.locales) {
    if (locale === input.sourceLocale) continue;
    byLocale[locale] = emptyCoverage();
  }

  for (const key of keys) {
    for (const locale of Object.keys(byLocale)) {
      const coverage = byLocale[locale];
      if (coverage === undefined) continue;
      const bucket = targetBucket(key, locale);
      if (bucket === undefined) continue;
      coverage[bucket] += 1;
      coverage.total += 1;
    }
  }
  return byLocale;
}

/** Percentages are integers, so the panel never renders a fraction of a percent. */
function percent(part: number, total: number): number {
  if (total === 0) return 100;
  return Math.round((part / total) * 100);
}

/**
 * The fraction of keys that will actually RENDER in this locale: `(total - empty) / total`.
 *
 * Only an `empty` string is left out of the published bundle and falls back to the source locale.
 * A `machine` or an `outdated` string still ships and still renders, so neither counts against
 * coverage — a locale whose every string is machine-translated is at 100%. An empty project is
 * 100% too: nothing is missing when there is nothing to miss. Use {@link reviewedPercent} for the
 * stricter question of how much a human has approved.
 */
export function coveragePercent(coverage: LocaleCoverage): number {
  return percent(coverage.total - coverage.empty, coverage.total);
}

/** The stricter measure: only human-reviewed strings count, on the same rounding rule. */
export function reviewedPercent(coverage: LocaleCoverage): number {
  return percent(coverage.reviewed, coverage.total);
}

/** The three shares the locale column header's tooltip names, each an integer percentage. */
export interface CoverageBreakdown {
  /** The non-empty share: coverage itself, the same number {@link coveragePercent} returns. */
  translated: number;
  /** The human-approved share, the same number {@link reviewedPercent} returns. */
  reviewed: number;
  /** The share whose source string changed after the translation was written. */
  outdated: number;
}

/**
 * Coverage split three ways for the grid column header's tooltip: what ships, what a human
 * approved, and what has gone stale.
 *
 * `translated` is deliberately the same number the header already displays, and deliberately
 * {@link coveragePercent} itself rather than a re-derivation of it — the tooltip explains the
 * percentage beside it, and a fourth measure that drifted from the third would be worse than no
 * tooltip at all. The three shares do not sum to 100 and are not meant to: `reviewed` and
 * `outdated` are both subsets of `translated`.
 *
 * A locale nothing carries reads `100 / 100 / 0`. The two measures of a good thing answer "nothing
 * is missing, nothing is unapproved", which is the rule {@link coveragePercent} already applies to
 * an empty project; `outdated` is the one measure of a bad thing, so its answer over an empty set
 * is 0 rather than 100 — a locale with no cells has nothing stale in it.
 */
export function coverageBreakdown(coverage: LocaleCoverage): CoverageBreakdown {
  return {
    translated: coveragePercent(coverage),
    reviewed: reviewedPercent(coverage),
    outdated: coverage.total === 0 ? 0 : percent(coverage.outdated, coverage.total),
  };
}

/**
 * `84% translated · 41% reviewed · 6% outdated` — the tooltip's exact wording, order and
 * separator, in one place so the header cannot spell it a second way.
 */
export function coverageBreakdownLabel(coverage: LocaleCoverage): string {
  const { translated, reviewed, outdated } = coverageBreakdown(coverage);
  return `${String(translated)}% translated · ${String(reviewed)}% reviewed · ${String(outdated)}% outdated`;
}

/**
 * The locales with no holes at all, sorted by code, so the publish card can say "41 of 55 locales
 * fully translated".
 *
 * "Fully translated" means **100% non-empty**: every target cell ships a string and not one of
 * them falls back to the source locale. That is exactly what `empty === 0` already tests, and
 * exactly the input {@link coveragePercent} returns 100 for — the two agree by construction rather
 * than by coincidence. It says nothing about quality: a locale whose strings are all machine
 * output is fully translated and 0% reviewed at the same time.
 */
export function fullyTranslatedLocales(byLocale: Record<string, LocaleCoverage>): string[] {
  return Object.keys(byLocale)
    .filter((locale) => byLocale[locale]?.empty === 0)
    .sort();
}

/**
 * The worst-covered locales, ascending, ties broken by locale code so the order never wobbles
 * between renders. A locale at 100% is excluded: the list is called "Lowest coverage" and a fully
 * covered locale does not belong in it, which is also why the list can come back shorter than
 * `limit` — or empty.
 */
export function lowestCoverage(
  byLocale: Record<string, LocaleCoverage>,
  limit: number,
): LowestCoverageEntry[] {
  if (limit <= 0) return [];
  const entries: LowestCoverageEntry[] = [];
  for (const locale of Object.keys(byLocale)) {
    const coverage = byLocale[locale];
    if (coverage === undefined) continue;
    const value = coveragePercent(coverage);
    if (value >= 100) continue;
    entries.push({ locale, percent: value });
  }
  entries.sort((a, b) =>
    a.percent === b.percent ? a.locale.localeCompare(b.locale) : a.percent - b.percent,
  );
  return entries.slice(0, Math.trunc(limit));
}
