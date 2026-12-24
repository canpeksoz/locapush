/**
 * This month's machine-translation spend, read off the project document.
 *
 * THE DATA IS ALREADY THERE AND THIS ADDS NO QUERY. `ProjectDoc.mtUsage` is a
 * denormalised counter map keyed `${YYYY-MM}#${provider}#${variant}` — the whole
 * argument for why it lives on the project document rather than in a collection
 * is in `packages/shared/src/mt-usage.ts` — and the project shell has loaded that
 * document before any screen inside a project renders. Summing a handful of map
 * entries is the entire computation.
 *
 * THE THREE ANSWERS ARE DIFFERENT ANSWERS, and keeping them apart is the point
 * of this module. A project that has never machine-translated has NO `mtUsage`
 * field at all; a project that has, but not this month, has the field and no
 * bucket for the current month; and a project that has spent this month has
 * numbers. Rendering all three as "$0.00" would state a measurement that was
 * never taken — absent is not zero. Only the third is a figure.
 *
 * WHY THE ARITHMETIC IS SPLIT BY BUCKET. Opus costs 2.5x Sonnet per token,
 * Google bills in a different unit entirely, and the engine a project uses is a
 * setting somebody can change halfway through a month. A single monthly counter
 * would therefore be a number no rate can price. The key carries the provider and
 * the variant for exactly this reason, and each bucket is priced on its own terms.
 *
 * WHAT CHANGED 2026-09-15, AND WHAT THIS FILE USED TO GET WRONG.
 *
 * 1. THE KEY IS READ BY `parseMtUsageBucketKey` NOW, not by a splitter of this
 *    file's own. `parseBucketKey` here split on the FIRST `#` and read two parts,
 *    which against a three-part key returned `{ month, model: 'google#default' }`
 *    — a model name no rate table has, so a Google bucket landed in
 *    `unpricedModels` under a name that was not a model. Two readers of one key
 *    shape is one reader too many; `@locapush/shared` owns it.
 * 2. A PER-CHARACTER BUCKET IS PRICED PER CHARACTER. This is the bug that shipped
 *    elsewhere today and is written up in `mt-pricing.ts`: Google work priced at
 *    Claude's token rates printed about $0.05 where the real figure was about
 *    $0.73 — roughly 14x too small, and too small is the one direction a cost
 *    estimate must never be wrong in. `MT_PROVIDER_BILLING` is a discriminated
 *    union precisely so that mistake stops compiling, and this module switches on
 *    it rather than assuming tokens.
 * 3. THE FREE MONTHLY ALLOWANCE IS APPLIED, and it is applied per PROVIDER across
 *    the whole month rather than per bucket, because that is how the provider
 *    grants it. Summing characters first and subtracting the allowance once is
 *    the difference between one free block and one free block per bucket.
 * 4. LEGACY TWO-PART KEYS ARE CLAUDE'S and still price exactly as they did.
 *    Nothing is migrated; `2026-09#claude-sonnet-5` and
 *    `2026-09#claude#claude-sonnet-5` produce the same dollars.
 *
 * WHAT THE FREE ALLOWANCE FIGURE DOES NOT KNOW, stated because the number is
 * otherwise easy to over-read: the allowance is granted per provider ACCOUNT per
 * calendar month, and this module sees ONE project's counters. Several projects
 * on one Google account share one allowance, so `freeCharactersRemaining` is an
 * upper bound and the cost below it is a lower bound. It is reported anyway
 * because the single-project case is the common one and a missing allowance would
 * over-report every small month by up to $10; whoever wires a second project onto
 * the same account is the one who has to widen this.
 */

import {
  MT_PROVIDER_BILLING,
  MT_USAGE_DEFAULT_VARIANT,
  mtUsageCostUsd,
  mtUsageMonth,
  parseMtUsageBucketKey,
  type MtModel,
  type MtModelRate,
  type MtProvider,
  type MtUsageBucket,
  type MtUsageByBucket,
  type MtUsageTotals,
} from '@locapush/shared';

/**
 * One per-character provider's month, in the unit that provider actually bills in.
 *
 * SEPARATE FROM THE DOLLAR TOTAL because characters are a measurement and dollars
 * are a rate away from being a guess — the same split the token count already has.
 * The Settings card prints it beside the figure, and the translate dialog needs
 * the remaining allowance before a job runs, which is a question no dollar total
 * can answer.
 *
 * Only a provider whose billing is `kind: 'characters'` appears here. DeepL also
 * bills per character but is `unpriced` in this build, so its characters are not
 * in this list and its name is in {@link MtUsageSummary.unpricedModels} instead —
 * a rate this repo has not verified cannot produce an allowance figure either.
 */
export interface MtCharacterUsage {
  readonly provider: MtProvider;
  /**
   * Characters SENT this month, summed across that provider's buckets.
   *
   * Sent, not accepted: the provider bills a call whose result this worker later
   * rejects, and it bills the retry too. See `MtUsageTotals.charactersSent`.
   */
  readonly charactersSent: number;
  /** The provider's monthly grant, so `freeCharactersRemaining` is readable alone. */
  readonly freeCharactersPerMonth: number;
  /** Clamped at zero. An upper bound — see the note on the account-wide allowance above. */
  readonly freeCharactersRemaining: number;
}

/** What the Settings card has to render, as three distinguishable cases. */
export type MtUsageSummary =
  | {
      /** No `mtUsage` field, or no buckets in it: nothing has ever been translated. */
      readonly kind: 'never';
    }
  | {
      /** Spend exists, but not in the month asked about. */
      readonly kind: 'other-months';
      readonly month: string;
      /** The most recent month that does hold spend, so the card can say when. */
      readonly latestMonth: string;
    }
  | {
      readonly kind: 'spent';
      readonly month: string;
      /**
       * Every billable token this month, across buckets. Measured, not derived.
       *
       * Zero for a per-character bucket, where tokens are not a unit anybody
       * charges in — which is why this number alone can no longer stand in for
       * "how much work happened". {@link characters} carries the rest.
       */
      readonly tokens: number;
      /** Dollars at today's rates. Derived, and only as good as `MT_RATES_READ_ON`. */
      readonly costUsd: number;
      /** Translated cells this month, so the card can offer a per-cell average. */
      readonly cells: number;
      /**
       * What each per-character provider sent this month, and what is left of its
       * free allowance. Empty when no per-character bucket contributed.
       */
      readonly characters: readonly MtCharacterUsage[];
      /**
       * The buckets that contributed, by the name they go by, in sort order.
       *
       * A bucket's name is its VARIANT when the variant is what varies the rate
       * (`claude-sonnet-5`), and its PROVIDER when the variant is the placeholder
       * `MT_USAGE_DEFAULT_VARIANT` (`google`). Printing `default` would name the
       * one thing about the bucket that carries no information.
       */
      readonly models: readonly string[];
      /**
       * Buckets this build can put no dollar figure on.
       *
       * Three ways in, all with the same consequence: a model missing from the
       * rate table (retired, or written by a newer worker this panel has never
       * heard of), a provider whose billing is `unpriced` because no verified rate
       * exists for it (DeepL), and a key `parseMtUsageBucketKey` refuses outright.
       *
       * Their work is real and happened. Dropping them silently would make the
       * dollar figure quietly too small, which is the one direction a cost
       * estimate must never be wrong in without saying so. The first two are
       * counted in {@link tokens} and {@link cells}; the third is not, because a
       * key whose shape is unreadable gives no ground to believe its counters
       * belong to this month or are even tokens — it is named and nothing more.
       */
      readonly unpricedModels: readonly string[];
    };

const CHARACTERS_PER_MILLION = 1_000_000;

/**
 * The name a bucket goes by on screen.
 *
 * `MT_USAGE_DEFAULT_VARIANT` is written by an engine whose rate does not vary
 * within itself, so the variant distinguishes nothing and the provider is the
 * only informative half of the key.
 */
function bucketLabel(bucket: MtUsageBucket): string {
  return bucket.variant === MT_USAGE_DEFAULT_VARIANT ? bucket.provider : bucket.variant;
}

/** A type predicate, so pricing a variant this table has no row for cannot compile. */
function hasRate(
  rates: Readonly<Record<MtModel, MtModelRate>>,
  variant: string,
): variant is MtModel {
  return Object.prototype.hasOwnProperty.call(rates, variant);
}

/** All four counters, because all four are billed — see `mtUsageCostUsd`. */
function billableTokens(totals: MtUsageTotals): number {
  return (
    totals.inputTokens +
    totals.outputTokens +
    totals.cacheCreationInputTokens +
    totals.cacheReadInputTokens
  );
}

/**
 * Summarise one month of `mtUsage`.
 *
 * `now` is a parameter rather than a `new Date()` inside, so a test can ask
 * about a month it built a fixture for instead of about whichever month it
 * happens to run in — a test that read the clock would go green in September and
 * red in October for no change to this code.
 */
export function summariseMtUsage(usage: MtUsageByBucket | undefined, now: Date): MtUsageSummary {
  const entries = Object.entries(usage ?? {});
  if (entries.length === 0) return { kind: 'never' };

  const month = mtUsageMonth(now);
  let tokens = 0;
  let costUsd = 0;
  let cells = 0;
  const models: string[] = [];
  const unpricedModels: string[] = [];
  const otherMonths: string[] = [];
  /**
   * Characters per per-character provider, accumulated BEFORE any allowance is
   * subtracted. The allowance is monthly per provider, not per bucket, so it can
   * only be applied once the month's buckets are all in.
   */
  const charactersByProvider = new Map<MtProvider, number>();

  for (const [key, totals] of entries) {
    const parsed = parseMtUsageBucketKey(key);
    if (parsed === undefined) {
      // Neither shape. It cannot be attributed to a month or read as a quantity,
      // so none of its numbers are counted — but something is there, and a reader
      // who is told nothing would conclude nothing is.
      unpricedModels.push(key);
      continue;
    }
    if (parsed.month !== month) {
      otherMonths.push(parsed.month);
      continue;
    }

    const label = bucketLabel(parsed);
    tokens += billableTokens(totals);
    cells += totals.cells;
    models.push(label);

    const billing = MT_PROVIDER_BILLING[parsed.provider];
    switch (billing.kind) {
      case 'tokens': {
        if (hasRate(billing.ratesByModel, parsed.variant)) {
          costUsd += mtUsageCostUsd(parsed.variant, totals);
        } else {
          unpricedModels.push(label);
        }
        break;
      }
      case 'characters': {
        // Priced below, after the month's characters for this provider are summed.
        charactersByProvider.set(
          parsed.provider,
          (charactersByProvider.get(parsed.provider) ?? 0) + totals.charactersSent,
        );
        break;
      }
      case 'unpriced': {
        unpricedModels.push(label);
        break;
      }
    }
  }

  const characters: MtCharacterUsage[] = [];
  for (const [provider, charactersSent] of charactersByProvider) {
    const billing = MT_PROVIDER_BILLING[provider];
    // True by construction — only a `characters` provider was put in the map —
    // but the union has to be narrowed somewhere and a cast would be the wrong
    // somewhere.
    if (billing.kind !== 'characters') continue;
    const free = billing.freeCharactersPerMonth;
    const billed = Math.max(0, charactersSent - free);
    costUsd += (billed / CHARACTERS_PER_MILLION) * billing.usdPerMillionCharacters;
    characters.push({
      provider,
      charactersSent,
      freeCharactersPerMonth: free,
      freeCharactersRemaining: Math.max(0, free - charactersSent),
    });
  }
  characters.sort((a, b) => a.provider.localeCompare(b.provider));

  // `unpricedModels` can be non-empty with no attributed bucket behind it: an
  // unreadable key contributes a name and no numbers. Answering `never` then
  // would say "nothing has ever been translated" over the top of data this build
  // simply cannot read, which is the louder of the two wrong answers.
  if (models.length === 0 && unpricedModels.length === 0) {
    if (otherMonths.length === 0) return { kind: 'never' };
    // `YYYY-MM` is zero-padded so it sorts lexically — that is why the month is
    // stored in that form (see `mtUsageMonth`).
    const latestMonth = otherMonths.sort().at(-1) ?? month;
    return { kind: 'other-months', month, latestMonth };
  }

  return {
    kind: 'spent',
    month,
    tokens,
    costUsd,
    cells,
    characters,
    models: models.sort(),
    unpricedModels: unpricedModels.sort(),
  };
}

/** `2026-09` as `September 2026`; the card names the month it is talking about. */
export function monthLabel(month: string): string {
  const [year, index] = month.split('-');
  const at = Date.UTC(Number(year), Number(index) - 1, 1);
  if (Number.isNaN(at)) return month;
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(at);
}

/**
 * The dollar figure, rounded so it cannot claim more precision than it has.
 *
 * Under a cent is printed as `< $0.01` rather than `$0.00`: a project that has
 * translated something has spent something, and a total that reads as exactly
 * zero would say the opposite of what the token count next to it says.
 *
 * Exactly zero stays `$0.00`, and after the free allowance landed that is a state
 * a real month can be in: a Google month entirely inside the grant cost nothing,
 * and `< $0.01` would be the false statement there.
 */
export function formatUsd(amount: number): string {
  if (amount > 0 && amount < 0.01) return '< $0.01';
  return `$${amount.toFixed(2)}`;
}
