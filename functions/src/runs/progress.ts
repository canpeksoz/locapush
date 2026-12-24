/**
 * M4: how a bulk-translate run's counters move — the one write the machine-translation worker makes
 * on a run's behalf.
 *
 * THE WORKER REPORTS, THE RUN DOES NOT POLL. Every cell of a run is an ordinary `mtQueue` document
 * carrying `runId`, and whichever drain resolves it — the run's own callable, the enqueue
 * callable's drain, or the scheduled `mtWorker` continuing the run after the callable's time ran
 * out — calls {@link recordRunProgress} with what it resolved. So progress is exact whatever path
 * finished the cell, and there is no second loop that could disagree with the queue.
 *
 * ONE TRANSACTION PER RUN PER CALL, not per cell: the worker aggregates a whole engine call's
 * outcomes first, so a 50-cell batch moves the run document once. The transaction reads the run so
 * it can decide, in the same write, whether the run is now finished.
 *
 * Free of `firebase-functions`, like everything below the callable boundary.
 */

import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import type { TranslationRunDoc, TranslationRunLocaleProgress } from '@locapush/shared';
import { recordActivity } from '../workspaces/activity';

/** Which counter one resolved cell moves. */
export type RunOutcome = 'done' | 'skipped' | 'failed';

/** Outcomes not yet written, per run, per locale. */
export type RunDeltas = Map<string, Map<string, Record<RunOutcome, number>>>;

export function emptyRunDeltas(): RunDeltas {
  return new Map();
}

/** Count one resolved cell. A cell with no run id is not a run's business and is ignored. */
export function tallyRunOutcome(
  deltas: RunDeltas,
  runId: string | undefined,
  locale: string,
  outcome: RunOutcome,
): void {
  if (runId === undefined) return;
  const byLocale = deltas.get(runId) ?? new Map<string, Record<RunOutcome, number>>();
  const tally = byLocale.get(locale) ?? { done: 0, skipped: 0, failed: 0 };
  tally[outcome] += 1;
  byLocale.set(locale, tally);
  deltas.set(runId, byLocale);
}

/** True once every cell in scope has an outcome. */
export function runIsComplete(
  run: Pick<TranslationRunDoc, 'total' | 'done' | 'skipped' | 'failed'>,
) {
  return run.done + run.skipped + run.failed >= run.total;
}

/**
 * Write the counted outcomes onto their runs, and finish any run that is now complete.
 *
 * A run that is `stopped` or `failed` still takes the counts — the cells really were resolved — but
 * is never moved to `done`. A run document that does not exist (deleted, or a stale `runId` on an
 * old queue document) is skipped silently: the translation itself has already landed.
 */
export async function recordRunProgress(
  db: Firestore,
  projectId: string,
  deltas: RunDeltas,
): Promise<void> {
  for (const [runId, byLocale] of deltas) {
    const runRef = db.doc(`projects/${projectId}/translationRuns/${runId}`);
    const finishedRun = await db.runTransaction(async (tx) => {
      const snapshot = await tx.get(runRef);
      const run = snapshot.data() as TranslationRunDoc | undefined;
      if (run === undefined) return null;
      const next = { done: run.done, skipped: run.skipped, failed: run.failed, total: run.total };
      const perLocale: Record<string, TranslationRunLocaleProgress> = { ...run.perLocale };
      for (const [locale, tally] of byLocale) {
        next.done += tally.done;
        next.skipped += tally.skipped;
        next.failed += tally.failed;
        const current = perLocale[locale] ?? { total: 0, done: 0, skipped: 0, failed: 0 };
        perLocale[locale] = {
          total: current.total,
          done: current.done + tally.done,
          skipped: current.skipped + tally.skipped,
          failed: current.failed + tally.failed,
        };
      }
      const finished = run.status === 'running' && runIsComplete(next);
      tx.update(runRef, {
        done: next.done,
        skipped: next.skipped,
        failed: next.failed,
        perLocale,
        updatedAt: FieldValue.serverTimestamp(),
        ...(finished ? { status: 'done', finishedAt: FieldValue.serverTimestamp() } : {}),
      });
      return finished ? { createdBy: run.createdBy, ...next } : null;
    });
    // Lane G: the workspace feed, once, by whichever drain moved the run to `done` (only that
    // transaction saw `running` become complete), and after it committed. A run that translated
    // nothing (every cell skipped or failed) is not news on Home.
    if (finishedRun !== null && finishedRun.done > 0) {
      await recordActivity(db, {
        projectId,
        actor: finishedRun.createdBy,
        type: 'translation_run.done',
        details: {
          runId,
          done: finishedRun.done,
          skipped: finishedRun.skipped,
          failed: finishedRun.failed,
        },
      });
    }
  }
}
