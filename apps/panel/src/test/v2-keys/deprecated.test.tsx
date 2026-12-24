/**
 * Item 3: deprecated keys (ruling). They still ship, but the editor hides them by default
 * behind a "Show deprecated" switch in `⋯`, and leaves them out of every count, the phone list,
 * focus mode, the palette's search and bulk translate.
 *
 * The fixture is KeysSimple's five keys plus one deprecated key built to move EVERY number if it
 * were counted: a Turkish auto-translated cell (To review) and empty Spanish and German cells
 * (Missing, `Translate N missing`). Each assertion is paired with the switch on, which shows the
 * same numbers moving, so a page that never read the key cannot pass for one that left it out.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { THEMES, expectNoAxeViolations } from '../ui/helpers';
import {
  SIMPLE_KEYS,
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

useV2Harness(mocks);

const RETIRED: V2Key = {
  name: 'legacy.banner',
  en: 'Old banner',
  cells: { tr: ['Eski afiş', 'machine'] },
  deprecated: true,
};

function serve(keys: readonly V2Key[]): void {
  mocks.getDocs.mockImplementation((ref: unknown) => {
    const isHistory = JSON.stringify(ref).includes('"history"');
    return Promise.resolve(isHistory ? { docs: [] } : snapshotOfV2(keys));
  });
}

async function loaded(theme: 'light' | 'dark' = 'light') {
  serve([...SIMPLE_KEYS, RETIRED]);
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  const view = renderV2({ theme });
  const grid = await screen.findByRole('grid', { name: 'Translation keys' });
  return { user, view, grid };
}

function tab(name: RegExp) {
  return screen.getByRole('radio', { name });
}

function rowKeys(grid: HTMLElement): (string | null)[] {
  return within(grid)
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.getAttribute('data-key'));
}

async function showDeprecated(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'More actions' }));
  await user.click(await screen.findByRole('menuitemcheckbox', { name: /^Show deprecated/ }));
}

describe('deprecated keys in Keys v2', () => {
  it('are hidden by default, and left out of the tabs, the footer and Translate N missing', async () => {
    const { grid } = await loaded();
    expect(rowKeys(grid)).not.toContain('legacy.banner');
    expect(rowKeys(grid)).toHaveLength(5);
    // KeysSimple's own numbers, as if the retired key did not exist.
    expect(tab(/^All 5$/)).toBeInTheDocument();
    expect(tab(/^To review 2$/)).toBeInTheDocument();
    expect(tab(/^Missing 2$/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Translate 3 missing$/ })).toBeInTheDocument();
    expect(screen.getByText('5 keys')).toBeInTheDocument();
  });

  it('come back with Show deprecated, marked, and counted in the view but never in Translate N missing', async () => {
    const { user, grid } = await loaded();
    await showDeprecated(user);
    await waitFor(() => {
      expect(rowKeys(grid)).toContain('legacy.banner');
    });
    const row = grid.querySelector<HTMLElement>('[data-key="legacy.banner"]');
    expect(within(row!).getByText('Deprecated')).toBeVisible();
    // The control: the same numbers move by exactly the retired key.
    expect(tab(/^All 6$/)).toBeInTheDocument();
    expect(tab(/^To review 3$/)).toBeInTheDocument();
    expect(tab(/^Missing 3$/)).toBeInTheDocument();
    expect(screen.getByText('6 keys')).toBeInTheDocument();
    // A bulk translate never translates a deprecated key, so its holes are never offered.
    expect(screen.getByRole('button', { name: /^Translate 3 missing$/ })).toBeInTheDocument();

    await showDeprecated(user);
    await waitFor(() => {
      expect(rowKeys(grid)).not.toContain('legacy.banner');
    });
  });

  it('the switch says how many there are, and is not tickable with none', async () => {
    const { user } = await loaded();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    const item = await screen.findByRole('menuitemcheckbox', { name: /^Show deprecated/ });
    expect(item).toHaveTextContent('Show deprecated1');
    expect(item).toHaveAttribute('aria-checked', 'false');
    expect(item).not.toHaveAttribute('data-disabled');
  });

  it('the switch is disabled in a project with no deprecated key (control)', async () => {
    serve(SIMPLE_KEYS);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    await screen.findByRole('grid', { name: 'Translation keys' });
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    const item = await screen.findByRole('menuitemcheckbox', { name: /^Show deprecated/ });
    expect(item).toHaveAttribute('data-disabled');
  });

  it('keyboard only: ⋯, then the switch with Enter, shows them', async () => {
    const { user, grid } = await loaded();
    screen.getByRole('button', { name: 'More actions' }).focus();
    await user.keyboard('{Enter}');
    const item = await screen.findByRole('menuitemcheckbox', { name: /^Show deprecated/ });
    item.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(rowKeys(grid)).toContain('legacy.banner');
    });
  });

  it.each(THEMES)('shown in %s, the marked row has no axe violations', async (theme) => {
    const { user, view, grid } = await loaded(theme);
    await showDeprecated(user);
    await waitFor(() => {
      expect(rowKeys(grid)).toContain('legacy.banner');
    });
    await expectNoAxeViolations(view.container);
  });

  it('a selection that holds a deprecated key translates only the live ones', async () => {
    const { user, grid } = await loaded();
    await showDeprecated(user);
    await waitFor(() => {
      expect(rowKeys(grid)).toContain('legacy.banner');
    });
    await user.click(within(grid).getByRole('checkbox', { name: 'Select legacy.banner' }));
    await user.click(within(grid).getByRole('checkbox', { name: 'Select auth.migration.failed' }));
    const bar = screen.getByRole('region', { name: 'Bulk actions' });
    await user.click(within(bar).getByRole('button', { name: /Translate/ }));
    expect(await screen.findByRole('dialog', { name: 'Translate 1 key' })).toBeInTheDocument();
  });

  it('a project whose every key is deprecated says so, and offers to show them', async () => {
    serve([RETIRED]);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    expect(await screen.findByText('Every key in this project is deprecated.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Show deprecated' }));
    const grid = await screen.findByRole('grid', { name: 'Translation keys' });
    expect(rowKeys(grid)).toEqual(['legacy.banner']);
  });

  it('a ?key= link to a deprecated key shows deprecated keys, so its row is in the table', async () => {
    serve([...SIMPLE_KEYS, RETIRED]);
    renderV2({ path: '/w/operator/p/cobalt/keys?key=legacy.banner' });
    expect(await screen.findByRole('dialog', { name: 'legacy.banner' })).toBeInTheDocument();
    // The modal sheet hides the page from the accessibility tree, hence `hidden: true`.
    const grid = screen.getByRole('grid', { name: 'Translation keys', hidden: true });
    await waitFor(() => {
      expect(grid.querySelector('[data-key="legacy.banner"]')).not.toBeNull();
    });
  });

  it('export from ⋯ leaves them out until Include deprecated is ticked', async () => {
    const { user } = await loaded();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Export' }));
    const dialog = await screen.findByRole('dialog', { name: 'Export translations' });
    const include = within(dialog).getByRole('checkbox', { name: 'Include deprecated' });
    expect(include).not.toBeChecked();
    expect(within(dialog).getByRole('radio', { name: /Whole project — 5 keys/ })).toBeVisible();
    await user.click(include);
    expect(within(dialog).getByRole('radio', { name: /Whole project — 6 keys/ })).toBeVisible();
  });
});

describe('deprecated keys elsewhere on the Keys pages', () => {
  it('the phone card list leaves them out', async () => {
    setViewport(390);
    try {
      serve([...SIMPLE_KEYS, RETIRED]);
      renderV2();
      const list = await screen.findByRole('list', { name: 'Keys' });
      // To review (Turkish): keep_it and migration; the retired key's machine cell is not offered.
      expect(within(list).getAllByRole('listitem')).toHaveLength(2);
      expect(within(list).queryByText('legacy.banner')).toBeNull();
    } finally {
      clearViewport();
    }
  });

  it('focus mode does not queue them', async () => {
    serve([...SIMPLE_KEYS, RETIRED]);
    renderV2({ path: '/w/operator/p/cobalt/keys/focus?locale=tr' });
    const queue = await screen.findByRole('list', { name: 'Keys to review' });
    expect(within(queue).getAllByRole('button')).toHaveLength(2);
    expect(screen.getByText('1 of 2 to review')).toBeInTheDocument();
  });

  it('focus mode queues the same key once it is live again (control)', async () => {
    serve([...SIMPLE_KEYS, { ...RETIRED, deprecated: false }]);
    renderV2({ path: '/w/operator/p/cobalt/keys/focus?locale=tr' });
    const queue = await screen.findByRole('list', { name: 'Keys to review' });
    expect(within(queue).getAllByRole('button')).toHaveLength(3);
  });
});
