import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { describeEnqueueFailure } from '@/lib/mt';
import { historySentence } from '@/routes/keys/KeyHistory';
import {
  SIMPLE_KEYS,
  serveProject,
  renderV2,
  snapshotOfV2,
  useV2Harness,
  type V2FirestoreMocks,
} from './harness';

/**
 * Lane G: the "Machine translate" leftovers that `check:copy --bundle` found on v2 paths. Keys v2
 * reused the old UI's history sentences and enqueue-failure sentences, which say "Machine
 * translated…" / "Machine translation was not queued…"; v2 says "Auto translated" (brief 3.1).
 * Since the product copy ruling (2026-11-09) the old UI's defaults say "Auto translated" too.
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
vi.mock('firebase/functions', () => ({
  httpsCallable: () => () =>
    Promise.reject(Object.assign(new Error('offline'), { code: 'functions/unavailable' })),
}));

useV2Harness(mocks);

describe('v2 says Auto translated where the old UI said Machine', () => {
  it('the key sheet’s history', async () => {
    const machine = {
      id: 'h1',
      data: () => ({
        kind: 'machine',
        locale: 'tr',
        before: 'Eski',
        after: 'Yeni',
        status: 'machine',
        by: 'system:mt',
      }),
    };
    const keys = snapshotOfV2(SIMPLE_KEYS);
    mocks.getDocs.mockImplementation((ref: unknown) =>
      Promise.resolve(JSON.stringify(ref).includes('"history"') ? { docs: [machine] } : keys),
    );

    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    const grid = await screen.findByRole('grid', { name: 'Translation keys' });
    await user.click(within(grid).getByRole('button', { name: 'Open auth.migration.failed' }));
    const sheet = await screen.findByRole('dialog', { name: 'auth.migration.failed' });
    await user.click(within(sheet).getByRole('tab', { name: 'History' }));
    expect(
      await within(sheet).findByText('Auto translated into Turkish (source changed)'),
    ).toBeInTheDocument();
    expect(within(sheet).queryByText(/Machine/)).toBeNull();
  });

  it('focus mode’s history', async () => {
    const machine = {
      id: 'h1',
      data: () => ({
        kind: 'machine',
        locale: 'tr',
        before: '',
        after: 'Şimdi değil',
        status: 'machine',
        by: 'system:mt',
      }),
    };
    const keys = snapshotOfV2(SIMPLE_KEYS);
    mocks.getDocs.mockImplementation((ref: unknown) =>
      Promise.resolve(JSON.stringify(ref).includes('"history"') ? { docs: [machine] } : keys),
    );
    renderV2({ path: '/w/operator/p/cobalt/keys/focus?locale=tr' });
    const history = await screen.findByRole('region', { name: 'History' });
    expect(await within(history).findByText(/^Auto translated into Turkish/)).toBeInTheDocument();
    expect(within(history).queryByText(/Machine/)).toBeNull();
  });

  it('the toast when a new key’s translation request fails', async () => {
    serveProject(mocks);
    mocks.runTransaction.mockImplementation(
      async (_db: unknown, fn: (t: unknown) => Promise<void>) => {
        await fn({
          get: () => Promise.resolve({ exists: () => false }),
          set: vi.fn(),
          update: vi.fn(),
        });
      },
    );
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    await screen.findByRole('grid', { name: 'Translation keys' });
    await user.keyboard('n');
    const dialog = await screen.findByRole('dialog', { name: 'New key' });
    await user.keyboard('app.hello');
    await user.tab();
    await user.keyboard('Hello{Enter}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'New key' })).toBeNull();
    });
    expect(dialog).not.toBeInTheDocument();
    expect(
      await screen.findByText(
        /^Auto translation did not start because the server could not be reached/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/queued/)).toBeNull();
  });

  /*
   * Since the product copy ruling (2026-11-09) the old UI says "Auto translation" too, so the control
   * is now on the WORDING, not the word: the default (old-UI) sentence still says "queued", which
   * is what makes the absence of /queued/ above mean something. `check:copy --bundle` is what
   * holds "Machine" out of every UI.
   */
  it('control: the old UI keeps its own wording, with the same word', () => {
    expect(describeEnqueueFailure(new Error('x'))).toMatch(/^Auto translation was not queued/);
    expect(
      historySentence(
        {
          id: 'h',
          kind: 'machine',
          locale: 'tr',
          before: '',
          after: 'x',
          status: 'machine',
          by: 'system:mt',
        },
        'u',
      ),
    ).toBe('Auto translated into Turkish');
  });
});

describe('Item 4 follow-up: a cell that needs attention', () => {
  it('shows its reason in product words, never the worker’s own sentence', async () => {
    const raw =
      'no engine in google > deepl can translate a plural key into tr — google: cannot produce an ICU plural for tr';
    const fixtures = SIMPLE_KEYS.map((fixture) =>
      fixture.name === 'credits.remaining'
        ? { ...fixture, mtUnroutable: { tr: raw, de: raw } }
        : fixture,
    );
    const keys = snapshotOfV2(fixtures);
    mocks.getDocs.mockImplementation((ref: unknown) =>
      Promise.resolve(JSON.stringify(ref).includes('"history"') ? { docs: [] } : keys),
    );
    renderV2();
    const grid = await screen.findByRole('grid', { name: 'Translation keys' });
    const titles = [...grid.querySelectorAll('[title]')].map((el) => el.getAttribute('title'));
    // Liveness: the attention cells are rendered and carry a tooltip at all.
    expect(titles).toContain('Plural forms needed');
    expect(titles.join(' ')).not.toMatch(/engine in|ICU|google/);
  });
});
