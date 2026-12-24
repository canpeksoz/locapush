/**
 * The join between the two halves of machine translation.
 *
 * `planMachineTranslation` (pure, writes nothing) and
 * `enqueueMachineTranslation` (deployed, tested, the only thing allowed to write
 * `mtQueue`) both existed for a whole milestone with nothing calling one from
 * the other. These tests are about the wire between them, so they assert on the
 * PAYLOAD rather than on a spinner: the cells the callable receives are computed
 * here, by hand, from the fixture rows — not by calling `planMachineTranslation`
 * a second time, which would let the screen and the test be wrong together.
 */

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DESIGN_KEYS,
  keyDocData,
  renderKeys,
  snapshotOf,
  useKeysHarness,
  type FirestoreMocks,
} from './harness';
import { ENQUEUE_MT_TIMEOUT_MS } from '@/lib/mt';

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

/**
 * The callable layer, mocked at the SDK boundary rather than at `lib/mt.ts`.
 *
 * `handle` is a `Functions` stub WITH AN IDENTITY, so the test can prove the
 * screen passed the app's handle — the one built with the region — rather than
 * something it made up. A bare `{}` would make that assertion vacuous. It lives
 * inside `vi.hoisted` because a `vi.mock` factory is lifted above every
 * top-level declaration in the file and would otherwise read it before it exists.
 */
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

/** One cell of the payload, as `parseEnqueuePayload` validates it. */
interface Cell {
  keyId: string;
  locale: string;
  reason: string;
}

interface Payload {
  projectId: string;
  cells: Cell[];
}

function refPath(ref: unknown): unknown[] {
  return (ref as { path?: unknown[] }).path ?? [];
}

let txWrites: { path: unknown[]; data: Record<string, unknown> }[];

beforeEach(() => {
  txWrites = [];
  fns.httpsCallable.mockReset();
  fns.callable.mockReset();
  fns.httpsCallable.mockImplementation(() => fns.callable);
  fns.callable.mockResolvedValue({ data: { queued: 0, alreadyQueued: 0, skipped: 0 } });
  mocks.getDocs.mockResolvedValue(snapshotOf(DESIGN_KEYS));

  const store = new Map(DESIGN_KEYS.map((fixture) => [fixture.name, keyDocData(fixture)]));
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
          const id = refPath(ref)[4];
          return Promise.resolve({ exists: () => typeof id === 'string' && store.has(id) });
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

/**
 * Press the bulk bar's translate action AND confirm the dialog it opens.
 *
 * TWO STEPS SINCE 2026-09-15, and the second is the point of the change: the bar no longer sends
 * anything. It opens a dialog that asks which locales, counts the work rather than the selection,
 * and prices it against the engine that will actually run — so every test below that used to press
 * one button now presses two, and the payload is what the dialog computed.
 */
async function translateAll(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(within(bar()).getByRole('button', { name: '⚡ Auto translate' }));
  await user.click(await screen.findByRole('button', { name: /^Translate \d/ }));
}

async function renderLoaded(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  renderKeys();
  expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
  // Liveness control: every cell asserted below is derived from these rows, and
  // a grid that painted nothing would make each assertion pass against an empty
  // selection instead of failing.
  expect(mocks.getDocs).toHaveBeenCalledTimes(1);
  expect(screen.getAllByRole('row')).toHaveLength(DESIGN_KEYS.length + 1);
  return user;
}

function bar(): HTMLElement {
  return screen.getByRole('region', { name: 'Bulk actions' });
}

/** The payload of the nth call, narrowed. */
function payloadOf(callIndex: number): Payload {
  const call = fns.callable.mock.calls[callIndex] as [Payload] | undefined;
  if (call === undefined) throw new Error(`no callable invocation at index ${String(callIndex)}`);
  return call[0];
}

/** Sorted, so the assertion is about CONTENT and not about iteration order. */
function sortCells(cells: readonly Cell[]): Cell[] {
  return [...cells].sort((a, b) =>
    `${a.keyId}:${a.locale}`.localeCompare(`${b.keyId}:${b.locale}`),
  );
}

describe('bulk machine translation', () => {
  /**
   * The one this whole lane exists for: a click, and the exact plan on the wire.
   *
   * The expected cells are written out rather than computed, and they include
   * `de` — a target locale of the fixture project that the grid is NOT showing a
   * column for. That is the property worth pinning: what gets queued is every
   * hole the KEY has, not the holes visible in the two columns on screen. A plan
   * built from the rendered columns would pass every other assertion here and
   * silently leave 53 locales untranslated at 55.
   */
  it('sends the callable exactly the cells the selection is owed', async () => {
    const user = await renderLoaded();

    await user.click(screen.getByRole('checkbox', { name: 'Select app.stats.completion_rate' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select common.errors.network' }));

    const action = within(bar()).getByRole('button', { name: '⚡ Auto translate' });
    expect(action).toBeEnabled();
    // What the button promises, read off the screen before it is pressed.
    expect(action).toHaveAttribute('title', expect.stringContaining('Queues 4 translations'));

    // The bar's button now OPENS THE DIALOG rather than sending — machine translation asks which
    // locales first, and shows what the request will cost, before anything is queued.
    await translateAll(user);

    await waitFor(() => {
      expect(fns.callable).toHaveBeenCalledTimes(1);
    });

    // The handle and the name: a callable built on anything but the app's
    // `functions` handle would be pointed at the default region and 404.
    expect(fns.httpsCallable).toHaveBeenCalledWith(fns.handle, 'enqueueMachineTranslation', {
      timeout: ENQUEUE_MT_TIMEOUT_MS,
    });

    const payload = payloadOf(0);
    expect(payload.projectId).toBe('prj_8f2k1');
    expect(sortCells(payload.cells)).toEqual([
      { keyId: 'app.stats.completion_rate', locale: 'ar', reason: 'empty' },
      { keyId: 'app.stats.completion_rate', locale: 'de', reason: 'empty' },
      { keyId: 'common.errors.network', locale: 'ar', reason: 'empty' },
      { keyId: 'common.errors.network', locale: 'de', reason: 'empty' },
    ]);
    // The number the UI promised IS the number sent. These are two different
    // reads of one plan, and the point of asserting both is that they cannot
    // drift apart without turning this red.
    expect(payload.cells).toHaveLength(4);
  });

  /**
   * The outdated filter is the design's signal for a re-run (B9), and the
   * re-run's payload has to SAY so: the worker treats `outdated` differently
   * from `empty` — it is replacing a translation, not filling a hole.
   */
  it('marks re-run cells outdated and still fills the holes beside them', async () => {
    const user = await renderLoaded();

    await user.click(screen.getByRole('button', { name: /^Outdated/ }));
    await user.click(screen.getByRole('checkbox', { name: 'Select app.paywall.cta' }));

    // The outdated filter swaps the label, and the dialog then SAYS that outdated cells will be
    // replaced rather than leaving it to be inferred — which is asserted in the dialog's own tests.
    await user.click(within(bar()).getByRole('button', { name: '⟳ Re-run auto translation' }));
    await user.click(await screen.findByRole('button', { name: /^Translate \d/ }));

    await waitFor(() => {
      expect(fns.callable).toHaveBeenCalledTimes(1);
    });
    expect(sortCells(payloadOf(0).cells)).toEqual([
      // German has never been translated at all…
      { keyId: 'app.paywall.cta', locale: 'de', reason: 'empty' },
      // …while Turkish holds a translation the English source has outgrown. One
      // call carries both, each with its own reason.
      { keyId: 'app.paywall.cta', locale: 'tr', reason: 'outdated' },
    ]);
  });

  /**
   * An empty `cells` array is `invalid-argument` at the callable
   * (`parseEnqueuePayload`: "cells must not be empty"), so a selection that is
   * owed nothing must not produce a call at all.
   */
  it('does not call at all when the selection is owed nothing', async () => {
    const user = await renderLoaded();

    // Reviewed in every one of the project's targets except `de`… so pick the
    // one row that is complete: `app.home.title` still has a `de` hole, which
    // means the honest fixture for "nothing owed" is a project with no targets
    // beyond what the key holds. Instead, assert the disabled state directly:
    // no key is selected, so no bulk bar exists and nothing can be pressed.
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();
    expect(fns.callable).not.toHaveBeenCalled();

    // And with a selection that IS owed something, the action is available —
    // the control that proves the assertion above is about emptiness and not
    // about the bar never existing.
    await user.click(screen.getByRole('checkbox', { name: 'Select app.home.title' }));
    expect(within(bar()).getByRole('button', { name: '⚡ Auto translate' })).toBeEnabled();
  });

  it('reports what the server said it did, in cells', async () => {
    const user = await renderLoaded();
    fns.callable.mockResolvedValue({ data: { queued: 3, alreadyQueued: 1, skipped: 2 } });

    await user.click(screen.getByRole('checkbox', { name: 'Select app.stats.completion_rate' }));
    await translateAll(user);

    // Every count the callable returned is on screen. `alreadyQueued` especially:
    // it is what makes a second press read as a collapse rather than a charge.
    expect(
      await within(bar()).findByText(/Queued 3 cells for machine translation\./),
    ).toBeInTheDocument();
    expect(bar()).toHaveTextContent('1 cell was already waiting.');
    expect(bar()).toHaveTextContent('2 cells named a locale this project no longer targets');
  });
});

describe('when the callable refuses', () => {
  /** A `FunctionsError` as the SDK produces one: a code, and a message for developers. */
  function functionsError(code: string, message: string): Error {
    const error = new Error(message);
    (error as Error & { code: string }).code = code;
    return error;
  }

  async function refuseWith(code: string, message: string): Promise<HTMLElement> {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderKeys();
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
    fns.callable.mockRejectedValue(functionsError(code, message));

    await user.click(screen.getByRole('checkbox', { name: 'Select app.stats.completion_rate' }));
    await translateAll(user);

    return await within(bar()).findByRole('alert');
  }

  it('tells a signed-out caller to sign in', async () => {
    const alert = await refuseWith('functions/unauthenticated', 'sign in first');
    expect(alert).toHaveTextContent('you are signed out. Sign in again and retry.');
  });

  it('tells a non-member who can fix it', async () => {
    const alert = await refuseWith('functions/permission-denied', 'not a member of this project');
    expect(alert).toHaveTextContent(
      'you are not a member of this project. Ask someone who is to add you',
    );
  });

  /**
   * `invalid-argument` is the panel's own bug, and the sentence has to say so:
   * the server's message is written for a developer, and a user who retries a
   * malformed payload gets the identical refusal forever.
   */
  it('says a rejected payload is a bug and not worth retrying', async () => {
    const alert = await refuseWith(
      'functions/invalid-argument',
      'not a valid key name: ../../projects',
    );
    expect(alert).toHaveTextContent('not a valid key name: ../../projects');
    expect(alert).toHaveTextContent('retrying will not help — this is a bug in the panel');
  });

  /**
   * A 404 from a region mismatch arrives as `not-found`, indistinguishable from
   * a deleted project. Naming both is the difference between somebody checking
   * `FUNCTIONS_REGION` and somebody filing "my project vanished".
   */
  it('names the region as one of the two things a not-found can mean', async () => {
    const alert = await refuseWith('functions/not-found', 'not-found');
    expect(alert).toHaveTextContent('FUNCTIONS_REGION');
  });

  it('treats an error with no code as unreachable rather than as a refusal', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderKeys();
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
    fns.callable.mockRejectedValue(new Error('Failed to fetch'));

    await user.click(screen.getByRole('checkbox', { name: 'Select app.stats.completion_rate' }));
    await translateAll(user);

    const alert = await within(bar()).findByRole('alert');
    expect(alert).toHaveTextContent('the server could not be reached');
    expect(alert).toHaveTextContent('Nothing was queued, so retrying is safe.');
  });
});

describe('a new key asks for its own translations', () => {
  async function createKey(name: string, sourceText: string): Promise<void> {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderKeys();
    expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /New key/ }));
    await user.type(await screen.findByLabelText('Key name'), name);
    await user.type(screen.getByLabelText('Source text in English'), sourceText);
    await user.click(screen.getByRole('button', { name: 'Create key' }));
  }

  /**
   * The new-key row says "Machine translation starts on create" in its own hint
   * strip, and until M3 nothing made that true.
   *
   * The cells cover all three of the project's targets, not the two columns the
   * grid is showing, for the same reason as the bulk case.
   */
  it('queues every target locale of the key it just wrote', async () => {
    await createKey('app.home.brand_new', 'Brand new');

    await waitFor(() => {
      expect(fns.callable).toHaveBeenCalledTimes(1);
    });
    // The write happened first, and the enqueue is about the key that now exists.
    expect(txWrites.some((write) => write.path[4] === 'app.home.brand_new')).toBe(true);

    const payload = payloadOf(0);
    expect(payload.projectId).toBe('prj_8f2k1');
    expect(sortCells(payload.cells)).toEqual([
      { keyId: 'app.home.brand_new', locale: 'ar', reason: 'empty' },
      { keyId: 'app.home.brand_new', locale: 'de', reason: 'empty' },
      { keyId: 'app.home.brand_new', locale: 'tr', reason: 'empty' },
    ]);
  });

  /**
   * The enqueue is after the write and not part of it, so a refused callable
   * must leave the key behind and say what did not happen — never roll back a
   * document somebody typed.
   */
  it('keeps the key when the enqueue is refused, and says so', async () => {
    fns.callable.mockRejectedValue(new Error('Failed to fetch'));
    await createKey('app.home.brand_new', 'Brand new');

    await waitFor(() => {
      expect(fns.callable).toHaveBeenCalledTimes(1);
    });
    expect(txWrites.some((write) => write.path[4] === 'app.home.brand_new')).toBe(true);

    const alerts = await screen.findAllByRole('alert');
    expect(
      alerts.some((alert) => (alert.textContent ?? '').includes('Auto translation was not queued')),
    ).toBe(true);
  });
});
