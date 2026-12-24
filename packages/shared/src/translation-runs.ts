/**
 * M4 bulk translate: the `translationRuns` contract and the one rule that decides which cells a run
 * touches.
 *
 * `projects/{projectId}/translationRuns/{runId}` is written ONLY by Cloud Functions (Admin SDK);
 * members may read it, which is what the panel's progress dialog, sidebar badge and result bar bind
 * to. Every type the callables answer with lives here too, because the panel cannot import from
 * `functions/` and both sides of the wire have to agree.
 *
 * STATUS MAPPING (brief wording -> the five stored `TranslationStatus` values, which are unchanged):
 *
 * | Brief / design term   | Stored status | Touched by mode                                  |
 * | --------------------- | ------------- | ------------------------------------------------ |
 * | Missing / empty "—"   | `empty`       | missing, missingAndAuto, everything              |
 * | Auto translated       | `machine`     | missingAndAuto, everything                       |
 * | Source changed        | `outdated`    | missingAndAuto, everything                       |
 * | Reviewed              | `reviewed`    | everything, and ONLY with `overwriteReviewed`    |
 * | (source locale)       | `source`      | never                                            |
 * | Needs attention       | `KeyDoc.mtFailed` / `mtUnroutable` marks, not a status |
 */

import type { KeyType, LocapushTimestamp } from './firestore';
import type { MtProvider } from './mt-provider';
import type { TranslationStatus } from './status';

/** Cells per batch: progress is written after every batch, and Stop takes effect between batches. */
export const TRANSLATION_RUN_BATCH_SIZE = 50;

/** How long after a run is created it may still be undone. */
export const TRANSLATION_RUN_UNDO_WINDOW_MS = 10 * 60 * 1000;

export type TranslationRunStatus = 'queued' | 'running' | 'done' | 'stopped' | 'failed';

/**
 * What a run translates.
 *
 * - `missing` ("Only missing cells"): only `empty` cells. Existing text stays, and a source changed
 *   (`outdated`) cell is NEVER touched.
 * - `missingAndAuto` ("Missing, auto translated and source changed"): `empty`, `machine` and
 *   `outdated` cells. An `outdated` cell is included whatever it held before the source moved, so
 *   text a person once reviewed is replaced once its source has changed; a `reviewed` cell (source
 *   unchanged) is never written.
 * - `everything`: as `missingAndAuto`, plus `reviewed` cells when `overwriteReviewed` is true.
 *
 * Item 2 (2026-11-05) settled the M4 open question: see docs/DECISIONS.md `## Item 2`.
 */
export type TranslationRunMode = 'missing' | 'missingAndAuto' | 'everything';

export const TRANSLATION_RUN_MODES: readonly TranslationRunMode[] = [
  'missing',
  'missingAndAuto',
  'everything',
];

export function isTranslationRunMode(value: unknown): value is TranslationRunMode {
  return (TRANSLATION_RUN_MODES as readonly unknown[]).includes(value);
}

/** What a run was asked to do, as stored on the run document. */
export interface TranslationRunScope {
  /** Resolved target locales, never the source locale. */
  locales: string[];
  mode: TranslationRunMode;
  overwriteReviewed: boolean;
  /** Per run only; the project's own chain is never written. Absent = the project's chain. */
  engineOverride?: MtProvider;
  /** The selected keys. Absent = every key in the project. */
  keyIds?: string[];
}

/** One locale's counters. `done + skipped + failed === total` means the locale is finished. */
export interface TranslationRunLocaleProgress {
  total: number;
  done: number;
  skipped: number;
  failed: number;
}

/**
 * `projects/{projectId}/translationRuns/{runId}`.
 *
 * COUNTERS: `total` is every cell in scope that could be translated (source text present).
 * `done` = written by the engine. `skipped` = left alone on purpose: plural cells with no capable
 * engine (`skippedPlural`), cells already in flight elsewhere, and cells a person or another run
 * changed before the result landed. `failed` = the engine's answer was refused (placeholders
 * mangled, retries exhausted, no engine could route it) — the cell keeps its old value and carries
 * the existing `KeyDoc.mtFailed.{locale}` / `mtUnroutable.{locale}` mark ("needs attention").
 * The run is `done` when `done + skipped + failed === total`. A stopped run keeps its counters and
 * `cancelled` says how many cells Stop withdrew.
 */
export interface TranslationRunDoc {
  status: TranslationRunStatus;
  createdBy: string;
  createdAt: LocapushTimestamp;
  /** Last counter or status change. */
  updatedAt: LocapushTimestamp;
  finishedAt?: LocapushTimestamp;
  scope: TranslationRunScope;
  total: number;
  done: number;
  skipped: number;
  failed: number;
  /** The plural cells in `skipped` because no engine able to write a plural is configured. */
  skippedPlural: number;
  /** Batches processed so far (by the callable; the scheduled continuation does not count here). */
  batches: number;
  perLocale: Record<string, TranslationRunLocaleProgress>;
  /** `ProjectDoc.publishedVersion` when the run started: a different value later means a publish. */
  publishedVersionAtStart: number;
  /** Characters of source text sent, for the per-character engines' estimate. */
  characters: number;
  stoppedBy?: string;
  /** Cells Stop withdrew before an engine answered them. */
  cancelled?: number;
  /** Set when `status === 'failed'`: why, in a sentence. */
  error?: string;
  undoneAt?: LocapushTimestamp;
  undoneBy?: string;
  /** What undo did: cells put back, and cells left alone because someone changed them since. */
  undo?: { restored: number; kept: number };
}

/**
 * `projects/{projectId}/translationRuns/{runId}/previousValues/{keyId}` — undo data for one key.
 *
 * A SUBCOLLECTION, NOT A MAP ON THE RUN DOCUMENT (deviation from brief §6, recorded in
 * docs/DECISIONS.md): 52 locales × 500 keys of previous text can exceed Firestore's 1 MiB document
 * limit, and a run document that grows with every batch would be rewritten in full on every
 * progress tick. Written by the worker in the SAME transaction that writes the translation, so a
 * value is recorded exactly when, and only when, it is replaced. Server-only (no client read).
 */
export interface TranslationRunPreviousDoc {
  /** Text before the run wrote, per locale; `null` when the key did not carry the locale. */
  values: Record<string, string | null>;
  /** Status before the run wrote, per locale. */
  statuses: Record<string, TranslationStatus | null>;
  /** What the run wrote, per locale. Undo restores a cell only while it still holds exactly this. */
  written: Record<string, string>;
  /** `KeyDoc.dirty` before the run's first write to this key. */
  dirtyBefore: boolean;
}

/* -------------------------------------------------------------------------- */
/* Which cells                                                                */
/* -------------------------------------------------------------------------- */

/** Does a cell with this status belong to a run of this mode? */
export function cellInRunScope(
  status: TranslationStatus | undefined,
  mode: TranslationRunMode,
  overwriteReviewed: boolean,
): boolean {
  switch (status) {
    case 'empty':
      return true;
    case 'machine':
    case 'outdated':
      // Item 2: never in `missing`; in the other two modes even if the text was once reviewed.
      return mode !== 'missing';
    case 'reviewed':
      return mode === 'everything' && overwriteReviewed;
    default:
      // `source`, or a locale the key does not carry.
      return false;
  }
}

/**
 * What a queued cell may replace when its result lands — the queue document's `replace` field.
 *
 * Decided by the MODE, not by the cell's status at planning time, so a cell that becomes reviewed
 * between planning and the result landing is still protected in every mode but the opted-in one.
 */
export function replacePermission(
  mode: TranslationRunMode,
  overwriteReviewed: boolean,
): 'machine' | 'reviewed' | undefined {
  if (mode === 'missing') return undefined;
  if (mode === 'everything' && overwriteReviewed) return 'reviewed';
  return 'machine';
}

/** The slice of a key the planner reads. */
export interface PlannableKey {
  id: string;
  type: KeyType;
  translations: Record<string, string>;
  status: Record<string, TranslationStatus>;
}

/** One cell a run will send. */
export interface PlannedCell {
  keyId: string;
  locale: string;
  type: KeyType;
  status: TranslationStatus;
  characters: number;
}

export interface TranslationPlanInput {
  keys: readonly PlannableKey[];
  sourceLocale: string;
  locales: readonly string[];
  mode: TranslationRunMode;
  overwriteReviewed: boolean;
  /** Whether a CONFIGURED engine in the run's chain can write a plural into this locale. */
  pluralCapable: (locale: string) => boolean;
}

export interface TranslationPlan {
  /** Cells to send, ordered locale by locale so a batch is one locale and one engine call. */
  cells: PlannedCell[];
  /** Plural cells in scope that no configured engine can write; counted, never sent. */
  skippedPlural: PlannedCell[];
  /** Distinct plural keys among the cells in scope (sent or skipped). */
  pluralKeys: number;
  /** Reviewed cells among `cells` — the number the "I understand" checkbox states. */
  reviewedCells: number;
  /** Source characters of `cells`. */
  characters: number;
  /** Cells in scope per locale (sent + skipped). */
  perLocale: Record<string, number>;
}

/**
 * The single planning rule, shared by `estimateTranslation` and `runBulkTranslation` so the number
 * the modal shows is the number the run counts. Pure: no clock, no I/O.
 *
 * A key whose source text is blank contributes nothing — there is nothing to translate, and the
 * worker would finish such a cell without a call anyway.
 */
export function planTranslationCells(input: TranslationPlanInput): TranslationPlan {
  const cells: PlannedCell[] = [];
  const skippedPlural: PlannedCell[] = [];
  const pluralKeys = new Set<string>();
  const perLocale: Record<string, number> = {};
  let reviewedCells = 0;
  let characters = 0;
  const capable = new Map<string, boolean>();

  for (const locale of input.locales) {
    if (locale === input.sourceLocale) continue;
    perLocale[locale] = 0;
    for (const key of input.keys) {
      const source = key.translations[input.sourceLocale] ?? '';
      if (source.trim() === '') continue;
      const status = key.status[locale];
      if (!cellInRunScope(status, input.mode, input.overwriteReviewed)) continue;
      // `cellInRunScope` returned true, so the status is defined.
      const cell: PlannedCell = {
        keyId: key.id,
        locale,
        type: key.type,
        status: status as TranslationStatus,
        characters: source.length,
      };
      perLocale[locale] += 1;
      if (key.type === 'plural') {
        pluralKeys.add(key.id);
        let can = capable.get(locale);
        if (can === undefined) {
          can = input.pluralCapable(locale);
          capable.set(locale, can);
        }
        if (!can) {
          skippedPlural.push(cell);
          continue;
        }
      }
      if (cell.status === 'reviewed') reviewedCells += 1;
      characters += cell.characters;
      cells.push(cell);
    }
  }

  return {
    cells,
    skippedPlural,
    pluralKeys: pluralKeys.size,
    reviewedCells,
    characters,
    perLocale,
  };
}

/* -------------------------------------------------------------------------- */
/* The callables' wire shapes                                                 */
/* -------------------------------------------------------------------------- */

/** Fields shared by the estimate and the run. */
export interface TranslationScopeRequest {
  projectId: string;
  /** Target locales, or `'all'` for every target locale of the project. */
  locales: readonly string[] | 'all';
  mode: TranslationRunMode;
  /** Required `true` to touch reviewed cells; ignored outside `everything`. Default false. */
  overwriteReviewed?: boolean;
  /** One engine for this run only. Absent = the project's chain. */
  engineOverride?: MtProvider;
  /** Limit to these keys (the selection). Absent = every key. At most 5,000. */
  keyIds?: readonly string[];
}

/** `estimateTranslation` request. Read-only. */
export type EstimateTranslationRequest = TranslationScopeRequest;

/** `estimateTranslation` response. */
export interface EstimateTranslationResult {
  /** The locales the scope resolved to. */
  locales: string[];
  /** Cells that would be sent for the requested mode. */
  cells: number;
  /** Source characters of those cells. */
  characters: number;
  /** Plural cells in scope that would be skipped: no configured engine can write them. */
  skippedPlural: number;
  /** Distinct plural keys in scope. */
  pluralKeys: number;
  /** Reviewed cells among `cells`. */
  reviewedCells: number;
  /** Cells in scope per locale (sent + skipped). */
  perLocale: Record<string, number>;
  /**
   * Cells each mode would send, for the three radios' live counts. `everything` assumes the
   * checkbox is ticked; `everythingReviewed` is how many reviewed cells that replaces.
   */
  byMode: {
    missing: number;
    missingAndAuto: number;
    everything: number;
    everythingReviewed: number;
  };
}

/** `runBulkTranslation` request. */
export interface RunBulkTranslationRequest extends TranslationScopeRequest {
  /**
   * Optional client-chosen run id (a Firestore auto id), so the panel can subscribe to the run
   * document before this call returns. Refused with `already-exists` if taken.
   */
  runId?: string;
}

/**
 * `runBulkTranslation` response. The call returns when the run is finished OR when its time budget
 * is spent; in the second case `status` is `'running'` and the scheduled worker finishes it.
 */
export interface RunBulkTranslationResult {
  runId: string;
  status: TranslationRunStatus;
  total: number;
  done: number;
  skipped: number;
  failed: number;
}

/** `stopTranslationRun` request. */
export interface StopTranslationRunRequest {
  projectId: string;
  runId: string;
}

/** `stopTranslationRun` response. Idempotent: stopping a finished run reports its status. */
export interface StopTranslationRunResult {
  /** True when this call stopped the run. */
  stopped: boolean;
  status: TranslationRunStatus;
  /** Cells withdrawn before an engine answered them. */
  cancelled: number;
}

/** `undoTranslationRun` request. */
export interface UndoTranslationRunRequest {
  projectId: string;
  runId: string;
}

/** `undoTranslationRun` response. */
export interface UndoTranslationRunResult {
  /** Cells put back to their value before the run. */
  restored: number;
  /** Cells left alone because they changed after the run wrote them. */
  kept: number;
}

/**
 * Why undo was refused: `HttpsError.details.reason`, code `failed-precondition` (`not-found` for
 * `run-not-found`). The `message` is a sentence for a toast.
 */
export type UndoRefusalReason =
  | 'run-not-found'
  | 'run-in-progress'
  | 'already-undone'
  | 'undo-window-expired'
  | 'published-since';
