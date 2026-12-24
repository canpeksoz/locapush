/**
 * The "% reviewed" metric is written from the review actions (DECISIONS M6 lane D #8, M7 fixes
 * #2). `trackKeysReviewed` had no caller outside its own unit test, so the metric was never
 * recorded; these tests drive the real v2 pages and assert the call, and that a plain cell edit (a
 * write that is NOT a review action) does not make it — paired with a review in the same render so
 * the absence cannot pass on a page that never wrote anything.
 *
 * Product rulings 2026-11-09 #2: (a) focus mode's ⌘↵ on an EDITED cell saves it as reviewed, and that
 * IS a review; (b) `count` is the CELLS reviewed, so several languages at once count every cell.
 * Every path is driven: the bulk bar, the key sheet, the phone's Looks good and bulk bar, focus
 * mode (untouched and edited); the result bar's is in `test/translate/translate-flow.test.tsx`.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearViewport,
  renderV2,
  setViewport,
  snapshotOfV2,
  useV2Harness,
  type V2FirestoreMocks,
  type V2Key,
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

beforeEach(() => {
  telemetryMock.trackKeysReviewed.mockClear();
});

afterEach(() => {
  clearViewport();
});

/** Serve these keys instead of the KeysSimple fixture. */
function serveKeys(keys: readonly V2Key[]): void {
  mocks.getDocs.mockImplementation((ref: unknown) => {
    const isHistory = JSON.stringify(ref).includes('"history"');
    return Promise.resolve(isHistory ? { docs: [] } : snapshotOfV2(keys));
  });
}

/** Two keys with five unreviewed cells across the three default columns (tr, es, de). */
const MULTI: V2Key[] = [
  {
    name: 'multi.one',
    en: 'One',
    cells: { tr: ['Bir', 'machine'], es: ['Uno', 'machine'], de: ['Eins', 'outdated'] },
  },
  {
    name: 'multi.two',
    en: 'Two',
    cells: { tr: ['İki', 'machine'], es: ['Dos', 'reviewed'], de: ['Zwei', 'machine'] },
  },
];

/** Whether any key write carried this text. */
function wrote(text: string): boolean {
  return mocks.batchUpdate.mock.calls.some((call) => JSON.stringify(call[1]).includes(text));
}

const FOCUS = '/w/operator/p/cobalt/keys/focus?locale=tr';

describe('keys_reviewed is recorded by the review actions', () => {
  it('bulk bar Mark reviewed: one event, the cells changed, no locale over several columns', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    const grid = await screen.findByRole('grid', { name: 'Translation keys' });
    await user.click(
      within(grid).getByRole('checkbox', { name: 'Select auth.keep_it.dismiss_action' }),
    );
    const bar = screen.getByRole('region', { name: 'Bulk actions' });
    await user.click(within(bar).getByRole('button', { name: 'Mark reviewed' }));
    expect(await within(bar).findByText('Marked 1 key reviewed.')).toBeInTheDocument();

    // Turkish was the one unreviewed cell (Spanish and German were reviewed already).
    expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledTimes(1);
    expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledWith({
      projectId: 'cobalt',
      count: 1,
    });
  });

  it('bulk bar over three languages: count is the 5 cells reviewed, not the 2 keys', async () => {
    serveKeys(MULTI);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    const grid = await screen.findByRole('grid', { name: 'Translation keys' });
    await user.click(within(grid).getByRole('checkbox', { name: 'Select multi.one' }));
    await user.click(within(grid).getByRole('checkbox', { name: 'Select multi.two' }));
    const bar = screen.getByRole('region', { name: 'Bulk actions' });
    await user.click(within(bar).getByRole('button', { name: 'Mark reviewed' }));
    // The bar's message still counts keys (copy unchanged); the metric counts cells.
    expect(await within(bar).findByText('Marked 2 keys reviewed.')).toBeInTheDocument();
    expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledTimes(1);
    expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledWith({
      projectId: 'cobalt',
      count: 5,
    });
  });

  it('key sheet Mark reviewed: one cell, naming the locale', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    const grid = await screen.findByRole('grid', { name: 'Translation keys' });
    await user.click(
      within(grid).getByRole('button', { name: 'Open auth.keep_it.dismiss_action' }),
    );
    const sheet = await screen.findByRole('dialog', { name: 'auth.keep_it.dismiss_action' });
    await user.click(within(sheet).getByRole('button', { name: 'Mark reviewed' }));
    await waitFor(() => {
      expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledWith({
        projectId: 'cobalt',
        count: 1,
        locale: 'tr',
      });
    });
    expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledTimes(1);
  });

  it('phone Looks good: one cell in the language on screen', async () => {
    setViewport(390);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    const list = await screen.findByRole('list', { name: 'Keys' });
    await user.click(
      within(list).getByRole('button', { name: 'Looks good: auth.keep_it.dismiss_action' }),
    );
    await waitFor(() => {
      expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledWith({
        projectId: 'cobalt',
        count: 1,
        locale: 'tr',
      });
    });
    expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledTimes(1);
  });

  it('phone bulk bar: the cells reviewed in the language on screen', async () => {
    setViewport(390);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    const list = await screen.findByRole('list', { name: 'Keys' });
    for (const name of ['auth.keep_it.dismiss_action', 'auth.migration.failed']) {
      await user.click(within(list).getByRole('checkbox', { name: `Select ${name}` }));
    }
    await user.click(
      within(screen.getByRole('region', { name: 'Bulk actions' })).getByRole('button', {
        name: 'Mark reviewed',
      }),
    );
    await waitFor(() => {
      expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledWith({
        projectId: 'cobalt',
        count: 2,
        locale: 'tr',
      });
    });
    expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledTimes(1);
  });

  it('focus mode ⌘↵: one event naming the locale it reviews', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2({ path: FOCUS });
    await screen.findByRole('button', { name: 'Mark reviewed and next' });
    await user.keyboard('{Meta>}{Enter}{/Meta}');

    await waitFor(() => {
      expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledWith({
        projectId: 'cobalt',
        count: 1,
        locale: 'tr',
      });
    });
    expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledTimes(1);
  });

  it('focus mode ⌘↵ on an EDITED cell: the save is a review and is recorded once', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2({ path: FOCUS });
    await screen.findByRole('button', { name: 'Mark reviewed and next' });
    expect(screen.getByRole('heading', { name: 'auth.keep_it.dismiss_action' })).toBeVisible();

    const editor = screen.getByRole('textbox', { name: /Turkish/ });
    await user.click(editor);
    await user.keyboard(' düzeltildi');
    await user.keyboard('{Meta>}{Enter}{/Meta}');
    await waitFor(() => {
      expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledWith({
        projectId: 'cobalt',
        count: 1,
        locale: 'tr',
      });
    });
    expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledTimes(1);
    // It was the edit that wrote the review (the text moved with it), not a separate Mark reviewed.
    expect(wrote('düzeltildi')).toBe(true);
    expect(screen.getByRole('heading', { name: 'auth.migration.failed' })).toBeVisible();
  });

  it('focus mode: a plain save (Enter) writes but records nothing; ⌘↵ after it does (paired)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2({ path: FOCUS });
    await screen.findByRole('button', { name: 'Mark reviewed and next' });

    // Enter in the editor is the editor's own save: an edit, not a review action.
    const editor = screen.getByRole('textbox', { name: /Turkish/ });
    await user.click(editor);
    await user.keyboard(' düzeltildi{Enter}');
    await waitFor(() => {
      expect(wrote('düzeltildi')).toBe(true);
    });
    expect(telemetryMock.trackKeysReviewed).not.toHaveBeenCalled();

    // The next key, untouched: ⌘↵ is Mark reviewed, and that is recorded.
    (document.activeElement as HTMLElement | null)?.blur();
    await user.keyboard('j');
    expect(screen.getByRole('heading', { name: 'auth.migration.failed' })).toBeVisible();
    await user.keyboard('{Meta>}{Enter}{/Meta}');
    await waitFor(() => {
      expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledTimes(1);
    });
    expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledWith({
      projectId: 'cobalt',
      count: 1,
      locale: 'tr',
    });
  });

  it('a table cell edit writes but records nothing (control)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    const grid = await screen.findByRole('grid', { name: 'Translation keys' });
    await user.click(grid.querySelector<HTMLElement>('[data-cell="auth.migration.failed::tr"]')!);
    const editor = within(grid).getByRole('textbox', { name: 'Turkish text' });
    await user.clear(editor);
    await user.type(editor, 'Yeni metin{Enter}');
    await waitFor(() => {
      expect(wrote('Yeni metin')).toBe(true);
    });
    expect(telemetryMock.trackKeysReviewed).not.toHaveBeenCalled();
  });
});
