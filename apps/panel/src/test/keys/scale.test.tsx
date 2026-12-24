import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  VIEWPORT_ROW_CAPACITY,
  keyDocData,
  renderKeys,
  useKeysHarness,
  type FirestoreMocks,
  type KeyFixture,
} from './harness';
import { ROW_OVERSCAN } from '@/routes/keys/layout';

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

/** The build document's target: a project this size must still be usable. */
const KEY_COUNT = 5000;

const STATUSES = ['reviewed', 'machine', 'outdated', 'empty'] as const;
const NAMESPACES = ['app', 'screens', 'common', 'errors'] as const;

function generateKeys(count: number): KeyFixture[] {
  const keys: KeyFixture[] = [];
  for (let index = 0; index < count; index += 1) {
    const namespace = NAMESPACES[index % NAMESPACES.length] ?? 'app';
    const trStatus = STATUSES[index % STATUSES.length] ?? 'reviewed';
    const arStatus = STATUSES[(index + 2) % STATUSES.length] ?? 'reviewed';
    keys.push({
      name: `${namespace}.screen${String(index % 40)}.label_${String(index).padStart(4, '0')}`,
      description: `Generated key number ${String(index)}`,
      tags: [namespace],
      en: `Source string number ${String(index)} for the generated key`,
      tr: trStatus === 'empty' ? '' : `Kaynak dize numarası ${String(index)}`,
      trStatus,
      ar: arStatus === 'empty' ? '' : `سلسلة المصدر رقم ${String(index)}`,
      arStatus,
    });
  }
  return keys;
}

describe('keys grid at 5,000 keys', () => {
  it('paints a window of rows rather than the whole project', async () => {
    const fixtures = generateKeys(KEY_COUNT);
    const docs = fixtures.map((fixture) => {
      const data = keyDocData(fixture);
      return { id: fixture.name, data: () => data };
    });
    mocks.getDocs.mockResolvedValue({ docs });

    const startedAt = performance.now();
    renderKeys();
    const grid = await screen.findByRole('grid', { name: 'Translation keys' });
    const elapsedMs = performance.now() - startedAt;

    // Liveness control: 5,000 rows' worth of documents really were read.
    expect(mocks.getDocs).toHaveBeenCalledTimes(1);
    expect(docs).toHaveLength(KEY_COUNT);

    const domRows = screen.getAllByRole('row').length - 1;
    const cells = grid.querySelectorAll('[data-cell]').length;

    // Reported on stderr rather than through `console`, which the runner
    // swallows, so the numbers reach whoever ran the suite. Reached through
    // `globalThis` because the app's tsconfig exposes only `vite/client` types.
    const stderr = (globalThis as { process?: { stderr?: { write: (line: string) => void } } })
      .process?.stderr;
    stderr?.write(
      `\n[5,000-key measurement] keys loaded: ${String(KEY_COUNT)} · DOM rows: ${String(
        domRows,
      )} · editable cells in the DOM: ${String(cells)} · initial render: ${elapsedMs.toFixed(
        0,
      )}ms · footer: ${screen.getByText(/keys shown/).textContent ?? ''}\n`,
    );

    // The whole project is in memory; only a window of it is in the DOM.
    expect(domRows).toBeGreaterThan(0);
    expect(domRows).toBeLessThan(KEY_COUNT / 10);
    // A window is the viewport plus overscan on each side, and nothing more.
    expect(domRows).toBeLessThanOrEqual(VIEWPORT_ROW_CAPACITY + ROW_OVERSCAN * 2 + 2);
    // …while the footer still counts every key that was loaded.
    expect(screen.getByText(/keys shown/)).toHaveTextContent('5,000 keys shown · 5,000 total');
  });
});
