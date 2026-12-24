/**
 * Version allocation, and the batch arithmetic that cannot be measured on the
 * emulator.
 */

import { describe, expect, it } from 'vitest';
import { NEVER_PUBLISHED_VERSION } from '@locapush/shared';
import { nextVersion } from '../../src/publish/versions';
import { MAX_BATCH_WRITES, chunkDirtyWrites } from '../../src/publish/publish';
import type { DirtyWrite } from '../../src/publish/dirty';

describe('nextVersion', () => {
  it('gives v1 to a project that has never published', () => {
    expect(nextVersion([NEVER_PUBLISHED_VERSION, 0])).toBe(1);
    expect(nextVersion([])).toBe(1);
  });

  it('moves forward from the highest of the three records', () => {
    expect(nextVersion([15, 15, 1, 2, 15])).toBe(16);
  });

  it('steps over an ORPHAN directory a dead publish left behind', () => {
    // The project document and the manifest both say v15, because the run that
    // wrote directory 16 died before either of them. Allocating 16 again would
    // write into a directory that is supposed to be immutable.
    expect(nextVersion([15, 15, 14, 15, 16])).toBe(17);
  });

  it('steps over a MANIFEST that is ahead of the project document', () => {
    // The other half of the same story: the run died after the manifest and
    // before the release document, so the apps are on 16 and the panel is on 15.
    expect(nextVersion([15, 16, 16])).toBe(17);
  });

  it('ignores a malformed candidate rather than letting it drag the version down', () => {
    expect(nextVersion([15, Number.NaN, -4, Number.POSITIVE_INFINITY])).toBe(16);
  });

  it('never repeats a number, whatever order the candidates arrive in', () => {
    expect(nextVersion([3, 9, 1])).toBe(nextVersion([1, 3, 9]));
  });
});

describe('chunkDirtyWrites', () => {
  // Alternating values on purpose: a chunker that dropped the per-id value and
  // wrote one shared flag would still pass a fixture where every value is the
  // same, and writing both directions in one run is the whole point of the
  // shape (product owner, 2026-09-10).
  const ids = (count: number): DirtyWrite[] =>
    Array.from({ length: count }, (_, i) => ({ id: `k${String(i)}`, dirty: i % 2 === 0 }));

  it('fits the documented Firestore limit exactly, and not one write more', () => {
    // THE EMULATOR ACCEPTS A 501-WRITE BATCH. Production does not. So this is
    // measured as arithmetic here rather than "proved" by a green emulator run,
    // which would prove nothing about the limit at all.
    expect(MAX_BATCH_WRITES).toBe(500);
    const chunks = chunkDirtyWrites(ids(500));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toHaveLength(500);
  });

  it('splits at the boundary', () => {
    const chunks = chunkDirtyWrites(ids(501));
    expect(chunks.map((chunk) => chunk.length)).toEqual([500, 1]);
  });

  it('loses nothing and duplicates nothing across chunks', () => {
    const source = ids(1234);
    const flattened = chunkDirtyWrites(source).flat();
    expect(flattened).toEqual(source);
    expect(new Set(flattened).size).toBe(source.length);
  });

  it('produces no chunks at all for an empty draft', () => {
    expect(chunkDirtyWrites([])).toEqual([]);
  });
});
