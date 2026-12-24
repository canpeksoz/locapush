/**
 * M4 bulk translate, end to end against a real Firestore emulator with mock engines (brief §7.5).
 *
 * Everything runs the REAL code: `runs/runs.ts` for the run, and the worker's own `submitCells`,
 * `applyVerdict`, validation and `fillMachine` for every cell — the engines are the only fakes, and
 * each one counts what it was asked so a fake nobody called cannot pass for one that worked.
 *
 * ISOLATION. The emulator is shared with `mt-worker.test.ts`, whose `runMtWorker` visits EVERY
 * project. This suite never calls `runMtWorker`: the scheduled continuation is driven through
 * `workProject` on this suite's own projects, and `afterAll` deletes them, so no pending cell of
 * ours can reach that suite's fake Anthropic client.
 *
 * NO SKIP PATH: an unset `FIRESTORE_EMULATOR_HOST` fails `beforeAll`, and a control document is
 * written and read back before any assertion is trusted.
 */

import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CAN_TRANSLATE,
  editSource,
  mtQueueDocId,
  plainTextCapability,
  unavailableProvider,
  type KeyDoc,
  type KeyType,
  type MtQueueDoc,
  type MtProvider,
  type ProjectDoc,
  type TranslationProvider,
  type TranslationRequest,
  type TranslationRunDoc,
  type TranslationStatus,
} from '@locapush/shared';
import { enqueueMachineTranslation } from '../../src/mt/enqueue';
import {
  emptyReport,
  projectProviders,
  submitCells,
  workProject,
  type MtWorkerDeps,
} from '../../src/mt/worker';
import {
  driveRun,
  estimateTranslation,
  runBulkTranslation,
  startRun,
  stopRun,
  undoRun,
  type DriveOptions,
  type RunScopeInput,
} from '../../src/runs/runs';
import { isRunError } from '../../src/runs/errors';

const UID = 'uid-runner';
const T0 = new Date('2026-11-05T10:00:00Z');

let app: App;
let db: Firestore;
const projects: string[] = [];

/* ----------------------------------------------------------------------------------------------- */
/* Engines                                                                                         */
/* ----------------------------------------------------------------------------------------------- */

/** A one-call engine that answers instantly. `translate` decides each answer; `asked` records. */
function engine(
  name: MtProvider,
  answer: (request: TranslationRequest) => string = (r) => `[${r.targetLocale}] ${r.sourceText}`,
): TranslationProvider & { asked: TranslationRequest[]; calls: number } {
  const asked: TranslationRequest[] = [];
  const provider = {
    name,
    asked,
    calls: 0,
    // Claude can write plurals; the character engines cannot — the shipped rule, not a fake one.
    capabilities: (query: Parameters<TranslationProvider['capabilities']>[0]) =>
      Promise.resolve(name === 'claude' ? CAN_TRANSLATE : plainTextCapability(query)),
    translate(requests: readonly TranslationRequest[]) {
      provider.calls += 1;
      asked.push(...requests);
      return Promise.resolve(
        requests.map((r) => ({
          keyName: r.keyName,
          targetLocale: r.targetLocale,
          text: answer(r),
        })),
      );
    },
  };
  return provider;
}

/** Worker deps with exactly these engines configured; every other one is unavailable. */
function depsWith(
  engines: Partial<Record<MtProvider, TranslationProvider>>,
  now: () => Date = () => T0,
): MtWorkerDeps {
  return {
    db,
    provider: (name) => engines[name] ?? unavailableProvider(name, `${name.toUpperCase()}_KEY`),
    now,
  };
}

/** A clock a test can move. */
function clock(start: Date = T0) {
  let at = start.getTime();
  return {
    now: () => new Date(at),
    advance: (ms: number) => {
      at += ms;
    },
  };
}

/** No deadline worth speaking of. */
const UNBOUNDED: DriveOptions = { deadline: new Date(T0.getTime() + 3_600_000), marginMs: 0 };

/* ----------------------------------------------------------------------------------------------- */
/* Fixtures                                                                                        */
/* ----------------------------------------------------------------------------------------------- */

interface KeySpec {
  type?: KeyType;
  source: string;
  cells?: Record<string, [string, TranslationStatus]>;
  /** Item 3: written only when true, as the panel writes it. */
  deprecated?: boolean;
}

let counter = 0;

async function makeProject(
  locales: string[],
  keys: Record<string, KeySpec>,
  extra: Partial<ProjectDoc> = {},
): Promise<string> {
  counter += 1;
  const id = `runs-${String(Date.now())}-${String(counter)}`;
  projects.push(id);
  const project: ProjectDoc = {
    name: id,
    platform: 'flutter',
    sourceLocale: 'en',
    locales,
    rtlLocales: [],
    memberUids: [UID],
    keyCount: Object.keys(keys).length,
    publishedVersion: 3,
    draftDirty: false,
    autoRetranslateOutdated: false,
    mtModel: 'claude-sonnet-5',
    mtProviderChain: ['google', 'claude'],
    createdAt: { seconds: 0, nanoseconds: 0 },
    updatedAt: { seconds: 0, nanoseconds: 0 },
    ...extra,
  };
  await db.doc(`projects/${id}`).set(project);
  await db.doc(`projects/${id}/members/${UID}`).set({ role: 'admin', email: 'run@locapush.com' });
  let batch = db.batch();
  let writes = 0;
  for (const [name, spec] of Object.entries(keys)) {
    const translations: Record<string, string> = { en: spec.source };
    const status: Record<string, TranslationStatus> = { en: 'source' };
    for (const locale of locales) {
      const [text, state] = spec.cells?.[locale] ?? ['', 'empty'];
      translations[locale] = text;
      status[locale] = state;
    }
    const key: KeyDoc = {
      name,
      namespace: name.split('.')[0] ?? '',
      description: '',
      tags: [],
      type: spec.type ?? 'text',
      placeholders: [],
      translations,
      status,
      sourceUpdatedAt: { seconds: 0, nanoseconds: 0 },
      updatedAt: { seconds: 0, nanoseconds: 0 },
      dirty: false,
      updatedBy: UID,
      ...(spec.deprecated === true ? { deprecated: true } : {}),
    };
    batch.set(db.doc(`projects/${id}/keys/${name}`), key);
    writes += 1;
    if (writes === 450) {
      await batch.commit();
      batch = db.batch();
      writes = 0;
    }
  }
  await batch.commit();
  return id;
}

async function key(projectId: string, name: string): Promise<KeyDoc> {
  return (await db.doc(`projects/${projectId}/keys/${name}`).get()).data() as KeyDoc;
}

async function run(projectId: string, runId: string): Promise<TranslationRunDoc> {
  return (
    await db.doc(`projects/${projectId}/translationRuns/${runId}`).get()
  ).data() as TranslationRunDoc;
}

function scope(projectId: string, over: Partial<RunScopeInput> = {}): RunScopeInput {
  return { projectId, locales: 'all', mode: 'missing', overwriteReviewed: false, ...over };
}

async function refusalOf(
  action: () => Promise<unknown>,
): Promise<{ code: string; reason: string }> {
  try {
    await action();
  } catch (error) {
    if (isRunError(error)) return { code: error.code, reason: error.reason };
    throw error;
  }
  throw new Error('expected a refusal, but the call succeeded');
}

/** Keys `k0..k{n-1}`, all text, all empty in every locale. */
function emptyKeys(n: number): Record<string, KeySpec> {
  const keys: Record<string, KeySpec> = {};
  for (let i = 0; i < n; i += 1)
    keys[`bulk.k${String(i).padStart(4, '0')}`] = { source: `Hello ${String(i)}` };
  return keys;
}

/* ----------------------------------------------------------------------------------------------- */

beforeAll(async () => {
  if (process.env.FIRESTORE_EMULATOR_HOST === undefined) {
    throw new Error(
      'FIRESTORE_EMULATOR_HOST is unset. Run through `firebase emulators:exec`; never skip.',
    );
  }
  app = initializeApp(
    { projectId: process.env.GCLOUD_PROJECT ?? 'demo-locapush' },
    `runs-${String(Date.now())}`,
  );
  db = getFirestore(app);
  const control = db.collection('translationRunsControl').doc(`c${String(Date.now())}`);
  await control.set({ ok: true });
  expect((await control.get()).data()).toEqual({ ok: true });
  await control.delete();
});

afterAll(async () => {
  // Leave nothing pending for `mt-worker.test.ts`'s whole-database worker.
  for (const id of projects) await db.recursiveDelete(db.doc(`projects/${id}`));
  await deleteApp(app);
}, 600_000);

/* ----------------------------------------------------------------------------------------------- */
/* Modes                                                                                           */
/* ----------------------------------------------------------------------------------------------- */

/** One key per status, in two locales. */
const MIXED: Record<string, KeySpec> = {
  'm.empty': { source: 'Empty {name}' },
  'm.machine': {
    source: 'Machine',
    cells: { tr: ['Makine eski', 'machine'], de: ['Maschine alt', 'machine'] },
  },
  'm.reviewed': {
    source: 'Reviewed',
    cells: { tr: ['İncelendi', 'reviewed'], de: ['Geprüft', 'reviewed'] },
  },
  'm.outdated': {
    source: 'Outdated',
    cells: { tr: ['Eski', 'outdated'], de: ['Veraltet', 'outdated'] },
  },
};

describe('what each mode may write', () => {
  it('missing: fills only empty cells and never writes a non-empty one', async () => {
    const id = await makeProject(['tr', 'de'], MIXED);
    const google = engine('google');
    const result = await runBulkTranslation(
      depsWith({ google }),
      { ...scope(id), uid: UID },
      UNBOUNDED,
    );

    expect(result).toMatchObject({ status: 'done', total: 2, done: 2, skipped: 0, failed: 0 });
    // The engine was asked for the two empty cells and nothing else.
    expect(google.asked.map((r) => `${r.keyName}:${r.targetLocale}`).sort()).toEqual([
      'm.empty:de',
      'm.empty:tr',
    ]);
    expect((await key(id, 'm.empty')).translations.tr).toBe('[tr] Empty {name}');
    expect((await key(id, 'm.machine')).translations).toMatchObject({
      tr: 'Makine eski',
      de: 'Maschine alt',
    });
    expect((await key(id, 'm.reviewed')).status).toMatchObject({ tr: 'reviewed', de: 'reviewed' });
    expect((await key(id, 'm.outdated')).translations).toMatchObject({
      tr: 'Eski',
      de: 'Veraltet',
    });
    // Item 2: a source changed cell is never touched by mode 1, status included.
    expect((await key(id, 'm.outdated')).status).toMatchObject({ tr: 'outdated', de: 'outdated' });
    expect(google.asked.some((r) => r.keyName === 'm.outdated')).toBe(false);
  });

  it('missingAndAuto: redoes machine and source-changed cells, never a reviewed one', async () => {
    const id = await makeProject(['tr', 'de'], MIXED);
    const google = engine('google');
    const result = await runBulkTranslation(
      depsWith({ google }),
      { ...scope(id, { mode: 'missingAndAuto' }), uid: UID },
      UNBOUNDED,
    );
    expect(result).toMatchObject({ status: 'done', total: 6, done: 6 });
    expect(google.asked.some((r) => r.keyName === 'm.reviewed')).toBe(false);
    expect((await key(id, 'm.machine')).translations.tr).toBe('[tr] Machine');
    expect((await key(id, 'm.outdated')).status.de).toBe('machine');
    expect((await key(id, 'm.reviewed')).translations).toMatchObject({
      tr: 'İncelendi',
      de: 'Geprüft',
    });
  });

  it('everything: writes reviewed cells only when overwriteReviewed is true', async () => {
    const withoutId = await makeProject(['tr', 'de'], MIXED);
    await runBulkTranslation(
      depsWith({ google: engine('google') }),
      { ...scope(withoutId, { mode: 'everything', overwriteReviewed: false }), uid: UID },
      UNBOUNDED,
    );
    expect((await key(withoutId, 'm.reviewed')).translations.tr).toBe('İncelendi');

    const withId = await makeProject(['tr', 'de'], MIXED);
    const result = await runBulkTranslation(
      depsWith({ google: engine('google') }),
      { ...scope(withId, { mode: 'everything', overwriteReviewed: true }), uid: UID },
      UNBOUNDED,
    );
    expect(result).toMatchObject({ status: 'done', total: 8, done: 8 });
    const reviewed = await key(withId, 'm.reviewed');
    expect(reviewed.translations.tr).toBe('[tr] Reviewed');
    expect(reviewed.status.tr).toBe('machine');
  });

  it('item 2: a reviewed cell whose source changed is left by missing and replaced by missingAndAuto', async () => {
    // Made by the real transition: a person reviewed the text, then the source moved on.
    const once = editSource(
      {
        translations: { en: 'Save', tr: 'Kaydet', de: 'Speichern' },
        status: { en: 'source', tr: 'reviewed', de: 'reviewed' },
      },
      { sourceLocale: 'en', text: 'Save changes' },
    ).state;
    expect(once.status).toMatchObject({ tr: 'outdated', de: 'outdated' });
    const keys: Record<string, KeySpec> = {
      'o.save': {
        source: once.translations.en ?? '',
        cells: {
          tr: [once.translations.tr ?? '', 'outdated'],
          de: [once.translations.de ?? '', 'outdated'],
        },
      },
      // Control: reviewed text whose source did NOT change.
      'o.kept': {
        source: 'Kept',
        cells: { tr: ['Tutuldu', 'reviewed'], de: ['Behalten', 'reviewed'] },
      },
    };

    const missingId = await makeProject(['tr', 'de'], keys);
    const missingEngine = engine('google');
    const missing = await runBulkTranslation(
      depsWith({ google: missingEngine }),
      { ...scope(missingId), uid: UID },
      UNBOUNDED,
    );
    expect(missing).toMatchObject({ status: 'done', total: 0, done: 0 });
    expect(missingEngine.calls).toBe(0);
    expect((await key(missingId, 'o.save')).translations).toMatchObject({
      tr: 'Kaydet',
      de: 'Speichern',
    });
    expect((await key(missingId, 'o.save')).status).toMatchObject({
      tr: 'outdated',
      de: 'outdated',
    });

    const autoId = await makeProject(['tr', 'de'], keys);
    const autoEngine = engine('google');
    const auto = await runBulkTranslation(
      depsWith({ google: autoEngine }),
      { ...scope(autoId, { mode: 'missingAndAuto' }), uid: UID },
      UNBOUNDED,
    );
    expect(auto).toMatchObject({ status: 'done', total: 2, done: 2 });
    expect(autoEngine.asked.map((r) => r.keyName)).toEqual(['o.save', 'o.save']);
    expect((await key(autoId, 'o.save')).translations).toMatchObject({
      tr: '[tr] Save changes',
      de: '[de] Save changes',
    });
    expect((await key(autoId, 'o.save')).status).toMatchObject({ tr: 'machine', de: 'machine' });
    expect((await key(autoId, 'o.kept')).translations).toMatchObject({
      tr: 'Tutuldu',
      de: 'Behalten',
    });
    expect((await key(autoId, 'o.kept')).status).toMatchObject({ tr: 'reviewed', de: 'reviewed' });
  });

  it('item 2: estimateTranslation byMode counts source changed in mode 2 only', async () => {
    const id = await makeProject(['tr', 'de'], MIXED);
    const estimate = await estimateTranslation(depsWith({ google: engine('google') }), scope(id));
    // MIXED: per locale one empty, one machine, one reviewed, one outdated.
    expect(estimate.byMode).toEqual({
      missing: 2,
      missingAndAuto: 6,
      everything: 8,
      everythingReviewed: 2,
    });
    const auto = await estimateTranslation(
      depsWith({ google: engine('google') }),
      scope(id, { mode: 'missingAndAuto' }),
    );
    expect(auto).toMatchObject({ cells: 6, reviewedCells: 0 });
  });

  it('a cell reviewed AFTER planning is still protected in missingAndAuto', async () => {
    const id = await makeProject(['tr'], {
      'late.review': { source: 'Late', cells: { tr: ['Geç', 'machine'] } },
    });
    const google = engine('google');
    const deps = depsWith({ google });
    const runId = await startRun(deps, { ...scope(id, { mode: 'missingAndAuto' }), uid: UID });
    // A person reviews the cell between the run being queued and its batch being sent.
    await db
      .doc(`projects/${id}/keys/late.review`)
      .update({ 'status.tr': 'reviewed', 'translations.tr': 'Geç (insan)' });
    await driveRun(deps, id, runId, UNBOUNDED);
    expect((await key(id, 'late.review')).translations.tr).toBe('Geç (insan)');
    expect(await run(id, runId)).toMatchObject({ status: 'done', done: 0, skipped: 1 });
  });
});

/* ----------------------------------------------------------------------------------------------- */
/* Plurals and placeholders                                                                        */
/* ----------------------------------------------------------------------------------------------- */

const PLURAL = '{count, plural, one{# item} other{# items}}';

describe('deprecated keys (item 3)', () => {
  /** Two keys, both empty in tr and de; one is deprecated. */
  const RETIRED: Record<string, KeySpec> = {
    'd.live': { source: 'Live' },
    'd.retired': { source: 'Retired', deprecated: true },
  };

  it('a whole-project run never translates a deprecated key, and the estimate agrees', async () => {
    const id = await makeProject(['tr', 'de'], RETIRED);
    const google = engine('google');
    // Control first: the estimate counts the live key's two cells, so a scope that read nothing
    // would not pass for one that dropped the retired key.
    const estimate = await estimateTranslation(depsWith({ google }), scope(id));
    expect(estimate.cells).toBe(2);
    expect(estimate.byMode.missing).toBe(2);

    const result = await runBulkTranslation(
      depsWith({ google }),
      { ...scope(id), uid: UID },
      UNBOUNDED,
    );
    expect(result).toMatchObject({ status: 'done', total: 2, done: 2 });
    expect(google.asked.map((r) => r.keyName).sort()).toEqual(['d.live', 'd.live']);
    expect((await key(id, 'd.live')).translations.tr).toBe('[tr] Live');
    const retired = await key(id, 'd.retired');
    expect(retired.translations).toMatchObject({ tr: '', de: '' });
    expect(retired.status).toMatchObject({ tr: 'empty', de: 'empty' });
  });

  it('a run that names a deprecated key in keyIds still leaves it alone', async () => {
    const id = await makeProject(['tr', 'de'], RETIRED);
    const google = engine('google');
    const estimate = await estimateTranslation(
      depsWith({ google }),
      scope(id, { keyIds: ['d.retired', 'd.live'] }),
    );
    expect(estimate.cells).toBe(2);
    await runBulkTranslation(
      depsWith({ google }),
      { ...scope(id, { keyIds: ['d.retired', 'd.live'] }), uid: UID },
      UNBOUNDED,
    );
    expect(google.asked.every((r) => r.keyName === 'd.live')).toBe(true);
    expect(google.asked).toHaveLength(2);
    expect((await key(id, 'd.retired')).status).toMatchObject({ tr: 'empty', de: 'empty' });
  });
});

describe('plural keys', () => {
  it('are skipped and counted when no capable engine is configured, and never sent', async () => {
    const id = await makeProject(['tr', 'de'], {
      'p.items': { type: 'plural', source: PLURAL },
      'p.title': { source: 'Title' },
    });
    const google = engine('google');
    // Chain google > claude, Claude has no key: nothing can write a plural.
    const result = await runBulkTranslation(
      depsWith({ google }),
      { ...scope(id), uid: UID },
      UNBOUNDED,
    );
    expect(result).toMatchObject({ status: 'done', total: 4, done: 2, skipped: 2, failed: 0 });
    expect((await run(id, result.runId)).skippedPlural).toBe(2);
    expect(google.asked.every((r) => r.keyName === 'p.title')).toBe(true);
    expect((await key(id, 'p.items')).status).toMatchObject({ tr: 'empty', de: 'empty' });
  });

  it('are translated when a capable engine (mocked Claude) is configured', async () => {
    const id = await makeProject(['tr', 'de'], { 'p.items': { type: 'plural', source: PLURAL } });
    const claude = engine('claude', (r) => r.sourceText);
    const result = await runBulkTranslation(
      depsWith({ google: engine('google'), claude }),
      { ...scope(id), uid: UID },
      UNBOUNDED,
    );
    expect(result).toMatchObject({ status: 'done', total: 2, done: 2, skipped: 0 });
    expect(claude.asked).toHaveLength(2);
    expect((await key(id, 'p.items')).status).toMatchObject({ tr: 'machine', de: 'machine' });
  });

  it('the estimate predicts the same split the run then counts', async () => {
    const id = await makeProject(['tr', 'de'], {
      'p.items': { type: 'plural', source: PLURAL },
      'p.title': { source: 'Title {name}' },
    });
    const estimate = await estimateTranslation(depsWith({ google: engine('google') }), scope(id));
    expect(estimate).toMatchObject({
      locales: ['tr', 'de'],
      cells: 2,
      skippedPlural: 2,
      pluralKeys: 1,
      characters: 2 * 'Title {name}'.length,
      byMode: { missing: 2, missingAndAuto: 2, everything: 2, everythingReviewed: 0 },
    });
  });
});

describe('placeholders', () => {
  it('rejects an engine that mangles braces: cell unchanged, flagged needs-attention, counted failed', async () => {
    const id = await makeProject(['tr'], {
      'ph.hello': { source: 'Hello {name}' },
      'ph.plain': { source: 'Plain' },
    });
    // Translates `{name}` into `{isim}`: exactly what validation exists to refuse.
    const mangler = engine('google', (r) => r.sourceText.replace('{name}', '{isim}'));
    const result = await runBulkTranslation(
      depsWith({ google: mangler }),
      { ...scope(id), uid: UID },
      UNBOUNDED,
    );
    expect(result).toMatchObject({ status: 'done', total: 2, done: 1, failed: 1 });
    const hello = await key(id, 'ph.hello');
    expect(hello.translations.tr).toBe('');
    expect(hello.status.tr).toBe('empty');
    expect(hello.mtFailed?.tr).toMatch(/placeholder/);
    // Control: the cell without a placeholder landed through the same engine.
    expect((await key(id, 'ph.plain')).status.tr).toBe('machine');
  });
});

/* ----------------------------------------------------------------------------------------------- */
/* Batches, stop                                                                                   */
/* ----------------------------------------------------------------------------------------------- */

describe('batches and progress', () => {
  it('a run of 120 cells makes 3 batches and the run document moves after each', async () => {
    const id = await makeProject(['tr'], emptyKeys(120));
    const google = engine('google');
    const deps = depsWith({ google });
    const runId = await startRun(deps, { ...scope(id), uid: UID });
    const seen: { batch: number; done: number; batches: number }[] = [];
    await driveRun(deps, id, runId, {
      ...UNBOUNDED,
      onBatch: async (batch) => {
        const doc = await run(id, runId);
        seen.push({ batch, done: doc.done, batches: doc.batches });
      },
    });
    expect(google.calls).toBe(3);
    expect(seen).toEqual([
      { batch: 1, done: 50, batches: 1 },
      { batch: 2, done: 100, batches: 2 },
      { batch: 3, done: 120, batches: 3 },
    ]);
    expect(await run(id, runId)).toMatchObject({
      status: 'done',
      perLocale: { tr: { total: 120, done: 120, skipped: 0, failed: 0 } },
    });
  });

  it('stop: remaining batches are not processed, and cells already done stay', async () => {
    const id = await makeProject(['tr'], emptyKeys(120));
    const google = engine('google');
    const deps = depsWith({ google });
    const runId = await startRun(deps, { ...scope(id), uid: UID });
    let stopped: Awaited<ReturnType<typeof stopRun>> | undefined;
    await driveRun(deps, id, runId, {
      ...UNBOUNDED,
      onBatch: async (batch) => {
        if (batch === 1) stopped = await stopRun(deps, { projectId: id, runId, uid: UID });
      },
    });
    expect(stopped).toEqual({ stopped: true, status: 'stopped', cancelled: 70 });
    expect(google.calls).toBe(1);

    // The scheduled worker afterwards must not pick the withdrawn cells up either.
    await workProject(deps, id, (await db.doc(`projects/${id}`).get()).data() as ProjectDoc);
    expect(google.calls).toBe(1);

    const doc = await run(id, runId);
    expect(doc).toMatchObject({ status: 'stopped', done: 50, cancelled: 70, stoppedBy: UID });
    expect((await key(id, 'bulk.k0000')).status.tr).toBe('machine');
    const translated = (
      await db.collection(`projects/${id}/keys`).where('status.tr', '==', 'machine').count().get()
    ).data().count;
    expect(translated).toBe(50);
    // Stopping again is a no-op that reports the state.
    expect(await stopRun(deps, { projectId: id, runId, uid: UID })).toMatchObject({
      stopped: false,
      status: 'stopped',
    });
  });
});

/* ----------------------------------------------------------------------------------------------- */
/* Undo                                                                                            */
/* ----------------------------------------------------------------------------------------------- */

describe('undo', () => {
  it('restores the previous values and statuses, and the draft flag', async () => {
    const id = await makeProject(['tr', 'de'], MIXED);
    const time = clock();
    const deps = depsWith({ google: engine('google') }, time.now);
    const result = await runBulkTranslation(
      deps,
      { ...scope(id, { mode: 'everything', overwriteReviewed: true }), uid: UID },
      UNBOUNDED,
    );
    expect(result.done).toBe(8);
    expect((await db.doc(`projects/${id}`).get()).data()?.draftDirty).toBe(true);

    time.advance(9 * 60_000);
    expect(await undoRun(deps, { projectId: id, runId: result.runId, uid: UID })).toEqual({
      restored: 8,
      kept: 0,
    });
    expect((await key(id, 'm.empty')).translations).toMatchObject({ tr: '', de: '' });
    expect((await key(id, 'm.empty')).status).toMatchObject({ tr: 'empty', de: 'empty' });
    expect((await key(id, 'm.reviewed')).translations.tr).toBe('İncelendi');
    expect((await key(id, 'm.reviewed')).status.tr).toBe('reviewed');
    expect((await key(id, 'm.outdated')).status.de).toBe('outdated');
    expect((await key(id, 'm.machine')).dirty).toBe(false);
    expect((await db.doc(`projects/${id}`).get()).data()?.draftDirty).toBe(false);
    expect(
      await refusalOf(() => undoRun(deps, { projectId: id, runId: result.runId, uid: UID })),
    ).toEqual({
      code: 'failed-precondition',
      reason: 'already-undone',
    });
  });

  it('item 2: undo of a missingAndAuto run puts source changed cells back, text and status', async () => {
    const id = await makeProject(['tr', 'de'], MIXED);
    const deps = depsWith({ google: engine('google') });
    const result = await runBulkTranslation(
      deps,
      { ...scope(id, { mode: 'missingAndAuto' }), uid: UID },
      UNBOUNDED,
    );
    expect(result.done).toBe(6);
    expect((await key(id, 'm.outdated')).status).toMatchObject({ tr: 'machine', de: 'machine' });
    // The undo record captured the outdated cells' previous text and status.
    const previous = (
      await db.doc(`projects/${id}/translationRuns/${result.runId}/previousValues/m.outdated`).get()
    ).data();
    expect(previous).toMatchObject({
      values: { tr: 'Eski', de: 'Veraltet' },
      statuses: { tr: 'outdated', de: 'outdated' },
    });

    expect(await undoRun(deps, { projectId: id, runId: result.runId, uid: UID })).toEqual({
      restored: 6,
      kept: 0,
    });
    expect((await key(id, 'm.outdated')).translations).toMatchObject({
      tr: 'Eski',
      de: 'Veraltet',
    });
    expect((await key(id, 'm.outdated')).status).toMatchObject({ tr: 'outdated', de: 'outdated' });
    expect((await key(id, 'm.machine')).translations).toMatchObject({
      tr: 'Makine eski',
      de: 'Maschine alt',
    });
    expect((await key(id, 'm.machine')).status).toMatchObject({ tr: 'machine', de: 'machine' });
  });

  it('leaves a cell a person changed after the run, and restores the rest', async () => {
    const id = await makeProject(['tr'], {
      'u.one': { source: 'One' },
      'u.two': { source: 'Two' },
    });
    const deps = depsWith({ google: engine('google') });
    const result = await runBulkTranslation(deps, { ...scope(id), uid: UID }, UNBOUNDED);
    await db
      .doc(`projects/${id}/keys/u.two`)
      .update({ 'translations.tr': 'İki', 'status.tr': 'reviewed' });
    expect(await undoRun(deps, { projectId: id, runId: result.runId, uid: UID })).toEqual({
      restored: 1,
      kept: 1,
    });
    expect((await key(id, 'u.one')).status.tr).toBe('empty');
    expect((await key(id, 'u.two')).translations.tr).toBe('İki');
  });

  it('is refused after a publish', async () => {
    const id = await makeProject(['tr'], { 'u.one': { source: 'One' } });
    const deps = depsWith({ google: engine('google') });
    const result = await runBulkTranslation(deps, { ...scope(id), uid: UID }, UNBOUNDED);
    // What a publish (or a rollback) leaves on the project: the next version number.
    await db.doc(`projects/${id}`).update({ publishedVersion: 4 });
    expect(
      await refusalOf(() => undoRun(deps, { projectId: id, runId: result.runId, uid: UID })),
    ).toEqual({
      code: 'failed-precondition',
      reason: 'published-since',
    });
    expect((await key(id, 'u.one')).status.tr).toBe('machine');
  });

  it('is refused at 10 minutes (injected clock), and allowed just before', async () => {
    const id = await makeProject(['tr'], { 'u.one': { source: 'One' } });
    const time = clock();
    const deps = depsWith({ google: engine('google') }, time.now);
    const result = await runBulkTranslation(deps, { ...scope(id), uid: UID }, UNBOUNDED);
    time.advance(10 * 60_000);
    expect(
      await refusalOf(() => undoRun(deps, { projectId: id, runId: result.runId, uid: UID })),
    ).toEqual({
      code: 'failed-precondition',
      reason: 'undo-window-expired',
    });
    expect((await key(id, 'u.one')).status.tr).toBe('machine');
    // Control: one second inside the window, the same run undoes.
    time.advance(-1_000);
    expect(await undoRun(deps, { projectId: id, runId: result.runId, uid: UID })).toEqual({
      restored: 1,
      kept: 0,
    });
  });

  it('is refused while the run is still running', async () => {
    const id = await makeProject(['tr'], { 'u.one': { source: 'One' } });
    const deps = depsWith({ google: engine('google') });
    const runId = await startRun(deps, { ...scope(id), uid: UID });
    expect(await refusalOf(() => undoRun(deps, { projectId: id, runId, uid: UID }))).toEqual({
      code: 'failed-precondition',
      reason: 'run-in-progress',
    });
  });
});

/* ----------------------------------------------------------------------------------------------- */
/* Refusals, engine override                                                                       */
/* ----------------------------------------------------------------------------------------------- */

describe('the run itself', () => {
  it('refuses to start when no engine in the chain is configured, writing nothing', async () => {
    const id = await makeProject(['tr'], { 'r.one': { source: 'One' } });
    expect(await refusalOf(() => startRun(depsWith({}), { ...scope(id), uid: UID }))).toEqual({
      code: 'failed-precondition',
      reason: 'no-engine',
    });
    expect((await db.collection(`projects/${id}/translationRuns`).get()).size).toBe(0);
    expect((await db.collection(`projects/${id}/mtQueue`).get()).size).toBe(0);
  });

  it('an engine override is used for the run only and never written to the project', async () => {
    const id = await makeProject(['tr'], { 'r.one': { source: 'One' } });
    const google = engine('google');
    const deepl = engine('deepl');
    await runBulkTranslation(
      depsWith({ google, deepl }),
      { ...scope(id, { engineOverride: 'deepl' }), uid: UID },
      UNBOUNDED,
    );
    expect(deepl.calls).toBe(1);
    expect(google.calls).toBe(0);
    expect((await db.doc(`projects/${id}`).get()).data()?.mtProviderChain).toEqual([
      'google',
      'claude',
    ]);
  });

  it('refuses a client-chosen run id that is taken', async () => {
    const id = await makeProject(['tr'], { 'r.one': { source: 'One' } });
    const deps = depsWith({ google: engine('google') });
    await startRun(deps, { ...scope(id), uid: UID, runId: 'fixedRunId' });
    expect(
      await refusalOf(() => startRun(deps, { ...scope(id), uid: UID, runId: 'fixedRunId' })),
    ).toEqual({
      code: 'already-exists',
      reason: 'run-id-taken',
    });
  });
});

/* ----------------------------------------------------------------------------------------------- */
/* Scale                                                                                           */
/* ----------------------------------------------------------------------------------------------- */

/**
 * A DRAIN THAT READ A CELL BEFORE THE RUN TOOK IT OVER (CI, 2026-11-11: the golden path started a
 * bulk run while the new key's own enqueue drain was still working; the dialog stayed on "0 of 3
 * done" until the test timed out, and no later worker would have moved it).
 *
 * The enqueue drain reads `pending` cells, the run rewrites them carrying its run id, and the drain
 * then resolves them from the snapshot it read, which carries no run id. The run was never told,
 * so it stayed `running` with every cell already off `pending`. Reproduced here without timing:
 * the stale snapshot is read, the run starts, and `submitCells` is handed the stale snapshot.
 */
describe('a drain holding a snapshot from before the run took its cells over', () => {
  async function pendingBeforeTheRun(projectId: string, keyId: string, locales: string[]) {
    const queue = db.collection(`projects/${projectId}/mtQueue`);
    for (const locale of locales) {
      await queue.doc(mtQueueDocId(keyId, locale)).set({
        keyId,
        locale,
        reason: 'empty',
        requestedAt: T0,
        state: 'pending',
        attempts: 0,
      });
    }
    const stale = (await queue.where('state', '==', 'pending').get()).docs.map((doc) => ({
      id: doc.id,
      data: doc.data() as MtQueueDoc,
    }));
    // Control: the snapshot is the one a drain would hold, and it names no run.
    expect(stale).toHaveLength(locales.length);
    expect(stale.every((cell) => cell.data.runId === undefined)).toBe(true);
    return stale;
  }

  it('no engine for the drain: the cells stay owed, and the run translates them', async () => {
    const projectId = await makeProject(['tr', 'de', 'es'], { 'race.k': { source: 'Hello' } });
    const stale = await pendingBeforeTheRun(projectId, 'race.k', ['tr', 'de', 'es']);

    const runId = await startRun(depsWith({ google: engine('google') }), {
      ...scope(projectId),
      uid: UID,
    });
    // Control: the run counted the three cells and took them over.
    expect((await run(projectId, runId)).total).toBe(3);
    const taken = await db.collection(`projects/${projectId}/mtQueue`).get();
    expect(taken.docs.map((doc) => (doc.data() as MtQueueDoc).runId)).toEqual([
      runId,
      runId,
      runId,
    ]);

    // The drain works on what it read. It has no engine, so it must leave the cells to the run.
    const drain = depsWith({});
    const project = (await db.doc(`projects/${projectId}`).get()).data() as ProjectDoc;
    await submitCells(
      drain,
      projectId,
      project,
      await projectProviders(drain, projectId, project),
      stale,
      emptyReport(),
    );
    await driveRun(depsWith({ google: engine('google') }), projectId, runId, UNBOUNDED);

    expect(await run(projectId, runId)).toMatchObject({ status: 'done', done: 3, failed: 0 });
  });

  it('a cell filled by a person meanwhile: counted skipped, and the run finishes', async () => {
    const projectId = await makeProject(['tr'], { 'race.k': { source: 'Hello' } });
    const stale = await pendingBeforeTheRun(projectId, 'race.k', ['tr']);
    const google = engine('google');
    const runId = await startRun(depsWith({ google }), { ...scope(projectId), uid: UID });
    expect((await run(projectId, runId)).total).toBe(1);

    await db.doc(`projects/${projectId}/keys/race.k`).update({
      'translations.tr': 'Merhaba',
      'status.tr': 'reviewed',
    });
    const drain = depsWith({ google });
    const project = (await db.doc(`projects/${projectId}`).get()).data() as ProjectDoc;
    await submitCells(
      drain,
      projectId,
      project,
      await projectProviders(drain, projectId, project),
      stale,
      emptyReport(),
    );
    await driveRun(depsWith({ google }), projectId, runId, UNBOUNDED);

    const after = await run(projectId, runId);
    expect(after).toMatchObject({ status: 'done', done: 0, skipped: 1, failed: 0 });
    expect(google.calls).toBe(0);
    expect((await key(projectId, 'race.k')).translations.tr).toBe('Merhaba');
  });
});

/**
 * THE OTHER HALF OF THE SAME CI FAILURE: an enqueue that read "no document" before the run wrote
 * its cells, and wrote after. Its plain `set` replaced the run's cells and dropped their run id,
 * so the run's own drive found nothing `pending` that was its own and returned at "0 of 3", and
 * whichever worker translated the cells later had no run to tell.
 *
 * The interleaving is forced, not timed: the first read through this `db` completes, then the run
 * starts and writes, then the enqueue goes on.
 */
describe('an enqueue racing the start of a run over the same cells', () => {
  it('does not take the cells away from the run', async () => {
    const projectId = await makeProject(['tr', 'de', 'es'], { 'race.k': { source: 'Hello' } });
    const google = engine('google');
    let started: Promise<string> | undefined;
    const racing = new Proxy(db, {
      get(target, property) {
        if (property === 'getAll') {
          return async (...refs: Parameters<Firestore['getAll']>) => {
            // Read first ("no document"), THEN let the run write, then go on to the write.
            const read = await target.getAll(...refs);
            if (started === undefined) {
              started = startRun(depsWith({ google }), { ...scope(projectId), uid: UID });
              await started;
            }
            return read;
          };
        }
        if (property === 'runTransaction') {
          // A transactional enqueue cannot be interleaved from outside (the run's write would wait
          // on its locks), so the run goes first and the enqueue must leave its cells alone.
          return async (...args: Parameters<Firestore['runTransaction']>) => {
            if (started === undefined) {
              started = startRun(depsWith({ google }), { ...scope(projectId), uid: UID });
              await started;
            }
            return target.runTransaction(...args);
          };
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    await enqueueMachineTranslation(racing, {
      projectId,
      cells: ['tr', 'de', 'es'].map((locale) => ({
        keyId: 'race.k',
        locale,
        reason: 'empty' as const,
      })),
    });
    // Control: the run did start inside the enqueue, and counted the three cells.
    if (started === undefined) throw new Error('the enqueue never read through the proxy');
    const runId = await started;
    expect((await run(projectId, runId)).total).toBe(3);

    await driveRun(depsWith({ google }), projectId, runId, UNBOUNDED);
    const after = await run(projectId, runId);
    expect(after).toMatchObject({ status: 'done', done: 3, skipped: 0, failed: 0 });
    expect((await key(projectId, 'race.k')).translations.tr).toBe('[tr] Hello');
  });
});

describe('52 locales × 500 keys', () => {
  it('stops at the callable budget, and the scheduled worker continues it to done', async () => {
    const locales = Array.from({ length: 52 }, (_, i) => `x${String(i).padStart(2, '0')}`);
    const id = await makeProject(locales, emptyKeys(500), { mtProviderChain: ['google'] });
    // A clock that moves one second every time anything reads it, so "the budget" is a count of
    // steps rather than wall time, and the test is deterministic.
    let ticks = 0;
    const now = () => new Date(T0.getTime() + (ticks += 1) * 1000);
    const google = engine('google');
    const deps = depsWith({ google }, now);

    const result = await runBulkTranslation(
      deps,
      { ...scope(id), uid: UID },
      {
        deadline: new Date(T0.getTime() + 60_000),
        marginMs: 0,
      },
    );
    expect(result.total).toBe(26_000);
    // The callable ran out of budget mid-run: this is the continuation case, not a short run.
    expect(result.status).toBe('running');
    expect(result.done).toBeGreaterThan(0);
    expect(result.done).toBeLessThan(26_000);

    // The scheduled continuation: the worker's own per-project pass, until the run settles.
    const project = (await db.doc(`projects/${id}`).get()).data() as ProjectDoc;
    let passes = 0;
    while ((await run(id, result.runId)).status === 'running') {
      await workProject(deps, id, project);
      passes += 1;
      expect(passes).toBeLessThan(30);
    }
    const final = await run(id, result.runId);
    expect(final).toMatchObject({
      status: 'done',
      total: 26_000,
      done: 26_000,
      skipped: 0,
      failed: 0,
    });
    expect(google.asked).toHaveLength(26_000);
    const pending = (
      await db.collection(`projects/${id}/mtQueue`).where('state', '==', 'pending').count().get()
    ).data().count;
    expect(pending).toBe(0);
  }, 900_000);
});

/* ----------------------------------------------------------------------------------------------- */
/* Activity (lane G)                                                                               */
/* ----------------------------------------------------------------------------------------------- */

describe('the workspace activity feed', () => {
  async function inWorkspace(id: string): Promise<string> {
    const ws = `ws-${id}`;
    await db.doc(`projects/${id}`).update({ workspaceId: ws, name: 'Cobalt' });
    await db
      .doc(`workspaces/${ws}/members/${UID}`)
      .set({ role: 'developer', locales: [], email: 'ece.k@locapush.com' });
    return ws;
  }

  async function activityOf(projectId: string) {
    const snapshot = await db.collection('activity').where('projectId', '==', projectId).get();
    return snapshot.docs.map((doc) => doc.data());
  }

  it('a run that finishes writes one entry, with the cells it translated', async () => {
    const id = await makeProject(['tr', 'de'], emptyKeys(2), { mtProviderChain: ['google'] });
    const ws = await inWorkspace(id);
    const result = await runBulkTranslation(
      depsWith({ google: engine('google') }),
      { ...scope(id), uid: UID },
      UNBOUNDED,
    );
    expect(result.status).toBe('done');
    const entries = await activityOf(id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      workspaceId: ws,
      projectId: id,
      actor: UID,
      type: 'translation_run.done',
      payload: {
        runId: result.runId,
        done: 4,
        skipped: 0,
        failed: 0,
        actorName: 'Ece',
        summary: 'auto translated 4 strings in Cobalt',
      },
    });
  });

  it('a run the scheduled worker finishes writes it too, once', async () => {
    const id = await makeProject(['tr'], emptyKeys(3), { mtProviderChain: ['google'] });
    await inWorkspace(id);
    const deps = depsWith({ google: engine('google') });
    // No budget at all: the callable starts the run and leaves every cell to the worker.
    const result = await runBulkTranslation(
      deps,
      { ...scope(id), uid: UID },
      { deadline: T0, marginMs: 1 },
    );
    expect(result.status).toBe('running');
    expect(await activityOf(id)).toEqual([]);
    const project = (await db.doc(`projects/${id}`).get()).data() as ProjectDoc;
    await workProject(deps, id, project);
    await workProject(deps, id, project);
    expect((await run(id, result.runId)).status).toBe('done');
    const entries = await activityOf(id);
    expect(entries.map((e) => (e.payload as { summary: string }).summary)).toEqual([
      'auto translated 3 strings in Cobalt',
    ]);
  });

  it('control: a project with no workspace writes nothing', async () => {
    const id = await makeProject(['tr'], emptyKeys(1), { mtProviderChain: ['google'] });
    const result = await runBulkTranslation(
      depsWith({ google: engine('google') }),
      { ...scope(id), uid: UID },
      UNBOUNDED,
    );
    expect(result.status).toBe('done');
    expect(await activityOf(id)).toEqual([]);
  });
});
