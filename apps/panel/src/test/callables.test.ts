/**
 * The narrowing half of `lib/callables.ts`.
 *
 * `callableErrorCode` is exercised in `publish/failures.test.tsx`, where the
 * codes it strips are the ones a real refusal carries; this file covers the
 * other half — the guards that keep a response the panel did not write from
 * reaching a sentence.
 *
 * THE FINITE GUARD IS WHY THIS FILE EXISTS. Mutating `Number.isFinite(value)`
 * away left every panel test green: both callers' own suites feed them plausible
 * numbers, so nothing measured what happens when a deploy sends `NaN`. It is a
 * one-word guard with a visible failure — "NaN cells were already waiting" — so
 * it is pinned here rather than left to the next reader to rediscover.
 */

import { describe, expect, it } from 'vitest';
import { optionalWireCount, wireCount, wireRecord } from '@/lib/callables';

describe('wireRecord', () => {
  it('passes an object through and reads anything else as empty', () => {
    expect(wireRecord({ queued: 3 })).toEqual({ queued: 3 });
    expect(wireRecord(null)).toEqual({});
    expect(wireRecord(undefined)).toEqual({});
    expect(wireRecord('published')).toEqual({});
    // An array IS an object, and reading fields off it yields undefined rather
    // than throwing, which is the degradation every caller already handles.
    expect(wireRecord([1, 2])).toEqual([1, 2]);
  });
});

describe('wireCount', () => {
  it('keeps a real number, including zero and a negative one', () => {
    expect(wireCount(12)).toBe(12);
    expect(wireCount(0)).toBe(0);
    expect(wireCount(-1)).toBe(-1);
  });

  it('reads a missing or non-numeric field as zero', () => {
    expect(wireCount(undefined)).toBe(0);
    expect(wireCount('12')).toBe(0);
    expect(wireCount(null)).toBe(0);
  });

  it('reads NaN and the infinities as zero, because they render as words', () => {
    // `typeof NaN === 'number'`, so a guard that only checks the type would put
    // "NaN cells were already waiting" and "Published vInfinity" on screen.
    expect(wireCount(Number.NaN)).toBe(0);
    expect(wireCount(Number.POSITIVE_INFINITY)).toBe(0);
    expect(wireCount(Number.NEGATIVE_INFINITY)).toBe(0);
  });
});

describe('optionalWireCount', () => {
  it('keeps a real number, zero included', () => {
    expect(optionalWireCount(4)).toBe(4);
    expect(optionalWireCount(0)).toBe(0);
  });

  it('stays ABSENT for anything else, because presence is itself information', () => {
    // `ReleaseOutcome.markedDirtyKeys` is written only by a rollback, so a 0
    // substituted here would claim a publish marked nothing dirty when it was
    // never asked the question.
    expect(optionalWireCount(undefined)).toBeUndefined();
    expect(optionalWireCount(Number.NaN)).toBeUndefined();
    expect(optionalWireCount('2')).toBeUndefined();
  });
});
