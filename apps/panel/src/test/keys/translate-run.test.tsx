/**
 * Filter, selection and a bulk translate, WHILE the translations are landing.
 *
 * THE REPORT THIS FILE ANSWERS, from the product owner on 2026-11-04: "I filter the keys with no
 * translation and press translate. Some translate and some do not — and the filter still shows the
 * translated ones as selected." Four separate defects were behind that sentence, and each test
 * below pins one of them against the live listener, because every one of them only shows while
 * snapshots are arriving after the press:
 *
 * 1. The selection outlived the filter. Translated keys left the grid and stayed SELECTED,
 *    invisible, still counted and still the subject of the next bulk action.
 * 2. A cell the worker gave up on (`failed` in `mtQueue`, which the browser cannot read) looked
 *    exactly like a cell still on its way. `KeyDoc.mtFailed` now mirrors it, and the Failed filter
 *    reads it.
 * 3. Nothing followed the run after the callable answered. The strip now does, from the same
 *    snapshots that move the rows.
 * 4. The dialog's remembered locale selection could leave out a column the grid is showing, which
 *    is the column the Empty filter is counted over — so those keys could never leave it.
 */

import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetRememberedTranslateSelection } from '@/routes/keys/TranslateDialog';
import { MAX_RUN_ATTEMPTS, RETRY_SETTLE_MS } from '@/routes/keys/use-translation-run';
import {
  projectFixture,
  renderKeys,
  snapshotOf,
  useKeysHarness,
  type FirestoreMocks,
  type KeyFixture,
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

const fns = vi.hoisted(() => ({
  httpsCallable: vi.fn(),
  callable: vi.fn(),
  handle: { __handle: 'functions' },
}));

vi.mock('@/lib/firebase', () => ({
  app: {},
  auth: {},
  db: {},
  storage: {},
  functions: fns.handle,
  FUNCTIONS_REGION: 'europe-west1',
}));
vi.mock('firebase/functions', () => ({ httpsCallable: fns.httpsCallable }));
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

type SnapshotHandler = (snapshot: ReturnType<typeof snapshotOf>) => void;

/** Every target empty: the rows an Empty filter exists to find. */
const ONE: KeyFixture = {
  name: 'app.list.one',
  en: 'One',
  tr: '',
  trStatus: 'empty',
  ar: '',
  arStatus: 'empty',
};
const TWO: KeyFixture = {
  name: 'app.list.two',
  en: 'Two',
  tr: '',
  trStatus: 'empty',
  ar: '',
  arStatus: 'empty',
};
/** Already translated in both visible columns, so the Empty filter must never show it. */
const DONE: KeyFixture = {
  name: 'app.list.done',
  en: 'Done',
  tr: 'Bitti',
  trStatus: 'reviewed',
  ar: 'تم',
  arStatus: 'reviewed',
  de: 'Fertig',
  deStatus: 'reviewed',
};

const machine = (fixture: KeyFixture, overrides: Partial<KeyFixture> = {}): KeyFixture => ({
  ...fixture,
  tr: `${fixture.en} (tr)`,
  trStatus: 'machine',
  ar: `${fixture.en} (ar)`,
  arStatus: 'machine',
  de: `${fixture.en} (de)`,
  deStatus: 'machine',
  ...overrides,
});

let deliver: SnapshotHandler | null = null;

beforeEach(() => {
  resetRememberedTranslateSelection();
  deliver = null;
  mocks.onSnapshot.mockImplementation((_query: unknown, next: SnapshotHandler) => {
    deliver = next;
    return () => undefined;
  });
  fns.httpsCallable.mockReset();
  fns.callable.mockReset();
  fns.httpsCallable.mockImplementation(() => fns.callable);
  fns.callable.mockImplementation((payload: { cells: unknown[] }) =>
    Promise.resolve({
      data: {
        queued: payload.cells.length,
        alreadyQueued: 0,
        skipped: 0,
        drained: payload.cells.length,
        stillPending: 0,
      },
    }),
  );
});

/** What the worker's writes look like from the browser: the whole collection, again. */
function push(fixtures: readonly KeyFixture[]): void {
  if (deliver === null) throw new Error('the keys screen never opened its listener');
  const next = deliver;
  act(() => {
    next(snapshotOf(fixtures));
  });
}

async function renderWith(
  fixtures: readonly KeyFixture[],
): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  mocks.getDocs.mockResolvedValue(snapshotOf(fixtures));
  renderKeys({ project: projectFixture({ mtProviderChain: ['google', 'deepl', 'claude'] }) });
  expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
  // Liveness control: an empty grid would make every absence below pass against nothing.
  expect(screen.getAllByRole('row')).toHaveLength(fixtures.length + 1);
  return user;
}

function bar(): HTMLElement {
  return screen.getByRole('region', { name: 'Bulk actions' });
}

function sentCells(call = 0): { keyId: string; locale: string; reason: string }[] {
  const payload = (
    fns.callable.mock.calls[call] as [
      { cells: { keyId: string; locale: string; reason: string }[] },
    ]
  )[0];
  return [...payload.cells].sort((a, b) =>
    `${a.keyId}:${a.locale}`.localeCompare(`${b.keyId}:${b.locale}`),
  );
}

describe('a selection made under a filter', () => {
  it('lets go of a key the moment it leaves the filter, and acts only on what is still shown', async () => {
    const user = await renderWith([ONE, TWO, DONE]);
    await user.click(screen.getByRole('button', { name: /^Empty/ }));
    expect(screen.getAllByRole('row')).toHaveLength(3);
    await user.click(screen.getByRole('checkbox', { name: 'Select all keys shown' }));
    // THE CONTROL: both rows are selected before anything lands.
    expect(bar()).toHaveTextContent('2 selected');

    // `app.list.one` is translated by the worker. It leaves the Empty filter — and, the fix, it
    // leaves the selection with it.
    push([machine(ONE), TWO, DONE]);
    await waitFor(() => {
      expect(screen.getAllByRole('row')).toHaveLength(2);
    });
    expect(bar()).toHaveTextContent('1 selected');

    // And it stays out when the filter is switched off: a selection nobody re-made must not come
    // back with the rows.
    await user.click(screen.getByRole('button', { name: /^All/ }));
    expect(screen.getAllByRole('row')).toHaveLength(4);
    expect(bar()).toHaveTextContent('1 selected');
    expect(screen.getByRole('checkbox', { name: 'Select app.list.one' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select app.list.two' })).toBeChecked();
  });
});

describe('following a run after the callable has answered', () => {
  it('says how many cells landed, failed and are still queued, from the live keys', async () => {
    const user = await renderWith([ONE, TWO, DONE]);
    await user.click(screen.getByRole('button', { name: /^Empty/ }));
    await user.click(screen.getByRole('checkbox', { name: 'Select all keys shown' }));
    await user.click(within(bar()).getByRole('button', { name: '⚡ Auto translate' }));
    await user.click(await screen.findByRole('button', { name: 'Translate 6 cells' }));
    await waitFor(() => {
      expect(fns.callable).toHaveBeenCalledTimes(1);
    });

    const strip = await screen.findByRole('status', { name: 'Auto translation progress' });
    // Nothing has landed on the keys yet, whatever the callable said it drained.
    expect(strip).toHaveTextContent('in progress: 0 of 6 cells translated');
    expect(strip).toHaveTextContent('6 still queued');

    // `one` lands whole; `two` lands in Turkish, FAILS in Arabic, and German is still on its way.
    push([
      machine(ONE),
      { ...TWO, tr: 'İki', trStatus: 'machine', mtFailed: { ar: 'google: HTTP 400' } },
      DONE,
    ]);
    await waitFor(() => {
      expect(strip).toHaveTextContent(
        'in progress: 4 of 6 cells translated. 1 failed. 1 still queued',
      );
    });

    // The last German cell lands; the run is over and the one failure is still named.
    push([
      machine(ONE),
      {
        ...TWO,
        tr: 'İki',
        trStatus: 'machine',
        de: 'Zwei',
        deStatus: 'machine',
        mtFailed: { ar: 'google: HTTP 400' },
      },
      DONE,
    ]);
    await waitFor(() => {
      expect(strip).toHaveTextContent('finished: 5 of 6 cells translated. 1 failed.');
    });
    expect(strip).not.toHaveTextContent('still queued');

    // One click to the cell that needs a hand.
    await user.click(within(strip).getByRole('button', { name: 'Show failed' }));
    expect(screen.getByRole('button', { name: /^Failed/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByRole('row')).toHaveLength(2);
    expect(screen.getByRole('checkbox', { name: 'Select app.list.two' })).toBeInTheDocument();
  });
});

describe('the Failed filter', () => {
  const FAILED_HOLE: KeyFixture = {
    ...ONE,
    mtFailed: { tr: 'google: HTTP 400 (gave up after 3 attempts)' },
  };
  /** Marked once, then filled by a person: the mark is spent. */
  const FAILED_SPENT: KeyFixture = { ...DONE, mtFailed: { tr: 'engine declined' } };

  it('is absent while nothing has failed', async () => {
    await renderWith([ONE, DONE]);
    expect(screen.queryByRole('button', { name: /^Failed/ })).not.toBeInTheDocument();
  });

  it('counts only marks on cells that are still holes, and filters to them', async () => {
    const user = await renderWith([FAILED_HOLE, FAILED_SPENT, TWO]);
    const toggle = screen.getByRole('button', { name: /^Failed/ });
    expect(toggle).toHaveTextContent('Failed1');
    expect(toggle).toHaveAttribute('title', expect.stringContaining('gave up after 3 attempts'));

    await user.click(toggle);
    expect(screen.getAllByRole('row')).toHaveLength(2);
    expect(screen.getByRole('checkbox', { name: 'Select app.list.one' })).toBeInTheDocument();
  });

  it('re-runs a failed cell that is outdated rather than empty', async () => {
    // Without `includeOutdated` from this filter, the re-run would send the German hole and skip
    // the very Turkish cell the person filtered for.
    const user = await renderWith([
      {
        ...ONE,
        tr: 'Bir',
        trStatus: 'outdated',
        ar: 'واحد',
        arStatus: 'reviewed',
        mtFailed: { tr: 'engine declined' },
      },
    ]);
    await user.click(screen.getByRole('button', { name: /^Failed/ }));
    await user.click(screen.getByRole('checkbox', { name: 'Select app.list.one' }));
    await user.click(within(bar()).getByRole('button', { name: '⚡ Auto translate' }));
    await user.click(await screen.findByRole('button', { name: 'Translate 2 cells' }));
    await waitFor(() => {
      expect(fns.callable).toHaveBeenCalledTimes(1);
    });
    expect(sentCells()).toEqual([
      { keyId: 'app.list.one', locale: 'de', reason: 'empty' },
      { keyId: 'app.list.one', locale: 'tr', reason: 'outdated' },
    ]);
  });
});

describe('the dialog and the columns the filter is counted over', () => {
  it('says when a column the grid is showing is not ticked', async () => {
    const user = await renderWith([ONE]);
    await user.click(screen.getByRole('checkbox', { name: 'Select app.list.one' }));
    await user.click(within(bar()).getByRole('button', { name: '⚡ Auto translate' }));
    const dialog = await screen.findByRole('dialog');
    // CONTROL: every target is ticked on a fresh session, so there is nothing to say.
    expect(within(dialog).queryByRole('note')).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('checkbox', { name: 'Arabic' }));
    expect(within(dialog).getByRole('note')).toHaveTextContent(
      'ar is shown in the grid but not ticked here',
    );

    // German is a target but not a grid column, so leaving it out is not worth a word.
    await user.click(within(dialog).getByRole('checkbox', { name: 'Arabic' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'German' }));
    expect(within(dialog).queryByRole('note')).not.toBeInTheDocument();
  });
});

describe('the dialog, from the quote to the last cell', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('holds the quote still while keys change underneath it', async () => {
    const user = await renderWith([ONE, TWO]);
    await user.click(screen.getByRole('checkbox', { name: 'Select all keys shown' }));
    await user.click(within(bar()).getByRole('button', { name: '⚡ Auto translate' }));
    expect(await screen.findByRole('button', { name: 'Translate 6 cells' })).toBeInTheDocument();

    // Another run lands `one` while this dialog is open. The figure the person is reading must not
    // move under them — it used to drop to 3 cells and a third of the price.
    push([machine(ONE), TWO]);
    // CONTROL that the snapshot really reached the screen: the grid behind the modal now holds
    // the translated string (queried with `hidden`, because the modal hides the page behind it).
    await waitFor(() => {
      expect(screen.getAllByText('One (tr)', { exact: false }).length).toBeGreaterThan(0);
    });
    expect(screen.getByRole('button', { name: 'Translate 6 cells' })).toBeInTheDocument();
  });

  it('turns into the run: a loader while it works, then which keys are done and which are not', async () => {
    const user = await renderWith([ONE, TWO]);
    await user.click(screen.getByRole('checkbox', { name: 'Select all keys shown' }));
    await user.click(within(bar()).getByRole('button', { name: '⚡ Auto translate' }));
    await user.click(await screen.findByRole('button', { name: 'Translate 6 cells' }));

    const progress = await screen.findByRole('status', { name: 'Translation progress' });
    await waitFor(() => {
      expect(progress).toHaveTextContent('Translating… 0 of 6 cells done');
    });
    // The quote travels with the run, unchanged.
    expect(progress).toHaveTextContent('Requested: 6 cells across 2 keys');

    push([
      machine(ONE),
      {
        ...TWO,
        tr: 'İki',
        trStatus: 'machine',
        de: 'Zwei',
        deStatus: 'machine',
        mtUnroutable: { ar: 'no engine for ar' },
      },
    ]);
    await waitFor(() => {
      expect(progress).toHaveTextContent('Finished: 5 of 6 cells translated, 1 could not be.');
    });
    // The list opens on what needs attention, and names the locale and why.
    const attention = screen.getByRole('tabpanel', { name: 'Needs attention' });
    expect(within(attention).getByText('app.list.two')).toBeInTheDocument();
    expect(within(attention).getByText('ar no engine')).toHaveAttribute(
      'title',
      'no engine for ar',
    );
    await user.click(screen.getByRole('tab', { name: /^Done/ }));
    expect(
      within(screen.getByRole('tabpanel', { name: 'Done' })).getByText('app.list.one'),
    ).toBeInTheDocument();
    // Unroutable cells are not retried: no engine in the chain can take them.
    expect(fns.callable).toHaveBeenCalledTimes(1);
  });

  it(`retries failed cells automatically, ${String(MAX_RUN_ATTEMPTS)} sends in all, then hands it to the person`, async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ pointerEventsCheck: 0, advanceTimers: vi.advanceTimersByTime });
    mocks.getDocs.mockResolvedValue(snapshotOf([ONE]));
    renderKeys({ project: projectFixture({ mtProviderChain: ['google', 'deepl', 'claude'] }) });
    await screen.findByRole('grid', { name: 'Translation keys' });

    await user.click(screen.getByRole('checkbox', { name: 'Select app.list.one' }));
    await user.click(within(bar()).getByRole('button', { name: '⚡ Auto translate' }));
    await user.click(await screen.findByRole('button', { name: 'Translate 3 cells' }));
    await waitFor(() => {
      expect(fns.callable).toHaveBeenCalledTimes(1);
    });

    const failedTr = machine(ONE, {
      tr: '',
      trStatus: 'empty',
      mtFailed: { tr: 'google: HTTP 400' },
    });
    push([failedTr]);
    const progress = screen.getByRole('status', { name: 'Translation progress' });
    await waitFor(() => {
      expect(progress).toHaveTextContent('1 cell failed — retrying automatically');
    });
    // Nothing is sent before the settle delay.
    expect(fns.callable).toHaveBeenCalledTimes(1);

    for (let attempt = 2; attempt <= MAX_RUN_ATTEMPTS; attempt += 1) {
      // Advance only once the retry is ARMED. Under load the previous send's answer and the
      // pushed failure can still be settling; advancing then fires nothing, and the timer armed
      // a moment later waits for 4 s of real time — longer than waitFor — which was the flake.
      await waitFor(() => {
        expect(progress).toHaveTextContent('retrying automatically');
      });
      act(() => {
        vi.advanceTimersByTime(RETRY_SETTLE_MS + 10);
      });
      await waitFor(() => {
        expect(fns.callable).toHaveBeenCalledTimes(attempt);
      });
      // Only the failed cell, described from the key as it is now.
      expect(sentCells(attempt - 1)).toEqual([
        { keyId: 'app.list.one', locale: 'tr', reason: 'empty' },
      ]);
      // The server sheds the old mark when it re-queues, and the retry fails again.
      push([machine(ONE, { tr: '', trStatus: 'empty' })]);
      push([failedTr]);
    }

    await waitFor(() => {
      expect(progress).toHaveTextContent('Finished: 2 of 3 cells translated, 1 could not be.');
    });
    act(() => {
      vi.advanceTimersByTime(RETRY_SETTLE_MS * 3);
    });
    // The budget is spent: no fourth send on its own, and the person is told and given the button.
    expect(fns.callable).toHaveBeenCalledTimes(MAX_RUN_ATTEMPTS);
    expect(screen.getByText(/still failed after 3 attempts/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry 1 cell now' }));
    await waitFor(() => {
      expect(fns.callable).toHaveBeenCalledTimes(MAX_RUN_ATTEMPTS + 1);
    });
  });
});
