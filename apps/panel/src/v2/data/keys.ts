/**
 * The keys data layer for the redesigned UI (M3, lane B).
 *
 * NOTHING HERE READS FIRESTORE ON ITS OWN. Every read and write is a function of `src/lib/keys.ts`
 * (the listener-backed `useKeys`, the cell edit, the bulk actions, the history) bound to the app's
 * one database handle, so the old grid and the new table share one cache entry and one set of
 * status transitions. What this module adds is presentation logic the old UI never needed: the
 * three status tabs, the data-status to UI-status mapping, the dots, the column limit and the
 * command palette's key search.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient, useMutation, type UseQueryResult } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import type { ProjectDoc, TranslationStatus } from '@locapush/shared';
import { db } from '@/lib/firebase';
import {
  fetchKeys,
  keysQueryKey,
  useBulkKeyAction,
  useCellEdit,
  useCreateKey,
  useKeyDetailsSave,
  useKeyHistory,
  useKeyMarkReviewed,
  useKeys,
  withoutDeprecated,
  writeDeprecateKeys,
  type BulkContext,
  type CellEditContext,
  type CellEditPlan,
  type KeyRecord,
  type MarkReviewedCounts,
} from '@/lib/keys';
import { fetchProject, retryProjectRead } from '@/lib/projects';
import { failedLocales, unroutableLocales } from '@/routes/keys/filtering';
import type { UiStatus } from '@/ui';
import { trackKeysReviewed } from '@/v2/telemetry';

export { isDeprecatedKey, withoutDeprecated } from '@/lib/keys';

/** The brief's limit: up to five locale columns beside the source (M3 item 1). */
export const MAX_LOCALE_COLUMNS = 5;

/** How many target columns a project opens with, before anybody picks: the design shows three. */
export const DEFAULT_LOCALE_COLUMNS = 3;

/* ------------------------------------------------------------------------------------------------
 * Reads
 * --------------------------------------------------------------------------------------------- */

/**
 * The project document, under the SAME cache key the old project shell uses (`['project', id]`),
 * so both UIs share one entry and a key write that invalidates it refreshes both.
 */
export function useKeysProject(projectId: string): UseQueryResult<ProjectDoc, Error> {
  return useQuery({
    queryKey: ['project', projectId],
    queryFn: () => fetchProject(db, projectId),
    retry: retryProjectRead,
    enabled: projectId !== '',
  });
}

/** Every key of the project, kept current by the listener in `useKeys`. */
export function useProjectKeys(projectId: string): UseQueryResult<KeyRecord[], Error> {
  return useKeys(db, projectId);
}

export function useKeyHistoryV2(projectId: string, keyId: string | null) {
  return useKeyHistory(db, projectId, keyId);
}

/* ------------------------------------------------------------------------------------------------
 * Writes: the old functions, bound to the database
 * --------------------------------------------------------------------------------------------- */

export function useCellEditV2(context: CellEditContext) {
  return useCellEdit(db, context);
}

export function useCreateKeyV2(context: {
  projectId: string;
  sourceLocale: string;
  locales: readonly string[];
  uid: string;
}) {
  return useCreateKey(db, context);
}

/**
 * The "% reviewed" metric's action half (DECISIONS M6 lane D #8; wired in M7 fixes #2): one
 * `keys_reviewed` event per review action that changed something. `count` is the CELLS the write
 * made `reviewed` (ruling 2026-11-09 #2b: two keys reviewed in three languages is 6, not 2);
 * the locale is named only when one was reviewed. A zero count is dropped by `trackKeysReviewed`.
 */
function reviewedTracker(projectId: string) {
  return (reviewed: MarkReviewedCounts, locales: readonly string[]) => {
    const locale = locales.length === 1 ? locales[0] : undefined;
    trackKeysReviewed({
      projectId,
      count: reviewed.cells,
      ...(locale === undefined ? {} : { locale }),
    });
  };
}

/**
 * Focus mode's ⌘↵ on an EDITED cell saves the edit, and the save marks the cell `reviewed`; that
 * is a review and is recorded as one (ruling 2026-11-09 #2a). Called with the plan the save
 * returned and the cell's status before it: one cell is counted when the save moved it to
 * `reviewed` from anything else. A plain save (Enter, blur, the table) never calls this.
 */
export function trackReviewedByEdit(input: {
  projectId: string;
  locale: string;
  statusBefore: TranslationStatus | undefined;
  plan: CellEditPlan;
}): void {
  const { plan } = input;
  if (!plan.changed || plan.status !== 'reviewed' || input.statusBefore === 'reviewed') return;
  trackKeysReviewed({ projectId: input.projectId, count: 1, locale: input.locale });
}

export function useBulkKeyActionV2(context: BulkContext) {
  return useBulkKeyAction(db, context, reviewedTracker(context.projectId));
}

export function useKeyDetailsSaveV2(context: { projectId: string; uid: string }) {
  return useKeyDetailsSave(db, context);
}

export function useKeyMarkReviewedV2(context: BulkContext) {
  return useKeyMarkReviewed(db, context, reviewedTracker(context.projectId));
}

/** Deprecate (or restore) keys: the key sheet's overflow action. Never a delete. */
export function useDeprecateKeys(context: { projectId: string; uid: string }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: { keyIds: readonly string[]; deprecated: boolean }) =>
      writeDeprecateKeys(db, {
        projectId: context.projectId,
        uid: context.uid,
        keyIds: variables.keyIds,
        deprecated: variables.deprecated,
      }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: keysQueryKey(context.projectId) });
      // Home's live key numbers (item 3).
      void queryClient.invalidateQueries({ queryKey: ['deprecated-count', context.projectId] });
    },
  });
}

/* ------------------------------------------------------------------------------------------------
 * Status vocabulary
 * --------------------------------------------------------------------------------------------- */

/** A target status as stored, with a missing entry or a misplaced `source` read as a hole. */
function storedTargetStatus(record: KeyRecord, locale: string): TranslationStatus {
  const status = record.status[locale];
  if (status === undefined || status === 'source') return 'empty';
  return status;
}

/**
 * The data status of one cell, in the redesign's vocabulary (`UiStatus`).
 *
 * - the source locale is `source`;
 * - a hole (`empty` or `outdated`) carrying a LIVE worker mark (`mtFailed` / `mtUnroutable`, read
 *   through the same `failedLocales` / `unroutableLocales` the old grid filters on) is `attention`
 *   ("Needs attention", was "Unroutable");
 * - `outdated` is "Source changed", `machine` is "Auto translated", `reviewed` and `empty` keep
 *   their meaning.
 */
export function cellUiStatus(record: KeyRecord, locale: string, sourceLocale: string): UiStatus {
  if (locale === sourceLocale) return 'source';
  const status = storedTargetStatus(record, locale);
  if (status === 'empty' || status === 'outdated') {
    const marked =
      failedLocales(record, [locale]).length > 0 || unroutableLocales(record, [locale]).length > 0;
    if (marked) return 'attention';
  }
  return status;
}

/** The dot a cell carries: only on the two actionable states, and nowhere else. */
export type CellDot = 'source-changed' | 'needs-you';

export function cellDot(status: UiStatus): CellDot | null {
  if (status === 'outdated') return 'source-changed';
  if (status === 'attention') return 'needs-you';
  return null;
}

/** Why a cell needs a person, in words: the worker's own reason, when it left one. */
export function attentionReason(record: KeyRecord, locale: string): string | null {
  return record.mtFailed?.[locale] ?? record.mtUnroutable?.[locale] ?? null;
}

/* ------------------------------------------------------------------------------------------------
 * Tabs
 * --------------------------------------------------------------------------------------------- */

export type KeysTab = 'all' | 'review' | 'missing';

export const KEYS_TABS: readonly KeysTab[] = ['all', 'review', 'missing'];

/**
 * "To review": a key with at least one shown cell a person has not approved yet — auto translated,
 * source changed, or needing attention over an old translation. An empty cell is not reviewable
 * (there is nothing to approve), so it belongs to Missing instead.
 */
export function keyNeedsReview(
  record: KeyRecord,
  locales: readonly string[],
  sourceLocale: string,
): boolean {
  return locales.some((locale) => {
    if (locale === sourceLocale) return false;
    const status = storedTargetStatus(record, locale);
    return status === 'machine' || status === 'outdated';
  });
}

/** "Missing": a key with at least one shown cell that has no text the app would ship. */
export function keyIsMissing(
  record: KeyRecord,
  locales: readonly string[],
  sourceLocale: string,
): boolean {
  return locales.some(
    (locale) => locale !== sourceLocale && storedTargetStatus(record, locale) === 'empty',
  );
}

/**
 * The tabs overlap by design (`All 544 · To review 532 · Missing 22` in KeysSimple sums past 544):
 * a key with one auto-translated cell and one empty cell is in both.
 */
export function filterByTab(
  keys: readonly KeyRecord[],
  tab: KeysTab,
  locales: readonly string[],
  sourceLocale: string,
): KeyRecord[] {
  if (tab === 'review') return keys.filter((k) => keyNeedsReview(k, locales, sourceLocale));
  if (tab === 'missing') return keys.filter((k) => keyIsMissing(k, locales, sourceLocale));
  return [...keys];
}

export function tabCounts(
  keys: readonly KeyRecord[],
  locales: readonly string[],
  sourceLocale: string,
): Record<KeysTab, number> {
  let review = 0;
  let missing = 0;
  for (const record of keys) {
    if (keyNeedsReview(record, locales, sourceLocale)) review += 1;
    if (keyIsMissing(record, locales, sourceLocale)) missing += 1;
  }
  return { all: keys.length, review, missing };
}

/** Every empty shown cell, as the `Translate N missing` button counts them. */
export function missingCells(
  keys: readonly KeyRecord[],
  locales: readonly string[],
  sourceLocale: string,
): { keyIds: string[]; cells: number } {
  const keyIds: string[] = [];
  let cells = 0;
  for (const record of keys) {
    let owed = 0;
    for (const locale of locales) {
      if (locale !== sourceLocale && storedTargetStatus(record, locale) === 'empty') owed += 1;
    }
    if (owed > 0) {
      keyIds.push(record.id);
      cells += owed;
    }
  }
  return { keyIds, cells };
}

/* ------------------------------------------------------------------------------------------------
 * Columns
 * --------------------------------------------------------------------------------------------- */

/**
 * The target columns to draw: the project's targets in the order picked, never the source, never a
 * locale the project has dropped, never more than {@link MAX_LOCALE_COLUMNS}. An empty pick falls
 * back to the first {@link DEFAULT_LOCALE_COLUMNS} targets.
 */
export function clampColumns(
  picked: readonly string[] | null,
  project: Pick<ProjectDoc, 'locales' | 'sourceLocale'>,
): string[] {
  const targets = project.locales.filter((locale) => locale !== project.sourceLocale);
  const allowed = (picked ?? []).filter((locale) => targets.includes(locale));
  const chosen = allowed.length > 0 ? allowed : targets.slice(0, DEFAULT_LOCALE_COLUMNS);
  return [...new Set(chosen)].slice(0, MAX_LOCALE_COLUMNS);
}

/**
 * The columns after `?locale=<code>` (the Overview's "Open <language> in the editor"): that language
 * first, the rest of the current pick after it, within the column cap. A code the project does not
 * translate into leaves the columns as they are.
 */
export function columnsLeadingWith(
  columns: readonly string[],
  locale: string,
  project: Pick<ProjectDoc, 'locales' | 'sourceLocale'>,
): string[] {
  if (locale === project.sourceLocale || !project.locales.includes(locale)) return [...columns];
  return [locale, ...columns.filter((column) => column !== locale)].slice(0, MAX_LOCALE_COLUMNS);
}

const COLUMNS_STORAGE_PREFIX = 'tms_v2_keys_columns:';

function readColumns(projectId: string): string[] | null {
  try {
    const raw = window.localStorage.getItem(`${COLUMNS_STORAGE_PREFIX}${projectId}`);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : null;
  } catch {
    return null;
  }
}

function writeColumns(projectId: string, locales: readonly string[]): void {
  try {
    window.localStorage.setItem(`${COLUMNS_STORAGE_PREFIX}${projectId}`, JSON.stringify(locales));
  } catch {
    // A per-viewer convenience: storage refusing it costs a re-pick next visit, nothing else.
  }
}

/** The picked columns for one project, remembered in this browser. */
export function useColumnLocales(
  projectId: string,
  project: Pick<ProjectDoc, 'locales' | 'sourceLocale'> | undefined,
): [string[], (next: string[]) => void] {
  const [picked, setPicked] = useState<string[] | null>(() => readColumns(projectId));
  useEffect(() => {
    setPicked(readColumns(projectId));
  }, [projectId]);
  const columns = useMemo(
    () => (project === undefined ? [] : clampColumns(picked, project)),
    [picked, project],
  );
  const set = useCallback(
    (next: string[]) => {
      const clamped = next.slice(0, MAX_LOCALE_COLUMNS);
      setPicked(clamped);
      writeColumns(projectId, clamped);
    },
    [projectId],
  );
  return [columns, set];
}

/* ------------------------------------------------------------------------------------------------
 * Command palette key search
 * --------------------------------------------------------------------------------------------- */

export interface KeySearchResult {
  id: string;
  name: string;
  /** The source string, for the palette's second line. */
  source: string;
}

/**
 * Pure key search for the ⌘K palette: name prefix first, then name substring, then a hit in the
 * description or any translation. Case-insensitive; an empty query returns nothing. Deprecated
 * keys are never offered (item 3): the palette has no "Show deprecated" switch to reach them by.
 */
export function searchKeys(
  query: string,
  keys: readonly KeyRecord[],
  options: { sourceLocale?: string; limit?: number } = {},
): KeySearchResult[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [];
  const limit = options.limit ?? 8;
  const ranked: { rank: number; record: KeyRecord }[] = [];
  for (const record of withoutDeprecated(keys)) {
    const name = record.name.toLowerCase();
    let rank = -1;
    if (name.startsWith(needle)) rank = 0;
    else if (name.includes(needle)) rank = 1;
    else if (record.description.toLowerCase().includes(needle)) rank = 2;
    else if (Object.values(record.translations).some((t) => t.toLowerCase().includes(needle))) {
      rank = 3;
    }
    if (rank >= 0) ranked.push({ rank, record });
  }
  ranked.sort((a, b) => a.rank - b.rank || a.record.name.localeCompare(b.record.name));
  return ranked.slice(0, limit).map(({ record }) => ({
    id: record.id,
    name: record.name,
    source:
      options.sourceLocale === undefined ? '' : (record.translations[options.sourceLocale] ?? ''),
  }));
}

/**
 * The palette's key source for the project in the current route (`/w/:ws/p/:project/...`).
 * Outside a project it searches nothing. Reads the same cache the Keys page reads.
 */
export function useKeySearchSource(): {
  projectId: string | null;
  search: (query: string, limit?: number) => KeySearchResult[];
} {
  const { project: projectId = '' } = useParams();
  // The keys page's own cache entry (same key, same reader), and NO listener of its own: the palette
  // opens over a page, and outside a project route it must not query at all.
  const keys = useQuery({
    queryKey: keysQueryKey(projectId),
    queryFn: () => fetchKeys(db, projectId),
    enabled: projectId !== '',
    staleTime: Number.POSITIVE_INFINITY,
  });
  const project = useKeysProject(projectId);
  const records = keys.data;
  const sourceLocale = project.data?.sourceLocale;
  const search = useCallback(
    (query: string, limit?: number) =>
      searchKeys(query, records ?? [], {
        ...(sourceLocale === undefined ? {} : { sourceLocale }),
        ...(limit === undefined ? {} : { limit }),
      }),
    [records, sourceLocale],
  );
  return { projectId: projectId === '' ? null : projectId, search };
}
