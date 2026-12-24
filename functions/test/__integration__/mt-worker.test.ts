/**
 * Enqueue -> drain -> write back, end to end, against a real Firestore emulator
 * and a fake Anthropic client.
 *
 * WHAT THIS SUITE IS FOR. The unit tests next door prove the pure decisions: what
 * a request looks like, what an `expired` result means, which caller is refused.
 * None of them touches a document. Between them and `rules-tests/` there is a
 * hole the width of the whole write layer -- the panel lane has already shipped
 * one bug straight through it, a bulk machine-translate that wrote `mtQueue`
 * from the browser with 79 green unit tests behind it. So everything here runs
 * the REAL functions from `src/mt/` against REAL documents and reads them back to
 * say what landed.
 *
 * NO NETWORK, EVER. The only thing faked is {@link FakeBatchClient}, which stands
 * exactly where the Anthropic SDK stands and returns the SDK's own result shapes.
 * The PROVIDER above it is the shipped `claudeTranslationProvider`, so the prompt
 * building, the `custom_id` round trip and the classification are all the real
 * ones. Nobody's money is spent to run this suite, and `createCalls` is asserted
 * so a silently unused fake cannot pass for a working one.
 *
 * THE SECOND SUITE AT THE BOTTOM drives a provider that answers in one call --
 * the shape a REST engine would have -- through the same worker, because a
 * fallback path nothing exercises is a claim rather than a behaviour.
 *
 * NO SKIP PATH. If `FIRESTORE_EMULATOR_HOST` is not set the suite fails in
 * `beforeAll`, and it then writes and reads back a control document before any
 * assertion is trusted. A suite that skips itself when its instrument is missing
 * reports success while measuring nothing; this repo has caught four of those.
 */

import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CAN_TRANSLATE,
  cannotTranslate,
  mtQueueDocId,
  plainTextCapability,
  unavailableProvider,
  type KeyDoc,
  type KeyHistoryDoc,
  type MtProvider,
  type MtQueueDoc,
  type ProjectDoc,
  type TranslationProvider,
  type TranslationRequest,
  type TranslationResult,
} from '@locapush/shared';
import { authorizeCaller, enqueueMachineTranslation } from '../../src/mt/enqueue';
import { customIdFor } from '../../src/mt/request';
import { claudeTranslationProvider } from '../../src/mt/providers/claude';
import { translationProviderFor } from '../../src/mt/providers';
import { drainProjectNow, runMtWorker, type MtWorkerReport } from '../../src/mt/worker';
import type { MtBatchClient, MtBatchIndividualResponse, MtBatchRequest } from '../../src/mt/client';
import { expiredResult, refusedResult, translatedResult } from '../mt-fixtures';

/** Where the Anthropic SDK would be. It records what it was asked and answers canned results. */
class FakeBatchClient implements MtBatchClient {
  readonly submitted: { id: string; requests: MtBatchRequest[] }[] = [];
  createCalls = 0;
  hasEndedCalls = 0;
  resultsCalls = 0;
  private readonly endedIds = new Set<string>();
  private readonly resultsById = new Map<string, MtBatchIndividualResponse[]>();

  create(requests: readonly MtBatchRequest[]): Promise<string> {
    this.createCalls += 1;
    const id = `batch_${String(this.submitted.length)}`;
    this.submitted.push({ id, requests: [...requests] });
    return Promise.resolve(id);
  }

  hasEnded(batchId: string): Promise<boolean> {
    this.hasEndedCalls += 1;
    return Promise.resolve(this.endedIds.has(batchId));
  }

  results(batchId: string): Promise<AsyncIterable<MtBatchIndividualResponse>> {
    this.resultsCalls += 1;
    const rows = this.resultsById.get(batchId) ?? [];
    return Promise.resolve(
      (async function* () {
        for (const row of rows) yield await Promise.resolve(row);
      })(),
    );
  }

  /** Make a batch's results available, as if the job had finished. */
  end(batchId: string, rows: readonly MtBatchIndividualResponse[]): void {
    this.endedIds.add(batchId);
    this.resultsById.set(batchId, [...rows]);
  }

  /**
   * The MOST RECENT batch carrying a given queue document's request.
   *
   * From the end, not the start: a retried cell appears in several batches, and
   * ending the first one again would be ending a job that is already drained.
   */
  batchHolding(queueDocId: string): { id: string; requests: MtBatchRequest[] } {
    const customId = customIdFor(queueDocId);
    for (let i = this.submitted.length - 1; i >= 0; i -= 1) {
      const batch = this.submitted[i];
      if (batch?.requests.some((request) => request.custom_id === customId) === true) return batch;
    }
    throw new Error(`no batch holds ${queueDocId}`);
  }
}

const MEMBER_UID = 'uid-member';
const MEMBER = { uid: MEMBER_UID, emailVerified: true, email: 'cem@locapush.com' };
/** Fixed so the usage bucket is a value the test can name rather than guess. */
const RUN_AT = new Date('2026-09-10T12:00:00Z');
/**
 * Month, PROVIDER, then the variant that varies the rate. The provider segment was added
 * when a per-character engine started recording characters: without it `google` and a Claude
 * model share a namespace and nothing can tell a token bucket from a character one.
 */
const USAGE_BUCKET = '2026-09#claude#claude-sonnet-5';

const SOURCE_TITLE = 'Welcome back, {name}';
const SOURCE_ITEMS = '{count, plural, one{1 item} other{# items}}';

let app: App;
let db: Firestore;
let projectId: string;

function projectRef() {
  return db.collection('projects').doc(projectId);
}

async function queueDoc(id: string): Promise<MtQueueDoc | undefined> {
  const snapshot = await projectRef().collection('mtQueue').doc(id).get();
  return snapshot.data() as MtQueueDoc | undefined;
}

async function keyDoc(id: string): Promise<KeyDoc | undefined> {
  const snapshot = await projectRef().collection('keys').doc(id).get();
  return snapshot.data() as KeyDoc | undefined;
}

async function project(): Promise<Record<string, unknown>> {
  const snapshot = await projectRef().get();
  return snapshot.data() ?? {};
}

/**
 * ONE CLIENT FOR THE WHOLE FILE, because one queue is what is being tested.
 *
 * A fresh fake per test would mean each test submitting its own batches, which
 * is not the thing that happens: a cell is submitted by one run and answered by
 * a later one, and the state that carries between them is the whole point.
 */
const client = new FakeBatchClient();

/**
 * The REAL Claude provider, over the fake SDK client.
 *
 * The seam the worker is given is the PROVIDER, not the batch client, so the
 * provider under test here is the shipped one: `claudeTranslationProvider`
 * builds the prompts, hashes the `custom_id`s and classifies the results exactly
 * as it does in production, and only the socket underneath it is fake.
 */
function claudeProvider(project: ProjectDoc): TranslationProvider {
  return claudeTranslationProvider({
    client,
    model: project.mtModel,
    sourceLocale: project.sourceLocale,
  });
}

function run(): Promise<MtWorkerReport> {
  return runMtWorker({
    db,
    provider: (_name, project) => claudeProvider(project),
    now: () => RUN_AT,
  });
}

beforeAll(async () => {
  if (process.env.FIRESTORE_EMULATOR_HOST === undefined) {
    throw new Error(
      'FIRESTORE_EMULATOR_HOST is unset. Run this suite through `firebase emulators:exec --only firestore`; it must never quietly skip.',
    );
  }
  app = initializeApp(
    { projectId: process.env.GCLOUD_PROJECT ?? 'demo-locapush' },
    `mt-${String(Date.now())}`,
  );
  db = getFirestore(app);

  // THE LIVENESS CONTROL. One write and one read back before anything else is
  // believed: a misconfigured host would otherwise make every "document absent"
  // assertion below pass for the wrong reason.
  const control = db.collection('mtWorkerControl').doc(`c${String(Date.now())}`);
  await control.set({ ok: true });
  expect((await control.get()).data()).toEqual({ ok: true });
  await control.delete();

  // A project of this suite's own. No `clearFirestore`: another emulator client
  // may be pointed at the same instance.
  projectId = `mt-worker-${String(Date.now())}`;
  const projectDoc: ProjectDoc = {
    name: 'MT worker',
    platform: 'flutter',
    sourceLocale: 'en',
    locales: ['tr', 'de'],
    rtlLocales: [],
    memberUids: [MEMBER_UID],
    keyCount: 2,
    publishedVersion: 0,
    draftDirty: false,
    autoRetranslateOutdated: false,
    mtModel: 'claude-sonnet-5',
    createdAt: { seconds: 0, nanoseconds: 0 },
    updatedAt: { seconds: 0, nanoseconds: 0 },
  };
  // Item 1: `authorizeCaller` reads only the WORKSPACE role, so the member is a developer of a
  // workspace of this suite's own (plus a translator, who must be refused), and the project is
  // filed under it. The legacy document is still written: it must change nothing.
  const workspaceId = `ws-${projectId}`;
  await projectRef().set({ ...projectDoc, workspaceId });
  await projectRef()
    .collection('members')
    .doc(MEMBER_UID)
    .set({ role: 'admin', email: MEMBER.email });
  await db
    .doc(`workspaces/${workspaceId}/members/${MEMBER_UID}`)
    .set({ role: 'developer', locales: [], email: MEMBER.email });
  await db
    .doc(`workspaces/${workspaceId}/members/uid-translator`)
    .set({ role: 'translator', locales: ['tr'], email: 'translator@locapush.com' });
  await projectRef()
    .collection('members')
    .doc('uid-legacy-only')
    .set({ role: 'admin', email: 'legacy@locapush.com' });

  const keys: Record<string, KeyDoc> = {
    'app.home.title': {
      name: 'app.home.title',
      namespace: 'app',
      description: 'Headline on the home screen',
      tags: [],
      type: 'text',
      placeholders: [{ name: 'name', type: 'string' }],
      translations: { en: SOURCE_TITLE, tr: '', de: '' },
      status: { en: 'source', tr: 'empty', de: 'empty' },
      sourceUpdatedAt: { seconds: 0, nanoseconds: 0 },
      updatedAt: { seconds: 0, nanoseconds: 0 },
      dirty: false,
      updatedBy: MEMBER_UID,
    },
    'app.cart.items': {
      name: 'app.cart.items',
      namespace: 'app',
      description: 'Cart line count',
      tags: [],
      type: 'plural',
      placeholders: [{ name: 'count', type: 'int' }],
      translations: { en: SOURCE_ITEMS, tr: '', de: '' },
      status: { en: 'source', tr: 'empty', de: 'empty' },
      sourceUpdatedAt: { seconds: 0, nanoseconds: 0 },
      updatedAt: { seconds: 0, nanoseconds: 0 },
      dirty: false,
      updatedBy: MEMBER_UID,
    },
  };
  for (const [id, doc] of Object.entries(keys)) {
    await projectRef().collection('keys').doc(id).set(doc);
  }
}, 60_000);

afterAll(async () => {
  await deleteApp(app);
});

describe('the machine-translation lane, end to end', () => {
  const titleTr = mtQueueDocId('app.home.title', 'tr');
  const titleDe = mtQueueDocId('app.home.title', 'de');
  const itemsTr = mtQueueDocId('app.cart.items', 'tr');
  const itemsDe = mtQueueDocId('app.cart.items', 'de');
  const missingTr = mtQueueDocId('app.missing.key', 'tr');

  it('authorises the caller against the real workspace membership', async () => {
    // The control: a real member of a real project is let through. Without it
    // the refusals below could all be a broken fixture.
    await expect(authorizeCaller(db, projectId, MEMBER)).resolves.toBeUndefined();
    await expect(authorizeCaller(db, projectId, { ...MEMBER, uid: 'uid-stranger' })).resolves.toBe(
      'not-a-member',
    );
    // Item 1: the legacy project document alone is not a membership...
    await expect(
      authorizeCaller(db, projectId, { ...MEMBER, uid: 'uid-legacy-only' }),
    ).resolves.toBe('not-a-member');
    // ...and a translator of the workspace may not spend the project's translation budget.
    await expect(
      authorizeCaller(db, projectId, { ...MEMBER, uid: 'uid-translator' }),
    ).resolves.toBe('role-not-allowed');
    await expect(authorizeCaller(db, projectId, undefined)).resolves.toBe('unauthenticated');
    await expect(
      authorizeCaller(db, projectId, { ...MEMBER, email: 'evil@locapush.com.attacker.com' }),
    ).resolves.toBe('domain-not-allowed');
  });

  it('enqueues one document per cell, and collapses a second request onto it', async () => {
    const first = await enqueueMachineTranslation(db, {
      projectId,
      cells: [
        { keyId: 'app.home.title', locale: 'tr', reason: 'empty' },
        { keyId: 'app.home.title', locale: 'de', reason: 'empty' },
        { keyId: 'app.cart.items', locale: 'tr', reason: 'empty' },
        { keyId: 'app.cart.items', locale: 'de', reason: 'empty' },
        { keyId: 'app.missing.key', locale: 'tr', reason: 'empty' },
        // A locale this project does not target: a stale plan, not an error.
        { keyId: 'app.home.title', locale: 'fr', reason: 'empty' },
      ],
    });
    expect(first).toEqual({ queued: 5, alreadyQueued: 0, skipped: 1 });

    const doc = await queueDoc(titleTr);
    expect(doc?.state).toBe('pending');
    expect(doc?.attempts).toBe(0);
    expect(doc?.keyId).toBe('app.home.title');

    // Pressing translate twice must not buy the same translation twice.
    const second = await enqueueMachineTranslation(db, {
      projectId,
      cells: [{ keyId: 'app.home.title', locale: 'tr', reason: 'empty' }],
    });
    expect(second).toEqual({ queued: 0, alreadyQueued: 1, skipped: 0 });
  });

  it('submits one batch per target locale and marks the cells in flight', async () => {
    const report = await run();

    // The fake was actually called. Without this the assertions below could all
    // hold on a worker that did nothing at all.
    expect(client.createCalls).toBe(2);
    expect(report.batchesSubmitted).toBe(2);
    expect(report.cellsSubmitted).toBe(4);

    // ONE BATCH PER LOCALE: the two Turkish cells share a job, and neither is in
    // the German one.
    expect(client.batchHolding(titleTr).id).toBe(client.batchHolding(itemsTr).id);
    expect(client.batchHolding(titleDe).id).toBe(client.batchHolding(itemsDe).id);
    expect(client.batchHolding(titleTr).id).not.toBe(client.batchHolding(titleDe).id);
    expect(client.batchHolding(titleTr).requests).toHaveLength(2);

    const doc = await queueDoc(titleTr);
    expect(doc?.state).toBe('in_flight');
    expect(doc?.attempts).toBe(1);
    expect(doc?.batchId).toBe(client.batchHolding(titleTr).id);

    // The cell whose key does not exist was finished without a request, rather
    // than sent to the API to fail there.
    const missing = await queueDoc(missingTr);
    expect(missing?.state).toBe('done');
    expect(missing?.error).toContain('no longer exists');
    expect(
      client.submitted.some((batch) =>
        batch.requests.some((request) => request.custom_id === customIdFor(missingTr)),
      ),
    ).toBe(false);
  });

  it('writes results back by custom_id even when they arrive in the wrong order', async () => {
    const turkish = client.batchHolding(titleTr).id;
    const german = client.batchHolding(titleDe).id;

    // REVERSED. If anything matched by position, `app.cart.items` would be given
    // the title's translation -- and that swap would be invisible except that
    // the plural validation would then fail for the wrong reason.
    client.end(turkish, [
      translatedResult(customIdFor(itemsTr), '{count, plural, one{1 öğe} other{# öğe}}', {
        input: 120,
        output: 30,
      }),
      translatedResult(customIdFor(titleTr), 'Tekrar hoş geldin, {name}', {
        input: 80,
        output: 10,
      }),
    ]);
    client.end(german, [
      refusedResult(customIdFor(titleDe), 'cyber'),
      expiredResult(customIdFor(itemsDe)),
    ]);

    const report = await run();
    expect(client.resultsCalls).toBe(2);
    expect(report.batchesPolled).toBe(2);
    expect(report.cellsApplied).toBe(2);
    expect(report.cellsFailed).toBe(1);
    expect(report.cellsRetried).toBe(1);

    const title = await keyDoc('app.home.title');
    expect(title?.translations.tr).toBe('Tekrar hoş geldin, {name}');
    expect(title?.status.tr).toBe('machine');
    expect(title?.dirty).toBe(true);
    expect(title?.updatedBy).toBe('system:mt');
    // German refused, so nothing was written there and the hole is still a hole.
    expect(title?.status.de).toBe('empty');

    const items = await keyDoc('app.cart.items');
    expect(items?.translations.tr).toBe('{count, plural, one{1 öğe} other{# öğe}}');
    expect(items?.status.tr).toBe('machine');

    const history = await projectRef()
      .collection('keys')
      .doc('app.home.title')
      .collection('history')
      .get();
    expect(history.size).toBe(1);
    const entry = history.docs[0]?.data() as KeyHistoryDoc | undefined;
    expect(entry?.kind).toBe('machine');
    expect(entry?.locale).toBe('tr');
    expect(entry?.after).toBe('Tekrar hoş geldin, {name}');
    // A translation always says which engine produced it. The DATA is the
    // requirement; whether the drawer's sentence names the engine is copy, and
    // that sentence is deliberately untouched.
    expect(entry?.provider).toBe('claude');

    // And on the queue result, for every outcome -- the one that landed, the
    // one that was refused, and the one that was retried and is in flight again.
    expect((await queueDoc(titleTr))?.provider).toBe('claude');
    expect((await queueDoc(titleDe))?.provider).toBe('claude');

    // A refusal stops for good.
    const refused = await queueDoc(titleDe);
    expect(refused?.state).toBe('failed');
    expect(refused?.error).toContain('refused');

    // An expired batch does NOT stop: `MtQueueState` has no `expired`, and
    // `pending` already means "owed, not in flight". The same run then submits
    // it again, so what is observable afterwards is a second attempt in flight.
    const retried = await queueDoc(itemsDe);
    expect(retried?.state).toBe('in_flight');
    // Re-pinned by the resubmit in the same run. Between the two it was
    // `pending` with no `provider` at all, which is what lets a project's
    // changed default reach a cell that has not been spent on yet.
    expect(retried?.provider).toBe('claude');
    expect(retried?.attempts).toBe(2);
    expect(retried?.batchId).toBe(client.batchHolding(itemsDe).id);
    expect(retried?.batchId).not.toBe(german);

    const projectData = await project();
    expect(projectData.draftDirty).toBe(true);

    // TOKENS. Two translations (120+80 in, 30+10 out) and one refusal, which is
    // an HTTP 200 that was billed (100 in, 20 out). The expired cell cost
    // nothing and contributes nothing.
    const usage = (projectData.mtUsage as Record<string, Record<string, number>> | undefined)?.[
      USAGE_BUCKET
    ];
    expect(usage).toEqual({
      inputTokens: 300,
      outputTokens: 60,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      cells: 3,
      // Zero, and asserted rather than omitted: Claude is billed per token, and a
      // character count that started moving on a token bucket would be a bug in the
      // engine's billing kind, not a harmless extra field.
      charactersSent: 0,
    });

    // Per cell as well as per month, so a total can be traced to what made it.
    const cell = (await queueDoc(titleTr)) as (MtQueueDoc & { inputTokens?: number }) | undefined;
    expect(cell?.inputTokens).toBe(80);
  });

  it('keeps retrying an expired cell until its attempts run out, then stops', async () => {
    // Attempts stand at 2. One more expiry takes it to 3, and the expiry after
    // that is the one that gives up: this is the loop the retry budget exists to
    // close, and nothing but running it proves the budget is enforced.
    client.end(client.batchHolding(itemsDe).id, [expiredResult(customIdFor(itemsDe))]);
    await run();
    expect((await queueDoc(itemsDe))?.attempts).toBe(3);
    expect((await queueDoc(itemsDe))?.state).toBe('in_flight');

    client.end(client.batchHolding(itemsDe).id, [expiredResult(customIdFor(itemsDe))]);
    await run();

    const dead = await queueDoc(itemsDe);
    expect(dead?.state).toBe('failed');
    expect(dead?.error).toContain('gave up');
    // MIRRORED ONTO THE KEY, because the panel cannot read the queue: without this the cell is
    // just empty, and the key sits in the Empty filter with nothing saying the worker gave up.
    expect((await keyDoc(itemsDe.split(':')[0] ?? ''))?.mtFailed?.de).toBe(dead?.error);
    // `failed` is a result, and a result says which engine produced it.
    expect(dead?.provider).toBe('claude');

    // And a failed cell is not picked up again.
    const before = client.createCalls;
    const report = await run();
    expect(report.cellsSubmitted).toBe(0);
    expect(client.createCalls).toBe(before);
  });

  it('fails a translation that dropped a placeholder, and says so on the key', async () => {
    await enqueueMachineTranslation(db, {
      projectId,
      cells: [{ keyId: 'app.home.title', locale: 'de', reason: 'empty' }],
    });
    // The refused cell was `failed`, so asking again re-queues the same document.
    expect((await queueDoc(titleDe))?.state).toBe('pending');

    await run();
    // `{name}` is gone. Nobody reviewing 55 locales would catch this by eye.
    client.end(client.batchHolding(titleDe).id, [
      translatedResult(customIdFor(titleDe), 'Willkommen zurück'),
    ]);
    const report = await run();

    expect(report.cellsFailed).toBe(1);
    expect(report.cellsApplied).toBe(0);
    const key = await keyDoc('app.home.title');
    expect(key?.status.de).toBe('empty');
    expect(key?.mtError).toContain('placeholder');
    expect(key?.mtFailed?.de).toBe(key?.mtError);
    expect((await queueDoc(titleDe))?.state).toBe('failed');

    // AND A RE-RUN THAT LANDS CLEARS THE MARK, for this locale. Without this the Failed filter
    // would keep a key that has since been translated, which is the very complaint it answers.
    await enqueueMachineTranslation(db, {
      projectId,
      cells: [{ keyId: 'app.home.title', locale: 'de', reason: 'empty' }],
    });
    // ASKING AGAIN SHEDS THE OLD FAILURE at once, so the panel reads the cell as waiting rather
    // than as failed while the retry runs. Turkish was never marked and nothing was written there.
    expect((await keyDoc('app.home.title'))?.mtFailed).toEqual({});

    // A mark the enqueue did not clear (written by hand here, as an older build would have left
    // one) must still go when the translation lands: that is the worker's half of the lifetime.
    await db
      .doc(`projects/${projectId}/keys/app.home.title`)
      .update({ 'mtFailed.de': 'left over from an older build' });
    await run();
    client.end(client.batchHolding(titleDe).id, [
      translatedResult(customIdFor(titleDe), 'Willkommen zurück, {name}'),
    ]);
    await run();
    const fixed = await keyDoc('app.home.title');
    expect(fixed?.status.de).toBe('machine');
    expect(fixed?.mtFailed?.de).toBeUndefined();
  });

  it('carries a per-action provider override onto the queue documents', async () => {
    // `app.missing.key` has no key document, so this whole test costs no request
    // at all: the worker finishes the cell without asking anyone to translate it.
    await enqueueMachineTranslation(db, {
      projectId,
      cells: [{ keyId: 'app.missing.key', locale: 'tr', reason: 'empty' }],
      provider: 'claude',
    });
    expect((await queueDoc(missingTr))?.providerOverride).toBe('claude');
    // Not yet the provider it RAN on: that is pinned at submit, and a pending
    // cell deliberately carries none so a changed project default can still
    // reach it.
    expect((await queueDoc(missingTr))?.provider).toBeUndefined();
    await run();

    // A later action that names no provider drops the override rather than
    // inheriting the last one: the queue document is written with `set`, not
    // merged.
    await enqueueMachineTranslation(db, {
      projectId,
      cells: [{ keyId: 'app.missing.key', locale: 'tr', reason: 'empty' }],
    });
    const reset = await queueDoc(missingTr);
    expect(reset?.state).toBe('pending');
    expect(reset?.providerOverride).toBeUndefined();
    await run();
  });

  it('drops a translation the key has since outgrown rather than overwriting it', async () => {
    await enqueueMachineTranslation(db, {
      projectId,
      cells: [{ keyId: 'app.cart.items', locale: 'de', reason: 'empty' }],
    });
    await run();

    // A person fills the cell while the batch is in flight. `fillMachine`
    // refuses to overwrite reviewed work, and the worker must respect that
    // rather than write around it.
    await projectRef().collection('keys').doc('app.cart.items').update({
      'translations.de': '{count, plural, one{1 Artikel} other{# Artikel}}',
      'status.de': 'reviewed',
    });

    client.end(client.batchHolding(itemsDe).id, [
      translatedResult(customIdFor(itemsDe), '{count, plural, one{1 Ding} other{# Ding}}'),
    ]);
    await run();

    const key = await keyDoc('app.cart.items');
    expect(key?.status.de).toBe('reviewed');
    expect(key?.translations.de).toBe('{count, plural, one{1 Artikel} other{# Artikel}}');
    const cell = await queueDoc(itemsDe);
    expect(cell?.state).toBe('done');
    expect(cell?.error).toContain('superseded');
  });

  it('fails a plural that dropped the # the source shows, and says so on the key', async () => {
    // The product owner's rule of 2026-09-11, through the whole lane rather than through
    // `validateTranslation` alone, because what a HUMAN is left with is a `mtError` sentence and
    // an unfilled cell -- and the sentence used to come from a two-branch ternary that would
    // have called this "the wrong plural categories".
    //
    // A KEY OF THIS TEST'S OWN. The fixture's plural cells are already filled by the tests
    // above, so a rejection here would be indistinguishable from `fillMachine` refusing to
    // overwrite them -- the same shape of green that measures nothing.
    const hashKey: KeyDoc = {
      name: 'app.cart.hash',
      namespace: 'app',
      description: 'Cart line count, second key',
      tags: [],
      type: 'plural',
      placeholders: [{ name: 'count', type: 'int' }],
      translations: { en: SOURCE_ITEMS, tr: '', de: '' },
      status: { en: 'source', tr: 'empty', de: 'empty' },
      sourceUpdatedAt: { seconds: 0, nanoseconds: 0 },
      updatedAt: { seconds: 0, nanoseconds: 0 },
      dirty: false,
      updatedBy: MEMBER_UID,
    };
    await projectRef().collection('keys').doc('app.cart.hash').set(hashKey);
    const hashTr = mtQueueDocId('app.cart.hash', 'tr');

    await enqueueMachineTranslation(db, {
      projectId,
      cells: [{ keyId: 'app.cart.hash', locale: 'tr', reason: 'empty' }],
    });
    await run();

    // Right argument, right categories for Turkish, right placeholders -- and no number in the
    // `other` form. Every check that existed before this rule passes it.
    client.end(client.batchHolding(hashTr).id, [
      translatedResult(customIdFor(hashTr), '{count, plural, one{1 öğe} other{öğe}}'),
    ]);
    const report = await run();

    expect(report.cellsFailed).toBe(1);
    expect(report.cellsApplied).toBe(0);
    const key = await keyDoc('app.cart.hash');
    expect(key?.status.tr).toBe('empty');
    expect(key?.translations.tr).toBe('');
    // The sentence names the locale and the damage, in the words the rule is about.
    expect(key?.mtError).toBe('machine translation for tr dropped the # that prints the number');
    expect((await queueDoc(hashTr))?.state).toBe('failed');
  });
});

/**
 * The other half of the contract: an engine that answers in ONE CALL.
 *
 * WHY THIS SUITE EXISTS. `TranslationProvider.translate` is what makes "adding a
 * provider is a new file, not a refactor" true, and the worker's fallback to it
 * is the only part of that claim that is code rather than prose. Nothing in
 * production takes this path today -- Claude is job-based -- so without a test
 * it would be a branch nobody had ever run.
 *
 * It is a SEPARATE PROJECT with its own keys, because `runMtWorker` iterates
 * every project and the suite above owns its own queue. The resolver below hands
 * the inline provider to this project and the real Claude provider to every
 * other, which is also, incidentally, the two-engines-in-one-run case.
 *
 * The provider is named `'claude'` because that is the only member `MtProvider`
 * has while there is one implementation. What is under test is the WORKER's
 * branch on `supportsBatchLifecycle`, not the name.
 */
describe('a provider that answers in one call', () => {
  const INLINE_PROJECT = 'MT worker, inline provider';
  const GREETING = 'Hello {name}';
  let inlineId: string;
  const asked: TranslationRequest[] = [];

  /** Four answers, one per way a one-call provider can answer -- including not at all. */
  const inlineProvider: TranslationProvider = {
    name: 'claude',
    // Says yes to everything, which is correct for a stand-in for Claude and is
    // NOT what makes the chain interesting -- the suite at the bottom of this
    // file is where engines that say no are driven through the worker.
    capabilities: () => Promise.resolve(CAN_TRANSLATE),
    translate(requests) {
      asked.push(...requests);
      const results: TranslationResult[] = [];
      for (const request of requests) {
        const ref = { keyName: request.keyName, targetLocale: request.targetLocale };
        if (request.keyName === 'inline.refused') {
          results.push({ ...ref, error: { message: 'engine declined', retryable: false } });
        } else if (request.keyName === 'inline.dropped') {
          // Structurally wrong: `{name}` is gone. The provider does not know or
          // care -- this is an ordinary success as far as it is concerned.
          results.push({ ...ref, text: 'Merhaba' });
        } else if (request.keyName === 'inline.elision') {
          // What a real engine returns for a French or Italian translation of a
          // plural with a placeholder. It is structurally perfect by every check
          // this worker had before 2026-09-12 -- both categories present, the
          // placeholder kept, `#` kept -- and it THROWS on the device, because a
          // lone `'` before `{` opens an ICU quote that eats the closing brace.
          results.push({
            ...ref,
            text: "{count, plural, one{l'{name} #} other{l'{name} #}}",
            usage: {
              inputTokens: 10,
              outputTokens: 5,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
            },
          });
        } else if (request.keyName === 'inline.silent') {
          // Answers nothing at all for this request. The contract forbids it;
          // the worker must not leave the cell owed forever anyway.
          continue;
        } else {
          results.push({
            ...ref,
            text: 'Merhaba {name}',
            usage: {
              inputTokens: 10,
              outputTokens: 5,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
            },
          });
        }
      }
      return Promise.resolve(results);
    },
  };

  function inlineRef() {
    return db.collection('projects').doc(inlineId);
  }

  async function inlineQueue(id: string): Promise<MtQueueDoc | undefined> {
    return (await inlineRef().collection('mtQueue').doc(id).get()).data() as MtQueueDoc | undefined;
  }

  function runInline(): Promise<MtWorkerReport> {
    return runMtWorker({
      db,
      provider: (_name, p) => (p.name === INLINE_PROJECT ? inlineProvider : claudeProvider(p)),
      now: () => RUN_AT,
    });
  }

  beforeAll(async () => {
    inlineId = `mt-inline-${String(Date.now())}`;
    const doc: ProjectDoc = {
      name: INLINE_PROJECT,
      workspaceId: 'ws-mt-worker',
      platform: 'flutter',
      sourceLocale: 'en',
      locales: ['tr'],
      rtlLocales: [],
      memberUids: [MEMBER_UID],
      keyCount: 5,
      publishedVersion: 0,
      draftDirty: false,
      autoRetranslateOutdated: false,
      mtModel: 'claude-sonnet-5',
      createdAt: { seconds: 0, nanoseconds: 0 },
      updatedAt: { seconds: 0, nanoseconds: 0 },
    };
    await inlineRef().set(doc);
    const elision: KeyDoc = {
      name: 'inline.elision',
      namespace: 'inline',
      description: '',
      tags: [],
      type: 'plural',
      placeholders: [{ name: 'name', type: 'string' }],
      translations: { en: '{count, plural, one{{name} #} other{{name} #}}', tr: '' },
      status: { en: 'source', tr: 'empty' },
      sourceUpdatedAt: { seconds: 0, nanoseconds: 0 },
      updatedAt: { seconds: 0, nanoseconds: 0 },
      dirty: false,
      updatedBy: MEMBER_UID,
    };
    await inlineRef().collection('keys').doc('inline.elision').set(elision);

    for (const name of ['inline.greeting', 'inline.dropped', 'inline.refused', 'inline.silent']) {
      const key: KeyDoc = {
        name,
        namespace: 'inline',
        description: '',
        tags: [],
        type: 'text',
        placeholders: [{ name: 'name', type: 'string' }],
        translations: { en: GREETING, tr: '' },
        status: { en: 'source', tr: 'empty' },
        sourceUpdatedAt: { seconds: 0, nanoseconds: 0 },
        updatedAt: { seconds: 0, nanoseconds: 0 },
        dirty: false,
        updatedBy: MEMBER_UID,
      };
      await inlineRef().collection('keys').doc(name).set(key);
    }
    await enqueueMachineTranslation(db, {
      projectId: inlineId,
      cells: [
        { keyId: 'inline.greeting', locale: 'tr', reason: 'empty' },
        { keyId: 'inline.dropped', locale: 'tr', reason: 'empty' },
        { keyId: 'inline.refused', locale: 'tr', reason: 'empty' },
        { keyId: 'inline.silent', locale: 'tr', reason: 'empty' },
        { keyId: 'inline.elision', locale: 'tr', reason: 'empty' },
      ],
    });
  }, 60_000);

  it('writes every outcome back in the same run, opening no batch at all', async () => {
    const batchesBefore = client.createCalls;
    const report = await runInline();

    // THE CONTROL: the provider was actually asked, and the batch client was not
    // touched. Without both, everything below could hold on a worker that did
    // nothing, or on one that quietly fell back to Claude.
    expect(asked.map((request) => request.keyName).sort()).toEqual([
      'inline.dropped',
      'inline.elision',
      'inline.greeting',
      'inline.refused',
      'inline.silent',
    ]);
    expect(client.createCalls).toBe(batchesBefore);
    expect(report.batchesSubmitted).toBe(0);
    expect(report.cellsSubmitted).toBe(5);
    expect(report.cellsApplied).toBe(2);
    expect(report.cellsFailed).toBe(2);
    expect(report.cellsRetried).toBe(1);

    // It is told what it must preserve, rather than deriving it.
    expect(asked[0]?.placeholders).toEqual(['name']);
    expect(asked[0]?.pluralCategories).toEqual([]);

    const greeting = (await inlineRef().collection('keys').doc('inline.greeting').get()).data() as
      KeyDoc | undefined;
    expect(greeting?.translations.tr).toBe('Merhaba {name}');
    expect(greeting?.status.tr).toBe('machine');
    const applied = await inlineQueue(mtQueueDocId('inline.greeting', 'tr'));
    expect(applied?.state).toBe('done');
    expect(applied?.provider).toBe('claude');
    // No `in_flight` window and no job id: there is nothing to poll it with, so
    // a run that died mid-way would have left it owed rather than stranded.
    expect(applied?.batchId).toBeUndefined();
    expect(applied?.attempts).toBe(1);

    // THE APOSTROPHE CASE. The engine's answer would throw on the device; what is
    // STORED is the repaired string, and the history entry says the same thing the
    // document does -- a record that differed from the document it describes would
    // be the quiet half of this bug.
    const elision = (await inlineRef().collection('keys').doc('inline.elision').get()).data() as
      KeyDoc | undefined;
    expect(elision?.translations.tr).toBe("{count, plural, one{l''{name} #} other{l''{name} #}}");
    expect(elision?.status.tr).toBe('machine');
    expect(elision?.mtError).toBeUndefined();
    // THE CONTROL for the failure marks below: a cell that landed carries none.
    expect(elision?.mtFailed).toBeUndefined();
    const elisionHistory = await inlineRef()
      .collection('keys')
      .doc('inline.elision')
      .collection('history')
      .get();
    expect(elisionHistory.docs).toHaveLength(1);
    expect((elisionHistory.docs[0]?.data() as { after?: string } | undefined)?.after).toBe(
      "{count, plural, one{l''{name} #} other{l''{name} #}}",
    );

    const history = await inlineRef()
      .collection('keys')
      .doc('inline.greeting')
      .collection('history')
      .get();
    expect((history.docs[0]?.data() as KeyHistoryDoc | undefined)?.provider).toBe('claude');

    // VALIDATION IS THE WORKER'S, FOR EVERY PROVIDER. This engine returned a
    // perfectly ordinary success that had dropped `{name}`; it is rejected here
    // rather than special cased anywhere near the provider.
    const dropped = (await inlineRef().collection('keys').doc('inline.dropped').get()).data() as
      KeyDoc | undefined;
    expect(dropped?.status.tr).toBe('empty');
    expect(dropped?.mtError).toContain('placeholder');
    expect(dropped?.mtFailed?.tr).toBe(dropped?.mtError);
    expect((await inlineQueue(mtQueueDocId('inline.dropped', 'tr')))?.state).toBe('failed');

    // A failure the provider called terminal stops for good.
    const refused = await inlineQueue(mtQueueDocId('inline.refused', 'tr'));
    expect(refused?.state).toBe('failed');
    expect(refused?.error).toBe('engine declined');
    // And says so on the key, in the same words — `mtError` never covered this cause.
    const refusedKey = (await inlineRef().collection('keys').doc('inline.refused').get()).data() as
      KeyDoc | undefined;
    expect(refusedKey?.mtFailed).toEqual({ tr: 'engine declined' });
    expect(refusedKey?.mtError).toBeUndefined();

    // A cell the provider simply never answered goes back to `pending` WITH an
    // attempt counted, so the retry budget closes the loop instead of it being
    // translated forever.
    const silent = await inlineQueue(mtQueueDocId('inline.silent', 'tr'));
    expect(silent?.state).toBe('pending');
    expect(silent?.attempts).toBe(1);
    expect(silent?.error).toContain('no result');
    // Still owed, not failed: nothing is marked on the key until the retry budget is spent.
    const silentKey = (await inlineRef().collection('keys').doc('inline.silent').get()).data() as
      KeyDoc | undefined;
    expect(silentKey?.mtFailed).toBeUndefined();
    // AND IT CARRIES NO ENGINE. This is the invariant `providerOf` reads: a
    // pending cell has no `provider`, so a project whose default changed reaches
    // it on the next run. Without the release in the retry branch this field
    // would still say 'claude' and the cell would be stuck on that engine.
    expect(silent?.provider).toBeUndefined();

    const usage = (
      (await inlineRef().get()).data()?.mtUsage as
        Record<string, Record<string, number>> | undefined
    )?.[USAGE_BUCKET];
    // TWO cells, not one: `inline.elision` is applied as well now, and its tokens
    // count. That this assertion had to move when a fifth key was added is the
    // property worth keeping -- usage is pinned exhaustively, so a cell that
    // quietly stopped being billed would fail here.
    expect(usage).toEqual({
      inputTokens: 20,
      outputTokens: 10,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      cells: 2,
      charactersSent: 0,
    });
  });
});

/**
 * An engine whose CREDENTIAL is missing, through the worker that has to survive
 * it.
 *
 * WHY THIS IS AN EMULATOR TEST AND NOT A UNIT TEST. The claim is about
 * DOCUMENTS: that a run meeting an unconfigured provider leaves every queued
 * cell exactly as it found it -- still `pending`, no attempt counted, no
 * `provider` pinned, no error written -- so that setting the secret and
 * redeploying picks the queue up untouched. None of that is visible from the
 * provider's side, and "the worker did not throw" is far too weak a thing to
 * assert on its own.
 *
 * THE PROVIDER IS THE SHIPPED FACTORY WITH NO KEY, not a hand-written stub. What
 * production will do on 2026-09-11 is exactly `translationProviderFor('claude',
 * { anthropicApiKey: undefined })`, because `ANTHROPIC_API_KEY` has no version;
 * a stub would prove the worker handles a shape the factory might never produce.
 */
describe('draining on demand, and the timestamps that make latency measurable', () => {
  /**
   * WHAT THIS IS FOR. The queue was built so a Firestore TRIGGER does not fire 52 requests at once.
   * That reasoning does not cover a person pressing a button, and measured, the clock is most of
   * what a bulk translate waits for: `mtWorker` runs every five minutes, so the average wait before
   * anything starts is 150 seconds and the worst is 300.
   *
   * AND THE SPLIT COULD NOT BE MEASURED AT ALL. `requestedAt` was the queue document's only
   * timestamp; the `in_flight` write carried none; and the one-call path — the one Google and DeepL
   * take, and the one a two-minute run must have taken — never goes `in_flight`, so a cell went
   * `pending → done` with no intermediate observation of any kind. `startedAt` and `finishedAt`
   * exist so the question has an answer on the document rather than in a log nobody kept.
   */
  const DRAIN_PROJECT = 'MT worker, drain now';
  let drainId: string;
  const drainAsked: TranslationRequest[] = [];

  const drainProvider: TranslationProvider = {
    name: 'claude',
    capabilities: () => Promise.resolve(CAN_TRANSLATE),
    translate(requests) {
      drainAsked.push(...requests);
      return Promise.resolve(
        requests.map((request) => ({
          keyName: request.keyName,
          targetLocale: request.targetLocale,
          text: 'Merhaba',
        })),
      );
    },
  };

  function drainRef() {
    return db.collection('projects').doc(drainId);
  }

  async function drainQueue(id: string): Promise<MtQueueDoc | undefined> {
    return (await drainRef().collection('mtQueue').doc(id).get()).data() as MtQueueDoc | undefined;
  }

  function deps(now: () => Date) {
    return {
      db,
      provider: (_name: MtProvider, p: ProjectDoc) =>
        p.name === DRAIN_PROJECT ? drainProvider : claudeProvider(p),
      now,
    };
  }

  beforeAll(async () => {
    drainId = `mt-drain-${String(Date.now())}`;
    const doc: ProjectDoc = {
      name: DRAIN_PROJECT,
      platform: 'flutter',
      sourceLocale: 'en',
      locales: ['tr'],
      rtlLocales: [],
      memberUids: [MEMBER_UID],
      keyCount: 2,
      publishedVersion: 0,
      draftDirty: false,
      autoRetranslateOutdated: false,
      mtModel: 'claude-sonnet-5',
      createdAt: { seconds: 0, nanoseconds: 0 },
      updatedAt: { seconds: 0, nanoseconds: 0 },
    };
    await drainRef().set(doc);

    for (const name of ['drain.a', 'drain.b']) {
      await drainRef()
        .collection('keys')
        .doc(name)
        .set({
          name,
          namespace: 'drain',
          description: '',
          tags: [],
          type: 'text',
          placeholders: [],
          translations: { en: 'Hello', tr: '' },
          status: { en: 'source', tr: 'empty' },
          sourceUpdatedAt: { seconds: 0, nanoseconds: 0 },
          updatedAt: { seconds: 0, nanoseconds: 0 },
          dirty: false,
          updatedBy: MEMBER_UID,
        });
    }
    await enqueueMachineTranslation(db, {
      projectId: drainId,
      cells: [
        { keyId: 'drain.a', locale: 'tr', reason: 'empty' },
        { keyId: 'drain.b', locale: 'tr', reason: 'empty' },
      ],
    });
  }, 60_000);

  it('drains the queue immediately, without waiting for a scheduled run', async () => {
    // Liveness control: the cells really are waiting before this call.
    expect((await drainQueue('drain.a:tr'))?.state).toBe('pending');

    const now = new Date('2026-09-15T10:00:00Z');
    const result = await drainProjectNow(
      deps(() => now),
      drainId,
      {
        deadline: new Date(now.getTime() + 300_000),
      },
    );

    expect(result.drained).toBe(2);
    expect(result.stillPending).toBe(0);
    expect(result.stoppedOnBudget).toBe(false);
    // The provider was actually asked — without this the counts above could hold on a worker that
    // did nothing at all.
    expect(drainAsked.map((request) => request.keyName).sort()).toEqual(['drain.a', 'drain.b']);

    const cell = await drainQueue('drain.a:tr');
    expect(cell?.state).toBe('done');
    // And the translation landed on the key, which is the only outcome that matters to a reader.
    const key = (await drainRef().collection('keys').doc('drain.a').get()).data();
    expect((key?.translations as Record<string, string>).tr).toBe('Merhaba');
  }, 60_000);

  it('writes startedAt and finishedAt, so the wait and the work are both measurable', async () => {
    const cell = await drainQueue('drain.a:tr');

    expect(cell?.requestedAt, 'requestedAt was always there').toBeDefined();
    // THE TWO FIELDS THAT DID NOT EXIST. Without them, `requestedAt` was the only timestamp on this
    // document and the inline path wrote no state in between, so neither subtraction below was
    // possible after the fact.
    expect(cell?.startedAt, 'startedAt: the moment an engine was reached').toBeDefined();
    expect(cell?.finishedAt, 'finishedAt: the moment a verdict was written').toBeDefined();

    const requested = cell?.requestedAt?.seconds ?? 0;
    const started = cell?.startedAt?.seconds ?? 0;
    const finished = cell?.finishedAt?.seconds ?? 0;
    // Server clocks, in order. This is the shape of the answer to "was that the schedule or the
    // API?": `startedAt - requestedAt` is the wait, `finishedAt - startedAt` is the work.
    expect(started).toBeGreaterThanOrEqual(requested);
    expect(finished).toBeGreaterThanOrEqual(started);
  }, 60_000);

  it('stops on its budget and leaves the rest pending, rather than being killed mid-pass', async () => {
    /*
     * THE DESIGN, not a fallback. A callable has a wall its caller cannot see past, and a pass
     * killed halfway can leave cells `in_flight` with an attempt charged and nobody watching. So
     * the drain stops while there is still time and says how much is left; the scheduled run takes
     * the remainder, which is what it is for.
     *
     * Driven by handing it a deadline that has already passed, which is the same branch a real
     * budget takes at the end of a long request.
     */
    await enqueueMachineTranslation(db, {
      projectId: drainId,
      cells: [{ keyId: 'drain.b', locale: 'tr', reason: 'outdated' }],
    });

    const now = new Date('2026-09-15T11:00:00Z');
    const result = await drainProjectNow(
      deps(() => now),
      drainId,
      {
        deadline: new Date(now.getTime() + 1_000),
      },
    );

    expect(result.stoppedOnBudget).toBe(true);
    expect(result.drained).toBe(0);
    // The work is not lost: it is exactly where the scheduled run looks.
    expect(result.stillPending).toBe(1);
    expect((await drainQueue('drain.b:tr'))?.state).toBe('pending');
  }, 60_000);
});

describe('an engine whose credential is missing', () => {
  const UNCONFIGURED_PROJECT = 'MT worker, unconfigured engine';
  const KEY = 'unconfigured.greeting';
  const CELL = mtQueueDocId(KEY, 'tr');
  let unconfiguredId: string;

  function unconfiguredRef() {
    return db.collection('projects').doc(unconfiguredId);
  }

  async function cell(): Promise<MtQueueDoc | undefined> {
    return (await unconfiguredRef().collection('mtQueue').doc(CELL).get()).data() as
      MtQueueDoc | undefined;
  }

  /** No key anywhere, for any project: nothing in the whole run may submit. */
  function runUnconfigured(): Promise<MtWorkerReport> {
    return runMtWorker({
      db,
      provider: (_name, p) =>
        translationProviderFor('claude', {
          sourceLocale: p.sourceLocale,
          model: p.mtModel,
          anthropicApiKey: undefined,
        }),
      now: () => RUN_AT,
    });
  }

  /** The same run with the secret restored, for THIS project only. */
  function runConfigured(): Promise<MtWorkerReport> {
    return runMtWorker({
      db,
      provider: (_name, p) =>
        p.name === UNCONFIGURED_PROJECT
          ? claudeProvider(p)
          : translationProviderFor('claude', {
              sourceLocale: p.sourceLocale,
              model: p.mtModel,
              anthropicApiKey: undefined,
            }),
      now: () => RUN_AT,
    });
  }

  beforeAll(async () => {
    unconfiguredId = `mt-unconfigured-${String(Date.now())}`;
    const doc: ProjectDoc = {
      name: UNCONFIGURED_PROJECT,
      workspaceId: 'ws-mt-worker',
      platform: 'flutter',
      sourceLocale: 'en',
      locales: ['tr'],
      rtlLocales: [],
      memberUids: [MEMBER_UID],
      keyCount: 1,
      publishedVersion: 0,
      draftDirty: false,
      autoRetranslateOutdated: false,
      mtModel: 'claude-sonnet-5',
      // PINNED TO ONE ENGINE, so this suite stays about a missing credential
      // rather than about routing: with the default chain the run would also
      // walk past Google and DeepL, and "nothing was submitted" would no longer
      // say which fact caused it.
      mtProviderChain: ['claude'],
      createdAt: { seconds: 0, nanoseconds: 0 },
      updatedAt: { seconds: 0, nanoseconds: 0 },
    };
    await unconfiguredRef().set(doc);
    const key: KeyDoc = {
      name: KEY,
      namespace: 'unconfigured',
      description: '',
      tags: [],
      type: 'text',
      placeholders: [{ name: 'name', type: 'string' }],
      translations: { en: 'Hello {name}', tr: '' },
      status: { en: 'source', tr: 'empty' },
      sourceUpdatedAt: { seconds: 0, nanoseconds: 0 },
      updatedAt: { seconds: 0, nanoseconds: 0 },
      dirty: false,
      updatedBy: MEMBER_UID,
    };
    await unconfiguredRef().collection('keys').doc(KEY).set(key);
    await enqueueMachineTranslation(db, {
      projectId: unconfiguredId,
      cells: [{ keyId: KEY, locale: 'tr', reason: 'empty' }],
    });
  }, 60_000);

  /** One log line the worker emitted, reduced to the two parts a test reads. */
  interface WorkerLogLine {
    readonly message: string;
    readonly payload: Record<string, unknown>;
  }

  /**
   * Run, and capture what the worker SAID as well as what it wrote.
   *
   * WHY A LOG ASSERTION IS LOAD-BEARING HERE, and it is not usually. Deleting
   * either unavailability check does not change a single document: without the
   * submit check the call falls through to `translate()`, which rejects and
   * leaves everything pending; without the poll check it falls through to the
   * `supportsBatchLifecycle` guard, which also leaves everything in flight. That
   * second one was MEASURED -- the first version of this test passed with the
   * poll check deleted, because `cellsUnavailable` is a whole-run counter and
   * another project's skipped cells were quietly satisfying it. The message and
   * its `projectId`/`batchId` payload are the only things that separate "skipped
   * for a missing credential" from "failed for some other reason", which is also
   * exactly what an operator has to be able to tell from the logs.
   */
  async function runCapturing(
    perform: () => Promise<MtWorkerReport>,
  ): Promise<{ report: MtWorkerReport; lines: WorkerLogLine[] }> {
    const lines: WorkerLogLine[] = [];
    const record = (...args: unknown[]): void => {
      lines.push({
        message: String(args[0]),
        payload: (args[1] ?? {}) as Record<string, unknown>,
      });
    };
    const warn = vi.spyOn(logger, 'warn').mockImplementation(record);
    const error = vi.spyOn(logger, 'error').mockImplementation(record);
    try {
      return { report: await perform(), lines };
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  }

  /** The lines one run produced for THIS project, and no other. */
  function linesFor(lines: readonly WorkerLogLine[], message: string): WorkerLogLine[] {
    return lines.filter(
      (line) => line.message === message && line.payload.projectId === unconfiguredId,
    );
  }

  it('leaves the queue untouched, and the next run with a key picks it up', async () => {
    // The cell is genuinely owed before the run. Without this the "still
    // pending" assertion below would hold just as well over a queue that was
    // never written.
    expect((await cell())?.state).toBe('pending');

    const batchesBefore = client.createCalls;
    const { report, lines } = await runCapturing(runUnconfigured);

    // The submit path, named. `cells` is this project's own count, so it cannot
    // be satisfied by another project being skipped in the same run.
    const skipped = linesFor(lines, 'mtWorker: provider unavailable, nothing submitted');
    expect(skipped).toHaveLength(1);
    expect(skipped[0]?.payload.cells).toBe(1);
    expect(skipped[0]?.payload.locale).toBe('tr');
    // THE CHAIN AND EVERY ENGINE'S REASON, which is what replaced the single
    // `provider` field this asserted before the chain existed: with three engines
    // the useful question is not "which one" but "what did each of them say", and
    // naming the secret is what makes the line actionable.
    expect(skipped[0]?.payload.chain).toBe('claude');
    expect(skipped[0]?.payload.skipped).toEqual([
      expect.stringContaining('claude: claude is not configured'),
    ]);
    expect(String(skipped[0]?.payload.skipped)).toContain('ANTHROPIC_API_KEY');

    // NOTHING WAS OPENED AND NOTHING WAS SPENT. `createCalls` is the whole
    // suite's fake client, and every project in this run was given an
    // unconfigured engine, so any increment at all would be a submit that
    // escaped the check.
    expect(client.createCalls).toBe(batchesBefore);
    expect(report.batchesSubmitted).toBe(0);
    expect(report.cellsSubmitted).toBe(0);
    expect(report.cellsFailed).toBe(0);
    // THE POSITIVE NUMBER, and the reason `cellsUnavailable` exists at all. Every
    // other observable of a skipped cell -- still pending, no attempt, no error --
    // is also what a cell looks like after `translate()` rejected and the worker
    // logged it, so without this assertion the check in `submitProject` could be
    // deleted and this test would still pass.
    expect(report.cellsUnavailable).toBeGreaterThanOrEqual(1);
    // It still walked the projects: a run that had thrown, or returned early,
    // would report none and would also satisfy every count above.
    expect(report.projects).toBeGreaterThan(0);

    const untouched = await cell();
    expect(untouched?.state).toBe('pending');
    // No attempt counted against the retry budget: nothing was attempted. Three
    // runs of a misconfigured deploy must not exhaust a cell and fail it.
    expect(untouched?.attempts).toBe(0);
    // No engine pinned and no job id, so the cell is still free to follow
    // whatever the project's provider is when it is really submitted.
    expect(untouched?.provider).toBeUndefined();
    expect(untouched?.batchId).toBeUndefined();
    // No error written either. "Not configured" is the deployment's state, not
    // this cell's, and the panel must not show it against a key.
    expect(untouched?.error).toBeUndefined();
    // AND NOT MARKED UNROUTABLE. The two look identical from the cell's own
    // fields -- both walked the whole chain and found nothing -- and they are
    // treated differently on purpose: restoring a credential drains this one by
    // itself, so putting it in front of a person as something to fix in the
    // panel would be showing them the wrong job.
    const keyHere = (await unconfiguredRef().collection('keys').doc(KEY).get()).data() as
      KeyDoc | undefined;
    expect(keyHere?.mtUnroutable).toBeUndefined();

    // THE CONTROL, and the point of the whole design: the same cell, the same
    // worker, one run later with a credential -- it submits. This is what proves
    // the run above was skipped rather than empty, unreachable or already drained.
    const configured = await runConfigured();
    expect(configured.cellsSubmitted).toBe(1);
    expect(client.createCalls).toBe(batchesBefore + 1);
    const submitted = await cell();
    expect(submitted?.state).toBe('in_flight');
    expect(submitted?.provider).toBe('claude');
    expect(submitted?.batchId).toBeDefined();
  });

  it('does not poll a job it can no longer collect, and does not fail its cells', async () => {
    // The cell left in flight by the test above, with its results waiting at the
    // engine. This is the credential-vanished-mid-flight case: the job was
    // opened and paid for, and the only safe thing is to leave it alone.
    const before = await cell();
    expect(before?.state).toBe('in_flight');
    const batchId = before?.batchId;
    if (batchId === undefined) throw new Error('the control run did not open a batch');
    client.end(batchId, [translatedResult(customIdFor(CELL), 'Merhaba {name}')]);

    const pollsBefore = client.hasEndedCalls;
    const { report, lines } = await runCapturing(runUnconfigured);

    // The POLL path, named -- and the reason it is named: with the check removed
    // the cells stay in flight anyway, so nothing else here can tell the two
    // apart. `batchId` pins it to this job rather than to any skip in the run.
    const unpolled = linesFor(
      lines,
      'mtWorker: provider unavailable, an open job cannot be polled',
    );
    expect(unpolled).toHaveLength(1);
    expect(unpolled[0]?.payload.batchId).toBe(batchId);
    expect(unpolled[0]?.payload.cells).toBe(1);

    // The engine was never even ASKED whether the job had finished -- the one
    // observable that separates "skipped" from "polled and found unfinished".
    expect(client.hasEndedCalls).toBe(pollsBefore);
    expect(report.batchesPolled).toBe(0);
    expect(report.cellsUnavailable).toBeGreaterThanOrEqual(1);

    const stranded = await cell();
    expect(stranded?.state).toBe('in_flight');
    expect(stranded?.batchId).toBe(batchId);
    expect(stranded?.error).toBeUndefined();

    // THE CONTROL: the results really were collectable all along, so the run
    // above skipped them rather than finding nothing to collect.
    const collected = await runConfigured();
    expect(collected.batchesPolled).toBe(1);
    expect((await cell())?.state).toBe('done');
    const key = (await unconfiguredRef().collection('keys').doc(KEY).get()).data() as
      KeyDoc | undefined;
    expect(key?.translations.tr).toBe('Merhaba {name}');
  });
});

/**
 * THE ORDERED CHAIN, driven through the real worker against real documents.
 *
 * WHAT THIS SUITE IS FOR, and why the unit tests next door are not enough. The
 * chain is decided in `@locapush/shared` and exercised there with fakes, but the thing
 * that can actually go wrong in production is the WORKER's use of it: which
 * engine ends up recorded on a queue document, whether a cell that no engine can
 * take is left alone or failed, and whether a quota discovered mid-run really
 * hands the same group to the next engine instead of stalling it for five
 * minutes. None of that is visible without documents.
 *
 * THE FAKES DELIBERATELY DISAGREE. Two character engines that refuse plurals and
 * carry different locales, and one that takes anything. A suite whose providers
 * all said yes would pass with every skip in the worker deleted.
 */
describe('the provider chain, through the worker', () => {
  const PLURAL_SOURCE = '{count, plural, one{1 item} other{# items}}';
  /**
   * A six-form Arabic plural whose category MESSAGES are not bare identifiers.
   *
   * `zero{sifir}` would not do: `extractPlaceholders` reads `{sifir}` as a
   * placeholder the source never had, and the worker would fail the cell for
   * inventing one. Which is the validation working -- but it would be measuring
   * the fixture rather than the routing this test is about.
   */
  const ARABIC_PLURAL =
    '{count, plural, zero{0 adet} one{1 adet} two{2 adet} few{# adet} many{# adet} other{# adet}}';

  /** What each fake engine was asked for, so a skip can be proved rather than inferred. */
  const seen = { google: [] as string[], deepl: [] as string[], claude: [] as string[] };

  /** A character engine: no plurals ever, and only the locales it names. */
  function characterEngine(
    name: 'google' | 'deepl',
    locales: readonly string[],
  ): TranslationProvider {
    return {
      name,
      capabilities(query) {
        const plural = plainTextCapability(query);
        if (!plural.can) return Promise.resolve(plural);
        return Promise.resolve(
          locales.includes(query.targetLocale)
            ? CAN_TRANSLATE
            : cannotTranslate(`${name} does not translate into ${query.targetLocale}`),
        );
      },
      translate(requests) {
        seen[name].push(...requests.map((request) => request.keyName));
        return Promise.resolve(
          requests.map((request) => ({
            keyName: request.keyName,
            targetLocale: request.targetLocale,
            text: `${name}:${request.sourceText}`,
          })),
        );
      },
    };
  }

  /** The terminal fallback: takes anything, and can write a six-form Arabic plural. */
  const claudeLike: TranslationProvider = {
    name: 'claude',
    capabilities: () => Promise.resolve(CAN_TRANSLATE),
    translate(requests) {
      seen.claude.push(...requests.map((request) => request.keyName));
      return Promise.resolve(
        requests.map((request) => ({
          keyName: request.keyName,
          targetLocale: request.targetLocale,
          text: request.type === 'plural' ? ARABIC_PLURAL : `claude:${request.sourceText}`,
        })),
      );
    },
  };

  /**
   * DeepL with its quota gone: the call throws and the engine then says it
   * cannot serve, which is exactly the shape the real 456 path produces.
   */
  function exhaustedDeepl(): TranslationProvider {
    let exhausted = false;
    return {
      name: 'deepl',
      capabilities: () =>
        Promise.resolve(
          exhausted ? cannotTranslate('DeepL quota is exhausted (HTTP 456)') : CAN_TRANSLATE,
        ),
      translate(requests) {
        seen.deepl.push(...requests.map((request) => request.keyName));
        exhausted = true;
        return Promise.reject(new Error('DeepL quota is exhausted (HTTP 456)'));
      },
    };
  }

  /** A project with one text key and one plural key, both owed in the locales given. */
  async function makeProject(
    label: string,
    chain: readonly MtProvider[] | undefined,
    cells: readonly { keyId: string; locale: string }[],
    /** What ONE bulk action asked for, written to `MtQueueDoc.providerOverride`. */
    override?: MtProvider,
  ): Promise<string> {
    const id = `mt-chain-${label}-${String(Date.now())}`;
    const ref = db.collection('projects').doc(id);
    const doc: ProjectDoc = {
      name: `MT chain ${label}`,
      workspaceId: 'ws-mt-worker',
      platform: 'flutter',
      sourceLocale: 'en',
      locales: ['de', 'ar'],
      rtlLocales: ['ar'],
      memberUids: [MEMBER_UID],
      keyCount: 2,
      publishedVersion: 0,
      draftDirty: false,
      autoRetranslateOutdated: false,
      mtModel: 'claude-sonnet-5',
      ...(chain === undefined ? {} : { mtProviderChain: chain }),
      createdAt: { seconds: 0, nanoseconds: 0 },
      updatedAt: { seconds: 0, nanoseconds: 0 },
    };
    await ref.set(doc);
    for (const [name, type, source] of [
      ['chain.title', 'text', 'Welcome back'],
      ['chain.items', 'plural', PLURAL_SOURCE],
    ] as const) {
      const key: KeyDoc = {
        name,
        namespace: 'chain',
        description: '',
        tags: [],
        type,
        placeholders: [],
        translations: { en: source, de: '', ar: '' },
        status: { en: 'source', de: 'empty', ar: 'empty' },
        sourceUpdatedAt: { seconds: 0, nanoseconds: 0 },
        updatedAt: { seconds: 0, nanoseconds: 0 },
        dirty: false,
        updatedBy: MEMBER_UID,
      };
      await ref.collection('keys').doc(name).set(key);
    }
    await enqueueMachineTranslation(db, {
      projectId: id,
      cells: cells.map((cell) => ({ ...cell, reason: 'empty' as const })),
      ...(override === undefined ? {} : { provider: override }),
    });
    return id;
  }

  /**
   * Run the worker with a named set of engines for ONE project, Claude elsewhere.
   *
   * Matched on the project's exact name rather than a prefix: this file holds
   * several projects with pending cells, and a resolver that answered for more
   * than one would let another suite's queue satisfy the assertions below.
   */
  function runWith(
    label: string,
    engines: Partial<Record<MtProvider, TranslationProvider>>,
  ): Promise<MtWorkerReport> {
    return runMtWorker({
      db,
      provider: (name, p) =>
        p.name === `MT chain ${label}` ? (engines[name] ?? claudeProvider(p)) : claudeProvider(p),
      now: () => RUN_AT,
    });
  }

  /** Run, and capture what the worker SAID: a skip writes nothing, so the log is the evidence. */
  async function capture(perform: () => Promise<MtWorkerReport>): Promise<{
    report: MtWorkerReport;
    lines: { message: string; payload: Record<string, unknown> }[];
  }> {
    const lines: { message: string; payload: Record<string, unknown> }[] = [];
    const record = (...args: unknown[]): void => {
      lines.push({ message: String(args[0]), payload: (args[1] ?? {}) as Record<string, unknown> });
    };
    const warn = vi.spyOn(logger, 'warn').mockImplementation(record);
    const error = vi.spyOn(logger, 'error').mockImplementation(record);
    try {
      return { report: await perform(), lines };
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  }

  async function queueIn(projectId: string, id: string): Promise<MtQueueDoc | undefined> {
    return (
      await db.collection('projects').doc(projectId).collection('mtQueue').doc(id).get()
    ).data() as MtQueueDoc | undefined;
  }

  async function keyIn(projectId: string, name: string): Promise<KeyDoc | undefined> {
    return (
      await db.collection('projects').doc(projectId).collection('keys').doc(name).get()
    ).data() as KeyDoc | undefined;
  }

  it('never translates an app in a connector space, whatever is queued there', async () => {
    const cell = { keyId: 'chain.title', locale: 'de' };
    const projectId = await makeProject('connector', ['google'], [cell]);
    const google = characterEngine('google', ['de']);
    await db.collection('projects').doc(projectId).update({ workspaceId: 'mcp-someone' });
    seen.google = [];
    await runWith('connector', { google });
    expect(seen.google).toEqual([]);
    expect((await queueIn(projectId, mtQueueDocId(cell.keyId, cell.locale)))?.state).toBe(
      'pending',
    );

    // Control: the same cell in an ordinary workspace is translated.
    await db.collection('projects').doc(projectId).update({ workspaceId: 'ws-mt-worker' });
    await runWith('connector', { google });
    expect(seen.google).toEqual(['chain.title']);
  });

  it('routes a text key to the first engine and a plural past both character engines', async () => {
    // BOTH CELLS IN THE SAME LOCALE, deliberately. Written with the text key in
    // `de` and the plural in `ar`, this test passed with the key TYPE removed
    // from the routing group entirely -- the two locales separated them on their
    // own and the type dimension was never measured at all. Measured 2026-09-11:
    // that mutation now fails here.
    const projectId = await makeProject(
      'routes',
      ['google', 'deepl', 'claude'],
      [
        { keyId: 'chain.title', locale: 'ar' },
        { keyId: 'chain.items', locale: 'ar' },
      ],
    );
    seen.google = [];
    seen.deepl = [];
    seen.claude = [];

    const report = await runWith('routes', {
      google: characterEngine('google', ['de', 'ar']),
      deepl: characterEngine('deepl', ['de', 'ar']),
      claude: claudeLike,
    });

    // SAME PROJECT, SAME RUN, SAME LOCALES -- two different engines, and the only
    // thing that differs is the key TYPE. This is the whole argument for the
    // chain, and it is what a test with one uniform provider cannot show.
    const title = await queueIn(projectId, mtQueueDocId('chain.title', 'ar'));
    expect(title?.state).toBe('done');
    expect(title?.provider).toBe('google');
    expect((await keyIn(projectId, 'chain.title'))?.translations.ar).toBe('google:Welcome back');

    const items = await queueIn(projectId, mtQueueDocId('chain.items', 'ar'));
    expect(items?.state).toBe('done');
    expect(items?.provider).toBe('claude');
    expect((await keyIn(projectId, 'chain.items'))?.translations.ar).toBe(ARABIC_PLURAL);

    // The plural NEVER REACHED the character engines. Without this the test
    // would also pass on a worker that sent it to Google and let post-hoc
    // validation clean up, which is precisely what the chain exists to avoid.
    expect(seen.google).toEqual(['chain.title']);
    expect(seen.deepl).toEqual([]);
    expect(seen.claude).toEqual(['chain.items']);
    expect(report.cellsUnroutable).toBe(0);
  });

  it('hands a group to the next engine in the SAME run when a quota is discovered', async () => {
    // Google unconfigured, DeepL out of quota, Claude last. The instruction was
    // to fall through rather than fail the item: the cell must land translated,
    // in this run, with exactly one attempt -- Claude's -- and no failure.
    const projectId = await makeProject(
      'quota',
      ['google', 'deepl', 'claude'],
      [{ keyId: 'chain.title', locale: 'de' }],
    );
    seen.deepl = [];
    seen.claude = [];

    const report = await runWith('quota', {
      google: unavailableProvider('google', 'GCLOUD_PROJECT'),
      deepl: exhaustedDeepl(),
      claude: claudeLike,
    });

    const cell = await queueIn(projectId, mtQueueDocId('chain.title', 'de'));
    expect(cell?.state).toBe('done');
    expect(cell?.provider).toBe('claude');
    // ONE attempt, not two: the throw wrote nothing and charged nothing, which
    // is what makes "fall through, do not fail the item" true rather than merely
    // intended.
    expect(cell?.attempts).toBe(1);
    expect(report.cellsFailed).toBe(0);
    expect(report.cellsUnroutable).toBe(0);

    // The control on the whole story: DeepL really was called and really did
    // refuse, so Claude's answer is a fall-through and not a chain that skipped
    // DeepL on a technicality.
    expect(seen.deepl).toEqual(['chain.title']);
    expect(seen.claude).toEqual(['chain.title']);
  });

  it('leaves a TRANSIENT failure to the next run instead of paying the next engine', async () => {
    // The other half of the fall-through rule, and the expensive direction to
    // get wrong. An engine that throws but still says it can serve has had a
    // hiccup -- a socket, a timeout -- and the cells are untouched and free to
    // retry in five minutes. Handing them to Claude here would buy a second
    // translation of work the first engine is perfectly able to do.
    const projectId = await makeProject(
      'transient',
      ['google', 'claude'],
      [{ keyId: 'chain.title', locale: 'de' }],
    );
    seen.google = [];
    seen.claude = [];

    const flaky: TranslationProvider = {
      name: 'google',
      capabilities: () => Promise.resolve(CAN_TRANSLATE),
      translate(requests) {
        seen.google.push(...requests.map((r) => r.keyName));
        return Promise.reject(new Error('socket hang up'));
      },
    };
    const report = await runWith('transient', { google: flaky, claude: claudeLike });

    const cell = await queueIn(projectId, mtQueueDocId('chain.title', 'de'));
    expect(cell?.state).toBe('pending');
    expect(cell?.attempts).toBe(0);
    expect(cell?.error).toBeUndefined();
    // It really was tried, and the next engine really was not.
    expect(seen.google).toEqual(['chain.title']);
    expect(seen.claude).toEqual([]);
    expect(report.cellsUnroutable).toBe(0);
    expect(report.cellsFailed).toBe(0);
  });

  it('gives a cell no engine can take a TERMINAL state with the reason, and charges nothing', async () => {
    // An Arabic plural with only character engines in the chain. It is not
    // `failed` -- nothing was attempted -- and it is no longer left `pending`
    // either: a pending cell is re-routed, re-asked and re-logged on every run
    // for as long as the chain stays the same, while being invisible in a panel
    // that may not read the queue. Product owner, 2026-09-11: give it a terminal
    // state with a stated reason.
    const projectId = await makeProject(
      'unroutable',
      ['google', 'deepl'],
      [{ keyId: 'chain.items', locale: 'ar' }],
    );
    seen.google = [];
    seen.deepl = [];

    const { report, lines } = await capture(() =>
      runWith('unroutable', {
        google: characterEngine('google', ['ar']),
        deepl: characterEngine('deepl', ['ar']),
      }),
    );

    const cell = await queueIn(projectId, mtQueueDocId('chain.items', 'ar'));
    expect(cell?.state).toBe('unroutable');
    // NOT `failed`, and the difference is the retry budget: nothing was called,
    // so nothing may be charged. A `failed` cell here would also be a cell
    // `attempts` said had cost money.
    expect(cell?.attempts).toBe(0);
    expect(cell?.provider).toBeUndefined();
    // The reason, on the cell, in the engines' own words -- both of them, since
    // which engine to add to the chain depends on why each one refused.
    expect(cell?.error).toContain('google');
    expect(cell?.error).toContain('deepl');
    expect(cell?.error).toContain('ar');
    expect(seen.google).toEqual([]);
    expect(seen.deepl).toEqual([]);

    // AND MIRRORED ONTO THE KEY, because the panel may not read `mtQueue` at
    // all: this map is the only way a browser learns any of the above.
    const key = await keyIn(projectId, 'chain.items');
    expect(key?.mtUnroutable?.ar).toBe(cell?.error);
    // Only the locale that could not be routed. A whole-key flag would make one
    // Arabic plural look like a German one nobody tried.
    expect(Object.keys(key?.mtUnroutable ?? {})).toEqual(['ar']);
    // And nothing else on the key moved: this is not a translation that went
    // wrong, so `mtError` -- which means one DID and was rejected -- stays clear.
    expect(key?.mtError).toBeUndefined();
    expect(key?.translations.ar).toBe('');

    expect(report.cellsUnroutable).toBeGreaterThanOrEqual(1);
    // AND NOT COUNTED AS ANYTHING ELSE. Measured 2026-09-11: without these two
    // lines this test passed with the same cells ALSO counted as failed, because
    // the cell's own state is identical either way and the report is the only
    // place the difference shows. `cellsUnavailable` would be the wrong answer
    // too -- both engines were configured, so a credential is not the fix.
    expect(report.cellsFailed).toBe(0);
    expect(report.cellsUnavailable).toBe(0);

    const mine = lines.filter(
      (line) =>
        line.message === 'mtWorker: no engine in the chain can translate these cells' &&
        line.payload.projectId === projectId,
    );
    expect(mine).toHaveLength(1);
    expect(mine[0]?.payload.chain).toBe('google > deepl');
    // Every engine, with its reason: the only thing that tells an operator why
    // machine translation is doing nothing.
    expect(mine[0]?.payload.skipped).toEqual([
      expect.stringContaining('google: cannot produce an ICU plural'),
      expect.stringContaining('deepl: cannot produce an ICU plural'),
    ]);
  });

  it('gives a bulk action’s override the cell, past the project’s own chain', async () => {
    // The most specific level of `resolveMtProviderChain`, and the one nothing
    // else in this suite reaches: the panel does not set `provider` today, so
    // without this the override could be dropped from `chainFor` entirely and
    // every other test would stay green. Measured 2026-09-11: it was.
    const projectId = await makeProject(
      'override',
      ['google'],
      [{ keyId: 'chain.title', locale: 'de' }],
      'claude',
    );
    seen.google = [];
    seen.claude = [];

    const report = await runWith('override', {
      // Google would happily take this cell -- it is a text key in a locale it
      // carries -- so the only thing that can send it elsewhere is the override.
      google: characterEngine('google', ['de', 'ar']),
      claude: claudeLike,
    });

    const cell = await queueIn(projectId, mtQueueDocId('chain.title', 'de'));
    expect(cell?.state).toBe('done');
    expect(cell?.provider).toBe('claude');
    expect(seen.claude).toEqual(['chain.title']);
    expect(seen.google).toEqual([]);
    expect(report.cellsUnroutable).toBe(0);
  });

  it('does not route around an override that cannot serve the cell — explicit means explicit', async () => {
    // The product owner's first ruling, 2026-09-11: "Override stays a single
    // engine chain with no fallback." The project's chain ENDS IN CLAUDE and
    // Claude is configured, so a worker that fell back would translate this
    // Arabic plural and this test would go green on the wrong behaviour. It must
    // not: the cell is unroutable, and the panel's job is to have said so before
    // the button was pressed.
    const projectId = await makeProject(
      'override-unroutable',
      ['google', 'deepl', 'claude'],
      [{ keyId: 'chain.items', locale: 'ar' }],
      'google',
    );
    seen.google = [];
    seen.claude = [];

    const report = await runWith('override-unroutable', {
      google: characterEngine('google', ['ar']),
      deepl: characterEngine('deepl', ['ar']),
      claude: claudeLike,
    });

    const cell = await queueIn(projectId, mtQueueDocId('chain.items', 'ar'));
    expect(cell?.state).toBe('unroutable');
    expect(cell?.attempts).toBe(0);
    // Only the overridden engine is named in the reason: the other two were
    // never in this cell's chain at all.
    expect(cell?.error).toContain('google');
    expect(cell?.error).not.toContain('deepl');
    expect(seen.claude).toEqual([]);
    expect(report.cellsUnroutable).toBe(1);
  });

  it('does not look at an unroutable cell again — the state is terminal', async () => {
    // THE WHOLE POINT OF THE TERMINAL STATE, and the thing "leave it pending"
    // could not give: a cell nothing can route is asked about ONCE. Left
    // pending it would be re-grouped, re-routed and re-logged every five
    // minutes — 288 capability walks a day for an answer that is arithmetic.
    const projectId = await makeProject(
      'terminal',
      ['google', 'deepl'],
      [{ keyId: 'chain.items', locale: 'ar' }],
    );
    const engines = {
      google: characterEngine('google', ['ar']),
      deepl: characterEngine('deepl', ['ar']),
    };

    const first = await capture(() => runWith('terminal', engines));
    expect(first.report.cellsUnroutable).toBe(1);

    // The second run, with the same chain and the same engines. Nothing is owed
    // any more, so nothing is counted and nothing is logged about this project.
    const second = await capture(() => runWith('terminal', engines));
    expect(second.report.cellsUnroutable).toBe(0);
    expect(second.lines.filter((line) => line.payload.projectId === projectId)).toEqual([]);
    // And the cell is exactly as the first run left it, not re-marked.
    const cell = await queueIn(projectId, mtQueueDocId('chain.items', 'ar'));
    expect(cell?.state).toBe('unroutable');
    expect(cell?.attempts).toBe(0);
  });

  it('re-enters an unroutable cell when the chain gains an engine that can do it', async () => {
    // THE ONE-CLICK FIX, end to end and through the real callable: press
    // "Re-run machine translation" and the cell goes back to `pending`, so
    // adding a capable engine to the chain resolves it. Terminal must not mean
    // stuck.
    const projectId = await makeProject(
      'reenter',
      ['google', 'deepl'],
      // BOTH LOCALES OF THE SAME KEY, so the clearing below can be measured.
      // With only one, a worker that deleted the whole `mtUnroutable` map on a
      // successful translation would pass every assertion at the end of this
      // test, and an Arabic plural nothing can produce would silently stop being
      // listed the moment German landed.
      [
        { keyId: 'chain.items', locale: 'ar' },
        { keyId: 'chain.items', locale: 'de' },
      ],
    );
    const queueId = mtQueueDocId('chain.items', 'ar');
    await runWith('reenter', {
      google: characterEngine('google', ['ar', 'de']),
      deepl: characterEngine('deepl', ['ar', 'de']),
    });
    expect((await queueIn(projectId, queueId))?.state).toBe('unroutable');
    expect(Object.keys((await keyIn(projectId, 'chain.items'))?.mtUnroutable ?? {}).sort()).toEqual(
      ['ar', 'de'],
    );

    // A person adds Claude to the chain and presses re-run. The enqueue is the
    // SHIPPED callable's own function, not a hand-written reset: `unroutable`
    // has to be a state it treats as finished-and-askable-again, exactly like
    // `done` and `failed`, or the button would silently do nothing.
    await db
      .collection('projects')
      .doc(projectId)
      .update({ mtProviderChain: ['google', 'deepl', 'claude'] });
    const enqueued = await enqueueMachineTranslation(db, {
      projectId,
      cells: [{ keyId: 'chain.items', locale: 'ar', reason: 'empty' }],
    });
    expect(enqueued.queued).toBe(1);
    expect(enqueued.alreadyQueued).toBe(0);
    expect((await queueIn(projectId, queueId))?.state).toBe('pending');

    seen.claude = [];
    const report = await runWith('reenter', {
      google: characterEngine('google', ['ar', 'de']),
      deepl: characterEngine('deepl', ['ar', 'de']),
      claude: claudeLike,
    });

    expect(report.cellsUnroutable).toBe(0);
    const cell = await queueIn(projectId, queueId);
    expect(cell?.state).toBe('done');
    expect(cell?.provider).toBe('claude');
    expect(seen.claude).toEqual(['chain.items']);

    const key = await keyIn(projectId, 'chain.items');
    expect(key?.translations.ar).toBe(ARABIC_PLURAL);
    // AND THE MARK IS GONE -- for `ar` ONLY. A key that has been translated must
    // stop being listed under the panel's Unroutable filter, and a key that is
    // still unroutable somewhere else must stay listed: German was never
    // re-enqueued, nothing has translated it, and its mark is still the truth.
    expect(key?.mtUnroutable?.ar).toBeUndefined();
    expect(key?.mtUnroutable?.de).toBeDefined();
  });

  it('records the characters it SENT to a per-character engine, including the cell it then rejected', async () => {
    /*
     * A Google-shaped engine that takes plurals too, so both keys go in one call and one of the
     * two answers can be thrown away. The real Google says no to plurals -- that is `characterEngine`
     * above -- but what is under test here is the counter, and a counter that can only be tested on
     * work that always succeeds is not measuring the thing it exists for.
     */
    const billedGoogle: TranslationProvider = {
      name: 'google',
      capabilities: () => Promise.resolve(CAN_TRANSLATE),
      translate(requests) {
        seen.google.push(...requests.map((request) => request.keyName));
        return Promise.resolve(
          requests.map((request) => ({
            keyName: request.keyName,
            targetLocale: request.targetLocale,
            // The plural comes back MISSING `other`, which German requires. The worker rejects it
            // after the call -- and Google has already billed for it.
            text: request.type === 'plural' ? '{count, plural, one{1 Artikel}}' : 'Willkommen',
          })),
        );
      },
    };

    const projectId = await makeProject(
      'billed',
      ['google'],
      [
        { keyId: 'chain.title', locale: 'de' },
        { keyId: 'chain.items', locale: 'de' },
      ],
    );
    seen.google = [];

    const report = await runWith('billed', { google: billedGoogle });

    // THE CONTROL: both cells really were sent, and exactly one survived validation.
    expect(seen.google.sort()).toEqual(['chain.items', 'chain.title']);
    expect(report.cellsApplied).toBe(1);
    expect((await queueIn(projectId, mtQueueDocId('chain.title', 'de')))?.state).toBe('done');
    expect((await queueIn(projectId, mtQueueDocId('chain.items', 'de')))?.state).toBe('failed');

    const usage = (await db.collection('projects').doc(projectId).get()).data()?.mtUsage as
      Record<string, Record<string, number>> | undefined;

    // THE BUCKET NAMES GOOGLE. Under the old two-part key this month's characters landed beside a
    // Claude model and were priced by a token table, which is the bug this segment closes.
    expect(Object.keys(usage ?? {})).toEqual(['2026-09#google#default']);
    expect(usage?.['2026-09#google#default']).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      // BOTH cells, not the one that landed: the rejected plural was sent, billed, and will be sent
      // again on the next run. `'Welcome back'` is 12 characters and the plural source is 43.
      cells: 2,
      charactersSent: 55,
    });
    expect(('Welcome back' + PLURAL_SOURCE).length).toBe(55);
  });

  it('refuses a project that still carries the removed mtProvider field, and translates nothing', async () => {
    // THE DELETED FIELD, from the outside. `ProjectDoc` has no `mtProvider` any
    // more, so this is written past the type — which is exactly the case that
    // matters: the document is the thing that can still carry it, and no
    // compile-time check can see one. Ignoring it would offer this project's
    // cells to the whole default chain, billing two vendors it never chose.
    const projectId = await makeProject(
      'legacy',
      ['claude'],
      [{ keyId: 'chain.title', locale: 'de' }],
    );
    await db.collection('projects').doc(projectId).update({ mtProvider: 'deepl' });
    seen.claude = [];

    const { report, lines } = await capture(() => runWith('legacy', { claude: claudeLike }));

    // Nothing was asked of any engine and nothing was written: the cell is
    // exactly as it was queued.
    expect(seen.claude).toEqual([]);
    const cell = await queueIn(projectId, mtQueueDocId('chain.title', 'de'));
    expect(cell?.state).toBe('pending');
    expect(cell?.attempts).toBe(0);
    expect(cell?.error).toBeUndefined();
    // NOT silently: the refusal is a counter and a log line naming the project
    // and the fix, because a refusal only a scheduled function can see is the
    // failure mode this repo has shipped thirteen times.
    expect(report.projectsRefused).toBeGreaterThanOrEqual(1);
    const mine = lines.filter((line) => line.payload.projectId === projectId);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.message).toContain('mtProvider');
    expect(String(mine[0]?.payload.reason)).toContain('mtProviderChain');
  });
});
