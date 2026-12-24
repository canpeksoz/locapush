/**
 * The month's machine-translation total, and the three different things it can
 * report.
 *
 * EVERY EXPECTED DOLLAR FIGURE BELOW IS WORKED OUT BY HAND from the published
 * rates, not by calling `mtUsageCostUsd` a second time. A test that priced the
 * fixture with the same function under test would agree with any rate table,
 * including an empty one, and would go green if the batch multiplier were
 * silently dropped — which is precisely the failure that would make the panel
 * under-report a bill by half.
 *
 * THE SAME RULE NOW COVERS THE PER-CHARACTER RATES, and it has already caught
 * something once: pricing Google's characters with Claude's token table printed a
 * figure about 14x too small elsewhere in this repo today. The Google expectations
 * below are computed from $20 per million characters and a 500,000-character
 * monthly grant, written out longhand, and at least one of them asserts what the
 * number is NOT — a bucket with no tokens in it would price at $0.00 under any
 * token table, so an assertion that only checked a token path would have passed
 * on the broken code.
 */

import { describe, expect, it } from 'vitest';
import type { MtUsageByBucket, MtUsageTotals } from '@locapush/shared';
import { formatUsd, monthLabel, summariseMtUsage } from '@/routes/settings/mt-usage-summary';

/** September 2026, in UTC — the month every fixture below is keyed to. */
const IN_SEPTEMBER = new Date('2026-09-15T12:00:00Z');

function totals(overrides: Partial<MtUsageTotals> = {}): MtUsageTotals {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    cells: 0,
    charactersSent: 0,
    ...overrides,
  };
}

describe('a project that has never machine-translated', () => {
  /**
   * ABSENT IS NOT ZERO, and this is the assertion that keeps the screen honest.
   * `mtUsage` is written by the worker as results land, so a missing field means
   * no result has ever landed — a different fact from "spent nothing", and one a
   * `$0.00` would misreport.
   */
  it('is its own answer, not a zero', () => {
    expect(summariseMtUsage(undefined, IN_SEPTEMBER)).toEqual({ kind: 'never' });
  });

  it('reads an empty map the same way', () => {
    expect(summariseMtUsage({}, IN_SEPTEMBER)).toEqual({ kind: 'never' });
  });
});

describe('a project that has translated, but not this month', () => {
  it('names the latest month that does hold spend', () => {
    const usage: MtUsageByBucket = {
      '2026-07#claude-sonnet-5': totals({ inputTokens: 10, cells: 1 }),
      '2026-08#claude-sonnet-5': totals({ inputTokens: 10, cells: 1 }),
    };

    expect(summariseMtUsage(usage, IN_SEPTEMBER)).toEqual({
      kind: 'other-months',
      month: '2026-09',
      // `YYYY-MM` is zero-padded so it sorts lexically; that is the whole reason
      // the month is stored in that form.
      latestMonth: '2026-08',
    });
  });
});

describe('a month with spend', () => {
  /**
   * Two models in one month, which is the case the bucket key exists for:
   * `mtModel` is a setting somebody can change mid-month, and Opus costs 2.5x
   * Sonnet, so a month-only token count could not be priced at all.
   *
   * By hand, at the rates in `mt-pricing.ts` and the 50% Message Batches price:
   *   Sonnet  1,000,000 in × $2/MTok  = $2.00
   *             200,000 out × $10/MTok = $2.00   → $4.00 × 0.5 = $2.00
   *   Opus      100,000 in × $5/MTok  = $0.50
   *              20,000 out × $25/MTok = $0.50   → $1.00 × 0.5 = $0.50
   *   Total $2.50 over 1,320,000 tokens and 900 cells.
   */
  it('sums tokens and prices each model in its own bucket', () => {
    const usage: MtUsageByBucket = {
      '2026-09#claude-sonnet-5': totals({
        inputTokens: 1_000_000,
        outputTokens: 200_000,
        cells: 800,
      }),
      '2026-09#claude-opus-5': totals({
        inputTokens: 100_000,
        outputTokens: 20_000,
        cells: 100,
      }),
      // Last month's, which must not be in any of the numbers above.
      '2026-08#claude-sonnet-5': totals({ inputTokens: 9_000_000, cells: 5_000 }),
    };

    expect(summariseMtUsage(usage, IN_SEPTEMBER)).toEqual({
      kind: 'spent',
      month: '2026-09',
      tokens: 1_320_000,
      costUsd: 2.5,
      cells: 900,
      characters: [],
      models: ['claude-opus-5', 'claude-sonnet-5'],
      unpricedModels: [],
    });
  });

  /**
   * Cache tokens are zero on everything the worker has written so far, because
   * it sets no `cache_control`. They are in the arithmetic anyway: if caching is
   * ever switched on, a total that had quietly omitted them would under-report
   * the bill from that day forward and nobody would see it happen.
   *
   * By hand: cache writes are billed at 1.25x the input rate and cache reads at
   * 0.1x, so at Sonnet's $2/MTok — 400,000 × $2 × 1.25 = $1.00 and
   * 1,000,000 × $2 × 0.1 = $0.20, giving $1.20 × 0.5 = $0.60.
   */
  it('counts cache tokens in both the token total and the price', () => {
    const usage: MtUsageByBucket = {
      '2026-09#claude-sonnet-5': totals({
        cacheCreationInputTokens: 400_000,
        cacheReadInputTokens: 1_000_000,
        cells: 12,
      }),
    };

    const summary = summariseMtUsage(usage, IN_SEPTEMBER);
    expect(summary.kind).toBe('spent');
    if (summary.kind !== 'spent') return;
    expect(summary.tokens).toBe(1_400_000);
    expect(summary.costUsd).toBeCloseTo(0.6, 10);
  });

  /**
   * A bucket naming a model this build has no rate for.
   *
   * Its TOKENS are real and are counted; its dollars cannot be computed by any
   * table here. Dropping it silently would make the figure quietly too small,
   * which is the one direction a cost estimate must never be wrong in without
   * saying so — hence `unpricedModels`, which the card prints.
   */
  it('counts an unknown model’s tokens and refuses to price them', () => {
    const usage: MtUsageByBucket = {
      '2026-09#claude-sonnet-5': totals({ inputTokens: 1_000_000, cells: 4 }),
      '2026-09#claude-neptune-9': totals({ inputTokens: 500_000, cells: 2 }),
    };

    const summary = summariseMtUsage(usage, IN_SEPTEMBER);
    expect(summary.kind).toBe('spent');
    if (summary.kind !== 'spent') return;
    expect(summary.tokens).toBe(1_500_000);
    expect(summary.cells).toBe(6);
    // Only Sonnet's million input tokens are priced: $2.00 × 0.5 = $1.00.
    expect(summary.costUsd).toBeCloseTo(1, 10);
    expect(summary.unpricedModels).toEqual(['claude-neptune-9']);
  });

  /**
   * The month is UTC because `mtUsageMonth` writes it in UTC. Asked about an
   * instant that is still August in UTC, September's bucket is not this month's.
   */
  it('takes the month in UTC, as the worker writes it', () => {
    const usage: MtUsageByBucket = {
      '2026-09#claude-sonnet-5': totals({ inputTokens: 100, cells: 1 }),
    };
    const lastSecondOfAugustUtc = new Date('2026-08-31T23:59:59Z');

    expect(summariseMtUsage(usage, lastSecondOfAugustUtc)).toEqual({
      kind: 'other-months',
      month: '2026-08',
      latestMonth: '2026-09',
    });
  });
});

describe('the two key shapes', () => {
  /**
   * Buckets written before the provider segment existed carry no provider and are
   * Claude's, the same way an absent `MtQueueDoc.provider` means `claude`. They
   * are history, not a migration: rewriting them would spell the same numbers
   * differently and change nothing.
   *
   * By hand: 1,000,000 in × $2/MTok = $2.00 and 200,000 out × $10/MTok = $2.00,
   * so $4.00 × 0.5 = $2.00.
   */
  it('prices a legacy two-part key as Claude’s', () => {
    const usage: MtUsageByBucket = {
      '2026-09#claude-sonnet-5': totals({
        inputTokens: 1_000_000,
        outputTokens: 200_000,
        cells: 800,
      }),
    };

    expect(summariseMtUsage(usage, IN_SEPTEMBER)).toEqual({
      kind: 'spent',
      month: '2026-09',
      tokens: 1_200_000,
      costUsd: 2,
      cells: 800,
      characters: [],
      models: ['claude-sonnet-5'],
      unpricedModels: [],
    });
  });

  /**
   * The same work, spelled the new way, has to come out identical — otherwise the
   * day the worker starts writing three-part keys would show as a step in the
   * chart with no change in what was spent.
   */
  it('prices the three-part spelling of the same bucket identically', () => {
    const counters = totals({ inputTokens: 1_000_000, outputTokens: 200_000, cells: 800 });
    const legacy = summariseMtUsage({ '2026-09#claude-sonnet-5': counters }, IN_SEPTEMBER);
    const explicit = summariseMtUsage({ '2026-09#claude#claude-sonnet-5': counters }, IN_SEPTEMBER);

    expect(explicit).toEqual(legacy);
    expect(explicit.kind).toBe('spent');
    if (explicit.kind !== 'spent') return;
    expect(explicit.costUsd).toBe(2);
    // Named by its variant, not by `claude`: the variant is what varies the rate.
    expect(explicit.models).toEqual(['claude-sonnet-5']);
  });

  /**
   * A key that is neither shape — a stray field, or a fourth segment from a
   * writer this build has never seen.
   *
   * IT USED TO BE DROPPED ENTIRELY, and a project holding nothing else read as
   * "never machine-translated". That sentence is a claim about the project, made
   * over the top of data this build simply could not parse. It is now named in
   * `unpricedModels` and contributes no number: the month cannot be trusted, so
   * neither can its counters, but the reader is told something is there.
   */
  it('names an unparseable key rather than dropping it', () => {
    const usage: MtUsageByBucket = {
      nonsense: totals({ inputTokens: 5 }),
      // `openai` is not in the `MtProvider` union, so this is not a bucket key
      // either, however much it looks like one.
      '2026-09#openai#gpt-9': totals({ inputTokens: 7 }),
    };

    expect(summariseMtUsage(usage, IN_SEPTEMBER)).toEqual({
      kind: 'spent',
      month: '2026-09',
      tokens: 0,
      costUsd: 0,
      cells: 0,
      characters: [],
      models: [],
      unpricedModels: ['2026-09#openai#gpt-9', 'nonsense'],
    });
  });
});

describe('a per-character engine', () => {
  /**
   * THE 14x BUG, ASSERTED AGAINST. Google bills $20 per million characters with
   * the first 500,000 of each month free. 1,500,000 characters therefore bill
   * 1,000,000 of them: 1,000,000 ÷ 1,000,000 × $20 = $20.00.
   *
   * The second assertion is the one that matters. A Google bucket carries no
   * tokens at all — that is the whole reason `charactersSent` exists — so ANY
   * token table applied to it returns $0.00. The code that shipped elsewhere
   * today did exactly that and printed a figure roughly 14x too small. A test
   * that only checked "the cost is 20" against a correct implementation would
   * also have been satisfied by a 0 it never looked at, so the 0 is named here.
   */
  it('prices characters per character, not per token', () => {
    const usage: MtUsageByBucket = {
      '2026-09#google#default': totals({ charactersSent: 1_500_000, cells: 300 }),
    };

    const summary = summariseMtUsage(usage, IN_SEPTEMBER);
    expect(summary.kind).toBe('spent');
    if (summary.kind !== 'spent') return;
    expect(summary.costUsd).toBeCloseTo(20, 10);
    // What a token rate would have produced from the same bucket, because the
    // bucket holds no tokens to price.
    expect(summary.tokens).toBe(0);
    expect(summary.costUsd).not.toBe(0);
    // Named by its provider: `default` distinguishes nothing and naming it would
    // print the one part of the key that carries no information.
    expect(summary.models).toEqual(['google']);
    expect(summary.unpricedModels).toEqual([]);
    expect(summary.cells).toBe(300);
  });

  /**
   * Inside the grant, the month cost nothing, and `$0.00` is then the true
   * statement rather than the evasive one.
   *
   * By hand: 200,000 sent against a 500,000 grant bills 0 characters and leaves
   * 300,000.
   */
  it('applies the free monthly allowance, so a month inside it costs zero', () => {
    const usage: MtUsageByBucket = {
      '2026-09#google#default': totals({ charactersSent: 200_000, cells: 40 }),
    };

    const summary = summariseMtUsage(usage, IN_SEPTEMBER);
    expect(summary.kind).toBe('spent');
    if (summary.kind !== 'spent') return;
    expect(summary.costUsd).toBe(0);
    expect(summary.characters).toEqual([
      {
        provider: 'google',
        charactersSent: 200_000,
        freeCharactersPerMonth: 500_000,
        freeCharactersRemaining: 300_000,
      },
    ]);
  });

  /**
   * THE ALLOWANCE IS MONTHLY PER PROVIDER, NOT PER BUCKET. Two Google buckets in
   * one month share one grant, so 400,000 + 400,000 bills 300,000 characters —
   * $6.00 — where an allowance applied per bucket would have billed nothing and
   * reported a free month twice over.
   */
  it('spends one allowance across a provider’s buckets, not one each', () => {
    const usage: MtUsageByBucket = {
      '2026-09#google#default': totals({ charactersSent: 400_000, cells: 40 }),
      // A second variant from the same engine; the key shape permits it and the
      // allowance does not care how the month was split up.
      '2026-09#google#nmt': totals({ charactersSent: 400_000, cells: 40 }),
    };

    const summary = summariseMtUsage(usage, IN_SEPTEMBER);
    expect(summary.kind).toBe('spent');
    if (summary.kind !== 'spent') return;
    expect(summary.costUsd).toBeCloseTo(6, 10);
    expect(summary.characters).toEqual([
      {
        provider: 'google',
        charactersSent: 800_000,
        freeCharactersPerMonth: 500_000,
        freeCharactersRemaining: 0,
      },
    ]);
  });

  /**
   * DeepL bills per character too and this build has no verified rate for it —
   * the price depends on whether the key is Free or Pro. `unpriced` is therefore
   * the honest state, and it takes the same route an unknown model takes: cells
   * counted, no dollars, named on screen. Its characters are NOT in `characters`,
   * because a rate nobody has verified cannot produce an allowance figure either.
   */
  it('names an unpriced provider and puts no dollars against it', () => {
    const usage: MtUsageByBucket = {
      '2026-09#deepl#default': totals({ charactersSent: 900_000, cells: 10 }),
    };

    const summary = summariseMtUsage(usage, IN_SEPTEMBER);
    expect(summary.kind).toBe('spent');
    if (summary.kind !== 'spent') return;
    expect(summary.costUsd).toBe(0);
    expect(summary.cells).toBe(10);
    expect(summary.characters).toEqual([]);
    expect(summary.models).toEqual(['deepl']);
    expect(summary.unpricedModels).toEqual(['deepl']);
  });

  /**
   * A month with both engines in it, which is what the routing chain makes normal
   * rather than exceptional: Google takes what it can carry and Claude takes the
   * plurals it cannot.
   *
   * By hand:
   *   Claude  1,000,000 in × $2/MTok  = $2.00
   *             200,000 out × $10/MTok = $2.00   → $4.00 × 0.5 = $2.00
   *   Google  1,500,000 sent − 500,000 free = 1,000,000 × $20/Mchar = $20.00
   *   Total $22.00 over 1,200,000 tokens and 850 cells.
   */
  it('sums a month holding both a token engine and a character engine', () => {
    const usage: MtUsageByBucket = {
      '2026-09#claude#claude-sonnet-5': totals({
        inputTokens: 1_000_000,
        outputTokens: 200_000,
        cells: 800,
      }),
      '2026-09#google#default': totals({ charactersSent: 1_500_000, cells: 50 }),
    };

    const summary = summariseMtUsage(usage, IN_SEPTEMBER);
    expect(summary.kind).toBe('spent');
    if (summary.kind !== 'spent') return;
    expect(summary.costUsd).toBeCloseTo(22, 10);
    expect(summary.tokens).toBe(1_200_000);
    expect(summary.cells).toBe(850);
    expect(summary.models).toEqual(['claude-sonnet-5', 'google']);
    expect(summary.unpricedModels).toEqual([]);
    expect(summary.characters).toEqual([
      {
        provider: 'google',
        charactersSent: 1_500_000,
        freeCharactersPerMonth: 500_000,
        freeCharactersRemaining: 0,
      },
    ]);
  });

  /** Last month's characters are last month's, including its allowance. */
  it('keeps another month’s characters out of this month’s allowance', () => {
    const usage: MtUsageByBucket = {
      '2026-08#google#default': totals({ charactersSent: 5_000_000, cells: 900 }),
      '2026-09#google#default': totals({ charactersSent: 100_000, cells: 20 }),
    };

    const summary = summariseMtUsage(usage, IN_SEPTEMBER);
    expect(summary.kind).toBe('spent');
    if (summary.kind !== 'spent') return;
    expect(summary.costUsd).toBe(0);
    expect(summary.characters).toEqual([
      {
        provider: 'google',
        charactersSent: 100_000,
        freeCharactersPerMonth: 500_000,
        freeCharactersRemaining: 400_000,
      },
    ]);
  });
});

describe('the numbers as they are printed', () => {
  it('names the month in words', () => {
    expect(monthLabel('2026-09')).toBe('September 2026');
  });

  /**
   * Under a cent is `< $0.01`, never `$0.00`: a project that has translated
   * something has spent something, and a total reading exactly zero would
   * contradict the token count printed beside it. Exactly zero stays `$0.00`,
   * which a month entirely inside the free allowance genuinely is.
   */
  it('never rounds a real cost down to zero', () => {
    expect(formatUsd(0.004)).toBe('< $0.01');
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(2.5)).toBe('$2.50');
  });
});
