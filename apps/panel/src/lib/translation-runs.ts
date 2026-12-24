/**
 * The panel's door to the M4 bulk-translate callables and the run document they write.
 *
 * Same discipline as `lib/mt.ts`: the `Functions` / `Firestore` handles are PARAMETERS (the screen
 * is the composition root), every response is NARROWED rather than trusted (`lib/callables.ts`),
 * and the sentences for a person are not here — the v2 flow words them.
 *
 * THE RUN CALL OUTLIVES THE SDK'S DEFAULT DEADLINE. `runBulkTranslation` drives batches for up to
 * 480 s and returns either when the run is finished or with `status: 'running'`; `httpsCallable`
 * gives up after 70 s by default and reports `deadline-exceeded` while the server keeps going. So
 * the run is called with a deadline past the function's own 540 s, and the panel follows the RUN
 * DOCUMENT, not the call: a timeout or a dropped connection after the run document exists is not a
 * failure of the run.
 */

import { httpsCallable, type Functions } from 'firebase/functions';
import {
  collection,
  doc,
  onSnapshot,
  query,
  where,
  type Firestore,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  isMtProvider,
  isTranslationRunMode,
  type EstimateTranslationRequest,
  type EstimateTranslationResult,
  type RunBulkTranslationRequest,
  type RunBulkTranslationResult,
  type StopTranslationRunResult,
  type LocapushTimestamp,
  type TranslationRunDoc,
  type TranslationRunLocaleProgress,
  type TranslationRunStatus,
  type UndoTranslationRunResult,
} from '@locapush/shared';
import { callableErrorCode, wireCount, wireRecord } from '@/lib/callables';

/** The deployed names, from `functions/src/index.ts`. */
export const ESTIMATE_TRANSLATION_CALLABLE = 'estimateTranslation';
export const RUN_BULK_TRANSLATION_CALLABLE = 'runBulkTranslation';
export const STOP_TRANSLATION_RUN_CALLABLE = 'stopTranslationRun';
export const UNDO_TRANSLATION_RUN_CALLABLE = 'undoTranslationRun';

/** Past the function's 540 s timeout, so the server always answers before the client gives up. */
export const RUN_CALL_TIMEOUT_MS = 560_000;

const RUN_STATUSES: readonly TranslationRunStatus[] = [
  'queued',
  'running',
  'done',
  'stopped',
  'failed',
];

/** Statuses after which a run's counters no longer move. */
export function isTerminalRunStatus(status: TranslationRunStatus): boolean {
  return status === 'done' || status === 'stopped' || status === 'failed';
}

function asStatus(value: unknown, fallback: TranslationRunStatus): TranslationRunStatus {
  return (RUN_STATUSES as readonly unknown[]).includes(value)
    ? (value as TranslationRunStatus)
    : fallback;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function asTimestamp(value: unknown): LocapushTimestamp | undefined {
  const raw = wireRecord(value);
  return typeof raw.seconds === 'number'
    ? { seconds: raw.seconds, nanoseconds: wireCount(raw.nanoseconds) }
    : undefined;
}

function asPerLocale(value: unknown): Record<string, TranslationRunLocaleProgress> {
  const out: Record<string, TranslationRunLocaleProgress> = {};
  for (const [locale, counters] of Object.entries(wireRecord(value))) {
    const raw = wireRecord(counters);
    out[locale] = {
      total: wireCount(raw.total),
      done: wireCount(raw.done),
      skipped: wireCount(raw.skipped),
      failed: wireCount(raw.failed),
    };
  }
  return out;
}

/**
 * A run document to its typed shape, total: an unknown status reads as `running` (so the dialog
 * keeps waiting rather than declaring an outcome it cannot read), every counter as `0`.
 */
export function toTranslationRunDoc(data: unknown): TranslationRunDoc {
  const raw = wireRecord(data);
  const scope = wireRecord(raw.scope);
  const engine = scope.engineOverride;
  const keyIds = scope.keyIds;
  const zero = { seconds: 0, nanoseconds: 0 };
  const finishedAt = asTimestamp(raw.finishedAt);
  return {
    status: asStatus(raw.status, 'running'),
    createdBy: typeof raw.createdBy === 'string' ? raw.createdBy : '',
    createdAt: asTimestamp(raw.createdAt) ?? zero,
    updatedAt: asTimestamp(raw.updatedAt) ?? zero,
    ...(finishedAt === undefined ? {} : { finishedAt }),
    scope: {
      locales: asStringArray(scope.locales),
      mode: isTranslationRunMode(scope.mode) ? scope.mode : 'missing',
      overwriteReviewed: scope.overwriteReviewed === true,
      ...(isMtProvider(engine) ? { engineOverride: engine } : {}),
      ...(Array.isArray(keyIds) ? { keyIds: asStringArray(keyIds) } : {}),
    },
    total: wireCount(raw.total),
    done: wireCount(raw.done),
    skipped: wireCount(raw.skipped),
    failed: wireCount(raw.failed),
    skippedPlural: wireCount(raw.skippedPlural),
    batches: wireCount(raw.batches),
    perLocale: asPerLocale(raw.perLocale),
    publishedVersionAtStart: wireCount(raw.publishedVersionAtStart),
    characters: wireCount(raw.characters),
    ...(typeof raw.stoppedBy === 'string' ? { stoppedBy: raw.stoppedBy } : {}),
    ...(typeof raw.cancelled === 'number' ? { cancelled: wireCount(raw.cancelled) } : {}),
    ...pickExtra(raw),
  };
}

/** The optional tail of the document, copied only when well-formed. */
function pickExtra(raw: Record<string, unknown>): Partial<TranslationRunDoc> {
  const out: Partial<TranslationRunDoc> = {};
  if (typeof raw.error === 'string') out.error = raw.error;
  const undoneAt = asTimestamp(raw.undoneAt);
  if (undoneAt !== undefined) out.undoneAt = undoneAt;
  if (typeof raw.undoneBy === 'string') out.undoneBy = raw.undoneBy;
  if (typeof raw.undo === 'object' && raw.undo !== null) {
    const undo = wireRecord(raw.undo);
    out.undo = { restored: wireCount(undo.restored), kept: wireCount(undo.kept) };
  }
  return out;
}

/** Is every cell of the run accounted for? The contract's finish line. */
export function runIsSettled(
  run: Pick<TranslationRunDoc, 'total' | 'done' | 'skipped' | 'failed'>,
) {
  return run.done + run.skipped + run.failed >= run.total;
}

/** A Firestore auto id for a run the client is about to start, so it can subscribe first. */
export function newTranslationRunId(db: Firestore, projectId: string): string {
  return doc(collection(db, 'projects', projectId, 'translationRuns')).id;
}

/**
 * Follow one run document. `onNext(null)` means the document does not exist (yet): a run the
 * client named before `runBulkTranslation` created it.
 */
export function subscribeTranslationRun(
  db: Firestore,
  projectId: string,
  runId: string,
  onNext: (run: TranslationRunDoc | null) => void,
  onError?: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    doc(db, 'projects', projectId, 'translationRuns', runId),
    (snapshot) => {
      onNext(snapshot.exists() ? toTranslationRunDoc(snapshot.data()) : null);
    },
    (error) => onError?.(error),
  );
}

/** One run in the project that has not finished, for the sidebar badge. */
export interface ActiveTranslationRun {
  runId: string;
  run: TranslationRunDoc;
}

/**
 * The project's unfinished runs (anyone's). One `in` filter on one field: no composite index.
 */
export function subscribeActiveTranslationRuns(
  db: Firestore,
  projectId: string,
  onNext: (runs: ActiveTranslationRun[]) => void,
  onError?: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    query(
      collection(db, 'projects', projectId, 'translationRuns'),
      where('status', 'in', ['queued', 'running']),
    ),
    (snapshot) => {
      onNext(
        snapshot.docs.map((entry) => ({
          runId: entry.id,
          run: toTranslationRunDoc(entry.data()),
        })),
      );
    },
    (error) => onError?.(error),
  );
}

function wireByMode(value: unknown): EstimateTranslationResult['byMode'] {
  const raw = wireRecord(value);
  return {
    missing: wireCount(raw.missing),
    missingAndAuto: wireCount(raw.missingAndAuto),
    everything: wireCount(raw.everything),
    everythingReviewed: wireCount(raw.everythingReviewed),
  };
}

/** Exact counts for a scope. Read-only on the server. */
export async function estimateTranslation(
  functions: Functions,
  request: EstimateTranslationRequest,
): Promise<EstimateTranslationResult> {
  const callable = httpsCallable<EstimateTranslationRequest, unknown>(
    functions,
    ESTIMATE_TRANSLATION_CALLABLE,
  );
  const raw = wireRecord((await callable(request)).data);
  const perLocale: Record<string, number> = {};
  for (const [locale, count] of Object.entries(wireRecord(raw.perLocale))) {
    perLocale[locale] = wireCount(count);
  }
  return {
    locales: asStringArray(raw.locales),
    cells: wireCount(raw.cells),
    characters: wireCount(raw.characters),
    skippedPlural: wireCount(raw.skippedPlural),
    pluralKeys: wireCount(raw.pluralKeys),
    reviewedCells: wireCount(raw.reviewedCells),
    perLocale,
    byMode: wireByMode(raw.byMode),
  };
}

/** Start a run (and drive it server side for up to eight minutes). */
export async function runBulkTranslation(
  functions: Functions,
  request: RunBulkTranslationRequest,
): Promise<RunBulkTranslationResult> {
  const callable = httpsCallable<RunBulkTranslationRequest, unknown>(
    functions,
    RUN_BULK_TRANSLATION_CALLABLE,
    { timeout: RUN_CALL_TIMEOUT_MS },
  );
  const raw = wireRecord((await callable(request)).data);
  return {
    runId: typeof raw.runId === 'string' ? raw.runId : (request.runId ?? ''),
    status: asStatus(raw.status, 'running'),
    total: wireCount(raw.total),
    done: wireCount(raw.done),
    skipped: wireCount(raw.skipped),
    failed: wireCount(raw.failed),
  };
}

/** Stop a run. Idempotent on the server. */
export async function stopTranslationRun(
  functions: Functions,
  projectId: string,
  runId: string,
): Promise<StopTranslationRunResult> {
  const callable = httpsCallable<{ projectId: string; runId: string }, unknown>(
    functions,
    STOP_TRANSLATION_RUN_CALLABLE,
  );
  const raw = wireRecord((await callable({ projectId, runId })).data);
  return {
    stopped: raw.stopped === true,
    status: asStatus(raw.status, 'stopped'),
    cancelled: wireCount(raw.cancelled),
  };
}

/** Undo a run inside its window. Refusals arrive as errors; see {@link translationRunRefusal}. */
export async function undoTranslationRun(
  functions: Functions,
  projectId: string,
  runId: string,
): Promise<UndoTranslationRunResult> {
  const callable = httpsCallable<{ projectId: string; runId: string }, unknown>(
    functions,
    UNDO_TRANSLATION_RUN_CALLABLE,
  );
  const raw = wireRecord((await callable({ projectId, runId })).data);
  return { restored: wireCount(raw.restored), kept: wireCount(raw.kept) };
}

/** A refusal, read structurally: the callable code and the stable `details.reason`. */
export interface TranslationRunRefusal {
  /** `failed-precondition`, `not-found`, `deadline-exceeded`, ... or `undefined` (not a callable error). */
  code: string | undefined;
  /** `HttpsError.details.reason`, e.g. `undo-window-expired`; `undefined` when absent. */
  reason: string | undefined;
}

export function translationRunRefusal(error: unknown): TranslationRunRefusal {
  const details = wireRecord(wireRecord(error).details);
  return {
    code: callableErrorCode(error),
    reason: typeof details.reason === 'string' ? details.reason : undefined,
  };
}
