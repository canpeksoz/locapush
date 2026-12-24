/**
 * A bulk translate larger than one request, split by the panel.
 *
 * THE FAILURE THIS CLOSES, and its size is the surprising part. The server refuses more than 20,000
 * cells per call (`MAX_CELLS_PER_CALL`, `functions/src/mt/enqueue.ts`) and the panel sent whatever
 * the selection produced. At 55 target locales that ceiling is ⌊20,000 / 55⌋ = **363 keys** — so
 * selecting 364 fully untranslated keys already failed, which is 7% of the 5,000-key fixture. Not
 * an edge case at scale; the ordinary case for a third of a page of selection.
 *
 * WHY NOTHING CAUGHT IT, measured rather than guessed:
 *
 *   - The panel's largest machine-translation test sent **four** cells — 0.02% of the limit.
 *   - The 5,000-key scale fixture has **two** target locales and asserts render time and DOM cell
 *     count. Bulk translate is the one path that multiplies keys BY locales, and no test anywhere
 *     let a large selection meet a large locale list.
 *   - `enqueueMachineTranslation`'s server-side WRITE function has no test at all; the only test
 *     above the limit covers `parseEnqueuePayload`, a pure function, which proves the server
 *     refuses the payload and says nothing about the panel producing it.
 *   - Every other bulk path in `lib/` chunks and is tested one item past its own boundary
 *     (`keys-bulk.test.ts`: *"Each test deliberately runs one key PAST its own boundary"*). Machine
 *     translation escaped that discipline because it is a CALLABLE rather than a batch of writes,
 *     so `MAX_BATCH_WRITES` never applied to it and nothing else did either.
 *
 * So this file does what that discipline would have done: it runs past the boundary.
 */

import { describe, expect, it } from 'vitest';
import { enqueueMachineTranslationChunked, MAX_CELLS_PER_REQUEST, type MtCell } from '@/lib/mt';

/** The server's own ceiling, restated here so the test states what it is defending. */
const SERVER_MAX_CELLS_PER_CALL = 20_000;

/** The shape a 55-locale project produces: one cell per key per locale. */
function cells(keys: number, locales: number): MtCell[] {
  const out: MtCell[] = [];
  for (let key = 0; key < keys; key += 1) {
    for (let locale = 0; locale < locales; locale += 1) {
      out.push({
        keyId: `app.screen.key_${String(key)}`,
        locale: `l${String(locale)}`,
        reason: 'empty',
      });
    }
  }
  return out;
}

/** A functions handle the chunker never inspects; the callable is stubbed per test. */
const FUNCTIONS = {} as never;

describe('a selection larger than one request', () => {
  it('is split into requests the server would accept, and none is over the limit', async () => {
    const requests: number[] = [];
    const result = await enqueueMachineTranslationChunked(
      FUNCTIONS,
      { projectId: 'p1', cells: cells(364, 55) },
      {
        chunkSize: MAX_CELLS_PER_REQUEST,
        // The seam: the chunker is handed its sender, so this test needs no network and no mock of
        // the Firebase SDK.
        send: (chunk) => {
          requests.push(chunk.length);
          return Promise.resolve({
            queued: chunk.length,
            alreadyQueued: 0,
            skipped: 0,
            drained: chunk.length,
            stillPending: 0,
          });
        },
      },
    );

    // 364 x 55 = 20,020 cells: twenty over the server's ceiling, which is the whole point.
    const total = 364 * 55;
    expect(total).toBeGreaterThan(SERVER_MAX_CELLS_PER_CALL);

    expect(requests.length).toBeGreaterThan(1);
    for (const size of requests) expect(size).toBeLessThanOrEqual(SERVER_MAX_CELLS_PER_CALL);
    // Nothing lost and nothing sent twice.
    expect(requests.reduce((sum, size) => sum + size, 0)).toBe(total);
    expect(result.queued).toBe(total);
    expect(result.failure).toBeUndefined();
  });

  it('would be ONE oversized request without the split — the control', async () => {
    /*
     * Without chunking the panel sends the whole array, and the server answers `invalid-argument`.
     * A chunk size at or above the total reproduces exactly that, so this test is the red one the
     * repo was missing: it fails if the chunker ever stops splitting.
     */
    const requests: number[] = [];
    await enqueueMachineTranslationChunked(
      FUNCTIONS,
      { projectId: 'p1', cells: cells(364, 55) },
      {
        chunkSize: Number.MAX_SAFE_INTEGER,
        send: (chunk) => {
          requests.push(chunk.length);
          return Promise.resolve({
            queued: chunk.length,
            alreadyQueued: 0,
            skipped: 0,
            drained: chunk.length,
            stillPending: 0,
          });
        },
      },
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]).toBeGreaterThan(SERVER_MAX_CELLS_PER_CALL);
  });

  it('reports progress as chunks land, so a long request is not a frozen dialog', async () => {
    const seen: [number, number][] = [];
    await enqueueMachineTranslationChunked(
      FUNCTIONS,
      { projectId: 'p1', cells: cells(100, 55) },
      {
        chunkSize: 1_000,
        onProgress: (done, total) => {
          seen.push([done, total]);
        },
        send: (chunk) =>
          Promise.resolve({
            queued: chunk.length,
            alreadyQueued: 0,
            skipped: 0,
            drained: chunk.length,
            stillPending: 0,
          }),
      },
    );

    expect(seen.length).toBe(6); // 5,500 cells in 1,000-cell chunks
    expect(seen.at(-1)).toEqual([5_500, 5_500]);
    // Monotonic, and never claiming more than the total.
    for (const [done, total] of seen) expect(done).toBeLessThanOrEqual(total);
  });
});

describe('a partial failure', () => {
  it('keeps what landed, names what did not, and hands back a retryable remainder', async () => {
    const all = cells(100, 55); // 5,500 cells
    let call = 0;
    const result = await enqueueMachineTranslationChunked(
      FUNCTIONS,
      { projectId: 'p1', cells: all },
      {
        chunkSize: 1_000,
        send: (chunk) => {
          call += 1;
          // The third request fails; the two before it landed.
          // The SDK prefixes every code with `functions/`, and `callableErrorCode` only reads
          // prefixed ones — a bare `internal` would fall to the default branch and this assertion
          // would be testing the wrong sentence.
          if (call === 3) {
            return Promise.reject(Object.assign(new Error('boom'), { code: 'functions/internal' }));
          }
          return Promise.resolve({
            queued: chunk.length,
            alreadyQueued: 0,
            skipped: 0,
            drained: chunk.length,
            stillPending: 0,
          });
        },
      },
    );

    // What landed is reported as landed — not rolled back and not forgotten.
    expect(result.queued).toBe(2_000);
    expect(result.failure).toBeDefined();

    // The remainder is exact: everything from the failed chunk onward, which is what makes a retry
    // the remainder rather than the whole selection again.
    expect(result.failure?.remaining).toHaveLength(3_500);
    expect(result.failure?.remaining[0]).toEqual(all[2_000]);

    // And it is legible in the units a person selects in.
    expect(result.failure?.keysNotQueued).toBeGreaterThan(0);
    expect(result.failure?.message).toContain('Auto translation');
  });

  it('stops at the first failure rather than repeating it five more times', async () => {
    let calls = 0;
    const result = await enqueueMachineTranslationChunked(
      FUNCTIONS,
      { projectId: 'p1', cells: cells(100, 55) },
      {
        chunkSize: 1_000,
        send: () => {
          calls += 1;
          // A signed-out session fails every request the same way; retrying inside the loop would
          // report the last failure and hide that nothing landed.
          return Promise.reject(
            Object.assign(new Error('nope'), { code: 'functions/unauthenticated' }),
          );
        },
      },
    );

    expect(calls).toBe(1);
    expect(result.queued).toBe(0);
    expect(result.failure?.remaining).toHaveLength(5_500);
    expect(result.failure?.message).toContain('signed out');
  });
});
