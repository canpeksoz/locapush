/**
 * The Publish screen, mounted the way the app mounts it, with Firestore and the
 * Functions client mocked at the module boundary.
 *
 * WHAT THIS HARNESS IS FOR. Everything under the publish callables — the bundle
 * builder, the diff, the dirty recomputation, the membership check — is already
 * tested inside `functions/` and against the emulators, and none of it is
 * re-proved here. What these suites prove is the thing that has been missing
 * TWELVE times in this repo's history: that the two finished halves meet. That
 * a person can reach the screen, see numbers computed from real documents, press
 * a button, and have `publishRelease` in `europe-west1` invoked with the payload
 * the screen was displaying.
 *
 * Firestore is mocked exactly as `test/import/import-screen.test.tsx` mocks it —
 * `collection()` returns a path so `getDocs` can answer per collection, and
 * `onSnapshot` never fires, so the screen's data arrives through `getDocs`. The
 * callable is mocked at `firebase/functions`, which is also why nothing here
 * asserts with `instanceof FunctionsError`: a mocked module has no such class,
 * and `describeCallableError` reads the `code` string for exactly that reason.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderResult } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, vi, type Mock } from 'vitest';
import type { ProjectDoc, TranslationStatus } from '@locapush/shared';
import { ProjectContext, type ProjectValue } from '@/project/project-context';
import { PublishScreen } from '@/routes/publish/PublishScreen';

export const TEST_UID = 'editor-uid';
export const PROJECT_ID = 'prj_8f2k1';
const ZERO_TIME = { seconds: 0, nanoseconds: 0 };

interface PublishMocks {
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
  httpsCallable: Mock;
}

const hoistedMocks = vi.hoisted(() => ({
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
  httpsCallable: vi.fn(),
}));

/**
 * The hoisted mocks, re-exported through a plain binding.
 *
 * `vi.hoisted`'s own binding cannot be exported — the transform lifts it above
 * the module's exports — so this is a copy of the same `vi.fn` references. It is
 * also why every suite in this directory imports `./harness` FIRST: `vi.mock` is
 * hoisted within THIS file, so the mock registrations only beat the real modules
 * into the graph if this module is the first thing a test file imports.
 */
export const mocks: PublishMocks = { ...hoistedMocks };

vi.mock('@/lib/firebase', () => ({
  app: {},
  auth: {},
  db: {},
  storage: {},
  functions: { __handle: 'functions' },
  FUNCTIONS_REGION: 'europe-west1',
}));

vi.mock('firebase/firestore', () => ({
  collection: hoistedMocks.collection,
  doc: hoistedMocks.doc,
  getDocs: hoistedMocks.getDocs,
  increment: hoistedMocks.increment,
  // `useKeys` opens a listener on mount; it never fires here, so every number on
  // screen came from the `getDocs` fixtures below.
  onSnapshot: () => () => undefined,
  limit: hoistedMocks.limit,
  orderBy: hoistedMocks.orderBy,
  query: hoistedMocks.query,
  runTransaction: hoistedMocks.runTransaction,
  serverTimestamp: hoistedMocks.serverTimestamp,
  writeBatch: hoistedMocks.writeBatch,
}));

vi.mock('firebase/functions', () => ({ httpsCallable: hoistedMocks.httpsCallable }));

export function projectFixture(overrides: Partial<ProjectDoc> = {}): ProjectDoc {
  return {
    name: 'Loop — Habit Tracker',
    platform: 'flutter',
    sourceLocale: 'en',
    locales: ['tr', 'ar', 'de'],
    rtlLocales: ['ar'],
    memberUids: [TEST_UID],
    keyCount: 4,
    publishedVersion: 14,
    draftDirty: true,
    autoRetranslateOutdated: false,
    mtModel: 'claude-sonnet-5',
    createdAt: ZERO_TIME,
    updatedAt: ZERO_TIME,
    ...overrides,
  };
}

export interface KeyFixture {
  name: string;
  dirty: boolean;
  /** Target statuses; a locale left out is a locale the key does not carry at all. */
  status: Partial<Record<string, TranslationStatus>>;
  /**
   * Target strings, for a test that needs a cell the derived ones cannot make.
   *
   * Merged OVER the derived map, so `{ tr: '' }` beside a `reviewed` status is
   * how a test builds the malformed cell the publisher refuses. Nothing here
   * needs it to build a well-formed key.
   */
  translations?: Record<string, string>;
}

/**
 * A fixture's stored strings: one per target the fixture gives a shipping status.
 *
 * EVERY TARGET WITH A NON-EMPTY STATUS USED TO HAVE NO STRING AT ALL -- the map
 * was `{ en: 'source text' }` and nothing else, however many `reviewed` targets
 * the fixture declared. That is precisely the malformed shape the publisher
 * refuses (`shipsString` in `@locapush/shared`: a blank string under a non-empty
 * status renders a blank box, so the key is omitted), so every fixture here was
 * a key that publishes NOTHING while the suite treated it as fully translated.
 * Nothing was asserting on the strings, so nothing was red; what it cost was the
 * ability to assert on them at all -- a screen that read `translations` could
 * not be tested against these documents without every number coming out zero.
 *
 * An `empty` status keeps its blank string, which is the well-formed shape for
 * an untranslated cell and what `addLocales` writes.
 */
function fixtureTranslations(fixture: KeyFixture): Record<string, string> {
  const translations: Record<string, string> = { en: 'source text' };
  for (const [locale, status] of Object.entries(fixture.status)) {
    translations[locale] = status === undefined || status === 'empty' ? '' : `${locale} text`;
  }
  return { ...translations, ...fixture.translations };
}

function keyDocData(fixture: KeyFixture): Record<string, unknown> {
  return {
    name: fixture.name,
    namespace: fixture.name.split('.')[0],
    description: '',
    tags: [],
    type: 'text',
    placeholders: [],
    translations: fixtureTranslations(fixture),
    status: { en: 'source', ...fixture.status },
    sourceUpdatedAt: ZERO_TIME,
    updatedAt: ZERO_TIME,
    dirty: fixture.dirty,
    updatedBy: TEST_UID,
  };
}

export interface ReleaseFixture {
  version: number;
  publishedAt?: Date;
  note?: string;
  keyCount?: number;
  rolledBackTo?: number;
}

function releaseDocData(fixture: ReleaseFixture): Record<string, unknown> {
  const at = fixture.publishedAt ?? new Date('2026-09-02T09:00:00Z');
  return {
    version: fixture.version,
    publishedAt: { seconds: Math.floor(at.getTime() / 1000), nanoseconds: 0 },
    publishedBy: TEST_UID,
    keyCount: fixture.keyCount ?? 1284,
    locales: ['en', 'tr', 'ar', 'de'],
    diff: { added: 0, changed: 0, removed: 0 },
    coverage: {},
    ...(fixture.note === undefined ? {} : { note: fixture.note }),
    ...(fixture.rolledBackTo === undefined ? {} : { rolledBackTo: fixture.rolledBackTo }),
  };
}

/** A `QuerySnapshot` with only the two members the panel reads off one. */
function snapshotOf(docs: { id: string; data: Record<string, unknown> }[]): unknown {
  return { docs: docs.map((entry) => ({ id: entry.id, data: () => entry.data })) };
}

/** How many times `getDocs` has been asked for a given collection so far. */
export function readsOf(name: 'keys' | 'releases'): number {
  return mocks.getDocs.mock.calls.filter((call) => {
    const path = (call[0] as { path?: unknown[] } | undefined)?.path ?? [];
    return path[path.length - 1] === name;
  }).length;
}

export interface Fixtures {
  project?: Partial<ProjectDoc>;
  keys?: KeyFixture[];
  releases?: ReleaseFixture[];
  /**
   * Rejected by the mocked callable instead of resolving. Typed `Error` because
   * that is what the Functions client rejects with — a `FunctionsError`, which
   * is a `FirebaseError`, which is an `Error`.
   */
  callableError?: Error;
  /** Resolved by the mocked callable; the raw wire value, not a narrowed one. */
  callableResult?: unknown;
}

/** The mocked callable, so a test can read the name, the options and the payload it was given. */
let currentCallable: Mock = vi.fn();

/** The function `httpsCallable` last returned: what the button actually invoked. */
export function callable(): Mock {
  return currentCallable;
}

export function setUpPublishMocks(fixtures: Fixtures = {}): void {
  const keys = (fixtures.keys ?? []).map((fixture) => ({
    id: fixture.name,
    data: keyDocData(fixture),
  }));
  const releases = (fixtures.releases ?? []).map((fixture) => ({
    // The document id is the zero-padded version, exactly as `releaseDocId` writes it.
    id: String(fixture.version).padStart(6, '0'),
    data: releaseDocData(fixture),
  }));

  // `collection(db, 'projects', id, 'keys')` becomes its own path, which is all
  // `getDocs` needs to tell the two collections apart.
  mocks.collection.mockImplementation((...args: unknown[]) => ({ path: args.slice(1) }));
  mocks.query.mockImplementation((value: unknown) => value);
  mocks.getDocs.mockImplementation((ref: unknown) => {
    const path = (ref as { path?: unknown[] }).path ?? [];
    const last = path[path.length - 1];
    if (last === 'keys') return Promise.resolve(snapshotOf(keys));
    if (last === 'releases') return Promise.resolve(snapshotOf(releases));
    throw new Error(`No fixture for collection ${String(last)}`);
  });

  currentCallable = vi.fn(() => {
    if (fixtures.callableError !== undefined) return Promise.reject(fixtures.callableError);
    return Promise.resolve({ data: fixtures.callableResult ?? {} });
  });
  mocks.httpsCallable.mockImplementation(() => currentCallable);
}

export function renderPublishScreen(fixtures: Fixtures = {}): RenderResult {
  setUpPublishMocks(fixtures);

  const project = projectFixture(fixtures.project);
  const projectValue: ProjectValue = {
    projectId: PROJECT_ID,
    project,
    visibleLocales: project.locales.slice(0, 2),
    setVisibleLocales: () => undefined,
  };
  // No `AuthContext` here, and that is a fact about the screen rather than a
  // shortcut: publishing is authorised entirely by the callable's own membership
  // check on the verified Auth token, so the screen never reads a uid. If this
  // render ever starts throwing for a missing auth context, something on the
  // screen has started deciding permissions in the browser.

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/p/${PROJECT_ID}/publish`]}>
        <ProjectContext.Provider value={projectValue}>
          <PublishScreen />
        </ProjectContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});
