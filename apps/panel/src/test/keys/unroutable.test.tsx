/**
 * Cells no engine in the chain can translate, from the panel's side.
 *
 * THREE DIFFERENT CLAIMS LIVE HERE AND THEY ARE NOT THE SAME CLAIM, which is
 * the thing these tests exist to keep apart:
 *
 * 1. BEFORE the action — the bulk bar counts how many of the selected cells the
 *    chosen chain cannot take. That is a PREDICTION, computed from
 *    `chainKeyTypeCapability`, the same function every provider's
 *    `capabilities` begins with. It can only be an undercount: the browser
 *    cannot see credentials or an engine's locale catalogue.
 * 2. AFTER a worker run — `KeyDoc.mtUnroutable`, the queue's terminal
 *    `unroutable` state mirrored where a client can read it, because
 *    `firestore.rules` denies every client read of `mtQueue`. That is a
 *    MEASUREMENT, and it is what the `Unroutable` filter shows.
 * 3. NEVER — a project whose document still carries the removed `mtProvider`
 *    field. The worker refuses it outright, so the panel must not queue work
 *    that nothing will drain.
 *
 * The fixtures are built so each assertion can fail: the chain is varied while
 * the keys stay the same, and the control test below uses the same selection
 * with a capable chain and expects the sentence to be gone.
 */

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectDoc } from '@locapush/shared';
import { DEFAULT_FILTERS, hasActiveFilters } from '@/routes/keys/filtering';
import {
  PLURAL_DESIGN_KEY,
  keyDocData,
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

/**
 * The reason the worker would have written, as it arrives on a key document.
 *
 * Written out rather than imported from the worker, on purpose: this is the
 * panel reading a STRING off a document, and the panel must not be able to make
 * the assertion pass by computing the same sentence a second time.
 */
const AR_PLURAL_REASON =
  'no engine in google > deepl can machine-translate a plural key into ar — google: cannot produce an ICU plural for ar; deepl: cannot produce an ICU plural for ar';

/** A text key with a German hole and a Turkish translation the source has outgrown. */
const OUTDATED_TEXT: KeyFixture = {
  name: 'app.paywall.cta',
  description: 'Primary paywall button',
  en: 'Start free trial',
  tr: 'Ücretsizce deneyin',
  trStatus: 'outdated',
  ar: 'ابدأ التجربة المجانية',
  arStatus: 'reviewed',
};

/** The same key, after a worker run that could not route its Turkish cell. */
const OUTDATED_AND_MARKED: KeyFixture = {
  ...OUTDATED_TEXT,
  mtUnroutable: { tr: 'no engine in google > deepl can machine-translate a text key into tr — …' },
};

/** A key whose Arabic cell was marked, and then filled by a person. */
const MARK_ALREADY_SPENT: KeyFixture = {
  name: 'app.home.title',
  description: 'Home screen large title',
  en: 'Today',
  tr: 'Bugün',
  trStatus: 'reviewed',
  ar: 'اليوم',
  arStatus: 'reviewed',
  mtUnroutable: { ar: AR_PLURAL_REASON },
};

beforeEach(() => {
  fns.httpsCallable.mockReset();
  fns.callable.mockReset();
  fns.httpsCallable.mockImplementation(() => fns.callable);
  fns.callable.mockResolvedValue({ data: { queued: 0, alreadyQueued: 0, skipped: 0 } });
});

function bar(): HTMLElement {
  return screen.getByRole('region', { name: 'Bulk actions' });
}

/** Render with a given set of rows and a given chain, and prove the grid painted. */
async function renderWith(
  fixtures: readonly KeyFixture[],
  project: ProjectDoc,
): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  mocks.getDocs.mockResolvedValue(snapshotOf(fixtures));
  renderKeys({ project });
  expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
  // The liveness control every file here carries: an empty grid would make each
  // assertion below pass against nothing.
  expect(screen.getAllByRole('row')).toHaveLength(fixtures.length + 1);
  return user;
}

describe('what the chain cannot take, before the button is pressed', () => {
  it('counts the plural cells a chain of character engines cannot produce, and says why', async () => {
    // `app.home.streak_count` is a PLURAL key with holes in `ar` and `de`. With
    // google and deepl alone, a text translation API cannot produce either —
    // and for two different reasons, which is why both sentences are expected.
    const user = await renderWith(
      [PLURAL_DESIGN_KEY],
      projectFixture({ mtProviderChain: ['google', 'deepl'] }),
    );

    await user.click(screen.getByRole('checkbox', { name: 'Select app.home.streak_count' }));

    const region = bar();
    // Both cells, out of the two the plan holds, and the chain named.
    expect(within(region).getByText(/2 of 2 cells cannot be translated/)).toBeInTheDocument();
    expect(within(region).getByText(/google > deepl/)).toBeInTheDocument();
    // The ARITHMETIC, in the words of the one rule the worker routes with: `ar`
    // needs forms English does not carry; `de` needs ICU structure a character
    // API destroys. Two different facts, two different sentences.
    expect(within(region).getByText(/cannot invent the missing forms/)).toBeInTheDocument();
    expect(within(region).getByText(/braces and CLDR keywords/)).toBeInTheDocument();

    // AND IT IS STILL SENDABLE. The panel predicts; the worker decides and gives
    // the cell a terminal state with the whole reason on it. A disabled button
    // here would be the panel overruling the only party that can see the
    // credentials.
    const action = within(region).getByRole('button', { name: '⚡ Auto translate' });
    expect(action).toBeEnabled();
  });

  it('says nothing at all when the chain contains an engine that can write plurals', async () => {
    // THE CONTROL, and the reason the test above measures anything: same key,
    // same cells, same screen — one more engine in the chain, and the sentence
    // is gone. Without this, a bar that printed the warning unconditionally
    // would pass every assertion above.
    const user = await renderWith(
      [PLURAL_DESIGN_KEY],
      projectFixture({ mtProviderChain: ['google', 'deepl', 'claude'] }),
    );

    await user.click(screen.getByRole('checkbox', { name: 'Select app.home.streak_count' }));

    expect(within(bar()).queryByText(/cannot be translated by/)).not.toBeInTheDocument();
    expect(within(bar()).getByRole('button', { name: '⚡ Auto translate' })).toBeEnabled();
  });
});

describe('the Unroutable filter', () => {
  it('is absent until the worker has actually marked something', async () => {
    // The button appearing IS the alarm, so it must not appear for a project
    // where nothing has gone wrong — and a filter permanently reading 0 would be
    // noise on every screen in the product.
    await renderWith([OUTDATED_TEXT], projectFixture());
    expect(screen.queryByRole('button', { name: /^Needs attention/ })).not.toBeInTheDocument();
  });

  it('counts and filters the keys the worker could not route', async () => {
    const user = await renderWith(
      [OUTDATED_AND_MARKED, MARK_ALREADY_SPENT],
      projectFixture({ mtProviderChain: ['google', 'deepl'] }),
    );

    const toggle = screen.getByRole('button', { name: /^Needs attention/ });
    // ONE, not two. `MARK_ALREADY_SPENT` carries a mark for `ar`, but a person
    // has since filled that cell — the mark is spent, and counting it would send
    // somebody to fix something that is already fixed.
    expect(toggle).toHaveTextContent('Needs attention1');
    expect(toggle).toHaveAttribute('title', expect.stringContaining('could not handle'));

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    // Header row plus exactly the marked key.
    expect(screen.getAllByRole('row')).toHaveLength(2);
    expect(screen.getByRole('checkbox', { name: 'Select app.paywall.cta' })).toBeInTheDocument();
    expect(
      screen.queryByRole('checkbox', { name: 'Select app.home.title' }),
    ).not.toBeInTheDocument();
  });

  it('re-runs an unroutable cell that is outdated rather than empty', async () => {
    // THE ONE-CLICK FIX, from the panel's end. An unroutable cell can be
    // `outdated` as easily as `empty`, and `localesNeedingMachineTranslation`
    // does not consider an outdated cell owed unless it is asked to. So a re-run
    // launched from THIS filter has to include them, or the button would queue
    // the German hole, silently skip the Turkish cell the user is looking at,
    // and report success.
    const user = await renderWith(
      [OUTDATED_AND_MARKED],
      projectFixture({ mtProviderChain: ['google', 'deepl', 'claude'] }),
    );

    await user.click(screen.getByRole('button', { name: /^Needs attention/ }));
    await user.click(screen.getByRole('checkbox', { name: 'Select app.paywall.cta' }));
    await user.click(within(bar()).getByRole('button', { name: '⚡ Auto translate' }));
    // The dialog counts the same cells the plan sends — including the outdated one, which is what
    // makes "Re-run machine translation picks it up again" true from this filter.
    await user.click(await screen.findByRole('button', { name: 'Translate 2 cells' }));

    await waitFor(() => {
      expect(fns.callable).toHaveBeenCalledTimes(1);
    });
    const payload = (
      fns.callable.mock.calls[0] as [{ cells: { locale: string; reason: string }[] }]
    )[0];
    expect([...payload.cells].sort((a, b) => a.locale.localeCompare(b.locale))).toEqual([
      { keyId: 'app.paywall.cta', locale: 'de', reason: 'empty' },
      { keyId: 'app.paywall.cta', locale: 'tr', reason: 'outdated' },
    ]);
  });
});

describe('a project document that still carries the removed mtProvider field', () => {
  it('refuses to queue anything and says what to delete', async () => {
    // The worker refuses this project outright. The enqueue callable would NOT
    // refuse it — it would write the queue documents and answer "queued 2
    // cells" — so a panel that let the button fire would report work that
    // nothing will ever drain. That is the failure this repo has shipped
    // thirteen times, and it is why the refusal is duplicated here rather than
    // left to the server.
    // `Object.assign` rather than a cast: `ProjectDoc` has no `mtProvider` any
    // more, and the point is that a DOCUMENT can still carry one. This adds the
    // field without pretending the type has it.
    const legacy = Object.assign(projectFixture(), { mtProvider: 'deepl' });
    const user = await renderWith([OUTDATED_TEXT], legacy);

    await user.click(screen.getByRole('checkbox', { name: 'Select app.paywall.cta' }));

    const region = bar();
    const action = within(region).getByRole('button', { name: '⚡ Auto translate' });
    expect(action).toBeDisabled();
    // Named, echoed, and with the fix — not "machine translation is unavailable".
    const alert = within(region).getByRole('alert');
    expect(alert).toHaveTextContent('mtProvider');
    expect(alert).toHaveTextContent('"deepl"');
    expect(alert).toHaveTextContent('mtProviderChain');

    await user.click(action);
    // Nothing was sent. A disabled button that still fired would be a UI that
    // looked careful and was not.
    expect(fns.callable).not.toHaveBeenCalled();
  });
});

describe('hasActiveFilters', () => {
  it('counts the unroutable filter as a narrowing', () => {
    // ASSERTED PURELY, AND THE REASON IS WORTH WRITING DOWN. `hasActiveFilters`
    // drives the `Clear filters` button of the no-matches state, and that
    // combination is not reachable through the UI today: the toggle only appears
    // when at least one key matches, so switching it on can never empty the
    // grid by itself. A rendered test for it would be a test that cannot fail.
    // The function is still a contract — "is this view narrowed" — and the
    // filter still narrows it, so the contract is asserted where it lives.
    expect(hasActiveFilters(DEFAULT_FILTERS)).toBe(false);
    expect(hasActiveFilters({ ...DEFAULT_FILTERS, unroutable: true })).toBe(true);
  });
});

describe('the export scope card', () => {
  it('names the unroutable filter as a narrowing, like every other facet', async () => {
    // `describeFilters` is the only place the dialog can say WHY the file is 1
    // key instead of 2. This filter narrows harder than any other — it selects
    // exactly the cells nothing could translate — so an export taken under it
    // and handed to a translator unlabelled is the failure that comment
    // describes.
    const user = await renderWith(
      [OUTDATED_AND_MARKED, MARK_ALREADY_SPENT],
      projectFixture({ mtProviderChain: ['google', 'deepl'] }),
    );

    await user.click(screen.getByRole('button', { name: /^Needs attention/ }));
    await user.click(screen.getByRole('button', { name: 'Export' }));

    expect(await screen.findByText(/needs attention filter/)).toBeInTheDocument();
  });
});

/** Used only to keep the fixture helper honest about the field it now carries. */
describe('the key fixture', () => {
  it('omits mtUnroutable entirely when nothing was marked', () => {
    expect(keyDocData(OUTDATED_TEXT)).not.toHaveProperty('mtUnroutable');
    const marked = keyDocData(OUTDATED_AND_MARKED).mtUnroutable as Record<string, string>;
    expect(Object.keys(marked)).toEqual(['tr']);
    expect(marked.tr).toContain('no engine in google > deepl');
  });
});
