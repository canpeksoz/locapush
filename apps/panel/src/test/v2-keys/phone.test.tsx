import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { THEMES, expectNoAxeViolations } from '../ui/helpers';
import {
  clearViewport,
  projectSnapshot,
  refPath,
  renderV2,
  setViewport,
  useV2Harness,
  v2Project,
  type V2FirestoreMocks,
} from './harness';

/**
 * Item 7: the phone gaps closed on the Keys card list at 390px. New key opens full screen with the
 * shared validation; cards carry a checkbox; the header has a Select mode (select all shown, a
 * count, Done); a bulk bar with Translate and Mark reviewed needs no hover; the translate modal is a
 * bottom sheet.
 */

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

useV2Harness(mocks);

afterEach(() => {
  clearViewport();
});

/** The Turkish "To review" cards of the fixture: keep_it (machine) and migration (outdated). */
const REVIEW = ['auth.keep_it.dismiss_action', 'auth.migration.failed'];

async function phone() {
  setViewport(390);
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  const view = renderV2();
  const list = await screen.findByRole('list', { name: 'Keys' });
  return { user, list, view };
}

function keyWrite(name: string): Record<string, unknown> | undefined {
  const call = mocks.batchUpdate.mock.calls.find(
    ([ref]) => refPath(ref).join('/') === `[object Object]/projects/cobalt/keys/${name}`,
  );
  return call?.[1] as Record<string, unknown> | undefined;
}

describe('New key on a phone', () => {
  it('opens full screen and refuses what the shared validation refuses', async () => {
    const { user } = await phone();
    await user.click(screen.getByRole('button', { name: 'New key' }));
    const sheet = await screen.findByRole('dialog', { name: 'New key' });
    expect(sheet).toHaveAttribute('data-layout', 'full-screen');
    // A name the project already has: the old row's own rule (routes/keys/new-key.ts).
    await user.type(within(sheet).getByRole('textbox', { name: 'Key' }), REVIEW[0] ?? '');
    await user.type(within(sheet).getByRole('textbox', { name: 'English text' }), 'Hi');
    await user.click(within(sheet).getByRole('button', { name: 'Create key' }));
    expect(within(sheet).getByRole('alert')).toHaveTextContent(/already/i);
    expect(mocks.runTransaction).not.toHaveBeenCalled();
  });

  it('creates the key through the page’s write', async () => {
    mocks.runTransaction.mockImplementation(
      async (_db: unknown, fn: (t: unknown) => Promise<void>) => {
        await fn({
          get: () => Promise.resolve({ exists: () => false }),
          set: vi.fn(),
          update: vi.fn(),
        });
      },
    );
    const { user } = await phone();
    await user.click(screen.getByRole('button', { name: 'New key' }));
    const sheet = await screen.findByRole('dialog', { name: 'New key' });
    await user.type(within(sheet).getByRole('textbox', { name: 'Key' }), 'app.phone');
    await user.type(within(sheet).getByRole('textbox', { name: 'English text' }), 'Hi');
    await user.click(within(sheet).getByRole('button', { name: 'Create key' }));
    await waitFor(() => {
      expect(mocks.runTransaction).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'New key' })).toBeNull();
    });
  });

  it('is a centred dialog on a desktop (control)', async () => {
    setViewport(1440);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    await screen.findByRole('grid', { name: 'Translation keys' });
    await user.click(screen.getByRole('button', { name: /^New key/ }));
    const dialog = await screen.findByRole('dialog', { name: 'New key' });
    expect(dialog).toHaveAttribute('data-layout', 'dialog');
  });
});

describe('selection on a phone', () => {
  it('a card checkbox selects without hover and brings up the bulk bar', async () => {
    const { user, list } = await phone();
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
    await user.click(within(list).getByRole('checkbox', { name: `Select ${REVIEW[0] ?? ''}` }));
    const bar = screen.getByRole('region', { name: 'Bulk actions' });
    expect(bar).toHaveTextContent('1 selected');
    expect(within(bar).getByRole('button', { name: /Translate/ })).toBeVisible();
    expect(within(bar).getByRole('button', { name: 'Mark reviewed' })).toBeVisible();
    // Checking a card enters Select mode, so the header offers Done and the count.
    expect(screen.getByRole('button', { name: 'Done' })).toBeVisible();
    await user.click(within(bar).getByRole('button', { name: 'Clear selection' }));
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
    expect(
      within(list).getByRole('checkbox', { name: `Select ${REVIEW[0] ?? ''}` }),
    ).not.toBeChecked();
  });

  it('Select mode: select all shown, a count, Done clears', async () => {
    const { user, list } = await phone();
    await user.click(screen.getByRole('button', { name: 'Select' }));
    const all = screen.getByRole('checkbox', { name: 'Select all shown' });
    await user.click(all);
    for (const name of REVIEW) {
      expect(within(list).getByRole('checkbox', { name: `Select ${name}` })).toBeChecked();
    }
    expect(screen.getByRole('region', { name: 'Bulk actions' })).toHaveTextContent(
      `${String(REVIEW.length)} selected`,
    );
    await user.click(all);
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
    await user.click(all);
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Select' })).toBeVisible();
    for (const name of REVIEW) {
      expect(within(list).getByRole('checkbox', { name: `Select ${name}` })).not.toBeChecked();
    }
  });

  it('Mark reviewed writes the selected keys, in the language on screen only', async () => {
    const { user, list } = await phone();
    await user.click(within(list).getByRole('checkbox', { name: `Select ${REVIEW[0] ?? ''}` }));
    await user.click(
      within(screen.getByRole('region', { name: 'Bulk actions' })).getByRole('button', {
        name: 'Mark reviewed',
      }),
    );
    await waitFor(() => {
      expect(keyWrite(REVIEW[0] ?? '')).toMatchObject({
        status: expect.objectContaining({ tr: 'reviewed' }) as unknown,
      });
    });
    // The other card was not selected: not written.
    expect(keyWrite(REVIEW[1] ?? '')).toBeUndefined();
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
    });
  });

  it('Translate opens the modal as a bottom sheet for the selected keys and Turkish', async () => {
    const { user, list } = await phone();
    for (const name of REVIEW) {
      await user.click(within(list).getByRole('checkbox', { name: `Select ${name}` }));
    }
    await user.click(
      within(screen.getByRole('region', { name: 'Bulk actions' })).getByRole('button', {
        name: /Translate/,
      }),
    );
    const modal = await screen.findByRole('dialog', { name: 'Translate 2 keys' });
    expect(modal).toHaveAttribute('data-layout', 'bottom-sheet');
    // "Shown now" on a phone is the one language on screen.
    expect(within(modal).getByRole('list', { name: 'Shown languages' })).toHaveTextContent(
      'Turkish',
    );
    expect(
      within(within(modal).getByRole('list', { name: 'Shown languages' })).getAllByRole('listitem'),
    ).toHaveLength(1);
    // Escape closes it (Radix dialog, focus trapped inside while open).
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Translate 2 keys' })).toBeNull();
    });
  });

  it.each(THEMES)('select mode is axe clean in %s', async (theme) => {
    setViewport(390);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const view = renderV2({ theme });
    await screen.findByRole('list', { name: 'Keys' });
    await user.click(screen.getByRole('button', { name: 'Select' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select all shown' }));
    await expectNoAxeViolations(view.container);
  });

  it('a translator gets no New key, no checkbox and no Select (control)', async () => {
    mocks.getDoc.mockImplementation((ref: unknown) => {
      if (refPath(ref).includes('members')) {
        return Promise.resolve({
          exists: () => true,
          data: () => ({ role: 'translator', locales: ['tr'] }),
        });
      }
      return Promise.resolve(projectSnapshot(v2Project()));
    });
    await phone();
    // The membership arrives after the first paint; the review buttons stay through it.
    expect(
      await screen.findByRole('button', { name: `Looks good: ${REVIEW[0] ?? ''}` }),
    ).toBeVisible();
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'New key' })).toBeNull();
    });
    expect(screen.queryByRole('button', { name: 'Select' })).toBeNull();
    expect(
      within(screen.getByRole('list', { name: 'Keys' })).queryAllByRole('checkbox'),
    ).toHaveLength(0);
  });
});
