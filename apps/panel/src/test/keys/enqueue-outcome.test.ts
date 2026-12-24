/**
 * The sentence a person reads after pressing translate.
 *
 * WHY IT IS TESTED SEPARATELY FROM THE SCREEN. It is the only place where what the server did is
 * turned into a claim about the world, and it has been wrong in that direction before: it used to
 * end "the worker picks it up on its next run", which was true and told the reader nothing about
 * the five-minute wait it was describing. Since 2026-09-15 the callable drains what fits inside its
 * own budget before answering, so the sentence reports an outcome AND a remainder — and a
 * remainder that goes unmentioned is the failure worth a test.
 */

import { describe, expect, it } from 'vitest';
import { describeEnqueueOutcome, type EnqueueMtResult } from '@/lib/mt';

function result(overrides: Partial<EnqueueMtResult> = {}): EnqueueMtResult {
  return { queued: 0, alreadyQueued: 0, skipped: 0, drained: 0, stillPending: 0, ...overrides };
}

describe('what the sentence says happened', () => {
  it('reports the work the call itself did, in the past tense', () => {
    const said = describeEnqueueOutcome(result({ queued: 12, drained: 12 }));
    expect(said).toContain('Queued 12 cells for machine translation.');
    expect(said).toContain('12 cells were translated now.');
    expect(said).not.toContain('still queued');
  });

  it('names the remainder when the drain did not cover the request', () => {
    // THE DESIGN, NOT A SHORTFALL: a callable has a 300-second ceiling, so a large request is
    // drained as far as it fits and the rest waits for the scheduled run. A sentence that stopped
    // after the drained cells would read as a finished job.
    const said = describeEnqueueOutcome(
      result({ queued: 20_000, drained: 6_400, stillPending: 13_600 }),
    );
    expect(said).toContain('6,400 cells were translated now.');
    expect(said).toContain('13,600 cells are still queued');
    expect(said).toContain('within five minutes');
  });

  it('says nothing about a drain that translated nothing', () => {
    // Every cell collapsed onto work already in flight: there is nothing to report as done, and a
    // "0 cells were translated now" would read as a failure rather than as a duplicate press.
    const said = describeEnqueueOutcome(result({ alreadyQueued: 4, stillPending: 4 }));
    expect(said).toContain('4 cells were already waiting.');
    expect(said).not.toContain('translated now');
    expect(said).toContain('4 cells are still queued');
  });

  it('agrees with itself in the singular', () => {
    const said = describeEnqueueOutcome(result({ queued: 1, drained: 1 }));
    expect(said).toBe('Queued 1 cell for machine translation. 1 cell was translated now.');
  });

  it('still refuses to claim work when the server reported none', () => {
    expect(describeEnqueueOutcome(result())).toBe('Nothing was queued.');
  });
});
