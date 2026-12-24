import { describe, expect, it } from 'vitest';
import {
  MT_USAGE_DEFAULT_VARIANT,
  addMtUsage,
  charactersSentInMonth,
  emptyMtUsageTotals,
  isEmptyMtUsage,
  mtUsageBucketKey,
  mtUsageMonth,
  parseMtUsageBucketKey,
} from '../src/mt-usage';
import { MT_MODEL_RATES, MT_RATES_READ_ON, mtUsageCostUsd } from '../src/mt-pricing';

describe('mtUsageMonth', () => {
  it('is UTC, and zero-padded so the keys sort lexically', () => {
    expect(mtUsageMonth(new Date('2026-09-10T12:00:00Z'))).toBe('2026-09');
    expect(mtUsageMonth(new Date('2026-12-31T23:59:59Z'))).toBe('2026-12');
    // The trap: 23:30 on the 31st in a +02:00 zone is already the next month
    // locally. The bucket must not depend on where the worker happens to run.
    expect(mtUsageMonth(new Date('2026-09-30T23:30:00Z'))).toBe('2026-09');
    expect(mtUsageMonth(new Date('2026-10-01T00:30:00Z'))).toBe('2026-10');
    expect(
      mtUsageMonth(new Date('2026-01-05T00:00:00Z')) <
        mtUsageMonth(new Date('2026-10-05T00:00:00Z')),
    ).toBe(true);
  });
});

describe('mtUsageBucketKey', () => {
  const at = new Date('2026-09-10T12:00:00Z');

  it('splits the month by provider AND by what varies the rate inside it', () => {
    // A month alone cannot be priced: Opus is 2.5x Sonnet per token, and since 2026-09-15 a bucket
    // may also be a per-CHARACTER engine, which no token rate can turn into money at all.
    expect(mtUsageBucketKey(at, 'claude', 'claude-sonnet-5')).toBe(
      '2026-09#claude#claude-sonnet-5',
    );
    expect(mtUsageBucketKey(at, 'claude', 'claude-opus-5')).toBe('2026-09#claude#claude-opus-5');
    expect(mtUsageBucketKey(at, 'google', MT_USAGE_DEFAULT_VARIANT)).toBe('2026-09#google#default');
  });

  it('produces a key Firestore will accept as a map field', () => {
    // A map key may not contain a dot; a model id does not, and neither separator introduces one.
    expect(mtUsageBucketKey(at, 'claude', 'claude-sonnet-5')).not.toContain('.');
    expect(mtUsageBucketKey(at, 'google', MT_USAGE_DEFAULT_VARIANT)).not.toContain('.');
  });
});

describe('parseMtUsageBucketKey', () => {
  const at = new Date('2026-09-10T12:00:00Z');

  it('reads a three-part key as itself', () => {
    expect(parseMtUsageBucketKey('2026-09#google#default')).toEqual({
      month: '2026-09',
      provider: 'google',
      variant: 'default',
      legacy: false,
    });
  });

  it('reads a two-part key as Claude, because that is what it was when it was written', () => {
    /*
     * NOT A MIGRATION. Every two-part key was written when Claude was the only engine, so its
     * second segment is a model and its provider is the default — exactly as an absent
     * `MtQueueDoc.provider` still means Claude. Rewriting those documents would change how the same
     * numbers are spelled and nothing else.
     */
    expect(parseMtUsageBucketKey('2026-09#claude-sonnet-5')).toEqual({
      month: '2026-09',
      provider: 'claude',
      variant: 'claude-sonnet-5',
      legacy: true,
    });
  });

  it('refuses a key that is neither shape, rather than pricing it as something it is not', () => {
    // THE CONTROL. A key from a future writer must drop out of the arithmetic visibly, not be
    // parsed into a provider it does not name.
    expect(parseMtUsageBucketKey('2026-09')).toBeUndefined();
    expect(parseMtUsageBucketKey('2026-09#mystery#default')).toBeUndefined();
    expect(parseMtUsageBucketKey('2026-09#google#default#extra')).toBeUndefined();
    expect(parseMtUsageBucketKey('#google#default')).toBeUndefined();
    expect(parseMtUsageBucketKey('')).toBeUndefined();
  });

  it('round-trips every key the writer can produce', () => {
    for (const [provider, variant] of [
      ['claude', 'claude-sonnet-5'],
      ['claude', 'claude-opus-5'],
      ['google', MT_USAGE_DEFAULT_VARIANT],
      ['deepl', MT_USAGE_DEFAULT_VARIANT],
    ] as const) {
      const parsed = parseMtUsageBucketKey(mtUsageBucketKey(at, provider, variant));
      expect(parsed, `${provider}/${variant}`).toEqual({
        month: '2026-09',
        provider,
        variant,
        legacy: false,
      });
    }
  });
});

describe('addMtUsage', () => {
  it('accumulates every counter and the cell count', () => {
    const totals = addMtUsage(
      addMtUsage(emptyMtUsageTotals(), {
        inputTokens: 100,
        outputTokens: 20,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
      }),
      { inputTokens: 50, outputTokens: 5, cacheCreationInputTokens: 7, cacheReadInputTokens: 3 },
    );
    expect(totals).toEqual({
      inputTokens: 150,
      outputTokens: 25,
      cacheCreationInputTokens: 7,
      cacheReadInputTokens: 3,
      cells: 2,
      // Absent on a token delta, and absent reads as zero rather than as a field to copy.
      charactersSent: 0,
    });
    expect(isEmptyMtUsage(totals)).toBe(false);
    expect(isEmptyMtUsage(emptyMtUsageTotals())).toBe(true);
  });

  it('accumulates characters, so a per-character bucket has a balance to show', () => {
    const totals = addMtUsage(
      addMtUsage(emptyMtUsageTotals(), {
        inputTokens: 0,
        outputTokens: 0,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        charactersSent: 1_200,
      }),
      {
        inputTokens: 0,
        outputTokens: 0,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        charactersSent: 800,
      },
    );
    expect(totals.charactersSent).toBe(2_000);
    expect(totals.cells).toBe(2);
    // A bucket with characters and no tokens is not empty — it is exactly the Google case, and a
    // worker that skipped the write on it would lose the whole balance.
    expect(isEmptyMtUsage(totals)).toBe(false);
  });
});

describe('mtUsageCostUsd', () => {
  it('prices a million input tokens at half the published rate, because everything is batched', () => {
    const cost = mtUsageCostUsd('claude-sonnet-5', {
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    });
    expect(cost).toBeCloseTo(MT_MODEL_RATES['claude-sonnet-5'].inputPerMTok / 2, 10);
  });

  it('charges output more than input, and Opus more than Sonnet', () => {
    const tokens = {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    };
    const sonnet = mtUsageCostUsd('claude-sonnet-5', tokens);
    const opus = mtUsageCostUsd('claude-opus-5', tokens);
    expect(opus).toBeGreaterThan(sonnet);
    expect(mtUsageCostUsd('claude-sonnet-5', { ...tokens, outputTokens: 0 })).toBeLessThan(
      mtUsageCostUsd('claude-sonnet-5', { ...tokens, inputTokens: 0 }),
    );
  });

  it('counts cache tokens, so switching caching on cannot shrink the bill silently', () => {
    const withCache = mtUsageCostUsd('claude-sonnet-5', {
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationInputTokens: 1_000_000,
      cacheReadInputTokens: 1_000_000,
    });
    expect(withCache).toBeGreaterThan(0);
  });

  it('carries the date its rates were read', () => {
    expect(MT_RATES_READ_ON).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('the month balance behind the free allowance', () => {
  const SEPTEMBER = new Date('2026-09-15T12:00:00Z');
  function bucket(charactersSent: number): Record<string, number> {
    return {
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      cells: 1,
      charactersSent,
    };
  }
  /** The map as Firestore hands it back, which is looser than the interface. */
  function usage(entries: Record<string, Record<string, number>>) {
    return entries as unknown as Parameters<typeof charactersSentInMonth>[0];
  }

  it('sums this month, this provider, and nothing else', () => {
    const sent = charactersSentInMonth(
      usage({
        '2026-09#google#default': bucket(400_000),
        '2026-09#google#nmt': bucket(50_000),
        // Another month, another provider, and a shape no reader knows.
        '2026-08#google#default': bucket(9_000_000),
        '2026-09#deepl#default': bucket(1_000),
        '2026-09#claude#claude-sonnet-5': bucket(0),
        'not-a-bucket': bucket(777),
      }),
      SEPTEMBER,
      'google',
    );
    expect(sent).toBe(450_000);
  });

  /**
   * UNKNOWN IS NOT ZERO, and this is the assertion that keeps the dialog honest. Every one of these
   * inputs would sum to 0, and a 0 would be printed as "500,000 characters remain" — a promise made
   * about an account this build cannot see.
   */
  it('answers undefined when this month has no bucket for this engine', () => {
    expect(charactersSentInMonth(undefined, SEPTEMBER, 'google')).toBeUndefined();
    expect(charactersSentInMonth(usage({}), SEPTEMBER, 'google')).toBeUndefined();
    expect(
      charactersSentInMonth(usage({ '2026-08#google#default': bucket(120) }), SEPTEMBER, 'google'),
    ).toBeUndefined();
    expect(
      charactersSentInMonth(
        usage({ '2026-09#claude#claude-sonnet-5': bucket(0) }),
        SEPTEMBER,
        'google',
      ),
    ).toBeUndefined();
    // A bucket that IS there and really is zero answers zero, not undefined.
    expect(
      charactersSentInMonth(usage({ '2026-09#google#default': bucket(0) }), SEPTEMBER, 'google'),
    ).toBe(0);
  });

  it('reads a bucket written before the field existed as zero rather than NaN', () => {
    // Every bucket written before 2026-09-15 has no `charactersSent`. An interface cannot make a
    // document true, and `undefined + n` is NaN, which would render as "NaN characters remain".
    const legacy = usage({
      '2026-09#google#default': {
        inputTokens: 0,
        outputTokens: 0,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        cells: 3,
      },
    });
    expect(charactersSentInMonth(legacy, SEPTEMBER, 'google')).toBe(0);
  });

  it('rolls the month over in UTC, on the boundary', () => {
    const map = usage({ '2026-09#google#default': bucket(1_234) });
    expect(charactersSentInMonth(map, new Date('2026-09-30T23:59:59Z'), 'google')).toBe(1_234);
    expect(charactersSentInMonth(map, new Date('2026-10-01T00:00:00Z'), 'google')).toBeUndefined();
  });

  it('counts a legacy two-part key as Claude, where it belongs', () => {
    const map = usage({ '2026-09#claude-sonnet-5': bucket(5) });
    expect(charactersSentInMonth(map, SEPTEMBER, 'google')).toBeUndefined();
    expect(charactersSentInMonth(map, SEPTEMBER, 'claude')).toBe(5);
  });
});
