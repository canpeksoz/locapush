/**
 * The commit half of the import, measured without emulators.
 *
 * Firestore is mocked the way the keys-screen suite mocks it — `vi.mock` over
 * `firebase/firestore`, with `doc` and `collection` returning their own argument
 * list — but the batch mock here is per-call rather than shared, because the
 * whole point of the chunking is HOW MANY writes ended up in each individual
 * batch. A single shared `set` spy could not tell batch 1 from batch 21.
 *
 * What is NOT proven here: that these documents pass `firestore.rules`, and that
 * a real 500-write batch commits. Both need the emulator suite under
 * `src/lib/__integration__/`.
 */

import type { Firestore } from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { TranslationStatus } from '@locapush/shared';
import { MAX_BATCH_WRITES } from '@/lib/keys';
import {
  buildImportPlan,
  type ExistingKey,
  type ImportKeyWrite,
  type ImportPlan,
} from '@/lib/import/diff';
import type { MappingEntry, ImportProject } from '@/lib/import/mapping';
import {
  KEYS_PER_CHUNK,
  PROJECT_WRITES_PER_CHUNK,
  WRITES_PER_KEY,
  chunkImportWrites,
  commitImportPlan,
  importedPlaceholders,
  reconcileImportWrites,
} from '@/lib/import/commit';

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
 * The database `commitImportPlan` is handed. It is a parameter now, not a
 * module-level import, so there is nothing to mock: `doc` and `collection` below
 * record it as the head of the path, which is where the real SDK puts it.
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
const AT = '<serverTimestamp>';

/** One recorded batch, so a per-batch write count is a real measurement. */
interface RecordedBatch {
  sets: { ref: unknown; data: Record<string, unknown> }[];
  updates: { ref: unknown; data: Record<string, unknown> }[];
  deletes: unknown[];
}

let batches: RecordedBatch[] = [];
/** Returns a rejection to make that batch's commit fail; undefined to let it pass. */
let commitFails: (index: number) => Error | undefined = () => undefined;

function writeCount(batch: RecordedBatch): number {
  return batch.sets.length + batch.updates.length + batch.deletes.length;
}

function pathOf(ref: unknown): unknown[] {
  return (ref as { path?: unknown[] }).path ?? [];
}

/** `doc(db, 'projects', id, 'keys', keyId)` — the key document's id, or undefined. */
function keyIdOf(ref: unknown): string | undefined {
  const path = pathOf(ref);
  if (path[1] !== 'projects' || path[3] !== 'keys') return undefined;
  return typeof path[4] === 'string' ? path[4] : undefined;
}

/** `doc(collection(keyRef, 'history'))` — the key that history entry belongs to. */
function historyKeyIdOf(ref: unknown): string | undefined {
  const [collectionRef] = pathOf(ref);
  const [keyRef, name] = pathOf(collectionRef);
  return name === 'history' ? keyIdOf(keyRef) : undefined;
}

function isProjectRef(ref: unknown): boolean {
  const path = pathOf(ref);
  return path.length === 3 && path[1] === 'projects' && path[2] === PROJECT_ID;
}

function allSets(): { ref: unknown; data: Record<string, unknown> }[] {
  return batches.flatMap((batch) => batch.sets);
}

function allUpdates(): { ref: unknown; data: Record<string, unknown> }[] {
  return batches.flatMap((batch) => batch.updates);
}

function keySet(keyId: string): Record<string, unknown> | undefined {
  return allSets().find((entry) => keyIdOf(entry.ref) === keyId)?.data;
}

function keyUpdate(keyId: string): Record<string, unknown> | undefined {
  return allUpdates().find((entry) => keyIdOf(entry.ref) === keyId)?.data;
}

function historyFor(keyId: string): Record<string, unknown> | undefined {
  return allSets().find((entry) => historyKeyIdOf(entry.ref) === keyId)?.data;
}

/** The stored keys as `getDocs` hands them over, with the key name as the document id. */
function snapshotOf(keys: readonly ExistingKey[]): { docs: { id: string; data: () => unknown }[] } {
  return {
    docs: keys.map((key) => ({
      id: key.id,
      data: () => ({
        name: key.name,
        namespace: key.name.split('.')[0],
        description: key.description,
        tags: [],
        type: 'text',
        placeholders: [],
        translations: key.translations,
        status: key.status,
        dirty: false,
        updatedBy: UID,
      }),
    })),
  };
}

beforeEach(() => {
  batches = [];
  commitFails = () => undefined;
  // Listed rather than iterated over `Object.values`: `Mock` widens to `any`
  // there, and an untyped reset loop silently survives a mock being renamed.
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
  mocks.query.mockImplementation((...args: unknown[]) => ({ query: args }));
  mocks.orderBy.mockImplementation((...args: unknown[]) => ({ orderBy: args }));
  mocks.limit.mockImplementation((count: unknown) => ({ limit: count }));
  mocks.serverTimestamp.mockImplementation(() => AT);
  // Kept legible: a test asserts `{ increment: 1 }`, not an opaque sentinel.
  mocks.increment.mockImplementation((by: unknown) => ({ increment: by }));
  mocks.getDocs.mockResolvedValue({ docs: [] });
  mocks.writeBatch.mockImplementation(() => {
    const index = batches.length;
    const recorded: RecordedBatch = { sets: [], updates: [], deletes: [] };
    batches.push(recorded);
    return {
      set: (ref: unknown, data: Record<string, unknown>) => recorded.sets.push({ ref, data }),
      update: (ref: unknown, data: Record<string, unknown>) => recorded.updates.push({ ref, data }),
      delete: (ref: unknown) => recorded.deletes.push(ref),
      commit: () => {
        const error = commitFails(index);
        return error === undefined ? Promise.resolve() : Promise.reject(error);
      },
    };
  });
});

// ---------------------------------------------------------------------------
// The plan under test: three keys that between them cover every write shape —
// an existing key whose source changed, an existing key touched in exactly one
// locale, and a key the file creates.
// ---------------------------------------------------------------------------

const PROJECT: ImportProject = { sourceLocale: 'en', locales: ['tr', 'ar'] };

function existingKey(
  name: string,
  translations: Record<string, string>,
  status: Record<string, TranslationStatus>,
  description = '',
): ExistingKey {
  // The document id IS the key name in production; the fixture says so too, so
  // the pre-flight reconciliation is exercised against the real shape.
  return { id: name, name, description, translations, status };
}

const STORED: ExistingKey[] = [
  existingKey(
    'app.home.title',
    { en: 'Today', tr: 'Bugün', ar: 'اليوم' },
    { en: 'source', tr: 'reviewed', ar: 'machine' },
    'Home screen large title',
  ),
  existingKey(
    'app.paywall.cta',
    { en: 'Start free trial', tr: 'Ücretsiz dene', ar: 'ابدأ' },
    { en: 'source', tr: 'machine', ar: 'reviewed' },
  ),
];

const GRID: string[][] = [
  ['Key', 'Description', 'en', 'tr', 'ar'],
  // Source changed: outdates both targets, then the tr cell is written over the
  // freshly outdated status. Two written locales.
  ['app.home.title', '', 'Today, updated', 'Bugün, güncel', ''],
  // Source identical to what is stored, so only tr is written. One locale.
  ['app.paywall.cta', 'Primary paywall button', 'Start free trial', 'Ücretsizce deneyin', ''],
  // A key the project does not have.
  ['app.home.subtitle', 'Second line under the title', 'Keep going', 'Devam et', ''],
];

const MAPPING: MappingEntry[] = [
  { index: 0, header: 'Key', sampleValue: '', target: { kind: 'key' }, badge: 'auto' },
  {
    index: 1,
    header: 'Description',
    sampleValue: '',
    target: { kind: 'description' },
    badge: 'auto',
  },
  {
    index: 2,
    header: 'en',
    sampleValue: '',
    target: { kind: 'locale', locale: 'en' },
    badge: 'mapped',
  },
  {
    index: 3,
    header: 'tr',
    sampleValue: '',
    target: { kind: 'locale', locale: 'tr' },
    badge: 'mapped',
  },
  {
    index: 4,
    header: 'ar',
    sampleValue: '',
    target: { kind: 'locale', locale: 'ar' },
    badge: 'mapped',
  },
];

function designPlan(): ReturnType<typeof buildImportPlan> {
  return buildImportPlan({
    rows: GRID,
    mapping: MAPPING,
    project: PROJECT,
    existingKeys: STORED,
    // The design's defaults — `docs/design-conflict-report.md` B3.
    conflictRule: 'keep_reviewed',
    importedStatus: 'reviewed',
  });
}

async function commitDesignPlan(
  autoRetranslateOutdated = false,
): Promise<Awaited<ReturnType<typeof commitImportPlan>>> {
  mocks.getDocs.mockResolvedValue(snapshotOf(STORED));
  return commitImportPlan(DB, {
    projectId: PROJECT_ID,
    plan: designPlan(),
    project: PROJECT,
    uid: UID,
    autoRetranslateOutdated,
  });
}

describe('the plan these tests commit', () => {
  // Liveness control: every assertion below is about these three writes. If the
  // diff ever stops producing them the shape tests would pass vacuously.
  it('has one new key and two changed ones', () => {
    const plan = designPlan();
    expect(plan.writes.map((write) => write.keyName)).toEqual([
      'app.home.title',
      'app.paywall.cta',
      'app.home.subtitle',
    ]);
    expect(plan.writes.map((write) => write.isNew)).toEqual([false, false, true]);
    expect(plan.newKeyCount).toBe(1);
  });
});

describe('chunking', () => {
  it('fits a whole chunk inside one Firestore batch', () => {
    expect(KEYS_PER_CHUNK * WRITES_PER_KEY + PROJECT_WRITES_PER_CHUNK).toBeLessThanOrEqual(
      MAX_BATCH_WRITES,
    );
    // One more key would not fit, so the chunk is as full as it can legally be.
    expect((KEYS_PER_CHUNK + 1) * WRITES_PER_KEY + PROJECT_WRITES_PER_CHUNK).toBeGreaterThan(
      MAX_BATCH_WRITES,
    );
    expect(KEYS_PER_CHUNK).toBe(249);
  });

  it('cuts the 5,000-key perf case into 21 chunks without losing or reordering a key', () => {
    const writes = Array.from({ length: 5000 }, (_, index) => index);
    const chunks = chunkImportWrites(writes);

    expect(chunks).toHaveLength(21);
    expect(chunks.every((chunk) => chunk.length <= KEYS_PER_CHUNK)).toBe(true);
    expect(chunks.at(-1)).toHaveLength(5000 - 20 * KEYS_PER_CHUNK);
    expect(chunks.flat()).toEqual(writes);
  });

  it('returns no chunks at all for no writes, so an empty import commits nothing', () => {
    expect(chunkImportWrites([])).toEqual([]);
  });

  it('keeps every real batch inside the 500-write limit at 5,000 keys', async () => {
    const writes: ImportKeyWrite[] = Array.from({ length: 5000 }, (_, index) => ({
      keyName: `bulk.key_${index}`,
      isNew: true,
      namespace: 'bulk',
      state: {
        translations: { en: `Text ${index}`, tr: '', ar: '' },
        status: { en: 'source', tr: 'empty', ar: 'empty' },
      },
      outdatedLocales: [],
      sourceChanged: false,
    }));

    const result = await commitImportPlan(DB, {
      projectId: PROJECT_ID,
      plan: { ...designPlan(), writes, rows: [], newKeyCount: writes.length },
      project: PROJECT,
      uid: UID,
      autoRetranslateOutdated: false,
    });

    expect(result.complete).toBe(true);
    expect(batches).toHaveLength(21);
    // The measurement the limit is about: not one batch may exceed 500 writes.
    expect(Math.max(...batches.map(writeCount))).toBeLessThanOrEqual(MAX_BATCH_WRITES);
    expect(batches.reduce((total, batch) => total + writeCount(batch), 0)).toBe(
      5000 * WRITES_PER_KEY + 21 * PROJECT_WRITES_PER_CHUNK,
    );
    expect(result.created).toBe(5000);
  });
});

describe('write shapes', () => {
  it('creates a new key as the document `writeCreateKey` builds', async () => {
    await commitDesignPlan();

    expect(keySet('app.home.subtitle')).toEqual({
      name: 'app.home.subtitle',
      namespace: 'app',
      description: 'Second line under the title',
      tags: [],
      type: 'text',
      placeholders: [],
      translations: { en: 'Keep going', tr: 'Devam et', ar: '' },
      status: { en: 'source', tr: 'reviewed', ar: 'empty' },
      dirty: true,
      updatedBy: UID,
      sourceUpdatedAt: AT,
      updatedAt: AT,
    });
  });

  it('moves `sourceUpdatedAt` only for the key whose source string changed', async () => {
    await commitDesignPlan();

    const changedSource = keyUpdate('app.home.title');
    expect(changedSource?.sourceUpdatedAt).toBe(AT);
    // Same run, same batch: the other key's source was identical to what is
    // stored, so its yardstick must not move.
    const unchangedSource = keyUpdate('app.paywall.cta');
    expect(unchangedSource).not.toHaveProperty('sourceUpdatedAt');
  });

  it('writes the statuses `applyImport` decided, outdated targets included', async () => {
    await commitDesignPlan();

    expect(keyUpdate('app.home.title')).toEqual({
      translations: { en: 'Today, updated', tr: 'Bugün, güncel', ar: 'اليوم' },
      // ar was `machine`, and the changed source outdated it; tr was written by
      // the file, so it carries the imported status instead.
      status: { en: 'source', tr: 'reviewed', ar: 'outdated' },
      dirty: true,
      updatedAt: AT,
      updatedBy: UID,
      sourceUpdatedAt: AT,
    });
  });

  it('writes a description only when the file supplied one', async () => {
    await commitDesignPlan();

    expect(keyUpdate('app.paywall.cta')?.description).toBe('Primary paywall button');
    // Rule 2: the blank description cell on this row means "no value", so the
    // stored description must be left alone rather than cleared.
    expect(keyUpdate('app.home.title')).not.toHaveProperty('description');
  });
});

describe('history entries', () => {
  it('records a creation as a key-level event with no locale', async () => {
    await commitDesignPlan();

    // C3: "Key created via ARB import" belongs to no single locale, and the
    // drawer renders a locale-less `imported` entry as exactly that sentence. `toEqual` is what
    // pins the absent `localeCount` too: a creation must carry no count, because its absence is
    // exactly what tells the drawer this entry is a creation and not a multi-locale change.
    expect(historyFor('app.home.subtitle')).toEqual({
      kind: 'imported',
      before: '',
      after: 'Keep going',
      status: 'source',
      by: UID,
      at: AT,
    });
  });

  it('names the locale when the import wrote exactly one', async () => {
    await commitDesignPlan();

    expect(historyFor('app.paywall.cta')).toEqual({
      kind: 'imported',
      locale: 'tr',
      // The count rides on every entry for a key that already existed, named locale or not.
      localeCount: 1,
      before: '',
      after: '',
      status: 'reviewed',
      by: UID,
      at: AT,
    });
  });

  it('omits the locale when the import wrote several, rather than naming one of them', async () => {
    await commitDesignPlan();

    const entry = historyFor('app.home.title');
    expect(entry).not.toHaveProperty('locale');
    expect(entry?.kind).toBe('imported');
    // A3: the sentence names a number instead of a locale — "Imported from a file by you, across
    // 2 locales" — and the number has to be in the document, because nothing else in it counts.
    expect(entry?.localeCount).toBe(2);
  });

  it('writes one entry per key, never one per written locale', async () => {
    await commitDesignPlan();

    // app.home.title was written in two locales and still costs one entry.
    const entries = allSets().filter((entry) => historyKeyIdOf(entry.ref) !== undefined);
    expect(entries).toHaveLength(3);
    expect(entries.map((entry) => historyKeyIdOf(entry.ref))).toEqual([
      'app.home.title',
      'app.paywall.cta',
      'app.home.subtitle',
    ]);
  });
});

describe('keyCount', () => {
  it('moves the project count by the new keys in that chunk, as an increment', async () => {
    const result = await commitDesignPlan();

    const projectUpdates = allUpdates().filter((entry) => isProjectRef(entry.ref));
    expect(projectUpdates).toHaveLength(1);
    expect(projectUpdates[0]?.data).toEqual({
      keyCount: { increment: 1 },
      draftDirty: true,
      updatedAt: AT,
    });
    expect(result.keyCountDelta).toBe(1);
    expect(result.created).toBe(1);
    expect(result.updated).toBe(2);
  });

  it('counts only the chunks that committed', async () => {
    const writes: ImportKeyWrite[] = Array.from({ length: 600 }, (_, index) => ({
      keyName: `bulk.key_${index}`,
      isNew: true,
      namespace: 'bulk',
      state: {
        translations: { en: `Text ${index}`, tr: '', ar: '' },
        status: { en: 'source', tr: 'empty', ar: 'empty' },
      },
      outdatedLocales: [],
      sourceChanged: false,
    }));
    commitFails = (index) => (index === 1 ? new Error('DEADLINE_EXCEEDED') : undefined);

    const result = await commitImportPlan(DB, {
      projectId: PROJECT_ID,
      plan: { ...designPlan(), writes, rows: [], newKeyCount: writes.length },
      project: PROJECT,
      uid: UID,
      autoRetranslateOutdated: false,
    });

    // 249 landed; the count must say 249 and not the 600 that were planned.
    expect(result.keyCountDelta).toBe(KEYS_PER_CHUNK);
    expect(result.created).toBe(KEYS_PER_CHUNK);
  });
});

describe('machine translation', () => {
  it('writes nothing at all, because the queue is the server’s', async () => {
    await commitDesignPlan();

    // firestore.rules denies every client write to `mtQueue` — a member's create
    // comes back 403. The panel produces the payload M3's callable receives.
    const touched = [...allSets(), ...allUpdates()].map((entry) => pathOf(entry.ref));
    expect(touched.some((path) => path.includes('mtQueue'))).toBe(false);
    expect(touched).not.toHaveLength(0);
  });

  it('owes one cell per key and locale that has a hole, over committed keys only', async () => {
    const result = await commitDesignPlan();

    expect(result.machineTranslation.cellList).toEqual([
      { keyId: 'app.home.subtitle', locale: 'ar', reason: 'empty' },
    ]);
    expect(result.machineTranslation).toMatchObject({ cells: 1, keys: 1, locales: 1 });
  });

  it('holds back the cells a source edit invalidated when the project has re-runs off', async () => {
    const off = await commitDesignPlan(false);
    // app.home.title's `ar` went outdated in this very import and is not queued.
    expect(off.machineTranslation.outdatedCellsHeldBack).toBe(1);
    expect(off.machineTranslation.cells).toBe(1);

    const on = await commitDesignPlan(true);
    expect(on.machineTranslation.outdatedCellsHeldBack).toBe(0);
    expect(on.machineTranslation.cells).toBe(2);
    expect(on.machineTranslation.cellList).toContainEqual({
      keyId: 'app.home.title',
      locale: 'ar',
      reason: 'outdated',
    });
  });
});

describe('the pre-flight against a project that moved', () => {
  it('refuses to overwrite a key somebody else created since the preview', () => {
    const writes: ImportKeyWrite[] = [
      {
        keyName: 'app.home.subtitle',
        isNew: true,
        namespace: 'app',
        state: { translations: { en: 'Keep going' }, status: { en: 'source' } },
        outdatedLocales: [],
        sourceChanged: false,
      },
    ];

    const { applicable, conflicts } = reconcileImportWrites(writes, [
      { id: 'app.home.subtitle', name: 'app.home.subtitle' },
    ]);

    expect(applicable).toEqual([]);
    expect(conflicts).toEqual([{ keyName: 'app.home.subtitle', reason: 'created_elsewhere' }]);
  });

  it('drops an update whose key has been deleted, rather than failing the whole batch', () => {
    const writes: ImportKeyWrite[] = [
      {
        keyName: 'app.home.title',
        keyId: 'app.home.title',
        isNew: false,
        namespace: 'app',
        state: { translations: { en: 'Today' }, status: { en: 'source' } },
        outdatedLocales: [],
        sourceChanged: false,
      },
    ];

    const { applicable, conflicts } = reconcileImportWrites(writes, []);

    expect(applicable).toEqual([]);
    expect(conflicts).toEqual([{ keyName: 'app.home.title', reason: 'deleted_elsewhere' }]);
  });

  it('reports the conflict on a real run and still writes everything else', async () => {
    mocks.getDocs.mockResolvedValue(
      snapshotOf([
        ...STORED,
        existingKey('app.home.subtitle', { en: 'Someone else wrote this' }, { en: 'source' }),
      ]),
    );

    const result = await commitImportPlan(DB, {
      projectId: PROJECT_ID,
      plan: designPlan(),
      project: PROJECT,
      uid: UID,
      autoRetranslateOutdated: false,
    });

    expect(result.conflicts).toEqual([
      { keyName: 'app.home.subtitle', reason: 'created_elsewhere' },
    ]);
    expect(result.complete).toBe(false);
    expect(result.created).toBe(0);
    expect(result.updated).toBe(2);
    // The key the project already holds was not touched by this import.
    expect(keySet('app.home.subtitle')).toBeUndefined();
    expect(keyUpdate('app.home.title')).toBeDefined();
  });

  it('reads the key set once, and not at all when the plan writes nothing', async () => {
    await commitDesignPlan();
    // The re-read is what stands in for a create-if-absent transaction.
    expect(mocks.getDocs).toHaveBeenCalledTimes(1);

    mocks.getDocs.mockClear();
    batches = [];
    const empty = await commitImportPlan(DB, {
      projectId: PROJECT_ID,
      plan: { ...designPlan(), writes: [], rows: [], newKeyCount: 0 },
      project: PROJECT,
      uid: UID,
      autoRetranslateOutdated: false,
    });

    expect(mocks.getDocs).not.toHaveBeenCalled();
    expect(batches).toHaveLength(0);
    expect(empty).toMatchObject({ complete: true, chunkCount: 0, created: 0, updated: 0 });
  });
});

describe('partial failure', () => {
  function bulkWrites(count: number): ImportKeyWrite[] {
    return Array.from({ length: count }, (_, index) => ({
      keyName: `bulk.key_${index}`,
      isNew: true,
      namespace: 'bulk',
      state: {
        translations: { en: `Text ${index}`, tr: '', ar: '' },
        status: { en: 'source', tr: 'empty', ar: 'empty' },
      },
      outdatedLocales: [],
      sourceChanged: false,
    }));
  }

  async function runWithFailingChunk(
    count: number,
    failingChunk: number,
  ): Promise<Awaited<ReturnType<typeof commitImportPlan>>> {
    const writes = bulkWrites(count);
    commitFails = (index) => (index === failingChunk ? new Error('UNAVAILABLE') : undefined);
    return commitImportPlan(DB, {
      projectId: PROJECT_ID,
      plan: { ...designPlan(), writes, rows: [], newKeyCount: count },
      project: PROJECT,
      uid: UID,
      autoRetranslateOutdated: false,
    });
  }

  it('resolves rather than throwing, so the report of what landed survives', async () => {
    const result = await runWithFailingChunk(600, 1);

    expect(result.complete).toBe(false);
    expect(result.chunkCount).toBe(3);
    expect(result.committedChunks).toBe(1);
  });

  it('names the chunk that failed, its keys and the keys never attempted', async () => {
    const result = await runWithFailingChunk(600, 1);

    expect(result.failure?.chunkIndex).toBe(1);
    expect(result.failure?.message).toBe('UNAVAILABLE');
    expect(result.failure?.keyNames).toHaveLength(KEYS_PER_CHUNK);
    expect(result.failure?.keyNames[0]).toBe(`bulk.key_${KEYS_PER_CHUNK}`);
    // Chunk 3 was never sent, so its keys are a clean re-import set.
    expect(result.notAttempted).toHaveLength(600 - 2 * KEYS_PER_CHUNK);
    expect(result.notAttempted[0]).toBe(`bulk.key_${2 * KEYS_PER_CHUNK}`);
  });

  it('stops at the first failure instead of spreading the damage', async () => {
    await runWithFailingChunk(600, 1);

    // Two batches were built: the one that worked and the one that failed. The
    // third was never constructed, let alone sent.
    expect(batches).toHaveLength(2);
  });

  it('plans machine translation only for the keys that actually landed', async () => {
    const result = await runWithFailingChunk(600, 1);

    // Every bulk key owes two holes (tr, ar); only chunk 1's keys committed.
    expect(result.machineTranslation.keys).toBe(KEYS_PER_CHUNK);
    expect(result.machineTranslation.cells).toBe(KEYS_PER_CHUNK * 2);
  });
});

describe('a throw while the batch is being built', () => {
  // WHY THIS EXISTS. `commitImportPlan`'s whole contract is "resolve with a
  // report, check `complete`" — it deliberately does not throw on a failed
  // commit, because throwing would discard the report a human needs to
  // re-import from. But building the batch can throw too: the real
  // `doc(db, ..., 'keys', name)` rejects a name Firestore will not take as a
  // document id, synchronously, before anything is sent.
  //
  // That is unreachable from the panel — `buildImportPlan` puts every key name
  // through `isValidKeyName`, whose grammar admits no slash and no doubled
  // separator — but `commitImportPlan` is exported, and until the try was
  // widened this module's error reporting silently depended on another
  // module's validation. These two cases are what make the widened try mean
  // something; with the narrower one they fail with the raw error instead.
  //
  // `doc` is mocked here, so the throw is injected rather than provoked with a
  // bad name: the point under test is the boundary, not Firestore's id rules.
  function throwOnKey(keyName: string, message: string): void {
    const real = mocks.doc.getMockImplementation();
    mocks.doc.mockImplementation((...path: unknown[]) => {
      if (path.at(-1) === keyName) throw new Error(message);
      return real?.(...path) as unknown;
    });
  }

  it('is reported as a chunk failure rather than raised at the caller', async () => {
    throwOnKey('app.paywall.cta', 'Invalid document reference');

    const result = await commitDesignPlan();

    expect(result.complete).toBe(false);
    expect(result.failure?.chunkIndex).toBe(0);
    expect(result.failure?.message).toContain('Invalid document reference');
    // The whole chunk is named as re-importable, not just the offending key:
    // nothing in it was sent, so nothing in it landed.
    expect(result.failure?.keyNames).toEqual([
      'app.home.title',
      'app.paywall.cta',
      'app.home.subtitle',
    ]);
  });

  it('sends nothing when it cannot finish building the batch', async () => {
    throwOnKey('app.paywall.cta', 'Invalid document reference');

    const result = await commitDesignPlan();

    // A batch object was created and partly filled, and then abandoned: the
    // measurement that matters is that `commit` was never reached, so the
    // counters stay at zero and no machine translation is planned for keys
    // that did not land.
    expect(result.committedChunks).toBe(0);
    expect(result.created).toBe(0);
    expect(result.updated).toBe(0);
    expect(result.machineTranslation.keys).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// A8 — a description is not something to publish.
//
// `KeyDoc.dirty` is the unit of the panel's "23 unpublished changes" (a
// `count()` over `dirty == true`) and `ProjectDoc.draftDirty` is the cheap
// boolean behind it. A description never reaches the bundle, so a row that
// changes only a description must move neither.
// ---------------------------------------------------------------------------

/**
 * The stored keys the grids below re-import.
 *
 * Every target is already `reviewed` on the paywall key, which is what makes re-importing the same
 * strings genuinely nothing: `applyImport` counts a cell as written when the STATUS moves too, so
 * a `machine` cell re-imported at the default imported status would have been a change.
 */
const DESCRIPTION_STORED: ExistingKey[] = [
  existingKey(
    'app.paywall.cta',
    { en: 'Start free trial', tr: 'Ücretsiz dene', ar: 'ابدأ' },
    { en: 'source', tr: 'reviewed', ar: 'reviewed' },
    'Paywall button',
  ),
  existingKey(
    'app.home.title',
    { en: 'Today', tr: 'Bugün', ar: 'اليوم' },
    { en: 'source', tr: 'machine', ar: 'machine' },
    'Home screen large title',
  ),
];

async function commitGrid(grid: string[][], stored = DESCRIPTION_STORED): Promise<ImportPlan> {
  const plan = buildImportPlan({
    rows: grid,
    mapping: MAPPING,
    project: PROJECT,
    existingKeys: stored,
    conflictRule: 'keep_reviewed',
    importedStatus: 'reviewed',
  });
  mocks.getDocs.mockResolvedValue(snapshotOf(stored));
  await commitImportPlan(DB, {
    projectId: PROJECT_ID,
    plan,
    project: PROJECT,
    uid: UID,
    autoRetranslateOutdated: false,
  });
  return plan;
}

function projectUpdate(): Record<string, unknown> | undefined {
  return allUpdates().find((entry) => isProjectRef(entry.ref))?.data;
}

/** Every translation cell repeats what is stored, so the description is the only change. */
const DESCRIPTION_ONLY_GRID: string[][] = [
  ['Key', 'Description', 'en', 'tr', 'ar'],
  ['app.paywall.cta', 'Primary paywall button', 'Start free trial', 'Ücretsiz dene', 'ابدأ'],
];

/** The same row, plus one that really does change a translation. */
const MIXED_GRID: string[][] = [
  ['Key', 'Description', 'en', 'tr', 'ar'],
  ['app.paywall.cta', 'Primary paywall button', 'Start free trial', 'Ücretsiz dene', 'ابدأ'],
  ['app.home.title', '', 'Today', 'Bugün, güncel', ''],
];

describe('a write that changes only a description', () => {
  it('is the case under test: one write, and not one added or changed cell', async () => {
    // Liveness control. Every assertion below is about a plan whose ONLY write is a description,
    // and a grid that quietly started changing a translation would make them all pass vacuously.
    const plan = await commitGrid(DESCRIPTION_ONLY_GRID);

    expect(plan.writes).toHaveLength(1);
    expect(plan.writes[0]?.description).toBe('Primary paywall button');
    expect(plan.totals.added + plan.totals.changed).toBe(0);
  });

  it('writes the description without dirtying the key', async () => {
    await commitGrid(DESCRIPTION_ONLY_GRID);

    const update = keyUpdate('app.paywall.cta');
    expect(update?.description).toBe('Primary paywall button');
    // Not `dirty: false` — the field is left alone. A key that was already dirty from an earlier
    // translation edit must stay dirty; this write simply has nothing to say about it.
    expect(update).not.toHaveProperty('dirty');
  });

  it('leaves the project’s draftDirty alone, so the project still looks published', async () => {
    await commitGrid(DESCRIPTION_ONLY_GRID);

    const update = projectUpdate();
    expect(update).not.toHaveProperty('draftDirty');
    // The chunk still spends its project write: `keyCount` and `updatedAt` are true either way.
    expect(update).toEqual({ keyCount: { increment: 0 }, updatedAt: AT });
  });

  it('records the import in history with a count of zero locales', async () => {
    await commitGrid(DESCRIPTION_ONLY_GRID);

    // `0` is a real count, and the drawer renders it as an import that claims no locale rather
    // than as the creation an absent count means.
    expect(historyFor('app.paywall.cta')).toMatchObject({ kind: 'imported', localeCount: 0 });
  });

  it('still dirties the project when the same chunk holds one real translation change', async () => {
    const plan = await commitGrid(MIXED_GRID);

    // Liveness control: the two rows in one chunk are the point of this test.
    expect(plan.writes.map((write) => write.keyName)).toEqual([
      'app.paywall.cta',
      'app.home.title',
    ]);
    expect(batches).toHaveLength(1);

    expect(keyUpdate('app.paywall.cta')).not.toHaveProperty('dirty');
    expect(keyUpdate('app.home.title')?.dirty).toBe(true);
    expect(projectUpdate()).toMatchObject({ draftDirty: true });
  });
});

// ---------------------------------------------------------------------------
// A4 — the type of a key an import creates.
// ---------------------------------------------------------------------------

describe('the type a created key gets', () => {
  const PLURAL_SOURCE = '{count, plural, one{1 day streak} other{# day streak}}';

  const NEW_KEY_GRID: string[][] = [
    ['Key', 'Description', 'en', 'tr', 'ar'],
    ['app.home.streak', '', PLURAL_SOURCE, '', ''],
    ['app.home.subtitle', '', 'Keep going', '', ''],
  ];

  it('reads it off the source string the file supplied, both ways', async () => {
    await commitGrid(NEW_KEY_GRID);

    // The ICU plural opens the plural editor instead of arriving as raw text (backlog, A4)...
    expect(keySet('app.home.streak')?.type).toBe('plural');
    // ...and an ordinary string is still ordinary text.
    expect(keySet('app.home.subtitle')?.type).toBe('text');
  });

  it('leaves an existing key’s type alone, because this import did not decide it', async () => {
    // The drawer owns the type after creation: an import that rewrote it would silently undo a
    // human's choice on every re-import of the same file.
    await commitGrid(MIXED_GRID);

    expect(keyUpdate('app.home.title')).not.toHaveProperty('type');
  });
});

// ---------------------------------------------------------------------------
// Item 5a — an imported key keeps its placeholders.
// ---------------------------------------------------------------------------

describe('the placeholders an import declares (item 5a)', () => {
  const SOURCE = 'Hello {name}, you have {count, plural, one {# message} other {# messages}}';
  const HEADER = ['Key', 'Description', 'en', 'tr', 'ar'];
  const BOTH = [
    { name: 'name', type: 'string' },
    { name: 'count', type: 'string' },
  ];

  async function commitWithDeclared(
    grid: string[][],
    stored: ExistingKey[],
    declared: Record<string, unknown[]>,
  ): Promise<void> {
    const plan = buildImportPlan({
      rows: grid,
      mapping: MAPPING,
      project: PROJECT,
      existingKeys: stored,
      conflictRule: 'keep_reviewed',
      importedStatus: 'reviewed',
    });
    const snapshot = snapshotOf(stored);
    mocks.getDocs.mockResolvedValue({
      docs: snapshot.docs.map((entry) => ({
        id: entry.id,
        data: () => ({
          ...(entry.data() as Record<string, unknown>),
          placeholders: declared[entry.id] ?? [],
        }),
      })),
    });
    const result = await commitImportPlan(DB, {
      projectId: PROJECT_ID,
      plan,
      project: PROJECT,
      uid: UID,
      autoRetranslateOutdated: false,
    });
    expect(result.complete).toBe(true);
  }

  it('declares {name} and a plural {count} on a key the import creates', async () => {
    await commitWithDeclared([HEADER, ['app.inbox', '', SOURCE, '', '']], [], {});
    // Each name once, in order of first appearance, typed `string`: the drawer's default list.
    // The plural's CLDR keywords (`one`, `other`) and its `#` are not placeholders.
    expect(keySet('app.inbox')?.placeholders).toEqual(BOTH);
  });

  it('keeps what an existing key declared and adds what its new source interpolates', async () => {
    const stored = [
      existingKey(
        'app.inbox',
        { en: 'You have {count} messages', tr: '', ar: '' },
        { en: 'source', tr: 'empty', ar: 'empty' },
      ),
    ];
    await commitWithDeclared(
      [HEADER, ['app.inbox', '', SOURCE, '', '']],
      stored,
      // A hand-set type the import must not reset to `string`.
      { 'app.inbox': [{ name: 'count', type: 'int' }] },
    );
    expect(keyUpdate('app.inbox')?.placeholders).toEqual([
      { name: 'count', type: 'int' },
      { name: 'name', type: 'string' },
    ]);
  });

  it('leaves placeholders alone when the import did not change the source', async () => {
    const stored = [
      existingKey(
        'app.inbox',
        { en: SOURCE, tr: '', ar: '' },
        { en: 'source', tr: 'empty', ar: 'empty' },
      ),
    ];
    await commitWithDeclared(
      [HEADER, ['app.inbox', '', SOURCE, 'Merhaba {name} {count}', '']],
      stored,
      { 'app.inbox': [] },
    );
    // Control: the key WAS written (its tr cell), so the absence below is about placeholders.
    expect(keyUpdate('app.inbox')?.translations).toMatchObject({ tr: 'Merhaba {name} {count}' });
    expect(keyUpdate('app.inbox')).not.toHaveProperty('placeholders');
  });
});

describe('importedPlaceholders', () => {
  const write = (overrides: Partial<ImportKeyWrite>): ImportKeyWrite => ({
    keyName: 'k',
    isNew: false,
    namespace: '',
    state: { translations: { en: 'Hi {name}' }, status: { en: 'source' } },
    outdatedLocales: [],
    sourceChanged: true,
    ...overrides,
  });

  it('writes nothing when the new source adds no undeclared name', () => {
    expect(importedPlaceholders(write({}), 'en', [{ name: 'name', type: 'int' }])).toBeUndefined();
  });

  it('declares from the source for a new key', () => {
    expect(importedPlaceholders(write({ isNew: true }), 'en', undefined)).toEqual([
      { name: 'name', type: 'string' },
    ]);
  });
});
