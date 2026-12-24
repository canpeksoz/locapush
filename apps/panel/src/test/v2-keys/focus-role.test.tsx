/**
 * Focus mode's ⌘↵ before the workspace role is known (ruling 2026-11-09 #1).
 *
 * Until `useMyRole` answers, the person counts as a viewer, and ⌘↵ used to move to the next string
 * without reviewing it (docs/M7-GATE.md, question 2). The ruling: until the role is loaded ⌘↵ does
 * nothing, neither a write nor a move; once loaded it works as before for that role. `J`/`K` only
 * navigate and keep working.
 *
 * The role read is held on a promise the test resolves, so "before" is deterministic. Each "does
 * nothing" is paired with the same key press after the role arrives, in the same render, doing
 * something — an absence on a page where ⌘↵ never worked could not pass.
 */
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  projectSnapshot,
  refPath,
  renderV2,
  useV2Harness,
  v2Project,
  type V2FirestoreMocks,
} from './harness';

const mocks: V2FirestoreMocks = vi.hoisted(() => ({
  getDoc: vi.fn(),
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
  getDoc: mocks.getDoc,
  getDocs: mocks.getDocs,
  onSnapshot: mocks.onSnapshot,
  orderBy: mocks.orderBy,
  query: mocks.query,
  where: () => ({}),
  limit: mocks.limit,
  serverTimestamp: mocks.serverTimestamp,
  increment: mocks.increment,
  arrayUnion: mocks.arrayUnion,
  runTransaction: mocks.runTransaction,
  writeBatch: mocks.writeBatch,
}));
vi.mock('@/v2/telemetry', async () => (await import('../v2/lib-mocks')).telemetryMock);

const { telemetryMock } = await import('../v2/lib-mocks');

useV2Harness(mocks);

const FOCUS = '/w/operator/p/cobalt/keys/focus?locale=tr';
const FIRST = 'auth.keep_it.dismiss_action';
const SECOND = 'auth.migration.failed';

/** The membership read waits for `release(role)`; the project read answers at once. */
let release: (role: string) => void = () => undefined;

beforeEach(() => {
  telemetryMock.trackKeysReviewed.mockClear();
  let resolveRole: (role: string) => void = () => undefined;
  const role = new Promise<string>((resolve) => {
    resolveRole = resolve;
  });
  release = (value) => {
    resolveRole(value);
  };
  mocks.getDoc.mockImplementation((ref: unknown) =>
    refPath(ref).includes('members')
      ? role.then((value) => ({ exists: () => true, data: () => ({ role: value, locales: [] }) }))
      : Promise.resolve(projectSnapshot(v2Project())),
  );
});

function heading(name: string) {
  return screen.getByRole('heading', { name });
}

function keyWrites(): number {
  return mocks.batchUpdate.mock.calls.filter(([ref]) => refPath(ref).includes('keys')).length;
}

/** Give any pending promise and state update the chance to land before asserting an absence. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

async function pressReview(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.keyboard('{Meta>}{Enter}{/Meta}');
}

describe('focus mode before the role is loaded', () => {
  it('⌘↵ does nothing until the role loads; then an admin reviews and moves (paired)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2({ path: FOCUS });
    await screen.findByRole('list', { name: 'Keys to review' });
    // The queue is up, the role is not: the editor is not offered yet.
    expect(heading(FIRST)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Mark reviewed and next' })).toBeNull();

    await pressReview(user);
    await settle();
    expect(heading(FIRST)).toBeVisible();
    expect(keyWrites()).toBe(0);
    expect(mocks.batchCommit).not.toHaveBeenCalled();
    expect(telemetryMock.trackKeysReviewed).not.toHaveBeenCalled();

    // J and K only navigate, and are not held.
    await user.keyboard('j');
    expect(heading(SECOND)).toBeVisible();
    await user.keyboard('k');
    expect(heading(FIRST)).toBeVisible();

    // The role arrives: the same key press now reviews the cell and moves on.
    await act(async () => {
      release('admin');
      await Promise.resolve();
    });
    await screen.findByRole('button', { name: 'Mark reviewed and next' });
    await pressReview(user);
    await waitFor(() => {
      expect(keyWrites()).toBe(1);
    });
    const [, data] = mocks.batchUpdate.mock.calls.find(([ref]) => refPath(ref).includes(FIRST)) as [
      unknown,
      { status: Record<string, string> },
    ];
    expect(data.status.tr).toBe('reviewed');
    expect(heading(SECOND)).toBeVisible();
    await waitFor(() => {
      expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledTimes(1);
    });
  });

  it('⌘↵ on an edited draft before the role loads saves nothing (the editor is not offered)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2({ path: FOCUS });
    await screen.findByRole('list', { name: 'Keys to review' });
    // Before the role, the cell is read-only text: there is no draft to save.
    expect(screen.queryByRole('textbox', { name: 'Turkish text' })).toBeNull();
    await pressReview(user);
    await settle();
    expect(mocks.batchCommit).not.toHaveBeenCalled();
    expect(heading(FIRST)).toBeVisible();
    // Control: the editor appears once the role says the cell may be written.
    await act(async () => {
      release('admin');
      await Promise.resolve();
    });
    expect(await screen.findByRole('textbox', { name: 'Turkish text' })).toBeVisible();
  });

  it('a viewer: nothing before the role loads, then ⌘↵ moves on without writing, as before', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const view = renderV2({ path: FOCUS });
    await screen.findByRole('list', { name: 'Keys to review' });

    await pressReview(user);
    await settle();
    expect(heading(FIRST)).toBeVisible();

    await act(async () => {
      release('viewer');
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(view.queryClient.isFetching()).toBe(0);
    });
    await pressReview(user);
    // A viewer cannot review, so ⌘↵ moves on, exactly as it did before the ruling.
    await waitFor(() => {
      expect(heading(SECOND)).toBeVisible();
    });
    await settle();
    expect(mocks.batchCommit).not.toHaveBeenCalled();
    expect(telemetryMock.trackKeysReviewed).not.toHaveBeenCalled();
  });
});
