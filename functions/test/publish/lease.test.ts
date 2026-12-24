/**
 * The publish lease (`functions/src/publish/lease.ts`) when releasing it fails.
 *
 * The run has already finished, and its result or its own error is what the caller must see: a
 * release that fails is logged and the lease expires by itself. Taking, refusing and expiring the
 * lease against Firestore are covered in `rules-tests/mcp.test.ts`.
 */

import type { Firestore } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';
import { withPublishLease } from '../../src/publish/lease';

/** Takes the lease (first transaction), then fails every release (later transactions). */
function releaseFails(): Firestore {
  let transactions = 0;
  const tx = {
    get: () => Promise.resolve({ exists: true, get: () => undefined }),
    update: () => undefined,
  };
  return {
    doc: () => ({}),
    runTransaction: (body: (t: typeof tx) => Promise<unknown>) => {
      transactions += 1;
      return transactions === 1 ? body(tx) : Promise.reject(new Error('UNAVAILABLE'));
    },
  } as unknown as Firestore;
}

describe('withPublishLease when the release fails', () => {
  it("returns the run's result", async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(withPublishLease(releaseFails(), 'p', () => Promise.resolve('v7'))).resolves.toBe(
      'v7',
    );
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it("keeps the run's own error", async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(
      withPublishLease(releaseFails(), 'p', () =>
        Promise.reject(new Error('manifest write failed')),
      ),
    ).rejects.toThrow('manifest write failed');
    log.mockRestore();
  });
});
