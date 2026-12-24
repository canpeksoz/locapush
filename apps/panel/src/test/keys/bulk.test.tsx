import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DESIGN_KEYS,
  TEST_UID,
  renderKeys,
  snapshotOf,
  useKeysHarness,
  type FirestoreMocks,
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
  arrayUnion: vi.fn(),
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
  arrayUnion: mocks.arrayUnion,
  runTransaction: mocks.runTransaction,
  writeBatch: mocks.writeBatch,
}));

useKeysHarness(mocks);

beforeEach(() => {
  mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));
  mocks.batchCommit.mockImplementation(() => Promise.resolve());
});

function refPath(ref: unknown): unknown[] {
  return (ref as { path?: unknown[] }).path ?? [];
}

/**
 * Radix marks the page outside the dialog inert, which user-event reads in jsdom
 * as `pointer-events: none`. The check is about a real browser's hit testing, not
 * about anything asserted here.
 */
async function renderLoaded(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  renderKeys();
  expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
  // Liveness control: every number below is computed from these rows.
  expect(mocks.getDocs).toHaveBeenCalledTimes(1);
  expect(screen.getAllByRole('row')).toHaveLength(DESIGN_KEYS.length + 1);
  return user;
}

function bar(): HTMLElement {
  return screen.getByRole('region', { name: 'Bulk actions' });
}

/*
 * MACHINE TRANSLATION USED TO BE TESTED HERE, ASSERTING THAT IT WROTE NOTHING.
 *
 * It is live as of M3 and now calls the deployed `enqueueMachineTranslation`
 * callable, so those three tests asserted something that is no longer true and
 * were replaced rather than adjusted. Everything about the translate action --
 * the payload it sends, the count it promises, and each way the callable can
 * refuse it -- is in `machine-translation.test.tsx`, which mocks
 * `firebase/functions`; this file stays about the writes the panel makes itself.
 */

describe('bulk delete', () => {
  it('computes the confirm dialog’s three numbers from the selection', async () => {
    const user = await renderLoaded();

    await user.click(screen.getByRole('checkbox', { name: 'Select app.home.title' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select app.home.empty_state' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select app.stats.completion_rate' }));
    await user.click(within(bar()).getByRole('button', { name: 'Delete' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete 3 keys?')).toBeInTheDocument();
    // Three keys, three target locales each, and two reviewed translations among
    // them — counted off the rows, not stored anywhere.
    expect(dialog).toHaveTextContent(
      /This removes 3 keys and 9 translations across 3 locales, including 2 reviewed translations\. It can’t be undone\./,
    );
    expect(dialog).toHaveTextContent('Published releases are unaffected until you publish again.');
    expect(within(dialog).getByRole('button', { name: 'Delete 3 keys' })).toBeInTheDocument();

    // Cancelling writes nothing.
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(mocks.writeBatch).not.toHaveBeenCalled();
  });

  it('deletes the selected keys and takes keyCount down with them', async () => {
    const user = await renderLoaded();

    await user.click(screen.getByRole('checkbox', { name: 'Select app.home.title' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select app.paywall.cta' }));
    await user.click(within(bar()).getByRole('button', { name: 'Delete' }));

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete 2 keys' }));

    await waitFor(() => {
      expect(mocks.batchCommit).toHaveBeenCalledTimes(1);
    });

    const deleted = (mocks.batchDelete.mock.calls as [unknown][]).map(([ref]) => refPath(ref)[4]);
    expect(deleted.sort()).toEqual(['app.home.title', 'app.paywall.cta']);

    // `increment(-2)` rather than a computed total: two people deleting at once
    // must not each write the number they happened to read.
    const project = mocks.batchUpdate.mock.calls.find(([ref]) => refPath(ref).length === 3);
    expect(project?.[1]).toMatchObject({
      keyCount: { increment: -2 },
      draftDirty: true,
    });

    // The selection is dropped, so the bar cannot act on keys that are gone.
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();
    });
  });
});

describe('bulk mark reviewed', () => {
  it('routes every selected key through the shared module', async () => {
    const user = await renderLoaded();

    await user.click(screen.getByRole('checkbox', { name: 'Select common.errors.network' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select app.stats.completion_rate' }));
    await user.click(within(bar()).getByRole('button', { name: '✓ Mark reviewed' }));

    await waitFor(() => {
      // One batch for the keys, one for the project's `draftDirty`.
      expect(mocks.batchCommit).toHaveBeenCalledTimes(2);
    });

    const writes = new Map(
      (mocks.batchUpdate.mock.calls as [unknown, Record<string, unknown>][])
        .filter(([ref]) => refPath(ref)[3] === 'keys')
        .map(([ref, data]) => [String(refPath(ref)[4]), data]),
    );

    // tr held a machine translation and an outdated one; both become reviewed.
    expect((writes.get('common.errors.network')?.status as Record<string, string>).tr).toBe(
      'reviewed',
    );
    expect((writes.get('app.stats.completion_rate')?.status as Record<string, string>).tr).toBe(
      'reviewed',
    );
    // ar is a hole on both, and review is an assertion about text that exists.
    expect((writes.get('common.errors.network')?.status as Record<string, string>).ar).toBe(
      'empty',
    );
    // German is not a visible column, so nothing claimed anything about it.
    expect((writes.get('common.errors.network')?.status as Record<string, string>).de).toBe(
      'empty',
    );

    await waitFor(() => {
      expect(bar()).toHaveTextContent('Marked 2 keys reviewed in Turkish, Arabic.');
    });
  });
});

describe('bulk add tag', () => {
  /** The key writes of the last run, by key name. */
  function keyWrites(): Map<string, Record<string, unknown>> {
    return new Map(
      (mocks.batchUpdate.mock.calls as [unknown, Record<string, unknown>][])
        .filter(([ref]) => refPath(ref)[3] === 'keys')
        .map(([ref, data]) => [String(refPath(ref)[4]), data]),
    );
  }

  it('writes arrayUnion to the keys that need it and skips the ones that have it', async () => {
    const user = await renderLoaded();

    // `app.home.title` already carries `home`; `app.paywall.cta` carries
    // `paywall`. Tagging both with `home` must therefore write exactly one key,
    // which is the difference between a real plan and a loop over the selection.
    await user.click(screen.getByRole('checkbox', { name: 'Select app.home.title' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select app.paywall.cta' }));
    await user.click(within(bar()).getByRole('button', { name: '⌗ Add tag' }));
    await user.type(within(bar()).getByRole('textbox', { name: 'Tag to add' }), 'home{Enter}');

    await waitFor(() => {
      // One batch for the key, one for the project's `updatedAt`.
      expect(mocks.batchCommit).toHaveBeenCalledTimes(2);
    });

    const writes = keyWrites();
    expect([...writes.keys()]).toEqual(['app.paywall.cta']);

    const write = writes.get('app.paywall.cta');
    // THE SENTINEL, not an array: the write asks the server to merge one element
    // rather than sending back a list it read a moment ago, so a tag added in the
    // drawer while these batches commit survives.
    expect(write?.tags).toEqual({ arrayUnion: 'home' });
    expect(mocks.arrayUnion).toHaveBeenCalledWith('home');

    // A TAG IS NOT AN UNPUBLISHED CHANGE. `tags` is absent from `LocaleBundle`,
    // so nothing here may raise `dirty` on the key or `draftDirty` on the
    // project -- a key put into that count can only be taken out by a publish
    // that would carry nothing.
    expect(write).not.toHaveProperty('dirty');
    expect(write?.updatedBy).toBe(TEST_UID);

    const projectWrites = (mocks.batchUpdate.mock.calls as [unknown, Record<string, unknown>][])
      .filter(([ref]) => refPath(ref)[2] === 'prj_8f2k1' && refPath(ref).length === 3)
      .map(([, data]) => data);
    expect(projectWrites).toHaveLength(1);
    expect(projectWrites[0]).not.toHaveProperty('draftDirty');
    expect(projectWrites[0]).toHaveProperty('updatedAt');

    await waitFor(() => {
      expect(bar()).toHaveTextContent('Tagged 1 key home. Tags are not published.');
    });
  });

  it('writes nothing when every selected key already carries the tag', async () => {
    const user = await renderLoaded();

    await user.click(screen.getByRole('checkbox', { name: 'Select app.home.title' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select app.home.empty_state' }));
    await user.click(within(bar()).getByRole('button', { name: '⌗ Add tag' }));
    await user.type(within(bar()).getByRole('textbox', { name: 'Tag to add' }), 'home{Enter}');

    await waitFor(() => {
      expect(bar()).toHaveTextContent('Nothing changed — every selected key already carries home.');
    });
    // Not one batch, not a project touch: the plan was empty, so the run was.
    expect(mocks.batchCommit).not.toHaveBeenCalled();
  });

  it('keeps the selection, so a second tag does not need re-selecting', async () => {
    const user = await renderLoaded();

    await user.click(screen.getByRole('checkbox', { name: 'Select app.paywall.cta' }));
    await user.click(within(bar()).getByRole('button', { name: '⌗ Add tag' }));
    await user.type(within(bar()).getByRole('textbox', { name: 'Tag to add' }), 'launch{Enter}');

    await waitFor(() => {
      expect(bar()).toHaveTextContent('Tagged 1 key launch.');
    });
    expect(bar()).toHaveTextContent('1 selected');
    // And the input has closed itself back into the button, so the next tag
    // starts from empty rather than from the last word typed.
    expect(within(bar()).getByRole('button', { name: '⌗ Add tag' })).toBeInTheDocument();
  });
});
