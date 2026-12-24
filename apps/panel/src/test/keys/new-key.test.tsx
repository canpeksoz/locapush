import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DESIGN_KEYS,
  TEST_UID,
  keyDocData,
  renderKeys,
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

function refPath(ref: unknown): unknown[] {
  return (ref as { path?: unknown[] }).path ?? [];
}

/** Everything the create transaction wrote, in the order it wrote it. */
let txWrites: { path: unknown[]; data: Record<string, unknown> }[];

beforeEach(() => {
  txWrites = [];
  const store = new Map(DESIGN_KEYS.map((fixture) => [fixture.name, keyDocData(fixture)]));

  mocks.getDocs.mockImplementation(() =>
    Promise.resolve({
      docs: [...store.entries()].map(([id, data]) => ({ id, data: () => data })),
    }),
  );

  // The real transaction reads the key document first and aborts when it exists.
  // The fake one answers from the same store the grid was loaded from, so a
  // duplicate is a duplicate here for the same reason it would be in Firestore.
  mocks.runTransaction.mockImplementation(
    async (
      _db: unknown,
      body: (transaction: {
        get: (ref: unknown) => Promise<{ exists: () => boolean }>;
        set: (ref: unknown, data: Record<string, unknown>) => void;
        update: (ref: unknown, data: Record<string, unknown>) => void;
      }) => Promise<void>,
    ) => {
      await body({
        get: (ref) => {
          const path = refPath(ref);
          const id = path[4];
          return Promise.resolve({
            exists: () => typeof id === 'string' && store.has(id),
          });
        },
        set: (ref, data) => {
          txWrites.push({ path: refPath(ref), data });
        },
        update: (ref, data) => {
          txWrites.push({ path: refPath(ref), data });
        },
      });
    },
  );
});

async function renderLoaded(): Promise<void> {
  renderKeys();
  expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
  // Liveness control: the namespace suggestions and the duplicate check both read
  // the loaded keys, so a query that never ran would make both vacuous.
  expect(mocks.getDocs).toHaveBeenCalledTimes(1);
  expect(screen.getAllByRole('row')).toHaveLength(DESIGN_KEYS.length + 1);
}

function newKeyRow(): HTMLElement {
  return screen.getByRole('row', { name: 'New key' });
}

/** The write aimed at the new key's own document, out of what the transaction did. */
function keyWrite(name: string): Record<string, unknown> {
  const write = txWrites.find((entry) => entry.path[3] === 'keys' && entry.path[4] === name);
  if (write === undefined) throw new Error(`Nothing was written to ${name}`);
  return write.data;
}

/**
 * The history entry's write.
 *
 * A history document is addressed as `doc(collection(keyRef, 'history'))` — an
 * auto id inside a collection ref — so its recorded path is the collection ref
 * itself rather than a flat list of segments.
 */
function historyWrite(): Record<string, unknown> | undefined {
  const write = txWrites.find((entry) => {
    const collectionRef = entry.path[0] as { path?: unknown[] } | undefined;
    return collectionRef?.path?.[1] === 'history';
  });
  return write?.data;
}

describe('new key row', () => {
  it('opens from the toolbar button', async () => {
    const user = userEvent.setup();
    await renderLoaded();

    expect(screen.queryByRole('row', { name: 'New key' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /New key/ }));

    const row = newKeyRow();
    expect(within(row).getByText('NEW')).toBeInTheDocument();
    expect(within(row).getByLabelText('Key name')).toBeInTheDocument();
    expect(within(row).getByLabelText('Description')).toBeInTheDocument();
    expect(within(row).getByLabelText('Source text in English')).toBeInTheDocument();
    // The quiet note in the first target column, worded as queued rather than instant.
    expect(within(row).getByText('Auto translation starts on create')).toBeInTheDocument();
    expect(screen.getByText('↵ create key')).toBeInTheDocument();
    expect(screen.getByText('esc cancel')).toBeInTheDocument();
  });

  it('opens from N, and N does nothing while a cell editor has focus', async () => {
    const user = userEvent.setup();
    await renderLoaded();

    await user.keyboard('n');
    expect(newKeyRow()).toBeInTheDocument();

    // The first Escape dismisses the namespace popover, the second gives up on the
    // row -- a stray autocomplete must not cost a half-typed key.
    await user.keyboard('{Escape}{Escape}');
    expect(screen.queryByRole('row', { name: 'New key' })).not.toBeInTheDocument();

    // Open the inline editor and type the letter: it belongs to the textarea.
    const cell = document.querySelector<HTMLElement>('[data-cell="app.home.title::tr"]');
    await user.click(cell as HTMLElement);
    const editor = screen.getByRole('textbox', { name: 'Translation' });
    await user.type(editor, 'n');

    expect(screen.queryByRole('row', { name: 'New key' })).not.toBeInTheDocument();
    expect(editor).toHaveValue('Bugünn');
  });

  it('refuses an invalid key name and shows the rule, without writing', async () => {
    const user = userEvent.setup();
    await renderLoaded();
    await user.click(screen.getByRole('button', { name: /New key/ }));

    await user.type(screen.getByLabelText('Key name'), 'App..Home');
    await user.type(screen.getByLabelText('Source text in English'), 'Today');
    await user.keyboard('{Enter}');

    expect(screen.getByRole('alert')).toHaveTextContent(
      /Key names are dotted lowercase paths: each segment is letters, digits or underscores/,
    );
    expect(mocks.runTransaction).not.toHaveBeenCalled();
    expect(mocks.writeBatch).not.toHaveBeenCalled();
  });

  it('refuses a name the project already has, before any write', async () => {
    const user = userEvent.setup();
    await renderLoaded();
    await user.click(screen.getByRole('button', { name: /New key/ }));

    await user.type(screen.getByLabelText('Key name'), 'app.home.title');
    await user.type(screen.getByLabelText('Source text in English'), 'Today, again');
    await user.keyboard('{Enter}');

    // The message names the clash, so the fix is obvious without a second guess.
    expect(screen.getByRole('alert')).toHaveTextContent(
      'app.home.title already exists in this project.',
    );
    // And nothing was attempted: no transaction, no batch, nothing written.
    expect(mocks.runTransaction).not.toHaveBeenCalled();
    expect(mocks.writeBatch).not.toHaveBeenCalled();
    expect(txWrites).toHaveLength(0);
    expect(newKeyRow()).toBeInTheDocument();
  });

  it('writes the key with createKeyState, a created history entry and keyCount + 1', async () => {
    const user = userEvent.setup();
    await renderLoaded();
    await user.click(screen.getByRole('button', { name: /New key/ }));

    await user.type(screen.getByLabelText('Key name'), 'app.stats.best_streak');
    await user.type(screen.getByLabelText('Description'), 'Stats card label');
    await user.type(screen.getByLabelText('Source text in English'), 'Best streak: {{count} days');
    await user.keyboard('{Enter}');

    await waitFor(() => {
      expect(mocks.runTransaction).toHaveBeenCalledTimes(1);
    });

    const payload = keyWrite('app.stats.best_streak');
    expect(payload.name).toBe('app.stats.best_streak');
    // `namespaceOf` is the first segment, which is the field the grid filters on.
    expect(payload.namespace).toBe('app');
    expect(payload.description).toBe('Stats card label');
    // No tag was typed, so the field is an empty array rather than absent: a key
    // with no tags and a key whose tags nobody has written must look the same to
    // every reader, including the tag filter.
    expect(payload.tags).toEqual([]);
    expect(payload.translations).toEqual({
      en: 'Best streak: {count} days',
      tr: '',
      ar: '',
      de: '',
    });
    // The status map is `createKeyState`'s: the source is `source` and every
    // target is an explicit hole, not an absent field.
    expect(payload.status).toEqual({ en: 'source', tr: 'empty', ar: 'empty', de: 'empty' });
    expect(payload.dirty).toBe(true);
    expect(payload.updatedBy).toBe(TEST_UID);

    const history = historyWrite();
    expect(history).toMatchObject({
      kind: 'created',
      before: '',
      after: 'Best streak: {count} days',
      status: 'source',
      by: TEST_UID,
    });
    // A creation belongs to no locale, so the field is absent rather than guessed.
    expect(history).not.toHaveProperty('locale');

    const project = txWrites.find((entry) => entry.path.length === 3);
    expect(project?.data).toMatchObject({
      keyCount: { increment: 1 },
      draftDirty: true,
    });

    // And the row closes once the write lands.
    await waitFor(() => {
      expect(screen.queryByRole('row', { name: 'New key' })).not.toBeInTheDocument();
    });
  });

  it('carries tags typed in the create row, including one never confirmed with Enter', async () => {
    const user = userEvent.setup();
    await renderLoaded();
    await user.click(screen.getByRole('button', { name: /New key/ }));

    await user.type(screen.getByLabelText('Key name'), 'app.stats.best_streak');
    await user.type(screen.getByLabelText('Source text in English'), 'Best streak');

    const row = newKeyRow();
    await user.click(within(row).getByRole('button', { name: '+ tag' }));
    // Two tags the normal way. The field stays open between them, so the second
    // needs no second click.
    await user.type(within(row).getByLabelText('New tag'), 'stats{Enter}launch{Enter}');
    expect(within(row).getByText('stats')).toBeInTheDocument();
    expect(within(row).getByText('launch')).toBeInTheDocument();

    // And a third left sitting in the field, unconfirmed, when the key is
    // created. It must not be silently dropped: it is on screen, the user typed
    // it, and this row does not survive to be corrected.
    await user.type(within(row).getByLabelText('New tag'), 'mobile');
    await user.click(screen.getByRole('button', { name: 'Create key' }));

    await waitFor(() => {
      expect(mocks.runTransaction).toHaveBeenCalledTimes(1);
    });
    expect(keyWrite('app.stats.best_streak').tags).toEqual(['stats', 'launch', 'mobile']);
  });

  it('removes a tag, and Enter in the tag field does not create the key', async () => {
    const user = userEvent.setup();
    await renderLoaded();
    await user.click(screen.getByRole('button', { name: /New key/ }));

    await user.type(screen.getByLabelText('Key name'), 'app.stats.best_streak');
    await user.type(screen.getByLabelText('Source text in English'), 'Best streak');

    const row = newKeyRow();
    await user.click(within(row).getByRole('button', { name: '+ tag' }));
    await user.type(within(row).getByLabelText('New tag'), 'stats{Enter}');

    // THE POINT OF A SEPARATE HANDLER. Everywhere else in this row Enter writes
    // the key; in the tag field it adds a tag and nothing else. A shared handler
    // would have created the key on the keystroke above -- with a valid name and
    // source text sitting in the fields, it would have SUCCEEDED, which is why
    // this is asserted rather than assumed.
    expect(mocks.runTransaction).not.toHaveBeenCalled();
    expect(screen.getByRole('row', { name: 'New key' })).toBeInTheDocument();

    await user.click(within(row).getByRole('button', { name: 'Remove tag stats' }));
    await user.click(screen.getByRole('button', { name: 'Create key' }));

    await waitFor(() => {
      expect(mocks.runTransaction).toHaveBeenCalledTimes(1);
    });
    expect(keyWrite('app.stats.best_streak').tags).toEqual([]);
  });

  it('opens from the empty state, whose second button now reaches the Import tab', async () => {
    const user = userEvent.setup();
    mocks.getDocs.mockImplementation(() => Promise.resolve({ docs: [] }));

    renderKeys();
    expect(await screen.findByRole('heading', { name: 'No keys yet' })).toBeInTheDocument();
    // Liveness control: the empty state is empty because the query said so.
    expect(mocks.getDocs).toHaveBeenCalledTimes(1);

    // Scoped to the empty state: the toolbar carries a `+ New key` button too,
    // and this test is about the one the artboard puts in the middle of `2g`.
    const emptyState = screen.getByRole('heading', { name: 'No keys yet' })
      .parentElement as HTMLElement;

    // The copy is the artboard's, with the promise of instant translation taken out.
    expect(
      within(emptyState).getByText(/Add your first key by hand, or import an existing ARB/),
    ).toHaveTextContent(
      'Auto translation starts on create and fills the other locales in shortly.',
    );
    // M2 shipped the Import screen, so this is a link now rather than a disabled
    // affordance naming the milestone it was waiting for.
    expect(within(emptyState).getByRole('link', { name: 'Import a file' })).toHaveAttribute(
      'href',
      '/p/prj_8f2k1/import',
    );

    // `+ New key` here has to reach the row even though the row lives in a grid
    // the empty state was standing in for.
    await user.click(within(emptyState).getByRole('button', { name: /^\+ New key/ }));
    expect(newKeyRow()).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'No keys yet' })).not.toBeInTheDocument();
  });

  it('offers the namespaces the loaded keys form, with counts, and narrows as you type', async () => {
    const user = userEvent.setup();
    await renderLoaded();
    await user.click(screen.getByRole('button', { name: /New key/ }));
    await user.click(screen.getByLabelText('Key name'));

    const popover = screen.getByRole('listbox', { name: 'Namespaces in this project' });
    // Counted off the eight loaded keys: six live under `app.`, three under `app.home.`.
    expect(within(popover).getByRole('option', { name: /^app\.\s*6 keys$/ })).toBeInTheDocument();
    expect(
      within(popover).getByRole('option', { name: /^app\.home\.\s*3 keys$/ }),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText('Key name'), 'settings');
    const narrowed = screen.getByRole('listbox', { name: 'Namespaces in this project' });
    expect(within(narrowed).getAllByRole('option')).toHaveLength(1);
    expect(
      within(narrowed).getByRole('option', { name: /^app\.settings\.\s*1 key$/ }),
    ).toBeInTheDocument();

    // Choosing one completes the field rather than replacing what is typed elsewhere.
    await user.click(within(narrowed).getByRole('option', { name: /app\.settings\./ }));
    expect(screen.getByLabelText('Key name')).toHaveValue('app.settings.');
  });

  it('closes the namespace list when focus leaves the name field, so it never covers the row', async () => {
    const user = userEvent.setup();
    await renderLoaded();
    await user.click(screen.getByRole('button', { name: /New key/ }));
    // CONTROL: the autofocus opens it.
    expect(screen.getByRole('listbox', { name: 'Namespaces in this project' })).toBeInTheDocument();
    await user.click(screen.getByLabelText('Description'));
    expect(
      screen.queryByRole('listbox', { name: 'Namespaces in this project' }),
    ).not.toBeInTheDocument();
  });

  it('has a close button in the column that never scrolls away', async () => {
    const user = userEvent.setup();
    await renderLoaded();
    await user.click(screen.getByRole('button', { name: /New key/ }));
    expect(screen.getByRole('row', { name: 'New key' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel new key' }));
    expect(screen.queryByRole('row', { name: 'New key' })).not.toBeInTheDocument();
  });
});
