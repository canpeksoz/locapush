/**
 * The one row model every export format shares.
 *
 * XLSX and CSV are literally this rectangle; JSON and ARB are the same cells
 * addressed by locale. Writing it once is what makes the four formats agree,
 * and it is also the shape the importer's automatic column mapping recognises
 * — which is why a locale's column header is its **code** (`tr`), not its
 * English name. `Turkish` would be a header the importer maps to nothing, so a
 * translator's round trip would silently drop the column.
 */

import type { TranslationStatus } from '@locapush/shared';
import { withoutDeprecated, type KeyRecord } from '@/lib/keys';

export const KEY_HEADER = 'Key';
export const DESCRIPTION_HEADER = 'Description';

/** `tr status`, beside the `tr` column. */
export function statusHeader(locale: string): string {
  return `${locale} status`;
}

export interface BuildRowsInput {
  keys: readonly KeyRecord[];
  sourceLocale: string;
  /** The locale columns, in the order they should appear. */
  locales: readonly string[];
  includeDescription: boolean;
  includeStatus: boolean;
  /**
   * Item 3: keep deprecated keys in the file. ABSENT MEANS FALSE, so every caller that does not
   * ask (the old screen's dialog included) exports live keys only. The published bundle is a
   * different matter: it carries deprecated keys whatever this says.
   */
  includeDeprecated?: boolean;
}

/** The keys an export writes: every key, or only live ones unless `includeDeprecated` is set. */
export function exportableKeys<T extends { deprecated?: boolean | undefined }>(
  keys: readonly T[],
  includeDeprecated: boolean | undefined,
): readonly T[] {
  return includeDeprecated === true ? keys : withoutDeprecated(keys);
}

/**
 * The locale columns, source first.
 *
 * The caller passes the columns it wants — the grid's visible locales, or the
 * project's whole set — and those already begin with the source locale in every
 * path the dialog takes. This is the guard for the one that does not: an export
 * with no source column is unusable, because a translator has nothing to
 * translate from and the importer has nothing to compare against.
 */
export function exportColumnLocales(
  sourceLocale: string,
  locales: readonly string[],
): readonly string[] {
  return locales.includes(sourceLocale) ? locales : [sourceLocale, ...locales];
}

/**
 * A cell's stored status, with the absent case named.
 *
 * A status map that has no entry for a locale reads as `empty` everywhere else
 * in the app (the shared rollup does the same), so it reads as `empty` here.
 */
export function cellStatus(key: KeyRecord, locale: string): TranslationStatus {
  return key.status[locale] ?? 'empty';
}

/**
 * The text of a cell that is worth shipping, or `null` for one that is not.
 *
 * JSON and ARB omit a cell whose status is `empty` — the rule the published
 * bundle follows, because a missing key makes the app fall back to the source
 * string while a present-but-blank one paints nothing. Carrying the blank into
 * an export file is worse still: it comes back through the importer and
 * overwrites a real translation with nothing.
 *
 * The source locale is exempt from the status half of the test. Its status is
 * `source`, but a document written by an older writer may have no entry for it
 * at all, and dropping the source string over a missing map entry would empty
 * the template every other locale is translated from.
 */
export function shippableText(key: KeyRecord, locale: string, sourceLocale: string): string | null {
  const text = key.translations[locale] ?? '';
  if (text === '') return null;
  if (locale !== sourceLocale && cellStatus(key, locale) === 'empty') return null;
  return text;
}

/**
 * Header row first, then one row per key: `Key`, optional `Description`, then
 * each locale's column and — when asked — a `<code> status` column beside it.
 */
export function buildRows({
  keys,
  sourceLocale,
  locales,
  includeDescription,
  includeStatus,
  includeDeprecated,
}: BuildRowsInput): string[][] {
  const columns = exportColumnLocales(sourceLocale, locales);

  const header: string[] = [KEY_HEADER];
  if (includeDescription) header.push(DESCRIPTION_HEADER);
  for (const locale of columns) {
    header.push(locale);
    if (includeStatus) header.push(statusHeader(locale));
  }

  const rows: string[][] = [header];
  for (const key of exportableKeys(keys, includeDeprecated)) {
    const row: string[] = [key.name];
    if (includeDescription) row.push(key.description);
    for (const locale of columns) {
      // The spreadsheet keeps the blank cell that JSON and ARB omit: a
      // translator needs to see which cells are still holes, and a blank cell
      // is what the importer skips.
      row.push(key.translations[locale] ?? '');
      if (includeStatus) row.push(cellStatus(key, locale));
    }
    rows.push(row);
  }
  return rows;
}
