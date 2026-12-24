import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  DESIGN_KEYS,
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

const BUCKETS = ['Empty', 'Auto translated', 'Outdated', 'Reviewed'] as const;

/** The number the chip is actually showing, read back off the DOM. */
function segmentCount(label: string): number {
  const button = screen.getByRole('button', { name: new RegExp(`^${label}`) });
  const digits = (button.textContent ?? '').replace(label, '').replace(/,/g, '').trim();
  const value = Number.parseInt(digits, 10);
  if (Number.isNaN(value))
    throw new Error(`No count on the ${label} chip: "${button.textContent}"`);
  return value;
}

function chipCounts(): number[] {
  return BUCKETS.map(segmentCount);
}

/** Rows the grid is showing, i.e. every `row` except the header. */
function rowCount(): number {
  return screen.getAllByRole('row').length - 1;
}

async function renderLoaded(visibleLocales?: string[]): Promise<void> {
  mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));
  renderKeys(visibleLocales === undefined ? {} : { visibleLocales });
  expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
  // Liveness control: every assertion below is about data we actually fetched.
  expect(mocks.getDocs).toHaveBeenCalledTimes(1);
}

describe('keys toolbar filters', () => {
  it('counts keys once each, so the four chips sum to the number of rows', async () => {
    await renderLoaded();

    const counts = chipCounts();
    const sum = counts.reduce((total, count) => total + count, 0);

    // The invariant the design's `Empty 214 · Machine 1,032 · Outdated 17 ·
    // Reviewed 21 = 1,284` rests on: one bucket per KEY, not per cell.
    expect(sum).toBe(rowCount());
    expect(sum).toBe(DESIGN_KEYS.length);

    // And the buckets are the worst visible target status of each key, not a
    // tally of cells: `app.home.streak_count` is reviewed in Turkish and
    // machine in Arabic, and counts once, as machine.
    expect(counts).toEqual([2, 1, 2, 3]);
  });

  it('narrows the rows to one bucket while leaving the counts alone', async () => {
    const user = userEvent.setup();
    await renderLoaded();

    await user.click(screen.getByRole('button', { name: /^Outdated/ }));

    expect(rowCount()).toBe(2);
    expect(screen.getByText('app.home.empty_state')).toBeInTheDocument();
    expect(screen.getByText('app.paywall.cta')).toBeInTheDocument();
    expect(screen.queryByText('app.home.title')).not.toBeInTheDocument();

    // The rows shown are exactly the bucket's own count, and the other three
    // chips still describe the whole filtered-by-search set.
    expect(segmentCount('Outdated')).toBe(rowCount());
    expect(chipCounts()).toEqual([2, 1, 2, 3]);
  });

  it('recounts over the visible locales when a column is dropped', async () => {
    await renderLoaded(['tr']);

    const counts = chipCounts();
    // Arabic is off screen, so the two keys that are only empty in Arabic are
    // no longer empty keys, and the one that is only machine in Arabic is no
    // longer a machine key. Same eight keys, different buckets.
    expect(counts).toEqual([0, 1, 3, 4]);
    expect(counts.reduce((total, count) => total + count, 0)).toBe(rowCount());
  });

  it('searches translation text, not only the key name', async () => {
    const user = userEvent.setup();
    await renderLoaded();

    const search = screen.getByRole('searchbox', { name: 'Search keys and translations' });

    // A Turkish string that appears in no key name and no description.
    await user.type(search, 'Hatırlatıcılar');
    expect(rowCount()).toBe(1);
    expect(screen.getByText('app.settings.reminders')).toBeInTheDocument();

    await user.clear(search);
    // The source column is on screen too, so its text has to be searchable.
    await user.type(search, 'free trial');
    expect(rowCount()).toBe(1);
    expect(screen.getByText('app.paywall.cta')).toBeInTheDocument();

    await user.clear(search);
    await user.type(search, 'onboarding');
    expect(rowCount()).toBe(1);
    expect(screen.getByText('screens.onboarding.card1.title')).toBeInTheDocument();
  });

  it('builds the tag and namespace menus from the loaded keys', async () => {
    const user = userEvent.setup();
    await renderLoaded();

    await user.click(screen.getByRole('button', { name: 'Filter by namespace' }));
    const namespaceList = screen.getByRole('listbox', { name: 'Namespace filter' });
    expect(
      within(namespaceList)
        .getAllByRole('option')
        .map((option) => option.textContent?.replace('✓', '')),
    ).toEqual(['Any namespace', 'app', 'common', 'screens']);

    await user.click(within(namespaceList).getByRole('option', { name: 'screens' }));
    expect(rowCount()).toBe(1);
    expect(screen.getByText('screens.onboarding.card1.title')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Filter by tag' }));
    const tagList = screen.getByRole('listbox', { name: 'Tag filter' });
    await user.click(within(tagList).getByRole('option', { name: 'Any tag' }));

    await user.click(screen.getByRole('button', { name: 'Filter by namespace' }));
    await user.click(
      within(screen.getByRole('listbox', { name: 'Namespace filter' })).getByRole('option', {
        name: 'Any namespace',
      }),
    );
    expect(rowCount()).toBe(DESIGN_KEYS.length);
  });

  it('keeps the locale picker to one or two columns', async () => {
    const user = userEvent.setup();
    const changes: string[][] = [];
    mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));
    renderKeys({
      onVisibleLocalesChange: (locales) => {
        changes.push(locales);
      },
    });
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
    expect(mocks.getDocs).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /Locale columns: tr, ar/ }));
    const list = screen.getByRole('listbox', { name: 'Locale columns' });

    // Two are already chosen, so a third replaces the older of them rather than
    // adding a column the grid's numbers were never computed for.
    await user.click(within(list).getByRole('option', { name: /German/ }));
    expect(changes).toEqual([['ar', 'de']]);
  });
});
