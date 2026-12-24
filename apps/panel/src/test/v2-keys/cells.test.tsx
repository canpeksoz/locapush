import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { VIEWPORT_ROW_CAPACITY } from '../keys/harness';
import {
  serveProject,
  refPath,
  renderV2,
  snapshotOfV2,
  useV2Harness,
  v2Project,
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

function keyWrite(name: string): Record<string, unknown> | undefined {
  const call = mocks.batchUpdate.mock.calls.find(
    ([ref]) => refPath(ref).join('/') === `[object Object]/projects/cobalt/keys/${name}`,
  );
  return call?.[1] as Record<string, unknown> | undefined;
}

function serve(fixtures: readonly V2Key[]) {
  mocks.getDocs.mockImplementation((ref: unknown) =>
    Promise.resolve(
      JSON.stringify(ref).includes('"history"') ? { docs: [] } : snapshotOfV2(fixtures),
    ),
  );
}

describe('cells', () => {
  it('lays an RTL locale out right to left, per cell', async () => {
    window.localStorage.setItem('tms_v2_keys_columns:cobalt', JSON.stringify(['tr', 'ar']));
    serve([
      {
        name: 'a.b',
        en: 'Hello',
        cells: { tr: ['Merhaba', 'reviewed'], ar: ['مرحبا', 'machine'] },
      },
    ]);
    renderV2();
    const grid = await screen.findByRole('grid', { name: 'Translation keys' });
    expect(grid.querySelector('[data-cell="a.b::ar"]')).toHaveAttribute('dir', 'rtl');
    expect(grid.querySelector('[data-cell="a.b::tr"]')).toHaveAttribute('dir', 'ltr');
  });

  it('edits a plural cell with one field per category and writes ICU', async () => {
    serve([
      {
        name: 'credits.left',
        en: '{count, plural, one{{count} credit left} other{{count} credits left}}',
        type: 'plural',
        cells: { tr: ['{count, plural, other{{count} kredi}}', 'machine'] },
      },
    ]);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    const grid = await screen.findByRole('grid', { name: 'Translation keys' });
    grid.querySelector<HTMLElement>('[data-cell="credits.left::es"]')!.focus();
    await user.keyboard('{Enter}');
    // One field per category Spanish uses (from the runtime's CLDR data), nothing more.
    const fields = within(grid).getAllByRole('textbox');
    const labels = fields.map((f) => f.getAttribute('aria-label'));
    expect(labels).toContain('one form in Spanish');
    expect(labels).toContain('other form in Spanish');
    expect(labels).not.toContain('two form in Spanish');
    const one = within(grid).getByRole('textbox', { name: 'one form in Spanish' });
    const other = within(grid).getByRole('textbox', { name: 'other form in Spanish' });
    await user.type(one, 'Queda # crédito');
    await user.type(other, 'Quedan # créditos{Enter}');
    await waitFor(() => {
      const write = keyWrite('credits.left');
      const es = (write?.translations as Record<string, string> | undefined)?.es ?? '';
      expect(es).toMatch(
        /^\{count, plural, one\{Queda # crédito\}.* other\{Quedan # créditos\}\}$/,
      );
    });
  });

  it('offers the source placeholders as chips and flags the missing one', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    const grid = await screen.findByRole('grid', { name: 'Translation keys' });
    // credits.remaining: "{count} credits left", Turkish empty.
    await user.click(grid.querySelector<HTMLElement>('[data-cell="credits.remaining::tr"]')!);
    const editor = within(grid).getByRole('textbox', { name: 'Turkish text' });
    await user.type(editor, 'kalan ');
    await user.click(within(grid).getByRole('button', { name: 'Insert {count}, missing' }));
    expect(editor).toHaveValue('kalan {count}');
    expect(within(grid).getByRole('button', { name: 'Insert {count}' })).toBeInTheDocument();
  });

  it('keeps Cobalt-sized data virtual: 544 keys x 52 locales paints a window of rows', async () => {
    const locales = Array.from({ length: 46 }, (_, i) => `x${String(i)}`);
    window.localStorage.setItem('tms_v2_keys_columns:cobalt', JSON.stringify(['tr', 'es']));
    const many: V2Key[] = Array.from({ length: 544 }, (_, i) => ({
      name: `k.n${String(i).padStart(3, '0')}`,
      en: `Text ${String(i)}`,
      cells: { tr: ['Metin', 'machine'] },
    }));
    serve(many);
    serveProject(mocks, v2Project({ locales: ['tr', 'es', 'de', 'ar', 'fr', 'ja', ...locales] }));
    renderV2();
    const grid = await screen.findByRole('grid', { name: 'Translation keys' });
    const rows = within(grid).getAllByRole('row').length - 1;
    expect(rows).toBeGreaterThan(0);
    expect(rows).toBeLessThanOrEqual(VIEWPORT_ROW_CAPACITY + 16);
    expect(screen.getByRole('radio', { name: /^All 544$/ })).toBeInTheDocument();
  });
});

describe('saving a cell that did not change (2026-11-11)', () => {
  it('writes nothing, so an untouched auto translation stays "to review"', async () => {
    serve([{ name: 'a.b', en: 'Hello', cells: { tr: ['Merhaba', 'machine'] } }]);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    const grid = await screen.findByRole('grid', { name: 'Translation keys' });
    grid.querySelector<HTMLElement>('[data-cell="a.b::tr"]')!.focus();
    await user.keyboard('{Enter}');
    const field = within(grid).getByRole('textbox');
    expect(field).toHaveValue('Merhaba');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(within(grid).queryByRole('textbox')).toBeNull());
    expect(keyWrite('a.b')).toBeUndefined();

    // Control: the same keys with one changed character DO write, and as reviewed.
    grid.querySelector<HTMLElement>('[data-cell="a.b::tr"]')!.focus();
    await user.keyboard('{Enter}');
    await user.type(within(grid).getByRole('textbox'), '!{Enter}');
    await waitFor(() => {
      const write = keyWrite('a.b');
      expect((write?.translations as Record<string, string> | undefined)?.tr).toBe('Merhaba!');
      expect((write?.status as Record<string, string> | undefined)?.tr).toBe('reviewed');
    });
  });
});
