import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DESIGN_KEYS,
  TEST_UID,
  keyDocData,
  renderKeys,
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

/**
 * A Firestore that remembers.
 *
 * The screen invalidates its query after every write, so a mock that always
 * replays the original fixture would silently undo the edit and any assertion
 * about the new status would be testing the fixture rather than the write. This
 * applies the batched update to the stored document, which is also what makes
 * "reconcile when the query settles" a real assertion.
 */
let store: Map<string, Record<string, unknown>>;
let queued: { path: unknown[]; data: Record<string, unknown> }[];

function refPath(ref: unknown): unknown[] {
  return (ref as { path?: unknown[] }).path ?? [];
}

function loadStore(fixtures: readonly KeyFixture[]): void {
  store = new Map(fixtures.map((fixture) => [fixture.name, keyDocData(fixture)]));
  queued = [];

  mocks.getDocs.mockImplementation(() =>
    Promise.resolve({
      docs: [...store.entries()].map(([id, data]) => ({ id, data: () => data })),
    }),
  );
  mocks.batchUpdate.mockImplementation((ref: unknown, data: Record<string, unknown>) => {
    queued.push({ path: refPath(ref), data });
  });
  mocks.batchCommit.mockImplementation(() => {
    for (const write of queued) {
      const keyId = write.path[4];
      if (write.path[3] !== 'keys' || typeof keyId !== 'string') continue;
      const current = store.get(keyId);
      if (current !== undefined) store.set(keyId, { ...current, ...write.data });
    }
    queued = [];
    return Promise.resolve();
  });
}

/** The payload written to a key document, out of the batch the code committed. */
function keyWrite(keyId: string): Record<string, unknown> {
  const call = mocks.batchUpdate.mock.calls.find(
    ([ref]) => refPath(ref)[3] === 'keys' && refPath(ref)[4] === keyId,
  );
  if (call === undefined) throw new Error(`Nothing was written to ${keyId}`);
  return call[1] as Record<string, unknown>;
}

function statusMap(payload: Record<string, unknown>): Record<string, string> {
  return payload.status as Record<string, string>;
}

function textMap(payload: Record<string, unknown>): Record<string, string> {
  return payload.translations as Record<string, string>;
}

function cellFor(keyName: string, locale: string): HTMLElement {
  const node = document.querySelector<HTMLElement>(`[data-cell="${keyName}::${locale}"]`);
  if (node === null) throw new Error(`No cell for ${keyName} / ${locale}`);
  return node;
}

function editor(): HTMLTextAreaElement {
  return screen.getByRole('textbox', { name: 'Translation' });
}

beforeEach(() => {
  loadStore(DESIGN_KEYS);
});

async function renderLoaded(): Promise<void> {
  renderKeys();
  expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
  // Liveness control: the rows under test came from a query that really ran.
  expect(mocks.getDocs).toHaveBeenCalledTimes(1);
}

describe('inline cell editing', () => {
  it('saves a target through editTarget on Enter and shows it reviewed', async () => {
    const user = userEvent.setup();
    await renderLoaded();

    const cell = cellFor('common.errors.network', 'tr');
    expect(within(cell).getByText('machine')).toBeInTheDocument();

    await user.click(cell);
    await user.clear(editor());
    await user.type(editor(), 'Bir sorun oldu.');
    await user.keyboard('{Enter}');

    const payload = keyWrite('common.errors.network');
    expect(textMap(payload).tr).toBe('Bir sorun oldu.');
    // A human typing in a target cell is the only thing that makes a string
    // reviewed, and only `editTarget` may say so.
    expect(statusMap(payload).tr).toBe('reviewed');
    expect(statusMap(payload).ar).toBe('empty');
    expect(payload.dirty).toBe(true);
    expect(payload.updatedBy).toBe(TEST_UID);
    // A target edit does not move the source yardstick.
    expect(payload).not.toHaveProperty('sourceUpdatedAt');

    // The history entry for the cell, in the same batch.
    const [, history] = mocks.batchSet.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(history).toMatchObject({
      kind: 'edited',
      locale: 'tr',
      before: 'Bir şeyler ters gitti.',
      after: 'Bir sorun oldu.',
      status: 'reviewed',
      by: TEST_UID,
    });

    // And the project is marked as holding an unpublished change, in that batch.
    const projectWrite = mocks.batchUpdate.mock.calls.find(([ref]) => refPath(ref).length === 3);
    expect(projectWrite?.[1]).toMatchObject({ draftDirty: true });
    expect(mocks.batchCommit).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(within(cellFor('common.errors.network', 'tr')).getByText('reviewed')).toBeVisible();
    });
    expect(cellFor('common.errors.network', 'tr')).toHaveTextContent('Bir sorun oldu.');
  });

  it('shows the new status before the write lands, and keeps it after', async () => {
    const user = userEvent.setup();
    let release: () => void = () => {};
    const commit = mocks.batchCommit.getMockImplementation();
    mocks.batchCommit.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = () => {
            void commit?.();
            resolve();
          };
        }),
    );

    await renderLoaded();
    await user.click(cellFor('common.errors.network', 'tr'));
    await user.clear(editor());
    await user.type(editor(), 'Bir sorun oldu.');
    await user.keyboard('{Enter}');

    // The commit has not resolved and no refetch has happened, yet the cell
    // already reads reviewed: the optimistic update runs the same transition.
    expect(mocks.getDocs).toHaveBeenCalledTimes(1);
    expect(within(cellFor('common.errors.network', 'tr')).getByText('reviewed')).toBeVisible();

    release();
    await waitFor(() => {
      expect(mocks.getDocs).toHaveBeenCalledTimes(2);
    });
    // And the refetch agrees, rather than snapping back.
    await waitFor(() => {
      expect(within(cellFor('common.errors.network', 'tr')).getByText('reviewed')).toBeVisible();
    });
  });

  it('leaves the stored value alone on Escape', async () => {
    const user = userEvent.setup();
    await renderLoaded();

    await user.click(cellFor('app.settings.reminders', 'tr'));
    await user.clear(editor());
    await user.type(editor(), 'something else entirely');
    await user.keyboard('{Escape}');

    expect(mocks.writeBatch).not.toHaveBeenCalled();
    expect(mocks.batchCommit).not.toHaveBeenCalled();
    const cell = cellFor('app.settings.reminders', 'tr');
    expect(cell).toHaveTextContent('Hatırlatıcılar');
    expect(within(cell).getByText('reviewed')).toBeInTheDocument();
  });

  it('saves and moves to the next cell on Tab', async () => {
    const user = userEvent.setup();
    await renderLoaded();

    await user.click(cellFor('app.settings.reminders', 'tr'));
    await user.clear(editor());
    await user.type(editor(), 'Anımsatıcılar');
    await user.tab();

    expect(textMap(keyWrite('app.settings.reminders')).tr).toBe('Anımsatıcılar');
    // Reading order: the Arabic column is the next editable cell on the row.
    expect(editor()).toHaveValue('التذكيرات');
  });

  it('outdates the targets when the source cell changes', async () => {
    const user = userEvent.setup();
    await renderLoaded();

    await user.click(cellFor('app.home.title', 'en'));
    await user.clear(editor());
    await user.type(editor(), 'Today, again');
    await user.keyboard('{Enter}');

    const payload = keyWrite('app.home.title');
    expect(textMap(payload).en).toBe('Today, again');
    expect(statusMap(payload).en).toBe('source');
    // Both targets claimed to render the OLD source string, so both are now
    // outdated — decided by `editSource`, asserted here against what was
    // actually written to Firestore.
    expect(statusMap(payload).tr).toBe('outdated');
    expect(statusMap(payload).ar).toBe('outdated');
    expect(payload.sourceUpdatedAt).toBe('<serverTimestamp>');

    await waitFor(() => {
      expect(within(cellFor('app.home.title', 'tr')).getByText('outdated')).toBeVisible();
    });
    expect(within(cellFor('app.home.title', 'ar')).getByText('outdated')).toBeVisible();
  });

  it('takes a cleared target back to empty', async () => {
    const user = userEvent.setup();
    await renderLoaded();

    await user.click(cellFor('app.settings.reminders', 'tr'));
    await user.clear(editor());
    await user.keyboard('{Enter}');

    const payload = keyWrite('app.settings.reminders');
    expect(textMap(payload).tr).toBe('');
    // Clearing a cell is not "reviewed as blank": it is a hole again, and the
    // app will fall back to the source string.
    expect(statusMap(payload).tr).toBe('empty');

    await waitFor(() => {
      expect(within(cellFor('app.settings.reminders', 'tr')).getByText('empty')).toBeVisible();
    });
    expect(cellFor('app.settings.reminders', 'tr')).toHaveTextContent('—');
  });

  it('writes nothing when the text has not changed', async () => {
    const user = userEvent.setup();
    await renderLoaded();

    await user.click(cellFor('app.home.title', 'en'));
    await user.keyboard('{Enter}');

    // Re-saving an unedited source field must not outdate every target.
    expect(mocks.writeBatch).not.toHaveBeenCalled();
  });

  it('walks the grid with the arrow keys and opens a cell with Enter', async () => {
    const user = userEvent.setup();
    await renderLoaded();

    // Rows are sorted in memory now, so which key sits below which is the
    // grid's business, not this test's. Walk whatever it rendered.
    const order = Array.from(document.querySelectorAll('[data-cell$="::en"]')).map(
      (cell) => (cell.getAttribute('data-cell') ?? '').split('::')[0] ?? '',
    );
    const [first, second] = order;
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    const secondSource = DESIGN_KEYS.find((fixture) => fixture.name === second)?.en;
    expect(secondSource).toBeDefined();

    const source = cellFor(first ?? '', 'en');
    source.focus();
    expect(source).toHaveFocus();

    await user.keyboard('{ArrowRight}');
    expect(cellFor(first ?? '', 'tr')).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(cellFor(second ?? '', 'tr')).toHaveFocus();

    await user.keyboard('{ArrowLeft}');
    expect(cellFor(second ?? '', 'en')).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(editor()).toHaveValue(secondSource);
  });
});
