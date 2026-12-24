/**
 * `useActiveTranslationRun(projectId)`: the one hook the shell and Keys read the run through.
 *
 * - The sidebar uses `runningCount` for the Keys badge (brief 3.3): unfinished runs in the project,
 *   live from Firestore, plus this tab's own run while it is still starting.
 * - Keys uses `isJustTranslated(keyId, locale)` for the green dot. The set is derived LIVE from the
 *   loaded keys and the run's before-snapshot, so an undone or reviewed cell loses its dot without
 *   anyone clearing it; navigation clears the rest once the result has been seen.
 */

import { useEffect, useMemo, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import type { Firestore } from 'firebase/firestore';
import { db as defaultDb } from '@/lib/firebase';
import { fetchKeys, keysQueryKey, type KeyRecord } from '@/lib/keys';
import {
  clearJustTranslated,
  useActiveRunDocs,
  useTrackedRun,
  type TrackedRun,
} from '@/v2/data/translation-runs';
import { cellId, justTranslatedCells } from './plan';

export interface ActiveTranslationRunState {
  /** Unfinished runs in this project: the sidebar's Keys badge. 0 = no badge. */
  runningCount: number;
  /** This tab's latest run, if any. */
  run: TrackedRun | undefined;
  /** Cell ids (`cellId(keyId, locale)`) the latest run filled and nobody has reviewed since. */
  justTranslated: ReadonlySet<string>;
  isJustTranslated: (keyId: string, locale: string) => boolean;
}

const EMPTY: ReadonlySet<string> = new Set();

/** The keys the grid already holds, read from the cache WITHOUT opening a second read. */
export function useCachedKeys(db: Firestore, projectId: string): readonly KeyRecord[] | undefined {
  return useQuery({
    queryKey: keysQueryKey(projectId),
    queryFn: () => fetchKeys(db, projectId),
    enabled: false,
    staleTime: Number.POSITIVE_INFINITY,
  }).data;
}

export function useActiveTranslationRun(
  projectId: string,
  options: { db?: Firestore } = {},
): ActiveTranslationRunState {
  const db = options.db ?? defaultDb;
  const run = useTrackedRun(projectId);
  const active = useActiveRunDocs(db, projectId);
  const keys = useCachedKeys(db, projectId);
  const { pathname } = useLocation();

  // Navigation clears the dots, but only once the result has been on screen: a run that is still
  // going (Keep working) must still greet the person with its bar when they come back.
  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    if (run !== undefined && run.phase === 'finished' && run.resultShown) {
      clearJustTranslated(projectId);
    }
  }, [pathname, projectId, run]);

  const justTranslated = useMemo(() => {
    if (run === undefined || run.phase !== 'finished' || run.justTranslatedCleared) return EMPTY;
    if (keys === undefined) return EMPTY;
    return justTranslatedCells(run.before, new Map(keys.map((key) => [key.id, key])));
  }, [keys, run]);

  const runningCount = useMemo(() => {
    const ids = new Set(active.map((entry) => entry.runId));
    if (run !== undefined && (run.phase === 'starting' || run.phase === 'running')) {
      ids.add(run.runId);
    }
    // A run this tab saw finish may linger in the query for a snapshot; it is not running.
    if (run !== undefined && run.phase === 'finished') ids.delete(run.runId);
    return ids.size;
  }, [active, run]);

  return {
    runningCount,
    run,
    justTranslated,
    isJustTranslated: (keyId, locale) => justTranslated.has(cellId(keyId, locale)),
  };
}
