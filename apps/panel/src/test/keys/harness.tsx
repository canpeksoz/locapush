import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderResult } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, type Mock } from 'vitest';
import type { KeyType, Placeholder, ProjectDoc, TranslationStatus } from '@locapush/shared';
import { AuthContext, type AuthValue } from '@/auth/auth-context';
import { ProjectContext, type ProjectValue } from '@/project/project-context';
import { KeysScreen } from '@/routes/keys/KeysScreen';

/** The uid every write in these tests should be attributed to. */
export const TEST_UID = 'editor-uid';

const ZERO_TIME = { seconds: 0, nanoseconds: 0 };

/**
 * A project with an LTR and an RTL target, plus a third target the picker can
 * reach, so "one column" and "two columns" are both reachable from one fixture.
 */
export function projectFixture(overrides: Partial<ProjectDoc> = {}): ProjectDoc {
  return {
    name: 'Loop — Habit Tracker',
    platform: 'flutter',
    sourceLocale: 'en',
    locales: ['tr', 'ar', 'de'],
    rtlLocales: ['ar'],
    memberUids: [TEST_UID],
    keyCount: 0,
    publishedVersion: 14,
    draftDirty: false,
    autoRetranslateOutdated: false,
    mtModel: 'claude-sonnet-5',
    createdAt: ZERO_TIME,
    updatedAt: ZERO_TIME,
    ...overrides,
  };
}

export interface KeyFixture {
  name: string;
  description?: string;
  tags?: string[];
  /** `plural` is what puts the drawer's six CLDR slots on screen. */
  type?: KeyType;
  placeholders?: Placeholder[];
  en: string;
  tr: string;
  trStatus: TranslationStatus;
  ar: string;
  arStatus: TranslationStatus;
  de?: string;
  deStatus?: TranslationStatus;
  /**
   * `KeyDoc.mtUnroutable` — locale to the reason no engine could translate it.
   *
   * The worker writes it when a queue cell is given the terminal `unroutable`
   * state, and it is the ONLY thing about that state a browser can see:
   * `firestore.rules` denies clients every read of `mtQueue`.
   */
  mtUnroutable?: Record<string, string>;
  /** `KeyDoc.mtFailed` — locale to the reason the worker gave up on that cell. */
  mtFailed?: Record<string, string>;
}

/** One Firestore document as the SDK hands it over, from a compact fixture row. */
export function keyDocData(fixture: KeyFixture): Record<string, unknown> {
  return {
    name: fixture.name,
    namespace: fixture.name.split('.')[0],
    description: fixture.description ?? '',
    tags: fixture.tags ?? [],
    type: fixture.type ?? 'text',
    placeholders: fixture.placeholders ?? [],
    translations: {
      en: fixture.en,
      tr: fixture.tr,
      ar: fixture.ar,
      de: fixture.de ?? '',
    },
    status: {
      en: 'source',
      tr: fixture.trStatus,
      ar: fixture.arStatus,
      de: fixture.deStatus ?? 'empty',
    },
    sourceUpdatedAt: ZERO_TIME,
    updatedAt: ZERO_TIME,
    dirty: false,
    updatedBy: TEST_UID,
    // Omitted rather than written empty when the fixture says nothing, because
    // an absent field is what a key the worker has never refused looks like.
    ...(fixture.mtUnroutable === undefined ? {} : { mtUnroutable: fixture.mtUnroutable }),
    ...(fixture.mtFailed === undefined ? {} : { mtFailed: fixture.mtFailed }),
  };
}

/**
 * The eight rows of the design's `2a` artboard, statuses and all, so the tests
 * assert against the content the screen was designed for rather than a set
 * invented to make a number come out right.
 */
export const DESIGN_KEYS: KeyFixture[] = [
  {
    name: 'app.home.title',
    description: 'Home screen large title',
    tags: ['home'],
    en: 'Today',
    tr: 'Bugün',
    trStatus: 'reviewed',
    ar: 'اليوم',
    arStatus: 'reviewed',
  },
  {
    name: 'app.home.empty_state',
    description: 'Empty state when no habits exist',
    tags: ['home'],
    en: 'No habits yet. Create your first one.',
    tr: 'Henüz alışkanlık yok.',
    trStatus: 'outdated',
    ar: 'لا توجد عادات بعد.',
    arStatus: 'outdated',
  },
  {
    name: 'app.home.streak_count',
    description: 'Streak counter, plural',
    tags: ['home'],
    en: '{count} day streak',
    tr: '{count} günlük seri',
    trStatus: 'reviewed',
    ar: 'سلسلة من {count} أيام',
    arStatus: 'machine',
  },
  {
    name: 'app.paywall.cta',
    description: 'Primary paywall button',
    tags: ['paywall'],
    en: 'Start free trial',
    tr: 'Ücretsizce deneyin',
    trStatus: 'outdated',
    ar: 'ابدأ التجربة المجانية',
    arStatus: 'reviewed',
  },
  {
    name: 'app.settings.reminders',
    description: 'Settings row label',
    tags: ['settings'],
    en: 'Reminders',
    tr: 'Hatırlatıcılar',
    trStatus: 'reviewed',
    ar: 'التذكيرات',
    arStatus: 'reviewed',
  },
  {
    name: 'app.stats.completion_rate',
    description: 'Stats card label',
    tags: ['stats'],
    en: '{rate}% completion',
    tr: '%{rate} tamamlama',
    trStatus: 'outdated',
    ar: '',
    arStatus: 'empty',
  },
  {
    name: 'common.errors.network',
    description: 'Generic network failure toast',
    tags: ['errors'],
    en: 'Something went wrong. Check your connection.',
    tr: 'Bir şeyler ters gitti.',
    trStatus: 'machine',
    ar: '',
    arStatus: 'empty',
  },
  {
    name: 'screens.onboarding.card1.title',
    description: 'Onboarding, first card',
    tags: ['onboarding'],
    en: 'Build habits that stick',
    tr: 'Kalıcı alışkanlıklar edinin',
    trStatus: 'reviewed',
    ar: 'اكتسب عادات تدوم',
    arStatus: 'reviewed',
  },
];

/**
 * `app.home.streak_count` as `1c` draws it: a plural key whose source and Turkish
 * strings are one-argument ICU plurals, and whose Arabic cell is still a hole.
 *
 * It is a fixture of its own rather than an edit to {@link DESIGN_KEYS} because
 * the grid tests assert against the plain-text version of this row.
 */
export const PLURAL_DESIGN_KEY: KeyFixture = {
  name: 'app.home.streak_count',
  description: 'Streak counter on home screen. Shown under the habit card.',
  tags: ['home', 'plurals'],
  type: 'plural',
  placeholders: [{ name: 'count', type: 'int' }],
  en: '{count, plural, one{{count} day streak} other{{count} day streak}}',
  tr: '{count, plural, one{{count} günlük seri} other{{count} günlük seri}}',
  trStatus: 'reviewed',
  ar: '',
  arStatus: 'empty',
};

/**
 * The Firestore surface the keys screen touches.
 *
 * Each test file creates its own set inside `vi.hoisted` and passes it here.
 * The mocks cannot live in this module: `vi.mock` factories are hoisted above
 * every import, so a mock object built by an imported helper is not guaranteed
 * to exist when the factory runs. Duplicating six lines per file is the price
 * of the mock actually being installed.
 */
export interface FirestoreMocks {
  getDocs: Mock;
  /**
   * The keys grid's live listener. `useKeys` opens one on mount, so a file that
   * renders the screen without this mock installed dies on
   * `onSnapshot is not a function` before it renders a row.
   */
  onSnapshot: Mock;
  collection: Mock;
  doc: Mock;
  orderBy: Mock;
  query: Mock;
  limit: Mock;
  serverTimestamp: Mock;
  increment: Mock;
  /**
   * Optional, because exactly one write in this panel uses it: `writeAddTag`.
   *
   * A file that does not install it still runs — an unmocked export is
   * `undefined`, not an error — and would only fail if it reached the tagging
   * path, which is why the bulk file installs it and the other nine do not.
   */
  arrayUnion?: Mock;
  runTransaction: Mock;
  writeBatch: Mock;
  batchUpdate: Mock;
  batchSet: Mock;
  batchDelete: Mock;
  batchCommit: Mock;
}

/** `docs` as `getDocs` returns them, with the key name as the document id. */
export function snapshotOf(fixtures: readonly KeyFixture[]): {
  docs: { id: string; data: () => unknown }[];
} {
  return {
    docs: fixtures.map((fixture) => ({
      id: fixture.name,
      data: () => keyDocData(fixture),
    })),
  };
}

/**
 * jsdom has no layout, so a virtualiser measures every element as 0px and
 * paints nothing at all.
 *
 * TanStack Virtual reads `offsetHeight` — both for the scroll container's
 * viewport and for each row's measured height — and jsdom returns 0 for it, not
 * `getBoundingClientRect`. Stubbing the wrong one of those two leaves the grid
 * silently empty while the test still "passes" its render, which is exactly why
 * every test file here also counts its rows.
 */
const ROW_HEIGHT = 52;
const VIEWPORT_HEIGHT = 900;
const VIEWPORT_WIDTH = 1440;

let originalOffsetHeight: PropertyDescriptor | undefined;
let originalOffsetWidth: PropertyDescriptor | undefined;

export function stubLayout(): void {
  originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      // A row carries `data-index`; anything else is treated as the viewport.
      return this.getAttribute('data-index') === null ? VIEWPORT_HEIGHT : ROW_HEIGHT;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get: () => VIEWPORT_WIDTH,
  });
}

export function restoreLayout(): void {
  if (originalOffsetHeight !== undefined) {
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
  }
  if (originalOffsetWidth !== undefined) {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth);
  }
}

/** How many rows the stubbed viewport can hold; the scale test measures against it. */
export const VIEWPORT_ROW_CAPACITY = Math.ceil(VIEWPORT_HEIGHT / ROW_HEIGHT);

/** Wire the layout stubs and reset every mock, for a whole test file. */
export function useKeysHarness(mocks: FirestoreMocks): void {
  beforeEach(() => {
    stubLayout();
    const everyMock: Mock[] = [
      mocks.getDocs,
      mocks.onSnapshot,
      mocks.collection,
      mocks.doc,
      mocks.orderBy,
      mocks.query,
      mocks.limit,
      mocks.serverTimestamp,
      mocks.increment,
      ...(mocks.arrayUnion === undefined ? [] : [mocks.arrayUnion]),
      mocks.runTransaction,
      mocks.writeBatch,
      mocks.batchUpdate,
      mocks.batchSet,
      mocks.batchDelete,
      mocks.batchCommit,
    ];
    for (const mock of everyMock) mock.mockReset();
    /**
     * A listener that never fires, returning its unsubscribe.
     *
     * That is the honest default for jsdom: there is no emulator behind these
     * tests, so a real listener would have nothing to deliver, and the screen's
     * data must keep arriving through `getDocs` exactly as it did before the
     * listener existed. A test that wants a snapshot DELIVERED overrides this —
     * see `deliverSnapshot` in `grid.test.tsx`, which is also the control
     * proving this default is not just silently swallowing the subscription.
     */
    mocks.onSnapshot.mockImplementation(() => () => undefined);
    mocks.collection.mockImplementation((...path: unknown[]) => ({ path }));
    mocks.doc.mockImplementation((...path: unknown[]) => ({ path }));
    mocks.orderBy.mockImplementation((...args: unknown[]) => ({ orderBy: args }));
    mocks.query.mockImplementation((...args: unknown[]) => ({ query: args }));
    mocks.limit.mockImplementation((count: unknown) => ({ limit: count }));
    mocks.serverTimestamp.mockImplementation(() => '<serverTimestamp>');
    // `increment(n)` is a sentinel the server resolves, so the mock keeps it
    // legible: a test asserts `{ increment: -3 }`, not an opaque object.
    mocks.increment.mockImplementation((by: unknown) => ({ increment: by }));
    // The same trick for the same reason: `arrayUnion(tag)` is a sentinel the
    // server resolves, so a test asserts `{ arrayUnion: 'home' }` rather than an
    // opaque object -- and asserting the SENTINEL is what proves the write asked
    // the server to merge instead of sending a whole array it had read.
    mocks.arrayUnion?.mockImplementation((value: unknown) => ({ arrayUnion: value }));
    mocks.batchCommit.mockResolvedValue(undefined);
    mocks.writeBatch.mockImplementation(() => ({
      update: mocks.batchUpdate,
      set: mocks.batchSet,
      delete: mocks.batchDelete,
      commit: mocks.batchCommit,
    }));
  });

  afterEach(() => {
    restoreLayout();
  });
}

const signedIn = {
  user: { uid: TEST_UID },
  status: 'signed-in',
  message: null,
  signIn: async () => {},
  signOut: async () => {},
} as unknown as AuthValue;

export interface RenderKeysOptions {
  project?: ProjectDoc;
  visibleLocales?: string[];
  onVisibleLocalesChange?: (locales: string[]) => void;
  /**
   * A client to share across two mounts.
   *
   * Only `live.test.tsx` passes one, and only to ask the question a fresh client
   * cannot: does re-entering the Keys tab re-read the collection? Every other
   * test wants the isolation a new client gives it.
   */
  queryClient?: QueryClient;
}

export function renderKeys(options: RenderKeysOptions = {}): RenderResult {
  const project = options.project ?? projectFixture();
  const value: ProjectValue = {
    projectId: 'prj_8f2k1',
    project,
    visibleLocales: options.visibleLocales ?? ['tr', 'ar'],
    setVisibleLocales: options.onVisibleLocalesChange ?? (() => {}),
  };
  const queryClient =
    options.queryClient ??
    new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
  // A router, because the empty state's `Import a file` is a real link to the
  // Import tab. Rendering a `Link` outside a router throws, and the throw
  // arrives as an unhandled error rather than a failed assertion.
  return render(
    <MemoryRouter initialEntries={[`/p/${value.projectId}/keys`]}>
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={signedIn}>
          <ProjectContext.Provider value={value}>
            <KeysScreen />
          </ProjectContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}
