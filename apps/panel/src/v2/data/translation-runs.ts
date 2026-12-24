/**
 * The bulk-translate run this tab started, kept OUTSIDE React so it outlives the dialog.
 *
 * "Keep working, notify me" closes the progress dialog while the run continues on the server
 * (brief 3.3); the result bar has to appear when the person returns to Keys, possibly after
 * visiting other pages, and the sidebar badge has to count it meanwhile. So the run, its frozen
 * quote, the before-snapshot of its cells and the run-document listener live in this module-level
 * store, one entry per project, read through `useSyncExternalStore`. No new state library.
 *
 * WHAT IS FOLLOWED IS THE RUN DOCUMENT, NOT THE CALL. The client names the run (`runId`),
 * subscribes, and only then calls `runBulkTranslation`; the counters come from the document. A call
 * that times out after the document exists is not a failure — the server finishes the run.
 */

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { Firestore, Unsubscribe } from 'firebase/firestore';
import type { Functions } from 'firebase/functions';
import type { MtProvider, TranslationRunDoc, TranslationRunMode } from '@locapush/shared';
import { keysQueryKey, writeMarkReviewedCounted, type KeyRecord } from '@/lib/keys';
import { trackKeysReviewed } from '@/v2/telemetry';
import {
  isTerminalRunStatus,
  runBulkTranslation,
  runIsSettled,
  stopTranslationRun,
  subscribeActiveTranslationRuns,
  subscribeTranslationRun,
  translationRunRefusal,
  type ActiveTranslationRun,
  type TranslationRunRefusal,
} from '@/lib/translation-runs';
import type { CellBefore } from '@/v2/pages/keys/translate/plan';

/** What the modal said, frozen at the press. */
export interface TranslationQuote {
  keyIds: readonly string[];
  /** Resolved target locales, in the order the run will take them. */
  locales: readonly string[];
  /** `'all'` when the person chose All languages (sent as such). */
  scope: 'shown' | 'all' | 'pick';
  mode: TranslationRunMode;
  overwriteReviewed: boolean;
  engineOverride: MtProvider | undefined;
  /** "DeepL, then Google", or the one engine. */
  engineLabel: string;
  cells: number;
  characters: number;
}

export type TrackedRunPhase = 'starting' | 'running' | 'finished' | 'refused';

export interface TrackedRun {
  projectId: string;
  runId: string;
  /** `Date.now()` at the press, for the time-left estimate. */
  startedAt: number;
  quote: TranslationQuote;
  before: readonly CellBefore[];
  /** Locales where no configured engine can write a plural, at the press. */
  pluralBlocked: readonly string[];
  doc: TranslationRunDoc | null;
  phase: TrackedRunPhase;
  /** Set when `runBulkTranslation` refused the run before it existed. */
  refusal: TranslationRunRefusal | null;
  progressOpen: boolean;
  /** Whether the progress dialog was still open when the run finished ("notify me" if not). */
  progressOpenAtFinish: boolean;
  stopping: boolean;
  /** The result bar has been on screen for this run (navigation may now clear it). */
  resultShown: boolean;
  /** The bar was closed (dismissed, undone, or navigated away from). */
  dismissed: boolean;
  /** The green dots were cleared by navigation. */
  justTranslatedCleared: boolean;
  undone: boolean;
}

type Listener = () => void;

const runs = new Map<string, TrackedRun>();
const listeners = new Set<Listener>();
const unsubscribers = new Map<string, Unsubscribe>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function update(projectId: string, runId: string, patch: Partial<TrackedRun>): void {
  const current = runs.get(projectId);
  // A newer run replaced this one: its late news is not news.
  if (current === undefined || current.runId !== runId) return;
  runs.set(projectId, { ...current, ...patch });
  emit();
}

function stopListening(projectId: string): void {
  unsubscribers.get(projectId)?.();
  unsubscribers.delete(projectId);
}

export function getTrackedRun(projectId: string): TrackedRun | undefined {
  return runs.get(projectId);
}

export interface StartRunInput {
  db: Firestore;
  functions: Functions;
  projectId: string;
  runId: string;
  quote: TranslationQuote;
  before: readonly CellBefore[];
  pluralBlocked: readonly string[];
  /** Called once when the run reaches a terminal status (counts moved: refresh what derives from them). */
  onSettled?: () => void;
  /** Called when the server refused to start the run. */
  onRefused?: (refusal: TranslationRunRefusal) => void;
}

function isFinished(doc: TranslationRunDoc): boolean {
  return (
    isTerminalRunStatus(doc.status) ||
    (doc.total > 0 && runIsSettled(doc) && doc.status !== 'queued')
  );
}

/**
 * Start a run: subscribe to its document under the client-chosen id, THEN call the callable.
 * Resolves when the call returns (or fails); the run's outcome arrives through the store.
 */
export async function startTrackedRun(input: StartRunInput): Promise<void> {
  const { projectId, runId } = input;
  stopListening(projectId);
  runs.set(projectId, {
    projectId,
    runId,
    startedAt: Date.now(),
    quote: input.quote,
    before: input.before,
    pluralBlocked: input.pluralBlocked,
    doc: null,
    phase: 'starting',
    refusal: null,
    progressOpen: true,
    progressOpenAtFinish: false,
    stopping: false,
    resultShown: false,
    dismissed: false,
    justTranslatedCleared: false,
    undone: false,
  });
  emit();

  let settledNotified = false;
  const settle = (): void => {
    if (settledNotified) return;
    settledNotified = true;
    stopListening(projectId);
    input.onSettled?.();
  };

  unsubscribers.set(
    projectId,
    subscribeTranslationRun(input.db, projectId, runId, (doc) => {
      if (doc === null) return;
      const finished = isFinished(doc);
      const wasOpen = runs.get(projectId)?.progressOpen ?? false;
      update(projectId, runId, {
        doc,
        phase: finished ? 'finished' : 'running',
        ...(finished
          ? { progressOpen: false, progressOpenAtFinish: wasOpen, stopping: false }
          : {}),
      });
      if (finished) settle();
    }),
  );

  try {
    const result = await runBulkTranslation(input.functions, {
      projectId,
      locales: input.quote.scope === 'all' ? 'all' : input.quote.locales,
      mode: input.quote.mode,
      overwriteReviewed: input.quote.overwriteReviewed,
      keyIds: input.quote.keyIds,
      runId,
      ...(input.quote.engineOverride === undefined
        ? {}
        : { engineOverride: input.quote.engineOverride }),
    });
    // A run with nothing to do may finish before any snapshot lands; the answer says so.
    const current = runs.get(projectId);
    if (current?.runId === runId && current.doc === null && isTerminalRunStatus(result.status)) {
      update(projectId, runId, {
        phase: 'finished',
        progressOpen: false,
        progressOpenAtFinish: current.progressOpen,
        doc: {
          status: result.status,
          createdBy: '',
          createdAt: { seconds: 0, nanoseconds: 0 },
          updatedAt: { seconds: 0, nanoseconds: 0 },
          scope: {
            locales: [...input.quote.locales],
            mode: input.quote.mode,
            overwriteReviewed: input.quote.overwriteReviewed,
          },
          total: result.total,
          done: result.done,
          skipped: result.skipped,
          failed: result.failed,
          skippedPlural: 0,
          batches: 0,
          perLocale: {},
          publishedVersionAtStart: 0,
          characters: 0,
        },
      });
      settle();
    }
  } catch (error) {
    const refusal = translationRunRefusal(error);
    const current = runs.get(projectId);
    // After the document exists, the server owns the run: a lost answer is not a refusal.
    if (current?.runId !== runId || current.doc !== null) return;
    if (refusal.code === 'deadline-exceeded' || refusal.code === 'unavailable') return;
    stopListening(projectId);
    update(projectId, runId, { phase: 'refused', refusal, progressOpen: false, dismissed: true });
    input.onRefused?.(refusal);
  }
}

/** Stop: withdraws the remaining batches on the server. The document then reports `stopped`. */
export async function stopTrackedRun(functions: Functions, projectId: string): Promise<void> {
  const run = runs.get(projectId);
  if (run === undefined || run.phase === 'finished') return;
  update(projectId, run.runId, { stopping: true });
  try {
    await stopTranslationRun(functions, projectId, run.runId);
  } catch (error) {
    update(projectId, run.runId, { stopping: false });
    throw error;
  }
}

export function setProgressOpen(projectId: string, open: boolean): void {
  const run = runs.get(projectId);
  if (run !== undefined) update(projectId, run.runId, { progressOpen: open });
}

export function markResultShown(projectId: string): void {
  const run = runs.get(projectId);
  if (run !== undefined && !run.resultShown) update(projectId, run.runId, { resultShown: true });
}

export function dismissResult(projectId: string, extra: Partial<TrackedRun> = {}): void {
  const run = runs.get(projectId);
  if (run !== undefined) update(projectId, run.runId, { dismissed: true, ...extra });
}

/** Navigation after the result was seen: the green dots go, and so does the bar. */
export function clearJustTranslated(projectId: string): void {
  const run = runs.get(projectId);
  if (run === undefined || run.justTranslatedCleared) return;
  update(projectId, run.runId, { justTranslatedCleared: true, dismissed: true });
}

/** Tests only: forget every run and listener. */
export function resetTrackedRuns(): void {
  for (const projectId of [...unsubscribers.keys()]) stopListening(projectId);
  runs.clear();
  emit();
}

/** The project's tracked run, re-rendering on every change. */
export function useTrackedRun(projectId: string): TrackedRun | undefined {
  return useSyncExternalStore(
    subscribe,
    () => runs.get(projectId),
    () => runs.get(projectId),
  );
}

/** Every unfinished run in the project (anyone's), live. Empty while `projectId` is ''. */
export function useActiveRunDocs(db: Firestore, projectId: string): ActiveTranslationRun[] {
  const [active, setActive] = useState<ActiveTranslationRun[]>([]);
  useEffect(() => {
    if (projectId === '') {
      setActive([]);
      return undefined;
    }
    return subscribeActiveTranslationRuns(db, projectId, setActive, () => {
      setActive([]);
    });
  }, [db, projectId]);
  return active;
}

/* -------------------------------------------------------------------------- */
/* What a finished run moves                                                  */
/* -------------------------------------------------------------------------- */

/**
 * The query keys a run's writes make stale: the topbar's pending-changes count (a `count()`
 * aggregate with no listener — `lib/projects.ts`), the project document (`draftDirty`), and the
 * keys (the listener covers them in a browser; jsdom has none).
 */
export function queriesMovedByRun(projectId: string): readonly (readonly unknown[])[] {
  return [['unpublished-count', projectId], ['project', projectId], keysQueryKey(projectId)];
}

export function invalidateAfterRun(queryClient: QueryClient, projectId: string): void {
  for (const queryKey of queriesMovedByRun(projectId)) {
    void queryClient.invalidateQueries({ queryKey });
  }
}

/**
 * "Mark all reviewed" on the result bar: exactly the cells the run filled, locale by locale, so a
 * key's OTHER auto-translated locales are not reviewed with them.
 */
export function useMarkCellsReviewed(db: Firestore, projectId: string, uid: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      keys: readonly KeyRecord[];
      cells: readonly { keyId: string; locale: string }[];
    }): Promise<number> => {
      const byId = new Map(input.keys.map((key) => [key.id, key]));
      const byLocale = new Map<string, KeyRecord[]>();
      for (const cell of input.cells) {
        const key = byId.get(cell.keyId);
        if (key === undefined) continue;
        const list = byLocale.get(cell.locale) ?? [];
        list.push(key);
        byLocale.set(cell.locale, list);
      }
      for (const [locale, keys] of byLocale) {
        const { cells } = await writeMarkReviewedCounted(db, {
          projectId,
          uid,
          keys,
          locales: [locale],
        });
        // The "% reviewed" metric (M7 fixes #2): one event per locale written, after it landed,
        // counting the cells it reviewed (ruling 2026-11-09 #2b).
        trackKeysReviewed({ projectId, count: cells, locale });
      }
      return input.cells.length;
    },
    onSettled: () => {
      invalidateAfterRun(queryClient, projectId);
    },
  });
}
