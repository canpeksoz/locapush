import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DESIGN_KEYS,
  PLURAL_DESIGN_KEY,
  TEST_UID,
  keyDocData,
  renderKeys,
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

/** The eight design rows, with the streak key in the plural shape `1c` draws. */
const FIXTURES: KeyFixture[] = DESIGN_KEYS.map((fixture) =>
  fixture.name === PLURAL_DESIGN_KEY.name ? PLURAL_DESIGN_KEY : fixture,
);

const AT = { seconds: 1_757_340_120, nanoseconds: 0 };

/**
 * The four history entries of `1c`, as documents.
 *
 * The last one carries no `locale` on purpose: "key created via import" is a
 * key-level event, and the drawer has to say so rather than name a locale.
 */
const HISTORY = [
  { id: 'h1', kind: 'reviewed', locale: 'tr', before: '', after: '', status: 'reviewed' },
  {
    id: 'h2',
    kind: 'edited',
    locale: 'tr',
    before: 'streak',
    after: 'seri',
    status: 'reviewed',
  },
  {
    id: 'h3',
    kind: 'machine',
    locale: 'tr',
    before: 'eski seri',
    after: 'yeni seri',
    status: 'machine',
  },
  { id: 'h4', kind: 'imported', before: '', after: '{count} day streak', status: 'source' },
];

function refPath(ref: unknown): unknown[] {
  return (ref as { path?: unknown[] }).path ?? [];
}

/** The collection a query was built over, from the mock's recorded shape. */
function queriedPath(request: unknown): unknown[] {
  const args = (request as { query?: unknown[] }).query ?? [];
  return refPath(args[0]);
}

beforeEach(() => {
  const store = new Map(FIXTURES.map((fixture) => [fixture.name, keyDocData(fixture)]));

  // One `getDocs` mock serves both reads, so it branches on the collection the
  // query was built over rather than on call order.
  mocks.getDocs.mockImplementation((request: unknown) => {
    const path = queriedPath(request);
    if (path[5] === 'history') {
      return Promise.resolve({
        docs: HISTORY.map((entry) => ({
          id: entry.id,
          data: () => ({ ...entry, at: AT, by: TEST_UID }),
        })),
      });
    }
    return Promise.resolve({
      docs: [...store.entries()].map(([id, data]) => ({ id, data: () => data })),
    });
  });

  mocks.batchCommit.mockImplementation(() => Promise.resolve());
});

async function openDrawer(keyName: string): Promise<HTMLElement> {
  const user = userEvent.setup();
  renderKeys();
  expect(await screen.findByRole('grid', { name: 'Translation keys' })).toBeInTheDocument();
  // Liveness control: the rows the drawer opens from came from a real query.
  expect(mocks.getDocs).toHaveBeenCalledTimes(1);

  await user.click(screen.getByRole('button', { name: keyName }));
  return screen.getByRole('complementary', { name: `Key ${keyName}` });
}

function slot(category: string, language: string): HTMLInputElement {
  return screen.getByLabelText(`${category} form in ${language}`);
}

/** The payload written to a key document, out of the batch the code committed. */
function keyWrite(keyId: string): Record<string, unknown> {
  const call = mocks.batchUpdate.mock.calls.find(
    ([ref]) => refPath(ref)[3] === 'keys' && refPath(ref)[4] === keyId,
  );
  if (call === undefined) throw new Error(`Nothing was written to ${keyId}`);
  return call[1] as Record<string, unknown>;
}

describe('key drawer', () => {
  it('opens from the key cell and closes on Escape', async () => {
    const user = userEvent.setup();
    const drawer = await openDrawer('app.home.streak_count');

    expect(within(drawer).getByRole('heading', { name: 'app.home.streak_count' })).toBeVisible();
    expect(within(drawer).getByText('plurals')).toBeInTheDocument();
    expect(within(drawer).getByRole('button', { name: '+ tag' })).toBeInTheDocument();
    expect(within(drawer).getByLabelText('Description')).toHaveValue(
      'Streak counter on home screen. Shown under the habit card.',
    );
    // The placeholder chip of the artboard: `{count} · int`.
    expect(within(drawer).getByText('{count}')).toBeInTheDocument();
    expect(within(drawer).getByText('· int')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });

  it('shows all six CLDR slots, with the ones Turkish does not use disabled', async () => {
    await openDrawer('app.home.streak_count');

    // Turkish uses `one` and `other`; the other four are shown, dashed, disabled
    // and named — the design's decision, not the build document's.
    expect(slot('one', 'Turkish')).toBeEnabled();
    expect(slot('one', 'Turkish')).toHaveValue('{count} günlük seri');
    expect(slot('other', 'Turkish')).toBeEnabled();
    expect(slot('other', 'Turkish')).toHaveValue('{count} günlük seri');

    for (const category of ['zero', 'two', 'few', 'many']) {
      const field = slot(category, 'Turkish');
      expect(field).toBeDisabled();
      expect(field).toHaveValue('Not used in Turkish');
      expect(field.className).toContain('border-dashed');
    }

    // All six are on screen, which is the whole point of B8.
    for (const category of ['zero', 'one', 'two', 'few', 'many', 'other']) {
      expect(slot(category, 'Turkish')).toBeInTheDocument();
    }

    // And the source form, with its own categories, as the artboard prints it.
    expect(screen.getByText(/English source:/)).toHaveTextContent('· one, other');
  });

  it('enables all six slots for Arabic, which uses all six', async () => {
    const user = userEvent.setup();
    const drawer = await openDrawer('app.home.streak_count');

    await user.click(within(drawer).getByRole('button', { name: 'Arabic' }));

    for (const category of ['zero', 'one', 'two', 'few', 'many', 'other']) {
      expect(slot(category, 'Arabic')).toBeEnabled();
    }
    expect(screen.queryByDisplayValue('Not used in Arabic')).not.toBeInTheDocument();
    // Arabic holds nothing yet, so every required category is reported missing.
    expect(within(drawer).getByRole('alert')).toHaveTextContent(
      'Arabic needs a form for zero, one, two, few, many, other.',
    );
  });

  it('renders one sentence per history entry, newest first', async () => {
    const drawer = await openDrawer('app.home.streak_count');

    await waitFor(() => {
      expect(within(drawer).getByText('Marked Turkish reviewed by you')).toBeInTheDocument();
    });
    // The read is capped and ordered, not a whole-subcollection scan.
    expect(mocks.orderBy).toHaveBeenCalledWith('at', 'desc');
    expect(mocks.limit).toHaveBeenCalledWith(20);

    expect(
      within(drawer).getByText('Edited in Turkish by you — "seri" for "streak"'),
    ).toBeInTheDocument();
    // A machine translation over a non-empty cell is the design's "(source changed)".
    expect(
      within(drawer).getByText('Auto translated into Turkish (source changed)'),
    ).toBeInTheDocument();
    // The key-level entry says it belongs to no locale instead of borrowing one.
    expect(within(drawer).getByText('Key created by a file import')).toBeInTheDocument();

    const entries = within(drawer).getAllByRole('listitem');
    expect(entries).toHaveLength(4);
    expect(entries[0]).toHaveTextContent('Marked Turkish reviewed by you');
    // The design's dot colours: green for review, grey for the key's beginning.
    expect(entries[0]?.querySelector('span')?.className).toContain('bg-[#2e9e5b]');
    expect(entries[3]?.querySelector('span')?.className).toContain('bg-[#b9b9c0]');
  });

  it('says how many locales an import changed, instead of calling it a creation', async () => {
    // A3. A multi-locale import HAS to be locale-less — naming one of its locales would be a claim
    // about the others — so the sentence names the number instead, out of `localeCount`. An entry
    // with no count at all is the creation this lane writes one for, and is also how an entry
    // written before the field existed arrives; both keep the old sentence.
    const imports = [
      { id: 'i1', kind: 'imported', localeCount: 3, before: '', after: '', status: 'reviewed' },
      {
        id: 'i2',
        kind: 'imported',
        locale: 'tr',
        localeCount: 1,
        before: '',
        after: '',
        status: 'reviewed',
      },
      // An import that changed only the description: a real entry, and it claims no locale.
      { id: 'i3', kind: 'imported', localeCount: 0, before: '', after: '', status: 'source' },
      // No count: a creation, or an entry from before the field. Same sentence as always.
      { id: 'i4', kind: 'imported', before: '', after: 'Keep going', status: 'source' },
    ];
    mocks.getDocs.mockImplementation((request: unknown) => {
      if (queriedPath(request)[5] === 'history') {
        return Promise.resolve({
          docs: imports.map((entry) => ({
            id: entry.id,
            data: () => ({ ...entry, at: AT, by: TEST_UID }),
          })),
        });
      }
      return Promise.resolve({
        docs: FIXTURES.map((fixture) => ({
          id: fixture.name,
          data: () => keyDocData(fixture),
        })),
      });
    });

    const drawer = await openDrawer('app.home.streak_count');

    await waitFor(() => {
      expect(
        within(drawer).getByText('Imported from a file by you, across 3 locales'),
      ).toBeInTheDocument();
    });
    // A single locale still names it: that sentence was never wrong.
    expect(
      within(drawer).getByText('Imported into Turkish from a file by you'),
    ).toBeInTheDocument();
    expect(within(drawer).getByText('Imported from a file by you')).toBeInTheDocument();
    expect(within(drawer).getByText('Key created by a file import')).toBeInTheDocument();
  });

  it('marks the drawer locale reviewed through the shared module', async () => {
    const user = userEvent.setup();
    const drawer = await openDrawer('common.errors.network');

    // Turkish holds a machine translation; Arabic holds nothing.
    await user.click(within(drawer).getByRole('button', { name: 'Mark reviewed' }));

    await waitFor(() => {
      expect(mocks.batchCommit).toHaveBeenCalled();
    });
    const payload = keyWrite('common.errors.network');
    const status = payload.status as Record<string, string>;
    expect(status.tr).toBe('reviewed');
    // `markReviewed` touches only the locales it was given, and it refuses to
    // review a hole into existence: Arabic and German stay empty.
    expect(status.ar).toBe('empty');
    expect(status.de).toBe('empty');
    // NO `dirty`, since 2026-09-11: the Turkish string is unchanged, so the
    // published bundle would carry the same bytes and this key does not belong
    // in the unpublished count. The status change is still written, which is
    // what the assertions above measure. See `writeMarkReviewed`, and
    // `mark-reviewed-dirty.test.ts` for the review that DOES dirty.
    expect(payload).not.toHaveProperty('dirty');
    expect(payload.updatedBy).toBe(TEST_UID);

    const [, history] = mocks.batchSet.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(history).toMatchObject({ kind: 'reviewed', locale: 'tr', by: TEST_UID });
  });

  it('writes nothing when the drawer locale holds no text to review', async () => {
    const user = userEvent.setup();
    const drawer = await openDrawer('common.errors.network');

    await user.click(within(drawer).getByRole('button', { name: 'Arabic' }));
    await user.click(within(drawer).getByRole('button', { name: 'Mark reviewed' }));

    // This is what routing through `markReviewed` buys: an empty cell cannot be
    // reviewed, so there is nothing to write. A status map assembled by hand
    // would have written `reviewed` over a hole.
    await waitFor(() => {
      expect(within(drawer).queryByRole('button', { name: 'Saving…' })).not.toBeInTheDocument();
    });
    expect(mocks.batchUpdate).not.toHaveBeenCalled();
    expect(mocks.batchCommit).not.toHaveBeenCalled();
  });

  it('saves the description and the edited plural form in one batch', async () => {
    const user = userEvent.setup();
    const drawer = await openDrawer('app.home.streak_count');

    await user.clear(within(drawer).getByLabelText('Description'));
    await user.type(within(drawer).getByLabelText('Description'), 'Streak counter, plural');
    await user.clear(slot('one', 'Turkish'));
    await user.type(slot('one', 'Turkish'), 'bir günlük seri');
    await user.click(within(drawer).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(mocks.batchCommit).toHaveBeenCalled();
    });
    const payload = keyWrite('app.home.streak_count');
    expect(payload.description).toBe('Streak counter, plural');
    // Rebuilt through `buildIcuPlural`, in canonical category order.
    expect((payload.translations as Record<string, string>).tr).toBe(
      '{count, plural, one{bir günlük seri} other{{count} günlük seri}}',
    );
    // A human typing in a target cell is the only thing that makes it reviewed,
    // and `editTarget` is what said so.
    expect((payload.status as Record<string, string>).tr).toBe('reviewed');
    // A translation moved, so this one IS unpublished work — see the description-only case below.
    expect(payload.dirty).toBe(true);
  });

  it('does not dirty anything when the save changes only the description', async () => {
    // A8. A description never reaches the bundle, so it is not something to publish: `dirty` is
    // the unit of the header's "N unpublished changes" count, and `draftDirty` the boolean behind
    // it. Both are left exactly as they were.
    const user = userEvent.setup();
    const drawer = await openDrawer('app.home.title');

    await user.clear(within(drawer).getByLabelText('Description'));
    await user.type(within(drawer).getByLabelText('Description'), 'Home title, second pass');
    await user.click(within(drawer).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(mocks.batchCommit).toHaveBeenCalled();
    });

    const payload = keyWrite('app.home.title');
    // The description IS written — this is a real save, not a refused one.
    expect(payload.description).toBe('Home title, second pass');
    expect(payload.updatedBy).toBe(TEST_UID);
    // Not `dirty: false`: the field is left alone, so a key already dirty from a translation edit
    // stays dirty.
    expect(payload).not.toHaveProperty('dirty');

    const projectWrite = mocks.batchUpdate.mock.calls.find(([ref]) => refPath(ref).length === 3);
    expect(projectWrite?.[1]).not.toHaveProperty('draftDirty');
    // No history entry either: nothing about the translations changed.
    expect(mocks.batchSet).not.toHaveBeenCalled();
  });

  it('does not dirty anything for a tag either — no metadata reaches the bundle', async () => {
    // The rule, extended by the product owner on 2026-09-10 after the bundle contract was checked
    // field by field: `dirty` means something the PUBLISHED BUNDLE carries changed, and
    // `LocaleBundle` carries `locale`, `dir` and `strings` — no tags, no type, no
    // placeholders, no description. The tag is still written; it is just not something to publish.
    const user = userEvent.setup();
    const drawer = await openDrawer('app.home.title');

    await user.clear(within(drawer).getByLabelText('Description'));
    await user.type(within(drawer).getByLabelText('Description'), 'Home title, second pass');
    await user.click(within(drawer).getByRole('button', { name: '+ tag' }));
    await user.keyboard('checkout{Enter}');
    await user.click(within(drawer).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(mocks.batchCommit).toHaveBeenCalled();
    });

    const payload = keyWrite('app.home.title');
    // Liveness: the save really did happen and really did carry the tag.
    expect(payload.tags).toEqual(['home', 'checkout']);
    expect(payload.description).toBe('Home title, second pass');
    expect(payload).not.toHaveProperty('dirty');
    const projectWrite = mocks.batchUpdate.mock.calls.find(([ref]) => refPath(ref).length === 3);
    expect(projectWrite?.[1]).not.toHaveProperty('draftDirty');
    // `updatedAt` still moves: the project did change, it just has nothing new to publish.
    expect(projectWrite?.[1]).toHaveProperty('updatedAt');
  });

  it('DOES dirty the key when the save changes a translation', async () => {
    // The counter-case that keeps the rule from being "never dirty anything". A plural form is a
    // translation, so this one is publishable and must be counted.
    const user = userEvent.setup();
    const drawer = await openDrawer('app.home.streak_count');

    await user.clear(slot('one', 'Turkish'));
    await user.type(slot('one', 'Turkish'), '{{count}} günlük seri, tek');
    await user.click(within(drawer).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(mocks.batchCommit).toHaveBeenCalled();
    });

    expect(keyWrite('app.home.streak_count').dirty).toBe(true);
    const projectWrite = mocks.batchUpdate.mock.calls.find(([ref]) => refPath(ref).length === 3);
    expect(projectWrite?.[1]).toMatchObject({ draftDirty: true });
  });

  it('says so when the SOURCE carries ICU syntax the plural editor cannot edit', async () => {
    // The silence A4 would otherwise leave. `inferKeyType` types this key `text` -- correctly,
    // because `parseIcuPlural` refuses a plural with text around it and the editor would only
    // decline to edit it -- so the drawer shows an ordinary text field over a string visibly full
    // of ICU syntax. Without the note, nothing on screen explains why.
    const wrapped: KeyFixture = {
      ...PLURAL_DESIGN_KEY,
      type: 'text',
      en: 'You have {count, plural, one{a} other{b}} left',
      tr: 'Sende {count, plural, one{a} other{b}} kaldı',
      trStatus: 'machine',
    };
    const store = new Map(
      FIXTURES.map((fixture) => [
        fixture.name,
        keyDocData(fixture.name === wrapped.name ? wrapped : fixture),
      ]),
    );
    mocks.getDocs.mockImplementation((request: unknown) => {
      if (queriedPath(request)[5] === 'history') return Promise.resolve({ docs: [] });
      return Promise.resolve({
        docs: [...store.entries()].map(([id, data]) => ({ id, data: () => data })),
      });
    });

    const drawer = await openDrawer('app.home.streak_count');

    expect(
      within(drawer).getByText(
        'This string contains ICU syntax the plural editor cannot edit yet.',
      ),
    ).toBeInTheDocument();
    // It is a note, not a demotion: the key is still editable as text, and no plural slots appear.
    expect(screen.queryByLabelText('one form in Turkish')).not.toBeInTheDocument();
  });

  it('stays quiet for a plural the editor CAN edit', async () => {
    // The counter-case, and the one that stops the note from being permanent furniture on every
    // plural key. `PLURAL_DESIGN_KEY`'s source is inside the subset, so the editor opens on it.
    const drawer = await openDrawer('app.home.streak_count');

    expect(
      within(drawer).queryByText(
        'This string contains ICU syntax the plural editor cannot edit yet.',
      ),
    ).not.toBeInTheDocument();
    // Liveness: this is the key whose six slots the editor really did render.
    expect(screen.getByLabelText('one form in Turkish')).toBeInTheDocument();
  });

  it('shows a plural outside the supported subset raw, rather than rewriting it', async () => {
    const odd: KeyFixture = {
      ...PLURAL_DESIGN_KEY,
      tr: '{count, plural, offset:1 =0{hiç} one{#} other{#}}',
      trStatus: 'machine',
    };
    const store = new Map(
      FIXTURES.map((fixture) => [
        fixture.name,
        keyDocData(fixture.name === odd.name ? odd : fixture),
      ]),
    );
    mocks.getDocs.mockImplementation((request: unknown) => {
      if (queriedPath(request)[5] === 'history') return Promise.resolve({ docs: [] });
      return Promise.resolve({
        docs: [...store.entries()].map(([id, data]) => ({ id, data: () => data })),
      });
    });

    const drawer = await openDrawer('app.home.streak_count');

    expect(
      within(drawer).getByText(/not the one-argument ICU plural this editor understands/),
    ).toBeInTheDocument();
    expect(
      within(drawer).getByText('{count, plural, offset:1 =0{hiç} one{#} other{#}}'),
    ).toBeInTheDocument();
    // No slots at all, so nothing here can overwrite it.
    expect(screen.queryByLabelText('one form in Turkish')).not.toBeInTheDocument();
  });

  describe('the # rule in the drawer', () => {
    /**
     * The streak key with a `#` source, since `PLURAL_DESIGN_KEY` interpolates `{count}`
     * instead — a placeholder, which `placeholdersMatch` already guards. `#` is the case
     * NOTHING checked before 2026-09-11.
     */
    function withPlural(en: string, tr: string): void {
      const edited: KeyFixture = { ...PLURAL_DESIGN_KEY, en, tr, trStatus: 'machine' };
      const store = new Map(
        FIXTURES.map((fixture) => [
          fixture.name,
          keyDocData(fixture.name === edited.name ? edited : fixture),
        ]),
      );
      mocks.getDocs.mockImplementation((request: unknown) => {
        if (queriedPath(request)[5] === 'history') return Promise.resolve({ docs: [] });
        return Promise.resolve({
          docs: [...store.entries()].map(([id, data]) => ({ id, data: () => data })),
        });
      });
    }

    const HASH_SOURCE = '{count, plural, one{1 day streak} other{# day streak}}';

    it('says which form lost the number, and marks that slot invalid', async () => {
      withPlural(HASH_SOURCE, '{count, plural, one{1 günlük seri} other{günlük seri}}');
      const drawer = await openDrawer('app.home.streak_count');

      expect(
        within(drawer).getByText(
          '# is where the number appears. English shows it in other; other here does not, so that form will publish without the count.',
        ),
      ).toBeInTheDocument();
      // The slot itself, so the sentence is not the only way to find the form.
      expect(slot('other', 'Turkish')).toHaveAttribute('aria-invalid', 'true');
      // And the form the source never showed a number in is NOT marked, which is the
      // per-category half of the rule seen from the screen.
      expect(slot('one', 'Turkish')).not.toHaveAttribute('aria-invalid');
    });

    it('stays quiet when the number is there, which is the control', async () => {
      withPlural(HASH_SOURCE, '{count, plural, one{1 günlük seri} other{# günlük seri}}');
      const drawer = await openDrawer('app.home.streak_count');

      expect(within(drawer).queryByText(/# is where the number appears/)).not.toBeInTheDocument();
      expect(slot('other', 'Turkish')).not.toHaveAttribute('aria-invalid');
    });

    it('follows the field as it is typed, not the stored string', async () => {
      // The warning is computed from the DRAFT, so a translator sees it go as they fix the form
      // rather than after a save. It also proves the editor is really wired to the rule: a
      // component reading the stored value would stay red here.
      withPlural(HASH_SOURCE, '{count, plural, one{1 günlük seri} other{günlük seri}}');
      const user = userEvent.setup();
      const drawer = await openDrawer('app.home.streak_count');
      expect(within(drawer).getByText(/# is where the number appears/)).toBeInTheDocument();

      await user.clear(slot('other', 'Turkish'));
      await user.type(slot('other', 'Turkish'), '# günlük seri');

      await waitFor(() => {
        expect(within(drawer).queryByText(/# is where the number appears/)).not.toBeInTheDocument();
      });
      expect(slot('other', 'Turkish')).not.toHaveAttribute('aria-invalid');
    });

    it('warns without blocking the save', async () => {
      // A warning, not a gate: Arabic `zero` is exactly none and may legitimately carry no
      // numeral, so the judgement is the translator's. Machine output has no judgement behind
      // it, which is why `validateTranslation` rejects the same finding outright.
      withPlural(HASH_SOURCE, '{count, plural, one{1 günlük seri} other{günlük seri}}');
      const user = userEvent.setup();
      const drawer = await openDrawer('app.home.streak_count');

      await user.clear(slot('other', 'Turkish'));
      await user.type(slot('other', 'Turkish'), 'günlük seri!');
      await user.click(within(drawer).getByRole('button', { name: 'Save changes' }));

      await waitFor(() => {
        expect(mocks.batchCommit).toHaveBeenCalled();
      });
      expect((keyWrite('app.home.streak_count').translations as Record<string, string>).tr).toBe(
        '{count, plural, one{1 günlük seri} other{günlük seri!}}',
      );
    });
  });
});
