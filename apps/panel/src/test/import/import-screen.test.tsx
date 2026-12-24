/**
 * The Import tab, driven the way a person drives it: drop a real CSV file, read
 * the mapping the panel proposed, read the preview, press Import.
 *
 * This is the reachability test for M2's second half. Every piece underneath it
 * — the parser, the mapper, the diff, the commit — already has its own suite, so
 * nothing here re-proves that a placeholder mismatch warns or that
 * `keep_reviewed` keeps. What is proven here is the CHAIN: that a file dropped
 * on the screen reaches `buildImportPlan`, that what the preview prints is what
 * the plan holds, and that pressing Import turns that same plan into Firestore
 * writes with the same values in them.
 *
 * Firestore is mocked exactly as `test/import/commit.test.ts` and the keys-screen
 * suite mock it, and the batch is recorded per call so the written documents can
 * be compared against the rows the preview displayed. What is NOT proven here:
 * that those documents pass `firestore.rules` — that needs the emulator suite.
 */

import { render, screen, waitFor, within, type RenderResult } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { ProjectDoc, TranslationStatus } from '@locapush/shared';
import { AuthContext, type AuthValue } from '@/auth/auth-context';
import { ProjectContext, type ProjectValue } from '@/project/project-context';
import { ImportScreen } from '@/routes/import/ImportScreen';

interface FirestoreMocks {
  collection: Mock;
  doc: Mock;
  getDocs: Mock;
  increment: Mock;
  limit: Mock;
  orderBy: Mock;
  query: Mock;
  runTransaction: Mock;
  serverTimestamp: Mock;
  writeBatch: Mock;
}

const mocks: FirestoreMocks = vi.hoisted(() => ({
  collection: vi.fn(),
  doc: vi.fn(),
  getDocs: vi.fn(),
  increment: vi.fn(),
  limit: vi.fn(),
  orderBy: vi.fn(),
  query: vi.fn(),
  runTransaction: vi.fn(),
  serverTimestamp: vi.fn(),
  writeBatch: vi.fn(),
}));

/**
 * The enqueue callable the commit fires on success.
 *
 * Recorded rather than stubbed away: an import that outdates cells used to print
 * a count and queue nothing, and the only thing that can tell those two apart is
 * whether this was called with the cells the report names.
 */
const callable: { httpsCallable: Mock; call: Mock } = vi.hoisted(() => {
  const call = vi.fn(() => Promise.resolve({ data: { queued: 0, alreadyQueued: 0, skipped: 0 } }));
  return { call, httpsCallable: vi.fn(() => call) };
});

vi.mock('@/lib/firebase', () => ({
  app: {},
  auth: {},
  db: {},
  storage: {},
  functions: { __handle: 'import-test' },
}));
vi.mock('firebase/functions', () => ({ httpsCallable: callable.httpsCallable }));

/**
 * The cells this fixture's import owes, spelled out rather than recomputed.
 *
 * `app.stats.title` is the key the file creates, so its Arabic cell is an
 * `empty` hole; `app.home.title`'s source string changed, which outdates the two
 * targets it already had. Written by hand because a list derived from the code
 * under test agrees with it by construction and measures nothing.
 */
const EXPECTED_ENQUEUED_CELLS = [
  'app.home.title:ar:outdated',
  'app.home.title:tr:outdated',
  'app.stats.title:ar:empty',
];
vi.mock('firebase/firestore', () => ({
  collection: mocks.collection,
  doc: mocks.doc,
  getDocs: mocks.getDocs,
  increment: mocks.increment,
  // `useKeys` opens a listener on mount. It never fires here: the screen's keys
  // arrive through `getDocs`, exactly as they did before C3.
  onSnapshot: () => () => undefined,
  limit: mocks.limit,
  orderBy: mocks.orderBy,
  query: mocks.query,
  runTransaction: mocks.runTransaction,
  serverTimestamp: mocks.serverTimestamp,
  writeBatch: mocks.writeBatch,
}));

const PROJECT_ID = 'prj_8f2k1';
const UID = 'editor-uid';
const ZERO_TIME = { seconds: 0, nanoseconds: 0 };

/** One recorded batch, so a written document can be read back by key. */
interface RecordedBatch {
  sets: { ref: unknown; data: Record<string, unknown> }[];
  updates: { ref: unknown; data: Record<string, unknown> }[];
}

let batches: RecordedBatch[] = [];

/** The document id `doc(db, 'projects', p, 'keys', id)` was called with. */
function refId(ref: unknown): string {
  const path = (ref as { path?: unknown[] }).path ?? [];
  return String(path[path.length - 1]);
}

function writtenKey(id: string): Record<string, unknown> | undefined {
  for (const batch of batches) {
    for (const entry of [...batch.sets, ...batch.updates]) {
      if (refId(entry.ref) === id) return entry.data;
    }
  }
  return undefined;
}

function projectFixture(overrides: Partial<ProjectDoc> = {}): ProjectDoc {
  return {
    name: 'Loop — Habit Tracker',
    platform: 'flutter',
    sourceLocale: 'en',
    locales: ['tr', 'ar'],
    rtlLocales: ['ar'],
    memberUids: [UID],
    keyCount: 3,
    publishedVersion: 14,
    draftDirty: false,
    autoRetranslateOutdated: false,
    mtModel: 'claude-sonnet-5',
    createdAt: ZERO_TIME,
    updatedAt: ZERO_TIME,
    ...overrides,
  };
}

interface StoredKey {
  name: string;
  description: string;
  translations: Record<string, string>;
  status: Record<string, TranslationStatus>;
}

/**
 * Three stored keys, chosen so one CSV can exercise every row type at once: a
 * reviewed Turkish translation the default rule must keep, a machine one it must
 * overwrite, and a source string the file changes.
 */
const STORED: StoredKey[] = [
  {
    name: 'app.home.title',
    description: 'Home screen large title',
    translations: { en: 'Today', tr: 'Bugün', ar: 'اليوم' },
    status: { en: 'source', tr: 'reviewed', ar: 'machine' },
  },
  {
    name: 'app.home.greeting',
    description: 'Shown under the title',
    translations: { en: 'Good morning, {name}', tr: 'Günaydın, {name}', ar: 'صباح الخير، {name}' },
    status: { en: 'source', tr: 'machine', ar: 'machine' },
  },
  {
    name: 'app.paywall.cta',
    description: 'Primary paywall button',
    translations: { en: 'Start free trial', tr: 'Ücretsizce deneyin', ar: 'ابدأ التجربة' },
    status: { en: 'source', tr: 'reviewed', ar: 'reviewed' },
  },
];

/** `getDocs` output, with the key name as the document id, as Firestore has it. */
function snapshot() {
  return {
    docs: STORED.map((key) => ({
      id: key.name,
      data: () => ({
        name: key.name,
        namespace: key.name.split('.')[0],
        description: key.description,
        tags: [],
        type: 'text',
        placeholders: [],
        translations: key.translations,
        status: key.status,
        sourceUpdatedAt: ZERO_TIME,
        updatedAt: ZERO_TIME,
        dirty: false,
        updatedBy: UID,
      }),
    })),
  };
}

/**
 * The file a translator sends back, as artboard `2e` describes one: a key
 * column, a notes column, two locale columns titled by their English names, and
 * a column that is not a description at all.
 *
 * Every row is here to produce one specific outcome:
 *  - `app.home.greeting` — Turkish changes AND its placeholder does not match;
 *  - `app.stats.title`   — a key the project does not have, so both cells add;
 *  - `app.home.title`    — the English source changes, and the blank Turkish
 *                          cell must be read as "no value", not as a delete;
 *  - `app.paywall.cta`   — Turkish is reviewed, so `Keep reviewed` skips it.
 */
const CSV = [
  'Key,Notes,English,Turkish,Context',
  'app.home.greeting,,"Good morning, {name}",Günaydın {isim},',
  'app.stats.title,Stats screen title,Statistics,İstatistikler,screenshot_12.png',
  'app.home.title,,"Today, again",,screenshot_01.png',
  'app.paywall.cta,,Start free trial,Ücretsiz deneyin,',
  '',
].join('\n');

function csvFile(name = 'translations_batch3.csv'): File {
  return new File([CSV], name, { type: 'text/csv' });
}

const signedIn = {
  user: { uid: UID },
  status: 'signed-in',
  message: null,
  signIn: async () => {},
  signOut: async () => {},
} as unknown as AuthValue;

function renderImport(project: ProjectDoc = projectFixture()): RenderResult {
  const value: ProjectValue = {
    projectId: PROJECT_ID,
    project,
    visibleLocales: ['tr', 'ar'],
    setVisibleLocales: () => {},
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    // A router, because the consequence note links to the Settings tab: the
    // decision of 2026-09-10 is that an import obeys `autoRetranslateOutdated`
    // and points at the switch instead of offering to override it.
    <MemoryRouter initialEntries={[`/p/${PROJECT_ID}/import`]}>
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={signedIn}>
          <ProjectContext.Provider value={value}>
            <ImportScreen />
          </ProjectContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

/** Drop the file and wait for the mapping table the read produces. */
async function dropCsv(file: File = csvFile()): Promise<void> {
  await userEvent.upload(screen.getByLabelText('Choose a file'), file);
  await screen.findByRole('table', { name: 'Column mapping' });
}

/**
 * One row of a role-based table, found by its FIRST cell.
 *
 * Deliberately not "a row containing this text": every `Maps to` select carries
 * an `<option>Description</option>`, so a looser match finds the Key row when
 * asked for the Description one — measured, and it is exactly the kind of near
 * miss that makes a green assertion meaningless.
 */
function tableRow(tableName: string, first: string): HTMLElement {
  const table = screen.getByRole('table', { name: tableName });
  const row = within(table)
    .getAllByRole('row')
    .find(
      (candidate) => within(candidate).queryAllByRole('cell')[0]?.textContent?.trim() === first,
    );
  if (row === undefined) throw new Error(`No row starting "${first}" in ${tableName}.`);
  return row;
}

beforeEach(() => {
  batches = [];
  for (const mock of Object.values(mocks) as Mock[]) mock.mockReset();
  mocks.collection.mockImplementation((...path: unknown[]) => ({ path }));
  mocks.doc.mockImplementation((...path: unknown[]) => ({ path }));
  mocks.orderBy.mockImplementation((...args: unknown[]) => ({ orderBy: args }));
  mocks.query.mockImplementation((...args: unknown[]) => ({ query: args }));
  mocks.limit.mockImplementation((count: unknown) => ({ limit: count }));
  mocks.serverTimestamp.mockImplementation(() => '<serverTimestamp>');
  mocks.increment.mockImplementation((by: unknown) => ({ increment: by }));
  mocks.getDocs.mockResolvedValue(snapshot());
  mocks.writeBatch.mockImplementation(() => {
    const recorded: RecordedBatch = { sets: [], updates: [] };
    batches.push(recorded);
    return {
      set: (ref: unknown, data: Record<string, unknown>) => recorded.sets.push({ ref, data }),
      update: (ref: unknown, data: Record<string, unknown>) => recorded.updates.push({ ref, data }),
      delete: () => {},
      commit: () => Promise.resolve(),
    };
  });
});

describe('the Import screen', () => {
  it('proposes a mapping for every column of the dropped file', async () => {
    renderImport();
    await dropCsv();

    // The file was read, not guessed at: the format, the shape and the sample
    // values all come out of the bytes.
    expect(screen.getByText(/translations_batch3\.csv/)).toBeInTheDocument();
    expect(screen.getByText(/Detected format:/)).toHaveTextContent('CSV · 5 columns · 4 rows');

    const table = screen.getByRole('table', { name: 'Column mapping' });
    // Five columns plus the header row.
    expect(within(table).getAllByRole('row')).toHaveLength(6);

    const keyRow = tableRow('Column mapping', 'Key');
    expect(within(keyRow).getByRole('combobox')).toHaveValue('key');
    expect(within(keyRow).getByText('auto')).toBeInTheDocument();
    // The sample is the first NON-EMPTY cell under the column, not row 2's cell.
    expect(within(keyRow).getByText('app.home.greeting')).toBeInTheDocument();

    const englishRow = tableRow('Column mapping', 'English');
    expect(within(englishRow).getByRole('combobox')).toHaveValue('locale:en');
    expect(within(englishRow).getByText('mapped')).toBeInTheDocument();

    const turkishRow = tableRow('Column mapping', 'Turkish');
    expect(within(turkishRow).getByRole('combobox')).toHaveValue('locale:tr');

    const notesRow = tableRow('Column mapping', 'Notes');
    expect(within(notesRow).getByRole('combobox')).toHaveValue('description');
    expect(within(notesRow).getByText('Stats screen title')).toBeInTheDocument();

    // `Context` holds a screenshot name, not a description — the one column the
    // proposal deliberately leaves alone.
    const contextRow = tableRow('Column mapping', 'Context');
    expect(within(contextRow).getByRole('combobox')).toHaveValue('ignore');
    expect(within(contextRow).getByText('ignored')).toBeInTheDocument();
  });

  it('previews what the file would change, per locale and per row', async () => {
    renderImport();
    await dropCsv();

    // The chips: two cells add, two change, four are refused, one warns.
    expect(await screen.findByText('2 added')).toBeInTheDocument();
    expect(screen.getByText('2 changed')).toBeInTheDocument();
    expect(screen.getByText('4 skipped')).toBeInTheDocument();
    expect(screen.getByText(/1 placeholder warning$/)).toBeInTheDocument();
    expect(screen.getByText(/1 key is new and will be created/)).toBeInTheDocument();

    // The per-locale table: only the two mapped locales, source first.
    const localeTable = screen.getByRole('table', { name: 'Changes by locale' });
    expect(within(localeTable).getAllByRole('row')).toHaveLength(3);

    const turkish = tableRow('Changes by locale', 'tr');
    expect(within(turkish).getByText('Turkish')).toBeInTheDocument();
    expect(within(turkish).getByText('1 kept (reviewed)')).toBeInTheDocument();

    // `skipNote` only ever reports kept-reviewed skips, so English — whose two
    // skips are both "unchanged" — is the case the screen has to cover itself.
    const english = tableRow('Changes by locale', 'en');
    expect(within(english).getByText('2 skipped')).toBeInTheDocument();

    // The row list, with the skipped row explaining itself in place and the
    // placeholder mismatch quoted from the plan.
    expect(screen.getByText('tr “Günaydın {isim}”')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Placeholder mismatch: source has {name}, file has {isim}. Row will import with a warning.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('en — unchanged, the file matches what is stored')).toBeInTheDocument();
    expect(screen.getByText('+ 3 more rows')).toBeInTheDocument();
  });

  it('counts a plural that drops the # in its own chip, beside the placeholder one', async () => {
    // The product owner's rule of 2026-09-11 as a person meets it: a second ⚠ chip and the row
    // sentence under the cell. A file of its own rather than a row added to `CSV`, because that
    // fixture's every row is load-bearing for the counts asserted above.
    const csv = [
      'Key,English,Turkish',
      'app.cart.items,"{count, plural, one{1 item} other{# items}}","{count, plural, one{1 öğe} other{öğe}}"',
      'app.home.greeting,"Good morning, {name}","Günaydın {isim}"',
      '',
    ].join('\n');
    renderImport();
    await dropCsv(new File([csv], 'plurals.csv', { type: 'text/csv' }));

    // BOTH chips, from one file: the two findings are counted separately, and the older chip
    // still says only what it always said.
    expect(await screen.findByText(/1 plural number warning$/)).toBeInTheDocument();
    expect(screen.getByText(/1 placeholder warning$/)).toBeInTheDocument();
    expect(
      screen.getByText(
        'Plural number mismatch: source shows # in other, file does not in other. Row will import with a warning.',
      ),
    ).toBeInTheDocument();
  });

  it('explains each conflict rule in the copy the product owner approved', async () => {
    renderImport();
    await dropCsv();

    // The default is the design's, and its line is the design's (report B3).
    expect(
      screen.getByText('Reviewed translations are kept; machine and empty are overwritten.'),
    ).toBeInTheDocument();

    // The other two lines were drafted here and approved on 2026-09-10 — this
    // one with an edit, so it is his sentence and not the draft's.
    await userEvent.click(screen.getByRole('radio', { name: 'Fill empty only' }));
    expect(
      screen.getByText('Only empty cells are filled. Everything already translated is kept.'),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('radio', { name: 'File wins' }));
    expect(
      screen.getByText(
        'Every mapped cell in the file is written, including over reviewed translations.',
      ),
    ).toBeInTheDocument();
  });

  it('states the consequence its project settings actually make true', async () => {
    renderImport();
    await dropCsv();

    // `autoRetranslateOutdated` is off in this fixture, so the artboard's promise
    // of a re-run would be false. An import obeys the setting and never
    // overrides it (decided 2026-09-10), so the screen says what it will really
    // do and links to the switch instead of offering to flip it here.
    const link = await screen.findByRole('link', { name: 'Settings' });
    expect(link).toHaveAttribute('href', `/p/${PROJECT_ID}/settings`);
    // Read off the link's own parent, so a sentence that lost its link would
    // fail rather than pass on a stray paragraph somewhere else on the screen.
    expect(link.parentElement).toHaveTextContent(
      '2 translations will be marked outdated. Automatic re-translation is off — turn it on in Settings.',
    );

    // No checkbox: the screen states the setting, it does not offer to override
    // it for this one import.
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('names the reviewed cells its own source edit exposed, in the preview', async () => {
    renderImport();
    // One row that changes the source AND supplies the Turkish. `app.paywall.cta`
    // stores a REVIEWED Turkish, which the source edit outdates before the
    // Turkish cell is read — so `Keep reviewed` writes over it.
    await dropCsv(
      new File(
        ['Key,English,Turkish\napp.paywall.cta,Start your free trial,Ücretsiz denemeye başla\n'],
        'same_row.csv',
        { type: 'text/csv' },
      ),
    );

    expect(await screen.findByText('2 changed')).toBeInTheDocument();
    expect(screen.getByText('1 overwritten (source changed in the same row)')).toBeInTheDocument();
  });

  it('promises the re-run only when the project asks for it, and passes the flag on', async () => {
    renderImport(projectFixture({ autoRetranslateOutdated: true }));
    await dropCsv();

    expect(
      await screen.findByText(
        '1 changed English source string will re-run machine translation in the other 2 locales.',
      ),
    ).toBeInTheDocument();
    // With the setting on the artboard's line is literally true, so there is
    // nothing to point at: the Settings link belongs to the other branch only.
    expect(screen.queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument();

    await userEvent.click(await screen.findByRole('button', { name: 'Import 4 changes' }));
    await screen.findByText('Imported 3 keys — 1 created, 2 updated.');

    // The flag reaches `commitImportPlan`, not just the sentence: with it on,
    // the two cells the changed source outdated are counted alongside the one
    // empty Arabic cell of the new key, and nothing is held back.
    expect(
      await screen.findByText(
        '3 cells in 2 locales are queued for auto translation. It starts on the next scheduled run.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/not waiting for a re-run/)).not.toBeInTheDocument();

    // THE HALF THAT USED TO BE MISSING. The sentence above claimed work was
    // waiting while `commitImportPlan` had written nothing to `mtQueue` -- it
    // cannot, the rules deny every client write to it -- so the screen printed a
    // number and queued nothing. Asserting the payload, not the sentence, is
    // what tells those two states apart.
    expect(callable.httpsCallable).toHaveBeenCalledWith(
      { __handle: 'import-test' },
      'enqueueMachineTranslation',
      { timeout: 310_000 },
    );
    const [payload] = callable.call.mock.calls.at(-1) as [
      { projectId: string; cells: { keyId: string; locale: string; reason: string }[] },
    ];
    expect(payload.cells).toHaveLength(3);
    // The three cells NAMED, not just counted: a payload of the right length
    // built from the wrong keys or the wrong reasons would sail past a count.
    expect(
      payload.cells.map((cell) => `${cell.keyId}:${cell.locale}:${cell.reason}`).sort(),
    ).toEqual(EXPECTED_ENQUEUED_CELLS);
  });

  it('commits exactly the plan the preview displayed', async () => {
    renderImport();
    await dropCsv();

    const button = await screen.findByRole('button', { name: 'Import 4 changes' });
    await userEvent.click(button);

    await screen.findByText('Imported 3 keys — 1 created, 2 updated.');

    // One batch: three keys, well under the 249 a chunk holds.
    expect(batches).toHaveLength(1);

    // The new key, written with `set` — the two cells the preview called `added`,
    // under the imported status the Rules step defaults to.
    const created = writtenKey('app.stats.title');
    expect(created).toMatchObject({
      name: 'app.stats.title',
      description: 'Stats screen title',
      translations: { en: 'Statistics', tr: 'İstatistikler', ar: '' },
      status: { en: 'source', tr: 'reviewed', ar: 'empty' },
      dirty: true,
      updatedBy: UID,
    });

    // The changed Turkish cell — the same text the preview printed, warning and
    // all: a placeholder mismatch warns and still imports.
    expect(writtenKey('app.home.greeting')).toMatchObject({
      translations: { tr: 'Günaydın {isim}' },
      status: { tr: 'reviewed' },
    });

    // The changed source string: its targets go outdated, the blank Turkish cell
    // is left alone rather than cleared, and only a source change moves
    // `sourceUpdatedAt`.
    const edited = writtenKey('app.home.title');
    expect(edited).toMatchObject({
      translations: { en: 'Today, again', tr: 'Bugün' },
      status: { en: 'source', tr: 'outdated', ar: 'outdated' },
      sourceUpdatedAt: '<serverTimestamp>',
    });

    // The key the preview said was skipped is not a write at all.
    expect(writtenKey('app.paywall.cta')).toBeUndefined();

    // And the project document moved by exactly the one key that was created.
    const projectWrite = batches[0]?.updates.find((entry) => refId(entry.ref) === PROJECT_ID);
    expect(projectWrite?.data).toMatchObject({ keyCount: { increment: 1 }, draftDirty: true });

    // This project has automatic re-translation off, so only the new key's empty
    // Arabic cell is owed a translation, and the two cells the changed source
    // string outdated are reported as held back rather than silently dropped.
    expect(
      await screen.findByText(
        '1 cell in 1 locale is queued for auto translation. It starts on the next scheduled run.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        '2 cells this import made outdated are not waiting for a re-run: this project has automatic re-translation off.',
      ),
    ).toBeInTheDocument();
  });

  it('writes nothing until the button is pressed', async () => {
    renderImport();
    await dropCsv();
    await screen.findByRole('button', { name: 'Import 4 changes' });

    // Reading, mapping and previewing a file are the whole point of the screen
    // being a preview: `Nothing is written until you confirm` has to be true.
    expect(mocks.writeBatch).not.toHaveBeenCalled();
  });

  it('refuses to preview a mapping that cannot be imported', async () => {
    renderImport();
    await dropCsv();
    await screen.findByRole('button', { name: 'Import 4 changes' });

    const keyRow = tableRow('Column mapping', 'Key');
    await userEvent.selectOptions(within(keyRow).getByRole('combobox'), 'ignore');

    expect(
      screen.getByText('No column is mapped to Key. Pick the column that holds the key names.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Changes by locale' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Import/ })).not.toBeInTheDocument();
  });

  it('reads an ARB as a one-locale grid, and says where the locale came from', async () => {
    renderImport();
    // `@@locale` and a `@key` description block: the two things that make an ARB
    // an ARB rather than JSON, and the two things the grid has to carry over.
    const arb = JSON.stringify({
      '@@locale': 'tr',
      'app.home.greeting': 'Günaydın, {name}!',
      '@app.home.greeting': { description: 'Karşılama' },
    });
    await dropCsv(new File([arb], 'app_export.arb', { type: 'application/json' }));

    expect(screen.getByText(/Detected format:/)).toHaveTextContent(
      "ARB · 3 columns · 1 row · locale tr, from the file's @@locale header",
    );

    // `gridFromEntries` gives the file a Key column, a Description column and one
    // locale column named by the detected locale, so the same mapping table works.
    expect(within(tableRow('Column mapping', 'tr')).getByRole('combobox')).toHaveValue('locale:tr');
    expect(within(tableRow('Column mapping', 'Description')).getByRole('combobox')).toHaveValue(
      'description',
    );

    expect(await screen.findByText('1 changed')).toBeInTheDocument();
    // A description change produces a write but moves no counter of its own, so
    // the screen counts it off the plan's writes. Backlog: "A description-only
    // change is invisible in the totals".
    expect(screen.getByText('1 key gets a new description from this file.')).toBeInTheDocument();
    await screen.findByRole('button', { name: 'Import 1 change' });
  });

  it('asks for the locale when the file does not say, and previews once told', async () => {
    renderImport();
    const nested = JSON.stringify({ app: { home: { greeting: 'Günaydın, {name}!' } } });
    await dropCsv(new File([nested], 'strings.json', { type: 'application/json' }));

    // Nothing in `strings.json` names a language, and guessing one would import a
    // whole file into the wrong locale. The panel says so instead.
    expect(screen.getByText(/Detected format:/)).toHaveTextContent(
      'JSON · 2 columns · 1 row · the locale of this file could not be read from it — choose it below',
    );
    expect(screen.getByText(/Detected format:/)).toHaveTextContent(
      'headers are not locale codes — map them below',
    );
    expect(
      screen.getByText(
        'No column is mapped to a locale. Pick at least one locale column to import.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Import/ })).not.toBeInTheDocument();

    // Choosing the locale by hand is the whole point of the unmapped column.
    await userEvent.selectOptions(
      within(tableRow('Column mapping', 'Translation')).getByRole('combobox'),
      'locale:tr',
    );

    expect(await screen.findByText('1 changed')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Import 1 change' })).toBeEnabled();
  });

  it('says what it could not read, and reads nothing', async () => {
    renderImport();
    await userEvent.upload(
      screen.getByLabelText('Choose a file'),
      // A `.json` the picker accepts and the parser cannot identify — a `.txt`
      // would prove nothing here, because the input's `accept` list rejects it
      // before the screen ever sees it.
      new File(['not a translation file at all'], 'broken.json', { type: 'application/json' }),
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'broken.json is not a JSON, ARB, CSV, XLSX or XLIFF file the panel can read.',
      );
    });
    expect(screen.queryByRole('table', { name: 'Column mapping' })).not.toBeInTheDocument();
  });
});
