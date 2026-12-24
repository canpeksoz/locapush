/**
 * What became of the cells the last bulk translate sent — read off the live key documents.
 *
 * WHY THIS EXISTS, from the product owner's report of 2026-11-04: "I filter the untranslated keys
 * and press translate. Some translate and some do not." The screen had one sentence about the run,
 * written when the callable answered ("queued 300 cells … 48 are still queued"), and nothing after
 * that. Cells landed one by one under a live listener, rows left the Empty filter while somebody
 * watched, and the ones that never landed looked exactly like the ones still on their way. Nothing
 * could say "these 12 failed" because nothing in the browser knew.
 *
 * NO NEW READ. The panel already holds every key under `onSnapshot`, and the worker mirrors both
 * terminal outcomes onto the key (`mtUnroutable`, `mtFailed`), so every number here is a pure
 * function of what is already in memory, and it updates on the same snapshot that moves the rows.
 *
 * A CELL ASKED FOR AGAIN SHEDS ITS OLD MARK on the server (`enqueue.ts`, since 2026-11-04), so a
 * retry reads as waiting until its new outcome lands. Against a server older than that, the old
 * blur returns: a cell that had ALREADY failed before this run
 * still carries that mark while it is re-tried, so it reads `failed` until it lands (which clears
 * the mark) or fails again (which rewrites it). The summary is built after the callable answers,
 * and the callable drains what it can before answering, so that window is normally already closed;
 * for a cell the scheduled worker finishes later it lasts at most one run.
 */

import type { MtCell } from '@/lib/mt';
import type { KeyRecord } from '@/lib/keys';

export interface TranslationRunSummary {
  /** Cells the run sent and the server accepted. */
  total: number;
  /** Filled since — by the engine, or by a person; either way no longer owed. */
  landed: number;
  /** The worker tried and gave up: `KeyDoc.mtFailed`. */
  failed: number;
  /** No engine in the chain could take it: `KeyDoc.mtUnroutable`. */
  unroutable: number;
  /** Still a hole with no terminal mark, i.e. still in the queue. */
  waiting: number;
  /** The keys holding the failed and unroutable cells, for "show me". */
  stuckKeyIds: readonly string[];
}

function isHole(status: string | undefined): boolean {
  return status === 'empty' || status === 'outdated';
}

export function summarizeTranslationRun(
  cells: readonly MtCell[],
  keysById: ReadonlyMap<string, KeyRecord>,
): TranslationRunSummary {
  let landed = 0;
  let failed = 0;
  let unroutable = 0;
  let waiting = 0;
  const stuck = new Set<string>();
  for (const cell of cells) {
    const key = keysById.get(cell.keyId);
    // A key deleted since the run has nothing left owed; counting it as waiting would leave the
    // line saying "still queued" about work that cannot happen.
    if (key === undefined) {
      landed += 1;
      continue;
    }
    if (!isHole(key.status[cell.locale])) {
      landed += 1;
    } else if (key.mtFailed?.[cell.locale] !== undefined) {
      failed += 1;
      stuck.add(cell.keyId);
    } else if (key.mtUnroutable?.[cell.locale] !== undefined) {
      unroutable += 1;
      stuck.add(cell.keyId);
    } else {
      waiting += 1;
    }
  }
  return { total: cells.length, landed, failed, unroutable, waiting, stuckKeyIds: [...stuck] };
}

/** The strip's one sentence, in cells — the unit the callable and the dialog both speak. */
export function describeTranslationRun(summary: TranslationRunSummary): string {
  const n = (count: number): string => count.toLocaleString('en-US');
  const parts = [
    summary.waiting === 0
      ? `Auto translation finished: ${n(summary.landed)} of ${n(summary.total)} ${summary.total === 1 ? 'cell' : 'cells'} translated.`
      : `Auto translation in progress: ${n(summary.landed)} of ${n(summary.total)} ${summary.total === 1 ? 'cell' : 'cells'} translated.`,
  ];
  if (summary.failed > 0) parts.push(`${n(summary.failed)} failed.`);
  if (summary.unroutable > 0) {
    parts.push(`${n(summary.unroutable)} no engine of this project can translate.`);
  }
  if (summary.waiting > 0) {
    parts.push(`${n(summary.waiting)} still queued and will be translated within five minutes.`);
  }
  return parts.join(' ');
}

/** Where one key of a run stands. `incomplete` outranks `working`: a known failure is news. */
export type KeyRunState = 'done' | 'working' | 'incomplete';

export interface KeyRunOutcome {
  keyId: string;
  name: string;
  state: KeyRunState;
  landed: readonly string[];
  waiting: readonly string[];
  failed: readonly { locale: string; reason: string }[];
  unroutable: readonly { locale: string; reason: string }[];
}

const STATE_ORDER: Record<KeyRunState, number> = { incomplete: 0, working: 1, done: 2 };

/**
 * The run, key by key — the list that answers "which ones are finished and which are missing".
 *
 * Same classification as {@link summarizeTranslationRun}, cell for cell, so the list and the
 * totals above it can never disagree. Problems first, then work in progress, then the finished
 * keys, each group by name.
 */
export function keyOutcomes(
  cells: readonly MtCell[],
  keysById: ReadonlyMap<string, KeyRecord>,
): KeyRunOutcome[] {
  const byKey = new Map<
    string,
    {
      landed: string[];
      waiting: string[];
      failed: { locale: string; reason: string }[];
      unroutable: { locale: string; reason: string }[];
    }
  >();
  for (const cell of cells) {
    const entry = byKey.get(cell.keyId) ?? { landed: [], waiting: [], failed: [], unroutable: [] };
    byKey.set(cell.keyId, entry);
    const key = keysById.get(cell.keyId);
    if (key === undefined || !isHole(key.status[cell.locale])) {
      entry.landed.push(cell.locale);
      continue;
    }
    const failed = key.mtFailed?.[cell.locale];
    const unroutable = key.mtUnroutable?.[cell.locale];
    if (failed !== undefined) entry.failed.push({ locale: cell.locale, reason: failed });
    else if (unroutable !== undefined) {
      entry.unroutable.push({ locale: cell.locale, reason: unroutable });
    } else entry.waiting.push(cell.locale);
  }
  const out: KeyRunOutcome[] = [];
  for (const [keyId, entry] of byKey) {
    const state: KeyRunState =
      entry.failed.length + entry.unroutable.length > 0
        ? 'incomplete'
        : entry.waiting.length > 0
          ? 'working'
          : 'done';
    out.push({ keyId, name: keysById.get(keyId)?.name ?? keyId, state, ...entry });
  }
  return out.sort(
    (a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.name.localeCompare(b.name),
  );
}

/**
 * The run's cells that failed and are still owed, re-described from the key as it is NOW.
 *
 * The reason is read again rather than copied from the original cell: a cell that was `empty` when
 * the run started may be `outdated` by the time it is retried, and the worker only overwrites an
 * existing string when the reason says it may.
 */
export function failedCellsOf(
  cells: readonly MtCell[],
  keysById: ReadonlyMap<string, KeyRecord>,
): MtCell[] {
  const out: MtCell[] = [];
  for (const cell of cells) {
    const key = keysById.get(cell.keyId);
    if (key === undefined) continue;
    const status = key.status[cell.locale];
    if (!isHole(status) || key.mtFailed?.[cell.locale] === undefined) continue;
    out.push({
      keyId: cell.keyId,
      locale: cell.locale,
      reason: status === 'outdated' ? 'outdated' : 'empty',
    });
  }
  return out;
}
