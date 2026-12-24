import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  coverageBreakdownLabel,
  coverageByLocale,
  type KeyState,
  type TranslationStatus,
} from '@locapush/shared';
import {
  DESIGN_KEYS,
  keyDocData,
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

function cellFor(keyName: string, locale: string): HTMLElement {
  const node = document.querySelector<HTMLElement>(`[data-cell="${keyName}::${locale}"]`);
  if (node === null) throw new Error(`No cell for ${keyName} / ${locale}`);
  return node;
}

/** The key names as the grid actually renders them, top to bottom. */
function renderedKeyOrder(): string[] {
  return Array.from(document.querySelectorAll('[data-cell$="::en"]')).map(
    (cell) => (cell.getAttribute('data-cell') ?? '').split('::')[0] ?? '',
  );
}

/**
 * The breakdown label the fixture's OWN data implies, recomputed here from the same documents the
 * screen is handed.
 *
 * Hard-coding `75% translated · 50% reviewed · 13% outdated` would keep passing if the tooltip
 * lost its arithmetic and started printing a constant, so the expectation is derived instead --
 * and the derivation is checked for shape below, because a helper that returned an empty string
 * would make a `toContain` assertion pass on nothing.
 */
function expectedBreakdown(locale: string): string {
  const keys: KeyState[] = DESIGN_KEYS.map((fixture) => {
    const data = keyDocData(fixture);
    return {
      translations: data.translations as Record<string, string>,
      status: data.status as Record<string, TranslationStatus>,
    };
  });
  const row = coverageByLocale(keys, { sourceLocale: 'en', locales: [locale] })[locale];
  if (row === undefined) throw new Error(`No coverage row for ${locale}`);
  return coverageBreakdownLabel(row);
}

describe('keys grid', () => {
  it('renders one row per key, with the key, source and both target cells', async () => {
    mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));

    renderKeys();

    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();

    // Liveness control: the rows must come from our query having run. An empty
    // grid and a grid that never asked Firestore anything render the same.
    expect(mocks.getDocs).toHaveBeenCalledTimes(1);

    // The keys query must carry NO orderBy. This collection is read into the
    // browser whole and sorted in memory, because an orderBy beside a `where`
    // is a composite index -- a deploy dependency the emulator does not enforce.
    expect(mocks.orderBy).not.toHaveBeenCalled();

    // Which means the sort itself has to be asserted here: it is now our code's
    // job, not Firestore's, and a mock would never have shown it missing.
    expect(renderedKeyOrder()).toEqual(
      DESIGN_KEYS.map((fixture) => fixture.name).sort((a, b) => a.localeCompare(b)),
    );

    // One header row plus one row per key — nothing collapsed, nothing doubled.
    expect(screen.getAllByRole('row')).toHaveLength(DESIGN_KEYS.length + 1);

    for (const fixture of DESIGN_KEYS) {
      expect(screen.getByText(fixture.name)).toBeInTheDocument();
    }

    const source = cellFor('app.home.title', 'en');
    expect(source).toHaveTextContent('Today');
    expect(within(source).getByText('source')).toBeInTheDocument();

    const turkish = cellFor('app.home.title', 'tr');
    expect(turkish).toHaveTextContent('Bugün');
    expect(within(turkish).getByText('reviewed')).toBeInTheDocument();

    const arabic = cellFor('app.home.title', 'ar');
    expect(arabic).toHaveTextContent('اليوم');

    // An empty target reads as the design's em-dash, not as a blank cell.
    const emptyArabic = cellFor('app.stats.completion_rate', 'ar');
    expect(emptyArabic).toHaveTextContent('—');
    expect(within(emptyArabic).getByText('empty')).toBeInTheDocument();
  });

  it('drops the second target column when only one locale is visible', async () => {
    mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));

    renderKeys({ visibleLocales: ['tr'] });

    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
    expect(mocks.getDocs).toHaveBeenCalledTimes(1);

    // Checkbox, key, source, one target.
    expect(screen.getAllByRole('columnheader')).toHaveLength(4);
    expect(screen.getByRole('columnheader', { name: /Turkish · tr/ })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /Arabic/ })).not.toBeInTheDocument();
    expect(document.querySelector('[data-cell="app.home.title::ar"]')).toBeNull();

    // The design's own template for one target locale.
    const firstRow = screen.getAllByRole('row')[1];
    expect(firstRow).toHaveStyle({ gridTemplateColumns: '36px 340px 1.1fr 1fr' });
  });

  it('marks RTL cells rtl while their status chip stays ltr', async () => {
    mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));

    renderKeys();
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
    expect(mocks.getDocs).toHaveBeenCalledTimes(1);

    const arabic = cellFor('app.home.title', 'ar');
    expect(arabic).toHaveAttribute('dir', 'rtl');
    // "reviewed" must not be reordered by the surrounding direction.
    expect(within(arabic).getByText('reviewed')).toHaveAttribute('dir', 'ltr');

    const turkish = cellFor('app.home.title', 'tr');
    expect(turkish).toHaveAttribute('dir', 'ltr');
  });

  it('computes each column header percentage from the loaded keys', async () => {
    mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));

    renderKeys();
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
    expect(mocks.getDocs).toHaveBeenCalledTimes(1);

    // Arabic: two of the eight loaded keys hold nothing, so six of eight ship.
    // Nothing in the data model stores that number — it is counted here.
    expect(
      screen.getByRole('columnheader', { name: 'Arabic · ar · 75% · RTL' }),
    ).toBeInTheDocument();
    // Turkish holds a string for every key, machine and outdated included: they
    // still render, so they do not count against coverage.
    expect(screen.getByRole('columnheader', { name: 'Turkish · tr · 100%' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'English · source' })).toBeInTheDocument();
  });

  it('explains the header percentage on hover, without changing what it displays', async () => {
    mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));

    renderKeys();
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
    expect(mocks.getDocs).toHaveBeenCalledTimes(1);

    const arabicBreakdown = expectedBreakdown('ar');
    const turkishBreakdown = expectedBreakdown('tr');

    // Control on the expectation itself: three parts, each a real number, or the assertions below
    // would be comparing the tooltip against something vacuous.
    for (const label of [arabicBreakdown, turkishBreakdown]) {
      expect(label).toMatch(/^\d+% translated · \d+% reviewed · \d+% outdated$/);
    }

    // Arabic: 6 of 8 cells ship, 4 are reviewed, 1 has gone stale.
    const arabic = screen.getByRole('columnheader', { name: 'Arabic · ar · 75% · RTL' });
    expect(arabic).toHaveAttribute('title', arabicBreakdown);
    // The displayed percentage and the tooltip's first part are the same number.
    expect(arabicBreakdown.startsWith('75% translated')).toBe(true);

    const turkish = screen.getByRole('columnheader', { name: 'Turkish · tr · 100%' });
    expect(turkish).toHaveAttribute('title', turkishBreakdown);
    expect(turkishBreakdown.startsWith('100% translated')).toBe(true);

    // The header text is untouched: the tooltip is the only thing added.
    expect(arabic).toHaveTextContent('Arabic · ar · 75% · RTL');

    // The source column has no coverage to explain, so it carries no tooltip.
    expect(screen.getByRole('columnheader', { name: 'English · source' })).not.toHaveAttribute(
      'title',
    );
  });

  it('tints a row whose worst visible target is outdated', async () => {
    mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));

    renderKeys();
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
    expect(mocks.getDocs).toHaveBeenCalledTimes(1);

    const outdatedRow = document.querySelector(
      '[data-cell="app.home.empty_state::tr"]',
    )?.parentElement;
    expect(outdatedRow).toHaveAttribute('data-status', 'outdated');
    expect(outdatedRow?.className).toContain('bg-status-outdated');

    const reviewedRow = document.querySelector('[data-cell="app.home.title::tr"]')?.parentElement;
    expect(reviewedRow).toHaveAttribute('data-status', 'reviewed');
    expect(reviewedRow?.className).not.toContain('bg-status-outdated');
  });

  it('reports the shown and total key counts in the footer', async () => {
    mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));

    renderKeys();
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
    expect(mocks.getDocs).toHaveBeenCalledTimes(1);

    expect(screen.getByText(/keys shown/)).toHaveTextContent('8 keys shown · 8 total');
    expect(screen.getByText('outdated — source changed after review')).toBeInTheDocument();
    expect(screen.getByText('N new key · ⇥ next cell · ↵ save · ⌘K search')).toBeInTheDocument();
  });
});
