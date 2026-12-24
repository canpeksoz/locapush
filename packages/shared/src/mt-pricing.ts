/**
 * What a machine translation costs, per model, dated.
 *
 * WHY THIS FILE EXISTS RATHER THAN A NUMBER IN A COMPONENT. Rates change, and a
 * rate hidden inside the screen that renders it is a rate nobody re-checks. This
 * table carries the date it was read and the source it was read from, so "is
 * this still right?" is a question the file itself answers.
 *
 * WHY IT IS IN `@locapush/shared`. The worker records tokens and the panel's Settings
 * screen turns them into dollars, and the panel cannot import from `functions/`
 * -- `firebase deploy` uploads that directory alone and nothing else resolves
 * it. This module is pure data and pure arithmetic, with no dependency on
 * firebase-admin or the Anthropic SDK, so it belongs where both sides reach it.
 *
 * THE STORED TOTALS ARE TOKENS, NOT DOLLARS. A dollar figure written into
 * Firestore is a rate frozen at write time: re-reading it after a price change
 * gives a number that is neither the old bill nor the new one. Tokens are what
 * actually happened, so tokens are what is stored, and the money is computed on
 * read from this table.
 */

import type { MtModel } from './firestore';
import type { MtProvider } from './mt-provider';

/**
 * HOW EACH ENGINE BILLS, AND WHY THAT HAD TO BECOME A TYPE — corrected 2026-09-15.
 *
 * Until today everything in this file assumed tokens, because when it was written the only engine
 * was Claude. `docs/mt-providers.md` recorded the consequence honestly and then nobody closed it:
 * *"`mt-pricing.ts` … knows Claude models only. Google and DeepL therefore report no usage at all —
 * they bill per character"*. Google then became the head of the default chain, and the note stayed
 * open.
 *
 * WHAT IT COST. The translate dialog estimated 36,440 characters of Google work at Claude's token
 * rates and printed **about $0.05**. At Google's per-character rate the same job is about **$0.73** —
 * wrong by roughly 14x, and wrong in the direction that makes a bill look safe. A hedge reading
 * "about four characters per token" was printed beside it, which is a token model's caveat attached
 * to a number no token model produced.
 *
 * So billing is now per PROVIDER and the shape is a discriminated union: a caller that prices a
 * character engine with a token rate stops compiling rather than being off by an order of
 * magnitude, and an engine whose rate this repo has not verified is `unpriced` rather than guessed.
 */
export type MtBilling =
  | {
      kind: 'tokens';
      /** Priced per model, because Claude's rate depends on which one ran. */
      ratesByModel: Readonly<Record<MtModel, MtModelRate>>;
      /** Everything this worker sends goes through Message Batches, at half price. */
      multiplier: number;
    }
  | {
      kind: 'characters';
      usdPerMillionCharacters: number;
      /** Characters this engine bills nothing for, per calendar month. */
      freeCharactersPerMonth: number;
    }
  | {
      kind: 'unpriced';
      /** Printed verbatim wherever a figure would otherwise go. */
      why: string;
    };

/** Dollars per million tokens, at the standard (non-batch) rate. */
export interface MtModelRate {
  inputPerMTok: number;
  outputPerMTok: number;
}

/**
 * The date these rates were read off the pricing page.
 *
 * Kept beside the numbers rather than in a commit message: a stale rate is only
 * detectable if the reader can see how old it is.
 */
export const MT_RATES_READ_ON = '2026-09-10';

/** Standard per-model rates, read on {@link MT_RATES_READ_ON}. */
export const MT_MODEL_RATES: Readonly<Record<MtModel, MtModelRate>> = {
  'claude-sonnet-5': { inputPerMTok: 2, outputPerMTok: 10 },
  'claude-opus-5': { inputPerMTok: 5, outputPerMTok: 25 },
};

/**
 * Everything this worker sends goes through the Message Batches API, which is
 * documented at 50% of standard price. The multiplier is applied here rather
 * than baked into the table above so the table stays comparable with the
 * published prices.
 */
export const MT_BATCH_PRICE_MULTIPLIER = 0.5;

/**
 * Cache reads are billed at a fraction of the input rate and cache writes at a
 * premium, but this worker sets no `cache_control` on any request -- its system
 * prompt is far below the minimum cacheable prefix, so a breakpoint would cache
 * nothing and only add a parameter that looks like it does something. The
 * counters exist in the stored totals anyway (see `MtUsageTotals`): if caching
 * is ever switched on, a total that had silently omitted those tokens would
 * under-report the bill from that day forward, and nobody would see it happen.
 *
 * These two multipliers are therefore NOT applied by {@link mtUsageCostUsd}
 * today, and it says so where it skips them.
 */
export const MT_CACHE_WRITE_MULTIPLIER = 1.25;
export const MT_CACHE_READ_MULTIPLIER = 0.1;

/**
 * The token counters this prices.
 *
 * Structurally the billable subset of `MtUsageTotals` -- `cells` is a
 * denominator for averages, not a quantity anyone charges for -- and declared
 * separately so a caller can price a delta it has not yet folded into a bucket.
 */
export interface MtUsageTotalsLike {
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
}

const TOKENS_PER_MTOK = 1_000_000;

/**
 * The dollar cost of one bucket of counters, at today's rates.
 *
 * COUNTED: `inputTokens`, `outputTokens` (which includes thinking tokens -- the
 * API bills reasoning as output), `cacheCreationInputTokens` and
 * `cacheReadInputTokens`, each at its own multiplier. Both cache counters are
 * zero on everything this worker has written so far, because it caches nothing;
 * they are in the arithmetic so that turning caching on does not silently make
 * the number too small.
 *
 * NOT COUNTED: server tool use (this worker declares no tools) and the priority
 * tier surcharge (batch requests are never priority). Both are absent from every
 * response this code can produce, so counting them would be counting zero with
 * extra steps -- but if either ever appears, this total is wrong and this
 * paragraph is where to start.
 */
export const MT_PROVIDER_BILLING: Readonly<Record<MtProvider, MtBilling>> = {
  /*
   * Google Cloud Translation v3, per character, with a monthly free allowance.
   *
   * PROVENANCE, stated because this table's whole discipline is that a rate carries where it came
   * from: these two figures were given by the product owner on 2026-09-15 and match Google's
   * published Cloud Translation pricing. They were NOT read off the pricing page from this machine
   * — no network read was made — so they are recorded as reported rather than as measured, and
   * `MT_RATES_READ_ON` above does not cover them.
   */
  google: { kind: 'characters', usdPerMillionCharacters: 20, freeCharactersPerMonth: 500_000 },
  /*
   * DeepL bills per character too, and this repo has no verified rate for it.
   *
   * `unpriced` rather than a plausible number: DeepL's price depends on the plan the key belongs to
   * (Free and Pro are different hosts and different terms — `deeplBaseUrl` picks between them from
   * the key itself), so any single figure here would be right for one account and wrong for
   * another. It is also not configured — `DEEPL_API_KEY` has no version — so nothing is priced
   * through it today.
   */
  deepl: {
    kind: 'unpriced',
    why: 'DeepL bills per character, and this build has no verified rate for it — the price depends on whether the key is Free or Pro.',
  },
  claude: { kind: 'tokens', ratesByModel: MT_MODEL_RATES, multiplier: MT_BATCH_PRICE_MULTIPLIER },
};

export function mtUsageCostUsd(model: MtModel, totals: MtUsageTotalsLike): number {
  const rate = MT_MODEL_RATES[model];
  const input = rate.inputPerMTok / TOKENS_PER_MTOK;
  const output = rate.outputPerMTok / TOKENS_PER_MTOK;
  const raw =
    totals.inputTokens * input +
    totals.outputTokens * output +
    totals.cacheCreationInputTokens * input * MT_CACHE_WRITE_MULTIPLIER +
    totals.cacheReadInputTokens * input * MT_CACHE_READ_MULTIPLIER;
  return raw * MT_BATCH_PRICE_MULTIPLIER;
}
