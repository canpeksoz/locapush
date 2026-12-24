import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { THEMES, expectNoAxeViolations } from '../ui/helpers';
import {
  SIMPLE_KEYS,
  TEST_UID,
  refPath,
  renderV2,
  snapshotOfV2,
  useV2Harness,
  v2Project,
  serveProject,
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
  // Lane E: the result bar opens the active-runs listener (`where status in`) on mount.
  where: () => ({}),
  limit: mocks.limit,
  serverTimestamp: mocks.serverTimestamp,
  increment: mocks.increment,
  arrayUnion: mocks.arrayUnion,
  runTransaction: mocks.runTransaction,
  writeBatch: mocks.writeBatch,
}));

useV2Harness(mocks);

async function loaded(theme: 'light' | 'dark' = 'light') {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  const view = renderV2({ theme });
  const grid = await screen.findByRole('grid', { name: 'Translation keys' });
  // Liveness control: the rows below are the fixture's, so every count is about real data.
  expect(within(grid).getAllByRole('row')).toHaveLength(SIMPLE_KEYS.length + 1);
  return { user, view, grid };
}

function tab(name: RegExp) {
  return screen.getByRole('radio', { name });
}

describe('Keys v2 page', () => {
  it.each(THEMES)('renders the KeysSimple table in %s with no axe violations', async (theme) => {
    const { view } = await loaded(theme);
    expect(view.container.querySelector('[data-ui="v2"]')).toHaveAttribute('data-theme', theme);
    // Three layers: the toolbar's tabs and search, then the table with its source column.
    expect(screen.getByRole('searchbox', { name: 'Search keys and translations' })).toBeVisible();
    expect(screen.getByRole('columnheader', { name: 'English' })).toBeInTheDocument();
    await expectNoAxeViolations(view.container);
  });

  it('counts each tab live, over the columns shown, and the tabs overlap', async () => {
    const { user, grid } = await loaded();
    // Shown: tr, es, de (the first three targets).
    // To review = keep_it (tr machine) + migration (tr outdated) = 2.
    // Missing = migration (de empty) + credits (tr, de empty) = 2. All = 5.
    expect(tab(/^All 5$/)).toBeInTheDocument();
    expect(tab(/^To review 2$/)).toBeInTheDocument();
    expect(tab(/^Missing 2$/)).toBeInTheDocument();

    await user.click(tab(/^To review/));
    expect(within(grid).getAllByRole('row')).toHaveLength(3);
    expect(within(grid).getByText('auth.keep_it.')).toBeInTheDocument();

    await user.click(tab(/^Missing/));
    const keys = within(grid)
      .getAllByRole('row')
      .slice(1)
      .map((row) => row.getAttribute('data-key'));
    expect(keys).toEqual(['auth.migration.failed', 'credits.remaining']);
  });

  it('draws dots only on actionable cells: source changed (blue) and needs you (red)', async () => {
    const { grid } = await loaded();
    const dots = [...grid.querySelectorAll('[data-dot]')].map((node) => [
      node.closest('[data-cell]')?.getAttribute('data-cell'),
      node.getAttribute('data-dot'),
    ]);
    expect(dots).toEqual([
      ['auth.migration.failed::tr', 'source-changed'],
      ['credits.remaining::tr', 'needs-you'],
      ['credits.remaining::de', 'needs-you'],
    ]);
    // No status pill per cell: an auto translated and a reviewed cell carry no marker at all.
    const machine = grid.querySelector('[data-cell="auth.keep_it.dismiss_action::tr"]');
    expect(machine).toHaveAttribute('data-status', 'machine');
    expect(machine?.querySelector('[data-slot="dot"], [data-slot="pill"]')).toBeNull();
    // The two needs-you cells say it in words too, not by colour alone.
    expect(within(grid).getAllByText('Needs attention')).toHaveLength(2);
  });

  it('shows an empty cell as a dash with a Translate link that opens the translate dialog', async () => {
    const { user, grid } = await loaded();
    const hole = grid.querySelector<HTMLElement>('[data-cell="auth.migration.failed::de"]');
    expect(hole).not.toBeNull();
    expect(within(hole!).getByText('—')).toBeInTheDocument();
    await user.click(within(hole!).getByRole('button', { name: 'Translate' }));
    // The M4 flow (lane E) opens over exactly this key and this language.
    const dialog = await screen.findByRole('dialog', { name: 'Translate 1 key' });
    expect(within(dialog).getByRole('list', { name: 'Shown languages' })).toHaveTextContent(
      'deGerman',
    );
  });

  it('limits the columns to five languages and remembers the pick', async () => {
    const { user } = await loaded();
    await user.click(screen.getByRole('button', { name: /^Languages shown: / }));
    for (const name of [/French/, /Arabic/]) {
      await user.click(screen.getByRole('menuitemcheckbox', { name }));
    }
    // tr, es, de, ar, fr is five: Japanese can no longer be ticked.
    expect(screen.getByRole('menuitemcheckbox', { name: /Japanese/ })).toHaveAttribute(
      'data-disabled',
    );
    expect(screen.getByText('Up to 5 languages at a time')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    const headers = screen.getAllByRole('columnheader').map((node) => node.textContent);
    expect(headers.slice(3)).toEqual([
      'Turkish80%',
      'Spanish100%',
      'German60%',
      'Arabic0%',
      'French0%',
    ]);
    expect(JSON.parse(window.localStorage.getItem('tms_v2_keys_columns:cobalt') ?? '[]')).toEqual([
      'tr',
      'es',
      'de',
      'ar',
      'fr',
    ]);
  });

  it('focuses search with / and narrows the rows', async () => {
    const { user, grid } = await loaded();
    await user.keyboard('/');
    const search = screen.getByRole('searchbox', { name: 'Search keys and translations' });
    expect(search).toHaveFocus();
    await user.keyboard('restore');
    await waitFor(() => {
      expect(within(grid).getAllByRole('row')).toHaveLength(2);
    });
    await user.clear(search);
    await user.type(search, 'zzzz-nothing');
    expect(await screen.findByRole('heading', { name: 'No keys match your search' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Show all keys' }));
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
  });

  it('says a filter with zero results is empty, rather than showing a blank table', async () => {
    mocks.getDocs.mockImplementation((ref: unknown) =>
      Promise.resolve(
        JSON.stringify(ref).includes('"history"') ? { docs: [] } : snapshotOfV2([SIMPLE_KEYS[0]!]),
      ),
    );
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    await screen.findByRole('grid', { name: 'Translation keys' });
    await user.click(tab(/^To review 0$/));
    expect(screen.getByRole('heading', { name: 'No keys in this view' })).toBeVisible();
    expect(screen.queryByRole('grid')).toBeNull();
  });

  it('shows a skeleton while loading and the empty-project state for a project with no keys', async () => {
    let release: (value: unknown) => void = () => {};
    mocks.getDocs.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    renderV2();
    const skeleton = (await screen.findByText('Loading keys')).closest('[role="status"]');
    expect(skeleton).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText(/Loading\.\.\./)).toBeNull();
    act(() => {
      release({ docs: [] });
    });
    expect(await screen.findByRole('heading', { name: 'No keys yet' })).toBeVisible();
    expect(screen.getByRole('button', { name: /Import a file/ })).toBeVisible();
  });

  it('keyboard only: create a key, edit a cell, save, next cell, open the sheet, close it', async () => {
    mocks.runTransaction.mockImplementation(
      async (_db: unknown, fn: (t: unknown) => Promise<void>) => {
        await fn({
          get: () => Promise.resolve({ exists: () => false }),
          set: vi.fn(),
          update: vi.fn(),
        });
      },
    );
    const { user, grid } = await loaded();

    // N opens New key with the caret in the name field.
    await user.keyboard('n');
    const dialog = await screen.findByRole('dialog', { name: 'New key' });
    expect(within(dialog).getByRole('textbox', { name: 'Key' })).toHaveFocus();
    await user.keyboard('app.hello');
    await user.tab();
    await user.keyboard('Hello{Enter}');
    await waitFor(() => {
      expect(mocks.runTransaction).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'New key' })).toBeNull();
    });

    // Tab into the table: the first cell of the first row, then Enter edits it.
    const cell = grid.querySelector<HTMLElement>('[data-cell="auth.keep_it.dismiss_action::tr"]')!;
    cell.focus();
    await user.keyboard('{Enter}');
    const editor = within(grid).getByRole('textbox', { name: 'Turkish text' });
    expect(editor).toHaveFocus();
    await user.clear(editor);
    await user.keyboard('Şimdi olmaz{Tab}');
    // Tab saved the cell and moved the editor to the next cell (Spanish).
    await waitFor(() => {
      expect(mocks.batchUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          path: [{}, 'projects', 'cobalt', 'keys', 'auth.keep_it.dismiss_action'],
        }),
        expect.objectContaining({
          translations: expect.objectContaining({ tr: 'Şimdi olmaz' }) as unknown,
          updatedBy: TEST_UID,
        }),
      );
    });
    expect(within(grid).getByRole('textbox', { name: 'Spanish text' })).toHaveFocus();
    // Escape cancels without a second write and returns focus to the cell.
    const writes = mocks.batchUpdate.mock.calls.length;
    await user.keyboard('{Escape}');
    expect(mocks.batchUpdate.mock.calls.length).toBe(writes);
    expect(grid.querySelector('[data-cell="auth.keep_it.dismiss_action::es"]')).toHaveFocus();

    // The key name opens the sheet; Escape closes a clean sheet.
    within(grid).getByRole('button', { name: 'Open auth.keep_it.dismiss_action' }).focus();
    await user.keyboard('{Enter}');
    expect(
      await screen.findByRole('dialog', { name: 'auth.keep_it.dismiss_action' }),
    ).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'auth.keep_it.dismiss_action' })).toBeNull();
    });
  });

  it('marks the selection reviewed from the bulk bar, over the columns shown', async () => {
    const { user, grid } = await loaded();
    await user.click(
      within(grid).getByRole('checkbox', { name: 'Select auth.keep_it.dismiss_action' }),
    );
    const bar = screen.getByRole('region', { name: 'Bulk actions' });
    expect(within(bar).getByText('1 selected')).toBeInTheDocument();
    await user.click(within(bar).getByRole('button', { name: 'Mark reviewed' }));
    await waitFor(() => {
      expect(mocks.batchUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          path: [{}, 'projects', 'cobalt', 'keys', 'auth.keep_it.dismiss_action'],
        }),
        expect.objectContaining({
          status: expect.objectContaining({ tr: 'reviewed' }) as unknown,
        }),
      );
    });
    expect(await within(bar).findByText('Marked 1 key reviewed.')).toBeInTheDocument();
    // The bulk bar has no Delete: the redesign never hard-deletes from the editor.
    expect(within(bar).queryByRole('button', { name: /delete/i })).toBeNull();
  });

  it('T translates the selection; without one, or while typing, it is a letter', async () => {
    const { user, grid } = await loaded();
    // Control: no selection, no bulk bar, nothing opens.
    await user.keyboard('t');
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(
      within(grid).getByRole('checkbox', { name: 'Select auth.keep_it.dismiss_action' }),
    );
    await user.click(within(grid).getByRole('checkbox', { name: 'Select auth.migration.failed' }));
    const search = screen.getByRole('searchbox', { name: 'Search keys and translations' });
    await user.click(search);
    await user.keyboard('t');
    expect(search).toHaveValue('t');
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.clear(search);
    await user.click(within(grid).getByRole('checkbox', { name: 'Select auth.migration.failed' }));
    await user.click(within(grid).getByRole('checkbox', { name: 'Select auth.migration.failed' }));
    expect(
      within(screen.getByRole('region', { name: 'Bulk actions' })).getByText('2 selected'),
    ).toBeInTheDocument();
    // The design's key cap is on the button, and it stays out of the accessible name (the name is
    // still exactly "Translate"; the shortcut is announced through aria-keyshortcuts).
    const translateButton = within(screen.getByRole('region', { name: 'Bulk actions' })).getByRole(
      'button',
      { name: 'Translate' },
    );
    expect(translateButton).toHaveAttribute('aria-keyshortcuts', 'T');
    expect(translateButton.querySelector('kbd')).toHaveTextContent(/^T$/);
    await user.keyboard('T');
    expect(await screen.findByRole('dialog', { name: 'Translate 2 keys' })).toBeVisible();
  });

  it('reads the project document under the old shell cache key', async () => {
    serveProject(mocks, v2Project({ name: 'Other' }));
    const { view } = await loaded();
    expect(view.queryClient.getQueryData(['project', 'cobalt'])).toMatchObject({ name: 'Other' });
    expect(refPath(mocks.getDoc.mock.calls[0]?.[0])).toEqual([{}, 'projects', 'cobalt']);
  });
});
