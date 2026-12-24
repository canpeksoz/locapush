/**
 * The type a new key gets, through BOTH paths that create one.
 *
 * A4's decision was "do it once": one shared inference, called from the manual create and from the
 * import, because detecting a plural in one lane and not the other is the state that produces bug
 * reports nobody can reproduce. The test that proves it is therefore not "each path calls
 * `inferKeyType`" — that is a claim about the code — but this one: the same list of source strings
 * driven through `writeCreateKey` and through `commitImportPlan`, with the two documents' `type`
 * fields compared to each other.
 *
 * Firestore is mocked the way `import/commit.test.ts` mocks it: `doc` and `collection` return
 * their own argument list, and the batch and the transaction record what was written.
 */

import type { Firestore } from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { inferKeyType, type KeyType } from '@locapush/shared';
import { writeCreateKey } from '@/lib/keys';
import { buildImportPlan } from '@/lib/import/diff';
import { commitImportPlan } from '@/lib/import/commit';
import type { MappingEntry, ImportProject } from '@/lib/import/mapping';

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
 * The database these paths are given. `lib/` takes it as a parameter now, so it
 * travels in as an argument rather than through a module mock — the `doc` and
 * `collection` mocks below record it as the head of the path they were called
 * with, exactly as the real SDK receives it.
 */
const DB = {} as unknown as Firestore;

vi.mock('firebase/firestore', () => ({
  collection: mocks.collection,
  doc: mocks.doc,
  getDocs: mocks.getDocs,
  increment: mocks.increment,
  limit: mocks.limit,
  orderBy: mocks.orderBy,
  query: mocks.query,
  runTransaction: mocks.runTransaction,
  serverTimestamp: mocks.serverTimestamp,
  writeBatch: mocks.writeBatch,
}));

const PROJECT_ID = 'prj_8f2k1';
const UID = 'editor-uid';
const PROJECT: ImportProject = { sourceLocale: 'en', locales: ['tr'] };

/** Every document `set` in this run, in order, with the path it was written to. */
let sets: { path: unknown[]; data: Record<string, unknown> }[] = [];

function pathOf(ref: unknown): unknown[] {
  return (ref as { path?: unknown[] }).path ?? [];
}

/** The key document written under this name, whichever path wrote it. */
function keyDocument(keyName: string): Record<string, unknown> | undefined {
  return sets.find((entry) => entry.path[3] === 'keys' && entry.path[4] === keyName)?.data;
}

beforeEach(() => {
  sets = [];
  // Listed rather than iterated over `Object.values`: `Mock` widens to `any` there, and an untyped
  // reset loop silently survives a mock being renamed. Same reason as `import/commit.test.ts`.
  const everyMock: Mock[] = [
    mocks.collection,
    mocks.doc,
    mocks.getDocs,
    mocks.increment,
    mocks.limit,
    mocks.orderBy,
    mocks.query,
    mocks.runTransaction,
    mocks.serverTimestamp,
    mocks.writeBatch,
  ];
  for (const mock of everyMock) mock.mockReset();

  mocks.collection.mockImplementation((...path: unknown[]) => ({ path }));
  mocks.doc.mockImplementation((...path: unknown[]) => ({ path }));
  mocks.serverTimestamp.mockImplementation(() => '<serverTimestamp>');
  mocks.increment.mockImplementation((by: unknown) => ({ increment: by }));
  // No key exists yet, for either path: the import re-reads the key set, and the manual create
  // reads the one document it is about to write.
  mocks.getDocs.mockResolvedValue({ docs: [] });
  mocks.runTransaction.mockImplementation(
    (_db: unknown, body: (transaction: unknown) => Promise<void>) =>
      body({
        get: () => Promise.resolve({ exists: () => false }),
        set: (ref: unknown, data: Record<string, unknown>) =>
          sets.push({ path: pathOf(ref), data }),
        update: () => undefined,
      }),
  );
  mocks.writeBatch.mockImplementation(() => ({
    set: (ref: unknown, data: Record<string, unknown>) => sets.push({ path: pathOf(ref), data }),
    update: () => undefined,
    delete: () => undefined,
    commit: () => Promise.resolve(),
  }));
});

/**
 * The strings both paths are driven with.
 *
 * `expected` is written out rather than computed, so this list is a statement about the product
 * and not a restatement of the implementation: if `inferKeyType` changes its mind about one of
 * these, the fixture has to be edited by a human who meant to.
 */
const SOURCES: { name: string; source: string; expected: KeyType }[] = [
  {
    name: 'app.cart.items',
    source: '{count, plural, one{1 item} other{# items}}',
    expected: 'plural',
  },
  {
    name: 'app.home.streak',
    source: '{count, plural, one{{count} day streak} other{{count} day streak}}',
    expected: 'plural',
  },
  { name: 'app.home.title', source: 'Today', expected: 'text' },
  { name: 'app.home.greeting', source: 'Hi {name}', expected: 'text' },
  { name: 'app.home.count', source: '{count}', expected: 'text' },
  // Outside the one-level subset the plural editor can render, so outside the type — the editor
  // would show it raw and refuse to touch it, leaving no way to edit it at all.
  {
    name: 'app.cart.summary',
    source: 'You have {count, plural, one{1 item} other{# items}} in your cart',
    expected: 'text',
  },
  {
    name: 'app.profile.pronoun',
    source: '{gender, select, male{he} female{she} other{they}}',
    expected: 'text',
  },
];

const MAPPING: MappingEntry[] = [
  { index: 0, header: 'Key', sampleValue: '', target: { kind: 'key' }, badge: 'auto' },
  {
    index: 1,
    header: 'en',
    sampleValue: '',
    target: { kind: 'locale', locale: 'en' },
    badge: 'mapped',
  },
];

/** The new-key row, one key at a time, exactly as `NewKeyRow` calls it. */
async function typeFromManualCreate(name: string, source: string): Promise<unknown> {
  await writeCreateKey(DB, {
    projectId: PROJECT_ID,
    name,
    description: '',
    tags: [],
    sourceText: source,
    sourceLocale: PROJECT.sourceLocale,
    locales: PROJECT.locales,
    uid: UID,
  });
  return keyDocument(name)?.type;
}

/** The same strings as one imported file, which creates all of them in one commit. */
async function typesFromImport(): Promise<Map<string, unknown>> {
  const grid = [['Key', 'en'], ...SOURCES.map((fixture) => [fixture.name, fixture.source])];
  const plan = buildImportPlan({
    rows: grid,
    mapping: MAPPING,
    project: PROJECT,
    existingKeys: [],
    conflictRule: 'keep_reviewed',
    importedStatus: 'reviewed',
  });
  // Liveness control: an import that created nothing would make every comparison below vacuous.
  expect(plan.newKeyCount).toBe(SOURCES.length);

  const result = await commitImportPlan(DB, {
    projectId: PROJECT_ID,
    plan,
    project: PROJECT,
    uid: UID,
    autoRetranslateOutdated: false,
  });
  expect(result.created).toBe(SOURCES.length);

  return new Map(SOURCES.map((fixture) => [fixture.name, keyDocument(fixture.name)?.type]));
}

describe('the type a new key is created with', () => {
  it('is the same through the new-key row and through an import', async () => {
    const imported = await typesFromImport();
    sets = [];

    for (const fixture of SOURCES) {
      const manual = await typeFromManualCreate(fixture.name, fixture.source);
      expect(manual, `manual create: ${fixture.source}`).toBe(fixture.expected);
      expect(imported.get(fixture.name), `import: ${fixture.source}`).toBe(fixture.expected);
      // The comparison A4 is actually about: whichever answer the shared function gives, the two
      // lanes give the same one.
      expect(manual, `paths disagree on: ${fixture.source}`).toBe(imported.get(fixture.name));
    }
  });

  it('is the shared inference’s answer, not a second opinion held by either lane', () => {
    for (const fixture of SOURCES) {
      expect(inferKeyType(fixture.source), fixture.source).toBe(fixture.expected);
    }
  });

  it('covers both answers, so agreement is not agreement on one value', () => {
    // A pair of lanes that both hardcoded `text` would pass the test above for a fixture list that
    // held no plurals. This is what stops that.
    expect(SOURCES.filter((fixture) => fixture.expected === 'plural').length).toBeGreaterThan(0);
    expect(SOURCES.filter((fixture) => fixture.expected === 'text').length).toBeGreaterThan(0);
  });
});
