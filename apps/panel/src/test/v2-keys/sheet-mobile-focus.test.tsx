import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { THEMES, expectNoAxeViolations } from '../ui/helpers';
import {
  SIMPLE_KEYS,
  clearViewport,
  refPath,
  renderV2,
  setViewport,
  useV2Harness,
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

afterEach(() => {
  clearViewport();
});

function keyWrite(name: string): Record<string, unknown> | undefined {
  const call = mocks.batchUpdate.mock.calls.find(
    ([ref]) => refPath(ref).join('/') === `[object Object]/projects/cobalt/keys/${name}`,
  );
  return call?.[1] as Record<string, unknown> | undefined;
}

async function openSheet(name: string) {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  renderV2();
  const grid = await screen.findByRole('grid', { name: 'Translation keys' });
  await user.click(within(grid).getByRole('button', { name: `Open ${name}` }));
  const sheet = await screen.findByRole('dialog', { name });
  return { user, sheet };
}

describe('key sheet', () => {
  it.each(THEMES)('renders details and history in %s with no axe violations', async (theme) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const view = renderV2({ theme });
    const grid = await screen.findByRole('grid', { name: 'Translation keys' });
    await user.click(within(grid).getByRole('button', { name: 'Open credits.remaining' }));
    const sheet = await screen.findByRole('dialog', { name: 'credits.remaining' });
    expect(within(sheet).getByText('Needs attention in 2 languages')).toBeInTheDocument();
    expect(within(sheet).getByText('{count}')).toBeInTheDocument();
    expect(within(sheet).getByText('paywall')).toBeInTheDocument();
    // The sheet portals into the v2 root, so it paints with the v2 theme.
    expect(sheet.closest('[data-ui="v2"]')).toHaveAttribute('data-theme', theme);
    await expectNoAxeViolations(view.baseElement);
    await user.click(within(sheet).getByRole('tab', { name: 'History' }));
    expect(await within(sheet).findByText('No history yet.')).toBeInTheDocument();
  });

  it('deprecates from the overflow menu and never deletes', async () => {
    const { user, sheet } = await openSheet('paywall.cta.restore');
    await user.click(within(sheet).getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Deprecate key' }));
    await waitFor(() => {
      expect(keyWrite('paywall.cta.restore')).toMatchObject({ deprecated: true });
    });
    // Metadata: it publishes nothing, so it dirties nothing, and it is not a delete.
    expect(keyWrite('paywall.cta.restore')).not.toHaveProperty('dirty');
    expect(mocks.batchDelete).not.toHaveBeenCalled();
  });

  it('asks before closing with unsaved edits, and saves the edits it keeps', async () => {
    const { user, sheet } = await openSheet('auth.keep_it.dismiss_action');
    const description = within(sheet).getByRole('textbox', { name: 'Description' });
    await user.type(description, 'Dismiss button');
    await user.keyboard('{Escape}');
    const confirm = await screen.findByRole('dialog', { name: 'Discard unsaved changes?' });
    await user.click(within(confirm).getByRole('button', { name: 'Keep editing' }));
    expect(screen.getByRole('dialog', { name: 'auth.keep_it.dismiss_action' })).toBeVisible();

    const turkish = within(sheet).getByRole('textbox', { name: 'Turkish text' });
    await user.clear(turkish);
    await user.type(turkish, 'Sonra');
    await user.click(within(sheet).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(keyWrite('auth.keep_it.dismiss_action')).toMatchObject({
        description: 'Dismiss button',
        translations: expect.objectContaining({ tr: 'Sonra' }) as unknown,
        status: expect.objectContaining({ tr: 'reviewed' }) as unknown,
      });
    });
    // Saved: Save goes quiet, and closing no longer asks.
    await waitFor(() => {
      expect(within(sheet).getByRole('button', { name: 'Save' })).toBeDisabled();
    });
    // (The close button, not Escape: Escape first dismisses the "Saved" toast, the top layer.)
    await user.click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Discard unsaved changes?' })).toBeNull();
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'auth.keep_it.dismiss_action' })).toBeNull();
    });
  });

  it('discards on request', async () => {
    const { user, sheet } = await openSheet('auth.keep_it.dismiss_action');
    await user.type(within(sheet).getByRole('textbox', { name: 'Description' }), 'x');
    await user.click(within(sheet).getByRole('button', { name: 'Close' }));
    const confirm = await screen.findByRole('dialog', { name: 'Discard unsaved changes?' });
    await user.click(within(confirm).getByRole('button', { name: 'Discard' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'auth.keep_it.dismiss_action' })).toBeNull();
    });
    expect(mocks.batchUpdate).not.toHaveBeenCalled();
  });
});

describe('mobile review at 390px', () => {
  it.each(THEMES)('shows the card list in %s, with no hover needed, axe clean', async (theme) => {
    setViewport(390);
    const view = renderV2({ theme });
    const list = await screen.findByRole('list', { name: 'Keys' });
    expect(screen.queryByRole('grid')).toBeNull();
    // To review (Turkish) is the default: keep_it (machine) and migration (outdated).
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(
      within(list).getByRole('button', { name: 'Looks good: auth.keep_it.dismiss_action' }),
    ).toBeVisible();
    await expectNoAxeViolations(view.container);
  });

  it('marks one cell reviewed with Looks good', async () => {
    setViewport(390);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    const list = await screen.findByRole('list', { name: 'Keys' });
    await user.click(
      within(list).getByRole('button', { name: 'Looks good: auth.keep_it.dismiss_action' }),
    );
    await waitFor(() => {
      expect(keyWrite('auth.keep_it.dismiss_action')).toMatchObject({
        status: expect.objectContaining({ tr: 'reviewed', es: 'reviewed' }) as unknown,
      });
    });
  });

  it('edits in a full screen sheet', async () => {
    setViewport(390);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2();
    const list = await screen.findByRole('list', { name: 'Keys' });
    await user.click(within(list).getByRole('button', { name: 'Edit auth.migration.failed' }));
    const sheet = await screen.findByRole('dialog', { name: 'auth.migration.failed' });
    const editor = within(sheet).getByRole('textbox', { name: 'Turkish text' });
    await user.clear(editor);
    await user.type(editor, 'Yeni metin{Enter}');
    await waitFor(() => {
      expect(keyWrite('auth.migration.failed')).toMatchObject({
        translations: expect.objectContaining({ tr: 'Yeni metin' }) as unknown,
      });
    });
  });

  it('is not shown on a desktop (control)', async () => {
    setViewport(1440);
    renderV2();
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Keys' })).toBeNull();
  });
});

describe('focus mode', () => {
  it.each(THEMES)('queues the cells to review in %s, axe clean', async (theme) => {
    const view = renderV2({ path: '/w/operator/p/cobalt/keys/focus?locale=tr', theme });
    const queue = await screen.findByRole('list', { name: 'Keys to review' });
    expect(within(queue).getAllByRole('button')).toHaveLength(2);
    expect(screen.getByText('1 of 2 to review')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'auth.keep_it.dismiss_action' })).toBeVisible();
    expect(screen.getByText('No suggestions for this key yet.')).toBeInTheDocument();
    await expectNoAxeViolations(view.container);
  });

  it('moves with J and K, and ⌘↵ marks reviewed and moves on', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2({ path: '/w/operator/p/cobalt/keys/focus?locale=tr' });
    await screen.findByRole('list', { name: 'Keys to review' });
    await user.keyboard('j');
    expect(screen.getByRole('heading', { name: 'auth.migration.failed' })).toBeVisible();
    await user.keyboard('k');
    expect(screen.getByRole('heading', { name: 'auth.keep_it.dismiss_action' })).toBeVisible();

    await user.keyboard('{Meta>}{Enter}{/Meta}');
    await waitFor(() => {
      expect(keyWrite('auth.keep_it.dismiss_action')).toMatchObject({
        status: expect.objectContaining({ tr: 'reviewed' }) as unknown,
      });
    });
    // Only Turkish: focus mode reviews the one language it shows.
    expect(keyWrite('auth.keep_it.dismiss_action')).toMatchObject({
      status: expect.objectContaining({ es: 'reviewed', de: 'reviewed' }) as unknown,
    });
    expect(screen.getByRole('heading', { name: 'auth.migration.failed' })).toBeVisible();
  });

  it('Esc goes back to the table', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2({ path: '/w/operator/p/cobalt/keys/focus?locale=tr' });
    await screen.findByRole('list', { name: 'Keys to review' });
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('location')).toHaveTextContent('/w/operator/p/cobalt/keys');
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
  });

  it('keeps J as a letter while typing in the editor', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2({ path: '/w/operator/p/cobalt/keys/focus?locale=tr' });
    await screen.findByRole('list', { name: 'Keys to review' });
    const editor = screen.getByRole('textbox', { name: 'Turkish text' });
    await user.click(editor);
    await user.keyboard('j');
    expect(editor).toHaveValue('Şimdi değilj');
    expect(screen.getByRole('heading', { name: 'auth.keep_it.dismiss_action' })).toBeVisible();
  });
});

// Fixture sanity: the walkthroughs above assume these five keys.
it('uses the KeysSimple fixture', () => {
  expect(SIMPLE_KEYS.map((k) => k.name)).toHaveLength(5);
});
