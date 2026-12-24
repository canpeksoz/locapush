import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SIMPLE_KEYS,
  clearViewport,
  projectSnapshot,
  refPath,
  renderV2,
  setViewport,
  snapshotOfV2,
  TEST_UID,
  useV2Harness,
  v2Project,
  type V2FirestoreMocks,
} from './harness';

/**
 * Lane G: a workspace Translator on the v2 Keys page. They edit (and review) the cells of their
 * own languages only — here Spanish — never the source, and get none of the key-level actions.
 * The write is the panel's cell-edit batch; its exact fields are what the translator rule admits
 * (`rules-tests/workspaces.test.ts`, `src/lib/__integration__/translator-writes.test.ts`).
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

let membership: { role: string; locales: string[] } | null;

beforeEach(() => {
  membership = { role: 'translator', locales: ['es'] };
  // The membership document answers `useMyRole`; every other `getDoc` is the project.
  mocks.getDoc.mockImplementation((ref: unknown) => {
    const path = refPath(ref);
    if (path.includes('members')) {
      return Promise.resolve(
        membership === null
          ? { exists: () => false, data: () => undefined }
          : { exists: () => true, data: () => membership },
      );
    }
    return Promise.resolve(projectSnapshot(v2Project()));
  });
});

afterEach(() => {
  clearViewport();
});

const ROW = 'auth.keep_it.dismiss_action';

async function loaded() {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  renderV2();
  const grid = await screen.findByRole('grid', { name: 'Translation keys' });
  // Wait for the role, then for the locales, to land: the Spanish cell turns editable.
  await waitFor(() => {
    expect(grid.querySelector(`[data-cell="${ROW}::es"]`)).toHaveClass('cursor-text');
  });
  return { user, grid };
}

function cell(grid: HTMLElement, locale: string): HTMLElement {
  const node = grid.querySelector<HTMLElement>(`[data-cell="${ROW}::${locale}"]`);
  if (node === null) throw new Error(`no ${locale} cell`);
  return node;
}

describe('a Translator on the Keys table', () => {
  it('edits a cell of their language, writing only the fields the translator rule admits', async () => {
    const { user, grid } = await loaded();
    await user.click(cell(grid, 'es'));
    const editor = within(grid).getByRole('textbox', { name: 'Spanish text' });
    await user.clear(editor);
    await user.keyboard('Ahora no, gracias{Enter}');

    await waitFor(() => {
      expect(mocks.batchCommit).toHaveBeenCalled();
    });
    const keyWrite = mocks.batchUpdate.mock.calls.find(
      ([ref]) => refPath(ref).join('/') === `[object Object]/projects/cobalt/keys/${ROW}`,
    )?.[1] as Record<string, unknown>;
    expect(Object.keys(keyWrite).sort()).toEqual(
      ['dirty', 'status', 'translations', 'updatedAt', 'updatedBy'].sort(),
    );
    expect(keyWrite.updatedBy).toBe(TEST_UID);
    expect(keyWrite.translations).toMatchObject({ es: 'Ahora no, gracias', tr: 'Şimdi değil' });
    const history = mocks.batchSet.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(history).toMatchObject({ locale: 'es', by: TEST_UID });
    const projectWrite = mocks.batchUpdate.mock.calls.find(
      ([ref]) => refPath(ref).join('/') === '[object Object]/projects/cobalt',
    )?.[1] as Record<string, unknown>;
    expect(Object.keys(projectWrite).sort()).toEqual(['draftDirty', 'updatedAt']);
  });

  it('cannot open an editor on another language or on the source', async () => {
    const { user, grid } = await loaded();
    for (const locale of ['tr', 'en']) {
      await user.click(cell(grid, locale));
      expect(within(grid).queryByRole('textbox')).toBeNull();
      cell(grid, locale).focus();
      await user.keyboard('{Enter}');
      expect(within(grid).queryByRole('textbox')).toBeNull();
    }
  });

  it('Tab from their cell skips the cells they cannot write', async () => {
    const { user, grid } = await loaded();
    await user.click(cell(grid, 'es'));
    await user.keyboard('{Tab}');
    // The next writable cell is Spanish on the next row; Turkish/German/English are skipped.
    const editor = within(grid).getByRole('textbox', { name: 'Spanish text' });
    expect(editor.closest('[data-cell]')).toHaveAttribute('data-cell', 'auth.migration.failed::es');
  });

  it('gets no key-level actions: no New key, no Translate link, no bulk bar', async () => {
    const { user, grid } = await loaded();
    expect(screen.queryByRole('button', { name: /New key/ })).toBeNull();
    expect(within(grid).queryByRole('button', { name: 'Translate' })).toBeNull();
    await user.click(within(grid).getByRole('checkbox', { name: `Select ${ROW}` }));
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).toBeNull();
  });

  it('control: an admin membership edits every cell', async () => {
    membership = { role: 'admin', locales: [] };
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    const grid = await screen.findByRole('grid', { name: 'Translation keys' });
    await user.click(cell(grid, 'tr'));
    expect(within(grid).getByRole('textbox', { name: 'Turkish text' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /New key/ })).toBeInTheDocument();
  });

  it('Item 1: without a workspace membership the page acts as a viewer and offers no edit', async () => {
    // A legacy project member used to act as admin here. The legacy membership grants nothing
    // now, so the UI offers nothing the rules would refuse.
    membership = null;
    renderV2();
    const grid = await screen.findByRole('grid', { name: 'Translation keys' });
    await waitFor(() => {
      expect(grid.querySelector(`[data-cell="${ROW}::tr"]`)).not.toHaveClass('cursor-text');
    });
    expect(screen.queryByRole('button', { name: /New key/ })).toBeNull();
  });
});

describe('a Translator in focus mode and on a phone', () => {
  beforeEach(() => {
    // One key with an auto-translated Spanish cell, so Spanish has something to review.
    const keys = [
      ...SIMPLE_KEYS,
      {
        name: 'later.es_only',
        en: 'Later',
        cells: { tr: ['Sonra', 'reviewed'], es: ['Luego', 'machine'] },
      },
    ] as typeof SIMPLE_KEYS;
    mocks.getDocs.mockImplementation((ref: unknown) => {
      const isHistory = JSON.stringify(ref).includes('"history"');
      return Promise.resolve(isHistory ? { docs: [] } : snapshotOfV2(keys));
    });
  });

  it('focus mode opens on their language, with the editor and Mark reviewed', async () => {
    renderV2({ path: '/w/operator/p/cobalt/keys/focus' });
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'later.es_only' })).toBeVisible();
    });
    expect(screen.getByRole('textbox', { name: 'Spanish text' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Mark reviewed and next/ })).toBeInTheDocument();
  });

  it('focus mode on another language reads only', async () => {
    renderV2({ path: '/w/operator/p/cobalt/keys/focus?locale=tr' });
    await screen.findByRole('list', { name: 'Keys to review' });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Mark reviewed and next/ })).toBeNull();
    });
    expect(screen.queryByRole('textbox', { name: 'Turkish text' })).toBeNull();
    expect(screen.getByText('Şimdi değil', { selector: 'p' })).toBeInTheDocument();
  });

  it('the phone list opens on their language and offers Edit there', async () => {
    setViewport(390);
    renderV2();
    // Spanish is the language shown first (the translator's, not the project's first target),
    // so the to-review list is Spanish's one card, and it offers Edit.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Edit later.es_only' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: `Edit ${ROW}` })).toBeNull();
  });

  it('the phone list offers no Edit on a language that is not theirs', async () => {
    setViewport(390);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    await screen.findByRole('button', { name: 'Edit later.es_only' });
    await user.click(screen.getByRole('button', { name: /^Language/ }));
    await user.click(await screen.findByRole('option', { name: /Turkish/ }));
    await screen.findByText(ROW);
    expect(screen.queryByRole('button', { name: /^Edit / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Looks good/ })).toBeNull();
  });
});
