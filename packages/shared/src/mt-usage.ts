/**
 * Where machine translation's spend is recorded -- tokens for an engine that bills in them,
 * characters for one that bills per character -- and why it is recorded THERE.
 *
 * THE REQUIREMENT: at 55 locales the running cost must not be invisible, and the
 * panel must be able to show it without reading the whole queue.
 *
 * TWO CONSTRAINTS DECIDE THE SHAPE.
 *
 * 1. `firestore.rules` denies clients every read of `projects/{id}/mtQueue/**`,
 *    and the rules enumerate their subcollections explicitly -- a new
 *    `mtUsage` subcollection would be denied by the trailing catch-all, and
 *    changing that is a rules edit, not a functions edit. The project document
 *    is already readable by any member (`allow get: if isMember(projectId)`).
 *    So the total lives ON THE PROJECT DOCUMENT.
 * 2. A screen that reads a collection to display one number does not scale --
 *    the same reasoning that put `keyCount` and `draftDirty` on the project
 *    document rather than counting keys. Totals per project are therefore
 *    denormalised counters, incremented as results land. One `get` on a project
 *    the panel has already loaded answers "what has this cost this month".
 *
 * THE SHAPE, precisely, so the Settings lane can be briefed against it:
 *
 * ```
 * projects/{projectId}.mtUsage: {
 *   "2026-09#claude#claude-sonnet-5": {
 *     inputTokens: 128400,
 *     outputTokens: 41200,
 *     cacheCreationInputTokens: 0,
 *     cacheReadInputTokens: 0,
 *     cells: 812,
 *     charactersSent: 0,
 *   },
 *   "2026-09#google#default": {
 *     inputTokens: 0, outputTokens: 0,
 *     cacheCreationInputTokens: 0, cacheReadInputTokens: 0,
 *     cells: 340,
 *     charactersSent: 436800,
 *   },
 *   "2026-09#claude-opus-5": { ... },   // two parts: written before the provider segment existed
 * }
 * ```
 *
 * WHY THE KEY CARRIES A VARIANT. A month alone cannot be priced: Opus costs
 * 2.5x Sonnet per token and `ProjectDoc.mtModel` is a setting somebody can
 * change halfway through a month, so a single monthly token count would be a
 * number no rate can turn into money. Splitting by model keeps the arithmetic
 * exact -- sum `mtUsageCostUsd(model, totals)` over the buckets whose key starts
 * with the month. The month is UTC and zero-padded (`YYYY-MM`) so the keys sort
 * lexically, and the separator is `#` because a Firestore map key may not
 * contain a dot.
 *
 * WHY IT DOES NOT GROW WITHOUT BOUND. One entry per month per model in use:
 * twenty-four entries after two years on both models. Old months are readable
 * history, not a leak, and pruning them is a decision for whoever wants a
 * retention policy, not a side effect of accounting.
 *
 * WHAT IT IS NOT: it is not a bill. It is what this system asked for and what
 * the API said it charged, in tokens, which is the only thing that stays true
 * after a price change. Money is computed on read, in `mt-pricing.ts`.
 *
 * THE PROVIDER SEGMENT, ADDED 2026-09-15. The key is now
 * `${YYYY-MM}#${provider}#${variant}` -- three parts -- and the four steps this file listed as the
 * cost of a second provider were followed exactly as written. `variant` is what makes the rate
 * differ WITHIN a provider: the model id for Claude, and the literal `default` for an engine whose
 * rate does not vary, which is Google today.
 *
 * TWO-PART KEYS ALREADY WRITTEN ARE CLAUDE'S and stay readable, the same way an absent
 * `MtQueueDoc.provider` still means `DEFAULT_MT_PROVIDER`. Nothing migrates and nothing is
 * rewritten; the reader recognises both shapes.
 *
 * CHARACTERS ARE COUNTED BESIDE TOKENS, because Google bills per character and a token counter
 * cannot hold that. They are counted as SENT rather than as accepted -- see
 * {@link MtUsageTotals.charactersSent} for why, which is the difference between a balance that is
 * conservative and one that is wrong in the direction that matters.
 *
 * WHAT THE DEFERRAL COST, written down because the deferral itself was reasonable. The paragraph
 * this replaces read: "no second provider exists to price, and a key shape nobody can price yet is
 * a migration for nothing", with the four steps to take "the day a second engine is wired up". A
 * second engine was wired up -- Google became the head of the default chain -- and nobody re-read
 * this. Four days later the panel's translate dialog priced 36,440 characters of Google work at
 * Claude's token rates: $0.05 against a real $0.73. A note that waits for an event needs something
 * that fires when the event happens; prose in a header is not that thing.
 *
 * WHY THIS IS IN `@locapush/shared` AND NOT IN `functions/`. The worker writes these
 * counters and the panel's Settings screen reads them, and the panel cannot
 * import from `functions/` -- `firebase deploy` uploads that directory alone and
 * nothing else resolves it. Everything here is pure: no firebase-admin, no
 * Anthropic SDK, no clock of its own. The one piece that is NOT pure --
 * `mtUsageIncrement`, which needs `FieldValue` -- stays on the functions side.
 */

import { DEFAULT_MT_PROVIDER, type MtProvider } from './mt-provider';

/**
 * The third segment for a provider whose rate does not vary within itself.
 *
 * Google has one per-character price, so there is nothing for the segment to distinguish; writing
 * a constant keeps every key three parts, which is what lets the reader tell a new key from a
 * legacy two-part one without guessing.
 */
export const MT_USAGE_DEFAULT_VARIANT = 'default';

/**
 * Tokens one result added to the running total.
 *
 * Separate from {@link MtUsageTotals} because a delta has no `cells`: one result
 * is one cell, and letting a caller pass a count would let it pass the wrong one.
 */
export interface MtUsageDelta {
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  /**
   * Characters this call sent, for a per-character engine.
   *
   * Optional, because a token engine sends none that anybody bills for and a required zero at every
   * call site is a field people copy without reading. Absent reads as zero.
   */
  charactersSent?: number;
}

/** The field on the project document that carries the counters. */
export const MT_USAGE_FIELD = 'mtUsage';

/** One bucket's counters. */
export interface MtUsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  /** How many translated cells contributed, so a per-cell average is available. */
  cells: number;
  /**
   * Characters SENT to a per-character engine, counted at the moment of the call.
   *
   * SENT, NOT ACCEPTED, and the distinction is the whole value of the number. This worker
   * validates results after they arrive — a placeholder the engine dropped, a plural missing a
   * category — and rejects some of them. The provider billed that call anyway, and the retry bills
   * again. A counter that only added up accepted cells would therefore report a balance smaller
   * than the real one, and it would be smallest exactly when a project is churning through retries,
   * which is when the free allowance is closest to running out.
   *
   * Zero on a token-billed bucket, where it would be a second unit nobody charges in.
   */
  charactersSent: number;
}

/** `projects/{projectId}.mtUsage`, keyed by {@link mtUsageBucketKey}. */
export type MtUsageByBucket = Record<string, MtUsageTotals>;

/** `YYYY-MM` in UTC. Stated as UTC because a month boundary in local time is a different month. */
export function mtUsageMonth(at: Date): string {
  return `${String(at.getUTCFullYear())}-${String(at.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * The map key one result belongs under: `${YYYY-MM}#${provider}#${variant}`.
 *
 * `variant` is what varies the rate inside one provider — the model for Claude, and
 * {@link MT_USAGE_DEFAULT_VARIANT} for an engine with a single price.
 */
export function mtUsageBucketKey(at: Date, provider: MtProvider, variant: string): string {
  return `${mtUsageMonth(at)}#${provider}#${variant}`;
}

/** What a bucket key names, with a legacy two-part key read as Claude's. */
export interface MtUsageBucket {
  month: string;
  provider: MtProvider;
  variant: string;
  /** True for a `${YYYY-MM}#${model}` key written before the provider segment existed. */
  legacy: boolean;
}

/**
 * Read a bucket key, whichever shape it is in.
 *
 * THE LEGACY SHAPE IS NOT A BUG TO MIGRATE, it is history that is still true: every two-part key
 * was written when Claude was the only engine, so its second segment is a model and its provider is
 * `DEFAULT_MT_PROVIDER`. Rewriting those documents would be a migration whose only outcome is that
 * the same numbers are spelled differently.
 *
 * `undefined` for anything that is neither shape, so a key from a future writer is dropped from the
 * arithmetic rather than silently priced as something it is not.
 */
export function parseMtUsageBucketKey(key: string): MtUsageBucket | undefined {
  const parts = key.split('#');
  if (parts.length === 2) {
    const [month, variant] = parts;
    if (month === undefined || variant === undefined || month === '' || variant === '') {
      return undefined;
    }
    return { month, provider: DEFAULT_MT_PROVIDER, variant, legacy: true };
  }
  if (parts.length === 3) {
    const [month, provider, variant] = parts;
    if (month === undefined || provider === undefined || variant === undefined) return undefined;
    if (provider !== 'google' && provider !== 'deepl' && provider !== 'claude') return undefined;
    if (month === '' || variant === '') return undefined;
    return { month, provider, variant, legacy: false };
  }
  return undefined;
}

/**
 * How many characters this project has already sent to one engine in the calendar month of `at`.
 *
 * WHAT IT IS AND WHAT IT IS NOT. It is OUR record — what this build counted as it made the calls —
 * and it is not the provider's. The two drift by construction: calls made outside this project or
 * from a console do not pass through here at all, providers round and batch in their own way, and a
 * month rolls over in whatever timezone the vendor bills in while this function rolls it over in
 * UTC. It is good enough to say whether a free allowance is nearly gone; the billing console is the
 * authority on what is owed, and every screen that prints this number has to say so.
 *
 * `undefined` when this month has no bucket for this engine at all, which is NOT the same as zero
 * and must not be shown as a full allowance. A project that translated through Google earlier in
 * the month — before this counter existed, or from another project sharing the vendor account — has
 * a real balance nobody here can see, and printing "500,000 remain" would be a number invented to
 * fill a gap. Buckets from another month, another provider, or of no readable shape contribute
 * nothing either way.
 */
export function charactersSentInMonth(
  usage: MtUsageByBucket | undefined,
  at: Date,
  provider: MtProvider,
): number | undefined {
  const month = mtUsageMonth(at);
  let sent: number | undefined;
  for (const [key, totals] of Object.entries(usage ?? {})) {
    const parsed = parseMtUsageBucketKey(key);
    if (parsed === undefined) continue;
    if (parsed.month !== month || parsed.provider !== provider) continue;
    // `?? 0` past the type, deliberately: every bucket written before 2026-09-15 has no
    // `charactersSent` field, and a document is the one thing an interface cannot make true.
    sent = (sent ?? 0) + (totals.charactersSent ?? 0);
  }
  return sent;
}

/** An empty bucket, so a reader never has to distinguish absent from zero. */
export function emptyMtUsageTotals(): MtUsageTotals {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    cells: 0,
    charactersSent: 0,
  };
}

/** Add one result's tokens to a running in-memory total. */
export function addMtUsage(totals: MtUsageTotals, delta: MtUsageDelta): MtUsageTotals {
  return {
    inputTokens: totals.inputTokens + delta.inputTokens,
    outputTokens: totals.outputTokens + delta.outputTokens,
    cacheCreationInputTokens: totals.cacheCreationInputTokens + delta.cacheCreationInputTokens,
    cacheReadInputTokens: totals.cacheReadInputTokens + delta.cacheReadInputTokens,
    cells: totals.cells + 1,
    charactersSent: totals.charactersSent + (delta.charactersSent ?? 0),
  };
}

/** True when nothing was spent, so the worker can skip a write that adds zero. */
export function isEmptyMtUsage(totals: MtUsageTotals): boolean {
  return (
    totals.inputTokens === 0 &&
    totals.outputTokens === 0 &&
    totals.cacheCreationInputTokens === 0 &&
    totals.cacheReadInputTokens === 0 &&
    totals.cells === 0 &&
    totals.charactersSent === 0
  );
}
