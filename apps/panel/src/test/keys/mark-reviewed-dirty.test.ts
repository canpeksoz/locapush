/**
 * When `Mark reviewed` dirties a key, and when it does not.
 *
 * The product owner's ruling of 2026-09-11, pinned in both directions: `dirty`
 * means the published bundle would carry something else now, so a review that
 * only moves `machine -> reviewed` sets no flag, and the one review that DOES
 * change a shipped string -- `markReviewed` blanking a whitespace-only cell and
 * re-typing it `empty`, which drops it from its locale bundle -- sets it.
 *
 * `writeMarkReviewed` is called DIRECTLY rather than through the bulk bar,
 * because a whitespace-only translation is not a row the grid fixtures can
 * carry and the assertion here is about one write, not about a screen. The
 * writes are read back off the batch mocks, which is the same seam
 * `bulk.test.tsx` reads.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranslationStatus } from '@locapush/shared';

const mocks = vi.hoisted(() => ({
  collection: vi.fn(),
  doc: vi.fn(),
  serverTimestamp: vi.fn(),
  writeBatch: vi.fn(),
  batchUpdate: vi.fn(),
  batchSet: vi.fn(),
  batchCommit: vi.fn(),
}));

/**
 * Every Firestore symbol `lib/keys.ts` imports has to be present, not only the
 * ones this file exercises: the module reads them all at import time, so a
 * factory that omits one dies before a test runs.
 */
vi.mock('firebase/firestore', () => ({
  collection: mocks.collection,
  doc: mocks.doc,
  getDocs: vi.fn(),
  increment: vi.fn(),
  limit: vi.fn(),
  onSnapshot: vi.fn(),
  orderBy: vi.fn(),
  query: vi.fn(),
  runTransaction: vi.fn(),
  serverTimestamp: mocks.serverTimestamp,
  writeBatch: mocks.writeBatch,
}));

const { writeMarkReviewed } = await import('@/lib/keys');
type KeyRecord = Parameters<typeof writeMarkReviewed>[1]['keys'][number];

const PROJECT_ID = 'prj_8f2k1';
const UID = 'editor-uid';

/**
 * The database handle, which every function in `lib/keys.ts` takes as its first
 * argument and hands straight to `doc()` and `writeBatch()`. Nothing here reads
 * it, so an empty object is the whole stub — and it is the first element of
 * every recorded ref path below.
 */
const db = {} as never;

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.collection.mockImplementation((...path: unknown[]) => ({ path }));
  mocks.doc.mockImplementation((...path: unknown[]) => ({ path }));
  mocks.serverTimestamp.mockImplementation(() => '<serverTimestamp>');
  mocks.batchCommit.mockResolvedValue(undefined);
  mocks.writeBatch.mockImplementation(() => ({
    update: mocks.batchUpdate,
    set: mocks.batchSet,
    commit: mocks.batchCommit,
  }));
});

/** One row as the grid holds it, with an English source and one Turkish cell. */
function row(id: string, tr: string, trStatus: TranslationStatus): KeyRecord {
  return {
    id,
    name: id,
    namespace: id.split('.')[0] ?? id,
    description: '',
    tags: [],
    type: 'text',
    placeholders: [],
    translations: { en: 'Something went wrong.', tr },
    status: { en: 'source', tr: trStatus },
    dirty: false,
    updatedBy: UID,
  };
}

/** The key-document updates this run wrote, by key id. */
function keyWrites(): Map<string, Record<string, unknown>> {
  return new Map(
    (mocks.batchUpdate.mock.calls as [{ path: unknown[] }, Record<string, unknown>][])
      .filter(([ref]) => ref.path[3] === 'keys')
      .map(([ref, data]) => [String(ref.path[4]), data]),
  );
}

/** The single project-document update, which carries `draftDirty` or does not. */
function projectWrite(): Record<string, unknown> | undefined {
  const call = (mocks.batchUpdate.mock.calls as [{ path: unknown[] }, Record<string, unknown>][])
    .filter(([ref]) => ref.path.length === 3)
    .at(0);
  return call?.[1];
}

describe('writeMarkReviewed and the dirty flag', () => {
  it('writes the status change but NO dirty flag when no string moves', async () => {
    const changed = await writeMarkReviewed(db, {
      projectId: PROJECT_ID,
      uid: UID,
      keys: [row('common.errors.network', 'Bir şeyler ters gitti.', 'machine')],
      locales: ['tr'],
    });

    // Liveness: the status change IS an edit and is still written, which is the
    // half that must not regress while the flag half changes.
    expect(changed).toBe(1);
    const write = keyWrites().get('common.errors.network');
    expect((write?.status as Record<string, string>).tr).toBe('reviewed');
    expect((write?.translations as Record<string, string>).tr).toBe('Bir şeyler ters gitti.');

    // Absent, not `false`: a key already dirty from an earlier edit keeps its
    // flag, and only a publish clears one.
    expect(write).not.toHaveProperty('dirty');
    expect(projectWrite()).not.toHaveProperty('draftDirty');
    // The project document is still touched, because `updatedAt` did move.
    expect(projectWrite()).toHaveProperty('updatedAt');
  });

  it('dirties the key when review BLANKS a whitespace-only string', async () => {
    // The case that killed "mark reviewed never dirties": `markReviewed` empties
    // this cell and re-types it `empty`, an `empty` cell is dropped from its
    // locale bundle, and the app starts falling back to the source string.
    const changed = await writeMarkReviewed(db, {
      projectId: PROJECT_ID,
      uid: UID,
      keys: [row('common.errors.network', '   ', 'machine')],
      locales: ['tr'],
    });

    expect(changed).toBe(1);
    const write = keyWrites().get('common.errors.network');
    expect((write?.translations as Record<string, string>).tr).toBe('');
    expect((write?.status as Record<string, string>).tr).toBe('empty');
    expect(write?.dirty).toBe(true);
    expect(projectWrite()?.draftDirty).toBe(true);
  });

  it('dirties the key when review makes an EMPTY cell start shipping', async () => {
    // The case a text comparison missed, and the integration suite caught: a
    // cell stored `empty` whose text is NOT blank. `markReviewed` moves it to
    // `reviewed` and leaves the string alone -- so "did the text change?"
    // answers no, while the publisher starts writing that string into its
    // locale file, because `shipsTranslation` turns on. The bundle gains a key.
    //
    // This is why the comparison is over the SHIPPED PROJECTION rather than the
    // strings, and why `shipsTranslation` lives in `@locapush/shared` where both ends
    // read it.
    const changed = await writeMarkReviewed(db, {
      projectId: PROJECT_ID,
      uid: UID,
      keys: [row('app.home.title', 'Ana sayfa', 'empty')],
      locales: ['tr'],
    });

    expect(changed).toBe(1);
    const write = keyWrites().get('app.home.title');
    expect((write?.status as Record<string, string>).tr).toBe('reviewed');
    // The string never moved -- that is the whole point of the case.
    expect((write?.translations as Record<string, string>).tr).toBe('Ana sayfa');
    expect(write?.dirty).toBe(true);
    expect(projectWrite()).toMatchObject({ draftDirty: true });
  });

  it('dirties only the keys whose strings moved, and the project once for any of them', async () => {
    // A mixed bulk run, which is the shape the bulk bar actually sends: the flag
    // is per key, and `draftDirty` is the project-level "is there anything to
    // publish" — true as soon as ONE key in the write is publishable.
    const changed = await writeMarkReviewed(db, {
      projectId: PROJECT_ID,
      uid: UID,
      keys: [row('a.status.only', 'Selam', 'machine'), row('b.blanked', ' \t ', 'outdated')],
      locales: ['tr'],
    });

    expect(changed).toBe(2);
    const writes = keyWrites();
    expect(writes.get('a.status.only')).not.toHaveProperty('dirty');
    expect(writes.get('b.blanked')?.dirty).toBe(true);
    expect(projectWrite()?.draftDirty).toBe(true);
  });

  it('writes nothing at all when the review changes no status', async () => {
    // The pre-existing rule, kept as the control: a key whose visible targets
    // are already reviewed costs no write, so an absent `dirty` above cannot be
    // an absent WRITE misread as an absent flag.
    const changed = await writeMarkReviewed(db, {
      projectId: PROJECT_ID,
      uid: UID,
      keys: [row('a.done', 'Selam', 'reviewed')],
      locales: ['tr'],
    });

    expect(changed).toBe(0);
    expect(mocks.batchUpdate).not.toHaveBeenCalled();
    expect(mocks.batchCommit).not.toHaveBeenCalled();
  });
});
