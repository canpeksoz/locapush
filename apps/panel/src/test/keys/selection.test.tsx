import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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

beforeEach(() => {
  mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));
});

async function renderLoaded(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup();
  renderKeys();
  expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
  // Liveness control: a selection over zero rows would also show zero selected.
  expect(mocks.getDocs).toHaveBeenCalledTimes(1);
  expect(screen.getAllByRole('row')).toHaveLength(DESIGN_KEYS.length + 1);
  return user;
}

function bar(): HTMLElement {
  return screen.getByRole('region', { name: 'Bulk actions' });
}

describe('selection and the bulk bar', () => {
  it('appears with the count once anything is selected, and goes away on clear', async () => {
    const user = await renderLoaded();

    expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'Select app.home.title' }));
    expect(within(bar()).getByText('1 selected')).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'Select app.home.title' }));
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();
  });

  it('counts exactly the rows that were ticked', async () => {
    const user = await renderLoaded();

    await user.click(screen.getByRole('checkbox', { name: 'Select app.home.title' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select app.paywall.cta' }));
    expect(within(bar()).getByText('2 selected')).toBeInTheDocument();

    // The design's default actions, in the design's order.
    expect(within(bar()).getByRole('button', { name: '⚡ Auto translate' })).toBeInTheDocument();
    expect(within(bar()).getByRole('button', { name: '✓ Mark reviewed' })).toBeInTheDocument();
    expect(within(bar()).getByRole('button', { name: 'Delete' })).toBeInTheDocument();

    await user.click(within(bar()).getByRole('button', { name: 'Clear selection' }));
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();
  });

  it('select-all covers the filtered rows only', async () => {
    const user = await renderLoaded();

    // Two of the eight design keys roll up to `outdated` over tr and ar; the
    // other six are in another bucket, and select-all must not reach them.
    await user.click(screen.getByRole('button', { name: /^Outdated/ }));
    expect(screen.getAllByRole('row')).toHaveLength(3);

    await user.click(screen.getByRole('checkbox', { name: 'Select all keys shown' }));
    expect(within(bar()).getByText('2 selected')).toBeInTheDocument();

    // Widening the filter proves the point from the other side: the selection
    // did not quietly cover all eight.
    await user.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getAllByRole('row')).toHaveLength(DESIGN_KEYS.length + 1);
    expect(within(bar()).getByText('2 selected')).toBeInTheDocument();
  });

  it('swaps Machine translate for Re-run machine translation under the outdated filter', async () => {
    const user = await renderLoaded();

    await user.click(screen.getByRole('checkbox', { name: 'Select app.paywall.cta' }));
    expect(within(bar()).getByRole('button', { name: '⚡ Auto translate' })).toBeInTheDocument();
    expect(
      within(bar()).queryByRole('button', { name: '⟳ Re-run auto translation' }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Outdated/ }));

    // `2c`: with the outdated filter on, the rows on screen ARE the invalidated
    // ones, so the action says re-run rather than translate.
    expect(
      within(bar()).getByRole('button', { name: '⟳ Re-run auto translation' }),
    ).toBeInTheDocument();
    expect(
      within(bar()).queryByRole('button', { name: '⚡ Auto translate' }),
    ).not.toBeInTheDocument();
  });

  it('tints a selected row with the selected-row colour', async () => {
    const user = await renderLoaded();

    await user.click(screen.getByRole('checkbox', { name: 'Select app.home.title' }));
    const row = document.querySelector('[data-cell="app.home.title::tr"]')?.parentElement;
    expect(row?.className).toContain('bg-row-selected');
  });
});
