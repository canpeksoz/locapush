/**
 * Collapsing a key's many target statuses into the one status the keys grid shows.
 *
 * The grid's chips count KEYS, not cells: `Empty 214 · Machine 1,032 · Outdated 17 · Reviewed 21`
 * has to sum to the project's key count, so a key holding 55 different target statuses still owns
 * exactly one. Pure like the status module: no clocks, no Firestore, no mutation of its inputs.
 */

import type { KeyState, TranslationStatus } from './status';

/**
 * Worst first: a key is reported at its worst visible target status, because the chip has to draw
 * the editor's attention to the work that is outstanding rather than hide it behind the work that
 * is done. `source` is absent — the source locale is never one of the things being measured.
 */
export const ROLLUP_PRECEDENCE: readonly TranslationStatus[] = [
  'empty',
  'outdated',
  'machine',
  'reviewed',
];

export interface RollupInput {
  sourceLocale: string;
  /** The target locales the grid is currently showing; the source locale is ignored if listed. */
  visibleLocales: readonly string[];
}

/** Position in {@link ROLLUP_PRECEDENCE}; a lower number is a worse status. */
function precedenceOf(status: TranslationStatus): number {
  const index = ROLLUP_PRECEDENCE.indexOf(status);
  return index === -1 ? ROLLUP_PRECEDENCE.length : index;
}

/**
 * A visible locale the key does not carry reads as `empty`, since the app would fall back to the
 * source string, which is exactly what `empty` means. A stored `source` status on a locale that is
 * not the project's source locale is a malformed document and reads as `empty` for the same reason.
 */
function visibleStatus(state: KeyState, locale: string): TranslationStatus {
  const status: TranslationStatus | undefined = state.status[locale];
  if (status === undefined || status === 'source') return 'empty';
  return status;
}

/**
 * The worst status among the visible target locales, under {@link ROLLUP_PRECEDENCE}.
 *
 * When the visible set contains no target locale at all — it is empty, or holds nothing but the
 * source locale — the answer is `empty`: no visible locale renders a translation, so the key has
 * nothing to show for itself. That keeps the function total and keeps the chips summing to the key
 * count whatever the grid is filtered to.
 */
export function rollupStatus(state: KeyState, input: RollupInput): TranslationStatus {
  let worst: TranslationStatus | undefined;
  for (const locale of input.visibleLocales) {
    if (locale === input.sourceLocale) continue;
    const status = visibleStatus(state, locale);
    if (worst === undefined || precedenceOf(status) < precedenceOf(worst)) worst = status;
  }
  return worst ?? 'empty';
}

/**
 * One bucket per status, every key counted exactly once under its {@link rollupStatus}.
 *
 * The invariant the grid's chips depend on: `empty + outdated + machine + reviewed` equals
 * `keys.length`, and `source` is always 0.
 */
export function rollupCounts(
  keys: readonly KeyState[],
  input: RollupInput,
): Record<TranslationStatus, number> {
  const counts: Record<TranslationStatus, number> = {
    source: 0,
    empty: 0,
    machine: 0,
    reviewed: 0,
    outdated: 0,
  };
  for (const key of keys) {
    counts[rollupStatus(key, input)] += 1;
  }
  return counts;
}
