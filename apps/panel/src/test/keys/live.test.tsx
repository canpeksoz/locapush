/**
 * The keys grid follows the collection instead of re-reading it (M3, C3).
 *
 * WHY THIS FILE EXISTS SEPARATELY. Every other file under `test/keys/` gets an
 * `onSnapshot` mock that returns an unsubscribe and never fires — the honest
 * default for jsdom, where there is no emulator to deliver anything. But a
 * listener that is never fired is indistinguishable from a listener that was
 * never opened: if `useKeys` stopped subscribing tomorrow, all nine of those
 * files would stay green. This one drives the callbacks by hand, so the
 * subscription, the teardown and the error path are each asserted directly.
 *
 * What it cannot show is that a REAL Firestore listener delivers these
 * callbacks, or that the one-shot read and the listener share a watch target.
 * Those are measurements, not assertions — `docs/perf-keys-grid.md`.
 */

import { QueryClient } from '@tanstack/react-query';
import { act, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, type Mock } from 'vitest';
import {
  DESIGN_KEYS,
  keyDocData,
  renderKeys,
  snapshotOf,
  useKeysHarness,
  type FirestoreMocks,
  type KeyFixture,
} from './harness';

const mocks: FirestoreMocks = vi.hoisted(() => ({
  getDocs: vi.fn(),
  onSnapshot: vi.fn(),
  collection: vi.fn(),
  doc: vi.fn(),
  orderBy: vi.fn(),
  query: vi.fn(),
  limit: vi.fn(),
  serverTimestamp: vi.fn(),
  increment: vi.fn(),
  runTransaction: vi.fn(),
  writeBatch: vi.fn(),
  batchUpdate: vi.fn(),
  batchSet: vi.fn(),
  batchDelete: vi.fn(),
  batchCommit: vi.fn(),
}));

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, storage: {}, functions: {} }));
vi.mock('firebase/firestore', () => ({
  collection: mocks.collection,
  doc: mocks.doc,
  getDocs: mocks.getDocs,
  onSnapshot: mocks.onSnapshot,
  orderBy: mocks.orderBy,
  query: mocks.query,
  limit: mocks.limit,
  serverTimestamp: mocks.serverTimestamp,
  increment: mocks.increment,
  runTransaction: mocks.runTransaction,
  writeBatch: mocks.writeBatch,
}));

useKeysHarness(mocks);

type SnapshotHandler = (snapshot: ReturnType<typeof snapshotOf>) => void;
type ErrorHandler = (error: Error) => void;

/** The two callbacks and the unsubscribe of the listener `useKeys` opened. */
interface CapturedListener {
  next: SnapshotHandler;
  onError: ErrorHandler;
  unsubscribe: Mock;
}

/**
 * Install a recording `onSnapshot` and hand back what it captured.
 *
 * The unsubscribe is a spy rather than a bare function because "the listener is
 * torn down" is the one claim here that has no visible effect on screen: a
 * subscription left open after unmount looks exactly like one that was closed.
 */
function captureListener(): { current: CapturedListener | null } {
  const captured: { current: CapturedListener | null } = { current: null };
  mocks.onSnapshot.mockImplementation(
    (_query: unknown, next: SnapshotHandler, onError: ErrorHandler) => {
      const unsubscribe = vi.fn();
      captured.current = { next, onError, unsubscribe };
      return unsubscribe;
    },
  );
  return captured;
}

/** The cell the grid renders for one key and locale. */
function cellText(keyName: string, locale: string): string {
  const node = document.querySelector<HTMLElement>(`[data-cell="${keyName}::${locale}"]`);
  if (node === null) throw new Error(`No cell for ${keyName} / ${locale}`);
  return node.textContent ?? '';
}

const FIRST_KEY = 'app.home.title';

/** The fixture with one Turkish string changed, as a later snapshot would carry it. */
function withEditedTurkish(text: string): KeyFixture[] {
  return DESIGN_KEYS.map((fixture) =>
    fixture.name === FIRST_KEY ? { ...fixture, tr: text } : fixture,
  );
}

describe('the keys query, as a listener', () => {
  it('subscribes to the project’s keys collection, and to nothing else', async () => {
    mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));
    const listener = captureListener();

    renderKeys();
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();

    // Exactly one listener. Two would mean two watch targets and the collection
    // downloaded twice, which is the cost this change exists to remove.
    expect(mocks.onSnapshot).toHaveBeenCalledTimes(1);
    expect(listener.current).not.toBeNull();

    // The path it watches, read off the `collection()` call the query was built
    // from — the project's keys, not the whole database and not one document.
    const [source] = mocks.onSnapshot.mock.calls[0] as [{ query: unknown[] }];
    expect(source.query[0]).toEqual({ path: [{}, 'projects', 'prj_8f2k1', 'keys'] });

    // And no `orderBy` rode along with it, for the same reason the one-shot read
    // carries none: an orderBy beside a `where` is a composite index.
    expect(mocks.orderBy).not.toHaveBeenCalled();
  });

  it('repaints the grid from a delivered snapshot, without re-reading the collection', async () => {
    mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));
    const listener = captureListener();

    renderKeys();
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
    expect(cellText(FIRST_KEY, 'tr')).toContain('Bugün');
    // The one-shot read that answered the first render.
    expect(mocks.getDocs).toHaveBeenCalledTimes(1);

    const deliver = listener.current;
    expect(deliver).not.toBeNull();
    if (deliver === null) return;

    act(() => {
      deliver.next(snapshotOf(withEditedTurkish('Bugün, düzenlendi')));
    });

    await waitFor(() => {
      expect(cellText(FIRST_KEY, 'tr')).toContain('Bugün, düzenlendi');
    });

    // THE WHOLE POINT. The new text came off the snapshot, so the grid must NOT
    // have asked Firestore for the collection again to learn what it was just
    // told. A `getDocs` here would be the refetch C3 removed, reappearing.
    expect(mocks.getDocs).toHaveBeenCalledTimes(1);
  });

  it('tears the listener down when the screen goes away', async () => {
    mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));
    const listener = captureListener();

    const view = renderKeys();
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();

    const opened = listener.current;
    expect(opened).not.toBeNull();
    if (opened === null) return;
    expect(opened.unsubscribe).not.toHaveBeenCalled();

    view.unmount();

    // Without this, every visit to the Keys tab would leave a live watch stream
    // behind it and the page would accumulate one per visit.
    expect(opened.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('falls back to a read when the listener dies, rather than freezing on stale rows', async () => {
    mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));
    const listener = captureListener();

    renderKeys();
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
    expect(mocks.getDocs).toHaveBeenCalledTimes(1);

    const died = listener.current;
    expect(died).not.toBeNull();
    if (died === null) return;

    // A listener stops on a permission change or a token the SDK could not
    // refresh, and it does not restart itself. The grid must not sit on rows it
    // can no longer keep current, so the question goes back to `useQuery`.
    mocks.getDocs.mockResolvedValue(snapshotOf(withEditedTurkish('Yeniden okundu')));
    act(() => {
      died.onError(new Error('permission-denied'));
    });

    await waitFor(() => {
      expect(mocks.getDocs).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(cellText(FIRST_KEY, 'tr')).toContain('Yeniden okundu');
    });
  });

  it('does not re-read the collection when the Keys tab is re-entered', async () => {
    // `staleTime: Infinity` is what makes the second visit free. Left at
    // react-query's default of 0 the entry is stale the moment it lands, so
    // `refetchOnMount` re-reads all 5,000 documents to be told what the listener
    // already knows.
    //
    // The two mounts SHARE a QueryClient on purpose: that is what a tab switch
    // is — the screen unmounts and remounts inside one long-lived client — and a
    // fresh client per mount would make this assertion unfalsifiable, since a
    // cold cache must fetch either way.
    mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));
    captureListener();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    const first = renderKeys({ queryClient: client });
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
    expect(mocks.getDocs).toHaveBeenCalledTimes(1);
    first.unmount();

    renderKeys({ queryClient: client });
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
    expect(mocks.getDocs).toHaveBeenCalledTimes(1);

    // The listener, on the other hand, IS opened again — it was torn down with
    // the first mount, so the second visit has to resubscribe or the grid would
    // stop following the collection.
    expect(mocks.onSnapshot).toHaveBeenCalledTimes(2);
  });
});

/**
 * A control for the fixture helper itself.
 *
 * `snapshotOf` and `withEditedTurkish` are what every assertion above compares
 * against, so a helper that quietly produced the same rows both times would make
 * "the grid repainted" pass while the grid did nothing at all.
 */
describe('the fixtures these assertions rest on', () => {
  it('actually differ in the cell the tests watch', () => {
    const before = keyDocData(DESIGN_KEYS.find((key) => key.name === FIRST_KEY) as KeyFixture);
    const after = keyDocData(
      withEditedTurkish('Bugün, düzenlendi').find((key) => key.name === FIRST_KEY) as KeyFixture,
    );
    const beforeText = (before.translations as Record<string, string>).tr;
    const afterText = (after.translations as Record<string, string>).tr;
    expect(beforeText).toBe('Bugün');
    expect(afterText).toBe('Bugün, düzenlendi');
    expect(afterText).not.toBe(beforeText);
  });
});
