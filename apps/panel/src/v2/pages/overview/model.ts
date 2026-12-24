/**
 * Pure numbers for the Overview page and the Languages table, computed from the keys the page has
 * already loaded. "Translated" is the publisher's own rule (`shipsString`), so the percentage is
 * what an app would actually receive, not what a status map claims.
 *
 * Item 3: a DEPRECATED key is left out of every progress number (it still ships, but nobody is
 * meant to translate or review it). It still counts as an unpublished change, because a publish
 * still carries it.
 */

import {
  mtCredentialState,
  resolveMtProviderChain,
  shipsString,
  type MtProvider,
  type ProjectDoc,
} from '@locapush/shared';
import { withoutDeprecated, type KeyRecord } from '@/lib/keys';
import { failedLocales, unroutableLocales } from '@/routes/keys/filtering';
import { chainReadiness, type MtChainReadiness } from '@/routes/settings/mt-readiness';

export interface LocaleStats {
  locale: string;
  /** Keys that ship a string in this locale. */
  translated: number;
  /** Auto translated or source-changed cells: shipping, but a person has not approved them. */
  toReview: number;
  reviewed: number;
  /** Keys with nothing to ship in this locale. */
  missing: number;
  /** Cells the auto translation could not do and that are still holes (live `mtUnroutable` / `mtFailed`). */
  attention: number;
  total: number;
}

/** Target locales only; the source locale is the yardstick. */
export function targetLocales(project: Pick<ProjectDoc, 'locales' | 'sourceLocale'>): string[] {
  return project.locales.filter((locale) => locale !== project.sourceLocale);
}

export function localeStats(
  keys: readonly KeyRecord[],
  project: Pick<ProjectDoc, 'locales' | 'sourceLocale'>,
): LocaleStats[] {
  const live = withoutDeprecated(keys);
  return targetLocales(project).map((locale) => {
    const stats: LocaleStats = {
      locale,
      translated: 0,
      toReview: 0,
      reviewed: 0,
      missing: 0,
      attention: 0,
      total: live.length,
    };
    for (const key of live) {
      const ships = shipsString(key, locale, project.sourceLocale);
      const status = key.status[locale];
      if (ships) {
        stats.translated += 1;
        if (status === 'reviewed') stats.reviewed += 1;
        else stats.toReview += 1;
      } else {
        stats.missing += 1;
      }
      // A worker mark is spent once the cell holds text (a person or an import filled it):
      // the same `liveMarks` rule the grid reads, so the two screens cannot disagree.
      if (unroutableLocales(key, [locale]).length > 0 || failedLocales(key, [locale]).length > 0) {
        stats.attention += 1;
      }
    }
    return stats;
  });
}

export interface ProjectTotals {
  cells: number;
  translated: number;
  reviewed: number;
  missing: number;
  attention: number;
  /** Keys changed since the last publish (`dirty`), the header's unit. */
  unpublished: number;
  pluralKeys: number;
}

export function projectTotals(
  keys: readonly KeyRecord[],
  stats: readonly LocaleStats[],
): ProjectTotals {
  const totals: ProjectTotals = {
    cells: 0,
    translated: 0,
    reviewed: 0,
    missing: 0,
    attention: 0,
    unpublished: keys.filter((key) => key.dirty).length,
    pluralKeys: withoutDeprecated(keys).filter((key) => key.type === 'plural').length,
  };
  for (const row of stats) {
    totals.cells += row.total;
    totals.translated += row.translated;
    totals.reviewed += row.reviewed;
    totals.missing += row.missing;
    totals.attention += row.attention;
  }
  return totals;
}

/**
 * The project's engine chain as the worker resolves it, plus what this build knows of each.
 *
 * `ownKeys` (BYO key, option B) names the engines this project brought its own key for: the worker
 * uses that key, so the engine is `configured` whatever this deploy's secrets say.
 */
export function engineReadiness(
  project: Pick<ProjectDoc, 'mtProviderChain'>,
  ownKeys: ReadonlySet<MtProvider> = new Set(),
): {
  chain: readonly MtProvider[];
  readiness: MtChainReadiness;
} {
  const chain = resolveMtProviderChain({ projectChain: project.mtProviderChain });
  return {
    chain,
    readiness: chainReadiness(chain, (provider) =>
      ownKeys.has(provider) ? 'configured' : mtCredentialState(provider),
    ),
  };
}

/** How many translations removing `locale` deletes: keys holding any text in it, and reviewed ones. */
export function removalImpact(
  keys: readonly KeyRecord[],
  locale: string,
): { translations: number; reviewed: number } {
  let translations = 0;
  let reviewed = 0;
  for (const key of keys) {
    const text = key.translations[locale];
    if (typeof text === 'string' && text.trim() !== '') {
      translations += 1;
      if (key.status[locale] === 'reviewed') reviewed += 1;
    }
  }
  return { translations, reviewed };
}
