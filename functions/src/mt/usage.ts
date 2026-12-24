/**
 * The ONE part of usage accounting that cannot live in `@locapush/shared`: the
 * Firestore write.
 *
 * The shape, the bucket keys, the arithmetic and the whole argument for
 * recording tokens on the project document are in `@locapush/shared`'s `mt-usage.ts`,
 * because the panel's Settings screen reads what this writes and the panel
 * cannot import from `functions/`. Read that module first; this file only turns
 * a bucket of counters into an increment fragment.
 */

import { FieldValue } from 'firebase-admin/firestore';
import { MT_USAGE_FIELD, type MtUsageTotals } from '@locapush/shared';

/**
 * The fields one batch's tokens add to the project document.
 *
 * `FieldValue.increment`, not a read-modify-write: two workers, or one worker
 * and a retry of itself, must not each store the total they happened to read.
 * It is also why the counters are increments rather than a recomputed sum -- a
 * total that can only be right if every historical queue document still exists
 * is a total waiting to go wrong.
 *
 * Returned as a fragment rather than written here so the caller can fold it into
 * the SAME `set(..., { merge: true })` that raises `draftDirty`: one write per
 * drained batch instead of two. Merge is what creates the intermediate maps --
 * writing `{ mtUsage: { [bucket]: { inputTokens: increment(n) } } }` touches
 * exactly that leaf and leaves every other bucket alone. A string field path
 * would have needed backtick quoting, because a bucket key starts with a digit
 * and carries a `#`.
 */
export function mtUsageIncrement(
  bucketKey: string,
  totals: MtUsageTotals,
): Record<string, unknown> {
  return {
    [MT_USAGE_FIELD]: {
      [bucketKey]: {
        inputTokens: FieldValue.increment(totals.inputTokens),
        outputTokens: FieldValue.increment(totals.outputTokens),
        cacheCreationInputTokens: FieldValue.increment(totals.cacheCreationInputTokens),
        cacheReadInputTokens: FieldValue.increment(totals.cacheReadInputTokens),
        cells: FieldValue.increment(totals.cells),
        // Characters SENT, for a per-character engine. Zero on a token bucket, where incrementing
        // by zero costs one field and keeps every bucket the same shape to read.
        charactersSent: FieldValue.increment(totals.charactersSent),
      },
    },
  };
}
