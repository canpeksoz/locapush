/**
 * `commitImportPlan` against real emulators, real rules and a real token.
 *
 * WHAT THIS FILE IS FOR, AND WHAT IT DELIBERATELY DOES NOT REPEAT.
 * `src/test/import/commit.test.ts` already pins every write SHAPE against a fake
 * Firestore — which fields a new key gets, when `sourceUpdatedAt` is included,
 * which history entry carries a locale, how 5,000 writes cut into 21 chunks. Its
 * own header names the two things it cannot answer, and they are the two things
 * measured here:
 *
 *   1. do the documents it builds PASS `firestore.rules`? A fake Firestore
 *      accepts anything. A browser client cannot.
 *   2. does a genuine near-500-write batch commit, and does the chunk boundary
 *      hold when the batches are real ones sent over the wire?
 *
 * So the assertions here are of a different kind: not "the code called `set`
 * with these fields" but "Firestore now holds this document, and it was a real
 * member's token that put it there". Where a fact is already nailed down by the
 * unit tests, this file asserts that the STORED document equals what the plan
 * said — the integration-level claim — rather than restating the plan's contents.
 *
 * ON THE 500-WRITE LIMIT, WHICH IS NOT WHAT IT LOOKS LIKE. Measured here (see
 * `the real batch limit`): the Firestore emulator ACCEPTS a 501-write batch and
 * applies all of it. So this suite cannot falsify a broken chunker by watching
 * the backend reject an oversized batch — that control does not exist against
 * the emulator, and a test claiming it does would be a false green. What CAN be
 * measured, and is, is that the largest chunk `commitImportPlan` actually
 * produces (249 keys = 499 writes) commits for real, that crossing the boundary
 * loses no key, and that the two per-chunk `increment()` calls add up.
 */

import {
  doc,
  getDocs,
  collection,
  serverTimestamp,
  setDoc,
  Timestamp,
  writeBatch,
} from 'firebase/firestore';
import { afterAll, describe, expect, it } from 'vitest';
import { MAX_BATCH_WRITES, fetchKeys, type KeyRecord } from '@/lib/keys';
import { buildImportPlan, type ImportPlan } from '@/lib/import/diff';
import type { MappingEntry, ImportProject } from '@/lib/import/mapping';
import {
  KEYS_PER_CHUNK,
  PROJECT_WRITES_PER_CHUNK,
  WRITES_PER_KEY,
  commitImportPlan,
} from '@/lib/import/commit';
import {
  addWorkspaceMember,
  disposeExtraApps,
  emulatorGate,
  expectPermissionDenied,
  expectRefused,
  memberIdentity,
  nonMemberIdentity,
  primaryAuth,
  primaryDb,
  readCollection,
  readDoc,
  seedKeys,
  seedProject,
  signIn,
  signInAsExtra,
  type Identity,
  type SeededProject,
  type SignedIn,
} from './setup';

emulatorGate();

afterAll(async () => {
  await disposeExtraApps();
});

/** The project every test in this file imports into: one source, two targets. */
const SOURCE_LOCALE = 'en';
const TARGET_LOCALES = ['tr', 'de'];
const IMPORT_PROJECT: ImportProject = { sourceLocale: SOURCE_LOCALE, locales: TARGET_LOCALES };

/** `Key | Description | en | tr | de`, the columns every grid below carries. */
const MAPPING: MappingEntry[] = [
  { index: 0, header: 'Key', sampleValue: '', target: { kind: 'key' }, badge: 'auto' },
  {
    index: 1,
    header: 'Description',
    sampleValue: '',
    target: { kind: 'description' },
    badge: 'auto',
  },
  ...[SOURCE_LOCALE, ...TARGET_LOCALES].map((locale, offset) => ({
    index: 2 + offset,
    header: locale,
    sampleValue: '',
    target: { kind: 'locale' as const, locale },
    badge: 'mapped' as const,
  })),
];

const HEADER = ['Key', 'Description', SOURCE_LOCALE, ...TARGET_LOCALES];

/**
 * A plan built the way the screen builds one: from the project's ACTUAL stored
 * keys, read back through `fetchKeys`.
 *
 * The unit tests hand `buildImportPlan` a hand-written `existingKeys` array. The
 * whole point of doing it here is that the "existing" side is whatever the
 * emulator really holds, normalised by the same `toKeyRecord` the grid uses — so
 * a document shape the panel writes but cannot read back would show up as a
 * wrong plan rather than as nothing at all.
 */
async function planAgainstStored(project: SeededProject, grid: string[][]): Promise<ImportPlan> {
  const existingKeys: KeyRecord[] = await fetchKeys(primaryDb, project.projectId);
  return buildImportPlan({
    rows: [HEADER, ...grid],
    mapping: MAPPING,
    project: IMPORT_PROJECT,
    existingKeys,
    // The design's defaults — `docs/design-conflict-report.md` B3.
    conflictRule: 'keep_reviewed',
    importedStatus: 'reviewed',
  });
}

function commit(
  project: SeededProject,
  plan: ImportPlan,
  member: SignedIn,
  autoRetranslateOutdated = false,
): ReturnType<typeof commitImportPlan> {
  return commitImportPlan(primaryDb, {
    projectId: project.projectId,
    plan,
    project: IMPORT_PROJECT,
    uid: member.uid,
    autoRetranslateOutdated,
  });
}

/** `imp.key_0000` — valid under `KEY_NAME_PATTERN`, and sorts in creation order. */
function bulkName(index: number): string {
  return `imp.key_${String(index).padStart(4, '0')}`;
}

/** A grid row per key, each one a brand-new key with a source string and no targets. */
function bulkGrid(count: number, from = 0): string[][] {
  return Array.from({ length: count }, (_unused, offset) => {
    const index = from + offset;
    return [bulkName(index), `Key number ${String(index)}`, `Source ${String(index)}`, '', ''];
  });
}

/* -------------------------------------------------------------------------- */
/* 1. A real import, by a real member, against the real rules                 */
/* -------------------------------------------------------------------------- */

/** Seeded a day old, so "did `sourceUpdatedAt` move?" is a question about real time. */
const YESTERDAY = Timestamp.fromMillis(Date.now() - 24 * 60 * 60 * 1000);

const HOME_TITLE = 'app.home.title';
const PAYWALL_CTA = 'app.paywall.cta';
const HOME_SUBTITLE = 'app.home.subtitle';

/**
 * Three rows covering every write shape the commit has: an existing key whose
 * source string changed, an existing key touched in exactly one locale, and a
 * key the file creates.
 */
const DESIGN_GRID: string[][] = [
  [HOME_TITLE, '', 'Today, updated', 'Bugün, güncel', ''],
  [PAYWALL_CTA, 'Primary paywall button', 'Start free trial', 'Ücretsizce deneyin', ''],
  [HOME_SUBTITLE, 'Second line under the title', 'Keep going', 'Devam et', ''],
];

async function seedDesignProject(member: SignedIn, slug: string): Promise<SeededProject> {
  const project = await seedProject(member, slug, {
    sourceLocale: SOURCE_LOCALE,
    locales: TARGET_LOCALES,
  });
  await seedKeys(member, project, [
    {
      name: HOME_TITLE,
      translations: { en: 'Today', tr: 'Bugün', de: 'Heute' },
      status: { en: 'source', tr: 'reviewed', de: 'machine' },
      sourceUpdatedAt: YESTERDAY,
    },
    {
      name: PAYWALL_CTA,
      translations: { en: 'Start free trial', tr: 'Ücretsiz dene', de: 'Gratis testen' },
      status: { en: 'source', tr: 'machine', de: 'reviewed' },
      sourceUpdatedAt: YESTERDAY,
    },
  ]);
  return project;
}

describe('a real import, committed by a member', () => {
  it('lands every planned key, its history entry and its keyCount, and the rules allow all of it', async (context) => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('import-commit'));
    const project = await seedDesignProject(member, 'import-commit');

    const plan = await planAgainstStored(project, DESIGN_GRID);
    // Liveness control. Every assertion below compares Firestore against this
    // plan, so a plan that had quietly become empty would make them all vacuous.
    expect(plan.writes.map((write) => write.keyName)).toEqual([
      HOME_TITLE,
      PAYWALL_CTA,
      HOME_SUBTITLE,
    ]);
    expect(plan.writes.map((write) => write.isNew)).toEqual([false, false, true]);

    const result = await commit(project, plan, member);

    // The rules did not refuse any of it: a refusal surfaces as a rejected
    // batch, which `commitImportPlan` reports rather than throws.
    expect(result.failure).toBeUndefined();
    expect(result).toMatchObject({
      complete: true,
      chunkCount: 1,
      committedChunks: 1,
      created: 1,
      updated: 2,
      keyCountDelta: 1,
      conflicts: [],
      notAttempted: [],
    });

    // THE INTEGRATION CLAIM: what the preview said is what Firestore now holds.
    // The unit tests pin what the plan contains; this pins that the stored
    // document equals it, field for field, after a real round trip.
    const stored = new Map(
      (await fetchKeys(primaryDb, project.projectId)).map((key) => [key.id, key]),
    );
    expect([...stored.keys()].sort()).toEqual([HOME_SUBTITLE, HOME_TITLE, PAYWALL_CTA].sort());
    for (const write of plan.writes) {
      const record = stored.get(write.keyName);
      expect(record, `no stored key for ${write.keyName}`).toBeDefined();
      expect(record?.translations, `translations of ${write.keyName}`).toEqual(
        write.state.translations,
      );
      expect(record?.status, `status of ${write.keyName}`).toEqual(write.state.status);
      expect(record?.dirty).toBe(true);
      expect(record?.updatedBy).toBe(member.uid);
    }

    // …and it is not the same document it was before, so the comparison above
    // is measuring a change rather than agreeing with the seed.
    expect(stored.get(HOME_TITLE)?.translations.tr).toBe('Bugün, güncel');
    expect(stored.get(HOME_TITLE)?.translations.en).toBe('Today, updated');
    // Rule 3: the changed source outdated the target the file did not write.
    expect(stored.get(HOME_TITLE)?.status.de).toBe('outdated');
    // Rule 2: this row's description cell was blank, so the stored one stands.
    expect(stored.get(PAYWALL_CTA)?.description).toBe('Primary paywall button');
    expect(stored.get(HOME_SUBTITLE)?.namespace).toBe('app');
    expect(stored.get(HOME_SUBTITLE)?.type).toBe('text');

    // `sourceUpdatedAt` is the one field a fake Firestore can only see as a
    // sentinel. Against real resolved timestamps it either moved or it did not.
    const titleDoc = await readDoc(primaryDb, ['projects', project.projectId, 'keys', HOME_TITLE]);
    const ctaDoc = await readDoc(primaryDb, ['projects', project.projectId, 'keys', PAYWALL_CTA]);
    // `toBeInstanceOf` before the cast, so a missing or unresolved field fails
    // here rather than throwing a TypeError inside the comparison below.
    expect(titleDoc?.sourceUpdatedAt).toBeInstanceOf(Timestamp);
    expect(ctaDoc?.sourceUpdatedAt).toBeInstanceOf(Timestamp);
    const titleSourceUpdatedAt = titleDoc?.sourceUpdatedAt as Timestamp;
    const ctaSourceUpdatedAt = ctaDoc?.sourceUpdatedAt as Timestamp;
    expect(titleSourceUpdatedAt.toMillis()).toBeGreaterThan(YESTERDAY.toMillis());
    // Same run, same batch, identical source string: this yardstick must not move.
    expect(ctaSourceUpdatedAt.toMillis()).toBe(YESTERDAY.toMillis());
    expect(titleDoc?.updatedAt).toBeInstanceOf(Timestamp);

    // One `imported` history entry per key, written to a subcollection whose
    // rule is spelled out separately from the key's own (firestore.rules L101).
    for (const write of plan.writes) {
      const history = await readCollection(primaryDb, [
        'projects',
        project.projectId,
        'keys',
        write.keyName,
        'history',
      ]);
      expect(history.length, `history entries for ${write.keyName}`).toBe(1);
      expect(history[0]?.data).toMatchObject({ kind: 'imported', by: member.uid });
      expect(history[0]?.data.at).toBeInstanceOf(Timestamp);
    }
    // The locale rule, read off real documents: named when exactly one locale
    // was written to an existing key, absent otherwise.
    const ctaHistory = await readCollection(primaryDb, [
      'projects',
      project.projectId,
      'keys',
      PAYWALL_CTA,
      'history',
    ]);
    expect(ctaHistory[0]?.data.locale).toBe('tr');
    const titleHistory = await readCollection(primaryDb, [
      'projects',
      project.projectId,
      'keys',
      HOME_TITLE,
      'history',
    ]);
    expect(titleHistory[0]?.data.locale).toBeUndefined();
    const subtitleHistory = await readCollection(primaryDb, [
      'projects',
      project.projectId,
      'keys',
      HOME_SUBTITLE,
      'history',
    ]);
    expect(subtitleHistory[0]?.data).toMatchObject({ status: 'source', after: 'Keep going' });
    expect(subtitleHistory[0]?.data.locale).toBeUndefined();

    // The project document moved by exactly the keys that landed.
    const storedProject = await readDoc(primaryDb, ['projects', project.projectId]);
    expect(storedProject?.keyCount).toBe(3);
    expect(storedProject?.draftDirty).toBe(true);

    await context.annotate(
      `import committed as ${member.email}: 1 created, 2 updated, keyCount 2 -> 3, 3 history entries`,
    );
  });
});

/* -------------------------------------------------------------------------- */
/* 2. The control: are the rules actually running?                            */
/* -------------------------------------------------------------------------- */

/**
 * A test that only shows a write succeeding cannot tell "the rules allow this"
 * from "the rules are not running". These two do the discriminating: the SAME
 * documents, the SAME code, refused for an identity that holds no membership
 * document. If `firestore.rules` were absent or vacuous both would land.
 */
describe('the rules, shown to be enforcing', () => {
  it('refuses the whole commit path to a domain user who is not a member of the project', async (context) => {
    const memberId: Identity = memberIdentity('import-deny-owner');
    const member = await signIn(primaryAuth, primaryDb, memberId);
    const project = await seedDesignProject(member, 'import-deny');
    const plan = await planAgainstStored(project, DESIGN_GRID);
    expect(plan.writes).toHaveLength(3);

    // Sign the PRIMARY app — the one whose Firestore is handed to
    // `commitImportPlan` below — in as somebody with no membership document.
    // Same function, same handle, same plan; only the token differs.
    const outsider = await signIn(primaryAuth, primaryDb, nonMemberIdentity('import'));
    const refusal = await expectRefused(() =>
      commitImportPlan(primaryDb, {
        projectId: project.projectId,
        plan,
        project: IMPORT_PROJECT,
        uid: outsider.uid,
        autoRetranslateOutdated: false,
      }),
    );
    expectPermissionDenied(refusal);

    // Back as the member: nothing the outsider attempted is in the project.
    await signIn(primaryAuth, primaryDb, memberId);
    const stored = await fetchKeys(primaryDb, project.projectId);
    expect(stored.map((key) => key.id).sort()).toEqual([HOME_TITLE, PAYWALL_CTA].sort());
    expect(stored.find((key) => key.name === HOME_TITLE)?.translations.en).toBe('Today');
    expect((await readDoc(primaryDb, ['projects', project.projectId]))?.keyCount).toBe(2);

    await context.annotate(
      `non-member refused: ${refusal.code} — ${refusal.message.slice(0, 120)}`,
    );
  });

  it('lets the same refused import through the moment the WORKSPACE membership exists', async (context) => {
    // THE FALSIFICATION. The test above shows a refusal, but a refusal on its
    // own does not prove WHAT refused: a wrong project id, a broken handle or a
    // token the emulator never minted would all look identical. This flips the
    // single bit the rules read since Item 1 — a developer membership in the
    // project's workspace — and nothing else, and the outcome has to invert.
    // Same plan, same documents, same project, same identity as the run that
    // was refused. On the way it shows the bit that used to matter (the legacy
    // project membership) can no longer be self-granted.
    const outsiderId: Identity = nonMemberIdentity('import-flip');
    const owner = await signIn(primaryAuth, primaryDb, memberIdentity('import-flip-owner'));
    const project = await seedDesignProject(owner, 'import-flip');
    const plan = await planAgainstStored(project, DESIGN_GRID);

    const outsider = await signIn(primaryAuth, primaryDb, outsiderId);
    // Refused, exactly as in the test above — established here rather than
    // assumed, so the two halves of the comparison are one measurement.
    expectPermissionDenied(
      await expectRefused(() =>
        commitImportPlan(primaryDb, {
          projectId: project.projectId,
          plan,
          project: IMPORT_PROJECT,
          uid: outsider.uid,
          autoRetranslateOutdated: false,
        }),
      ),
    );

    // Item 1: the old self-join — a domain user creating their OWN legacy
    // membership document — is refused now (and would grant nothing).
    expectPermissionDenied(
      await expectRefused(() =>
        setDoc(doc(primaryDb, 'projects', project.projectId, 'members', outsider.uid), {
          role: 'admin',
          email: outsider.email,
        }),
      ),
    );

    // Now grant the one thing the rules look for, the way the server does.
    await addWorkspaceMember(project.workspaceId, outsider, 'developer', [], [owner.uid]);

    const result = await commitImportPlan(primaryDb, {
      projectId: project.projectId,
      plan,
      project: IMPORT_PROJECT,
      uid: outsider.uid,
      autoRetranslateOutdated: false,
    });

    expect(result.failure).toBeUndefined();
    expect(result).toMatchObject({ complete: true, created: 1, updated: 2 });
    const stored = await fetchKeys(primaryDb, project.projectId);
    expect(stored.map((key) => key.id).sort()).toEqual(
      [HOME_SUBTITLE, HOME_TITLE, PAYWALL_CTA].sort(),
    );

    await context.annotate(
      'the workspace membership is the whole difference: identical import, refused without it and committed with it',
    );
  });

  it('refuses the exact batch a chunk sends, so it is the WRITE that is gated and not only the read', async () => {
    // The refusal above lands on `fetchKeys`, which `commitImportPlan` does
    // first — so on its own it leaves open the possibility that only reads are
    // guarded. This replays the three writes one chunk performs (key document,
    // history entry, project update) with no read in front of them, once as the
    // member and once as an outsider, and the two outcomes must differ.
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('import-batch-owner'));
    const project = await seedProject(member, 'import-batch', {
      sourceLocale: SOURCE_LOCALE,
      locales: TARGET_LOCALES,
    });

    const chunkWrites = (db: SignedIn['db'], uid: string, keyName: string): Promise<void> => {
      const keyRef = doc(db, 'projects', project.projectId, 'keys', keyName);
      const batch = writeBatch(db);
      batch.set(keyRef, {
        name: keyName,
        namespace: 'app',
        description: '',
        tags: [],
        type: 'text',
        placeholders: [],
        translations: { en: 'Keep going', tr: '', de: '' },
        status: { en: 'source', tr: 'empty', de: 'empty' },
        dirty: true,
        updatedBy: uid,
        sourceUpdatedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(collection(keyRef, 'history')), {
        kind: 'imported',
        before: '',
        after: 'Keep going',
        status: 'source',
        by: uid,
        at: serverTimestamp(),
      });
      batch.update(doc(db, 'projects', project.projectId), {
        keyCount: 1,
        draftDirty: true,
        updatedAt: serverTimestamp(),
      });
      return batch.commit();
    };

    // The member's copy lands.
    await chunkWrites(primaryDb, member.uid, 'app.allowed');
    expect((await fetchKeys(primaryDb, project.projectId)).map((key) => key.id)).toEqual([
      'app.allowed',
    ]);

    // The outsider's identical copy does not. A second app, because `Auth` holds
    // one current user and the member has to stay signed in on the primary one.
    const outsider = await signInAsExtra(nonMemberIdentity('import-batch'), 'import-batch');
    const refusal = await expectRefused(() =>
      chunkWrites(outsider.db, outsider.uid, 'app.refused'),
    );
    expectPermissionDenied(refusal);

    // And the refusal was atomic: not even the history entry got through.
    expect((await fetchKeys(primaryDb, project.projectId)).map((key) => key.id)).toEqual([
      'app.allowed',
    ]);
    const orphanHistory = await readCollection(primaryDb, [
      'projects',
      project.projectId,
      'keys',
      'app.refused',
      'history',
    ]);
    expect(orphanHistory).toHaveLength(0);
  });
});

/* -------------------------------------------------------------------------- */
/* 3. The chunk boundary, crossed for real                                    */
/* -------------------------------------------------------------------------- */

/** 250 keys: one more than fits in a single chunk, so two batches must go out. */
const BOUNDARY_KEYS = KEYS_PER_CHUNK + 1;

describe('the chunk boundary', () => {
  it('commits 250 keys as two real batches, losing no key and counting each one once', async (context) => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('import-chunked'));
    const project = await seedProject(member, 'import-chunked', {
      sourceLocale: SOURCE_LOCALE,
      locales: TARGET_LOCALES,
    });

    const plan = await planAgainstStored(project, bulkGrid(BOUNDARY_KEYS));
    expect(plan.writes).toHaveLength(BOUNDARY_KEYS);

    const result = await commit(project, plan, member);

    expect(result.failure).toBeUndefined();
    expect(result).toMatchObject({
      complete: true,
      chunkCount: 2,
      committedChunks: 2,
      created: BOUNDARY_KEYS,
      updated: 0,
      keyCountDelta: BOUNDARY_KEYS,
    });

    // Every key, by name — not just the right number of them. A chunk that
    // silently dropped its tail would still produce a plausible count.
    const stored = await fetchKeys(primaryDb, project.projectId);
    expect(stored.map((key) => key.id)).toEqual(
      Array.from({ length: BOUNDARY_KEYS }, (_unused, index) => bulkName(index)),
    );

    // Two chunks, two `increment()` calls on one document, and they add up.
    const storedProject = await readDoc(primaryDb, ['projects', project.projectId]);
    expect(storedProject?.keyCount).toBe(BOUNDARY_KEYS);
    expect(storedProject?.draftDirty).toBe(true);

    // One history entry each, on both sides of the boundary and across it.
    for (const index of [0, KEYS_PER_CHUNK - 1, KEYS_PER_CHUNK]) {
      const history = await readCollection(primaryDb, [
        'projects',
        project.projectId,
        'keys',
        bulkName(index),
        'history',
      ]);
      expect(history.length, `history for ${bulkName(index)}`).toBe(1);
      expect(history[0]?.data).toMatchObject({ kind: 'imported', by: member.uid });
    }

    const largestBatch = KEYS_PER_CHUNK * WRITES_PER_KEY + PROJECT_WRITES_PER_CHUNK;
    await context.annotate(
      `chunk 0 was a real ${String(largestBatch)}-write batch (${String(KEYS_PER_CHUNK)} keys x ${String(WRITES_PER_KEY)} + ${String(PROJECT_WRITES_PER_CHUNK)} project write); chunk 1 carried the remaining key`,
    );
  });

  it('the real batch limit: the emulator does NOT enforce 500, so no backend control exists for the chunker', async (context) => {
    // WHY THIS TEST IS HERE AT ALL. `KEYS_PER_CHUNK` exists to keep every batch
    // under a 500-write limit, and the unit tests can only check that
    // arithmetic against itself. The obvious integration control is to send one
    // write too many and watch the backend refuse it. MEASURED: it does not
    // refuse. A 501-write batch is accepted and applied in full. So the control
    // is unavailable, and this test records that rather than leaving the next
    // person to rediscover it — or, worse, to write a test that asserts the
    // refusal and passes for some other reason.
    //
    // It still asserts something real in both directions: whatever the backend
    // does with 501 writes, the batch has to be ATOMIC. All of it or none of it.
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('import-limit'));
    const project = await seedProject(member, 'import-limit', {
      sourceLocale: SOURCE_LOCALE,
      locales: TARGET_LOCALES,
    });

    const overLimitKeys = KEYS_PER_CHUNK + 1;
    const writes = overLimitKeys * WRITES_PER_KEY + PROJECT_WRITES_PER_CHUNK;
    expect(writes).toBeGreaterThan(MAX_BATCH_WRITES);

    const batch = writeBatch(primaryDb);
    for (let index = 0; index < overLimitKeys; index += 1) {
      const keyRef = doc(primaryDb, 'projects', project.projectId, 'keys', bulkName(index));
      batch.set(keyRef, {
        name: bulkName(index),
        namespace: 'imp',
        description: '',
        tags: [],
        type: 'text',
        placeholders: [],
        translations: { en: `Source ${String(index)}`, tr: '', de: '' },
        status: { en: 'source', tr: 'empty', de: 'empty' },
        dirty: true,
        updatedBy: member.uid,
        sourceUpdatedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(collection(keyRef, 'history')), {
        kind: 'imported',
        before: '',
        after: `Source ${String(index)}`,
        status: 'source',
        by: member.uid,
        at: serverTimestamp(),
      });
    }
    batch.update(doc(primaryDb, 'projects', project.projectId), { keyCount: overLimitKeys });

    let refused: string | undefined;
    try {
      await batch.commit();
    } catch (error) {
      refused = error instanceof Error ? error.message : String(error);
    }

    const landed = (await fetchKeys(primaryDb, project.projectId)).length;
    if (refused === undefined) {
      // What this emulator does today. The chunker's 500 is therefore a claim
      // about production limits that this suite cannot verify — only the
      // consequences of chunking (test above) are verifiable here.
      expect(landed).toBe(overLimitKeys);
      await context.annotate(
        `a ${String(writes)}-write batch was ACCEPTED and applied in full by the Firestore emulator — the 500-write limit is not enforced here, so an over-large chunk would NOT be caught by this suite`,
      );
    } else {
      // If a future emulator does enforce it, the batch must have applied nothing.
      expect(landed).toBe(0);
      await context.annotate(
        `a ${String(writes)}-write batch was REFUSED: ${refused.slice(0, 160)}`,
      );
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 4. Reconciliation against a project that really moved                      */
/* -------------------------------------------------------------------------- */

describe('the pre-flight re-read, against real documents', () => {
  it('drops the key somebody else created and the key somebody else deleted, and still lands the rest', async (context) => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('import-conflict'));
    const project = await seedProject(member, 'import-conflict', {
      sourceLocale: SOURCE_LOCALE,
      locales: TARGET_LOCALES,
    });
    await seedKeys(member, project, [
      { name: HOME_TITLE, translations: { en: 'Today', tr: 'Bugün', de: 'Heute' } },
      { name: PAYWALL_CTA, translations: { en: 'Start free trial', tr: '', de: '' } },
    ]);

    // The preview: update both stored keys, create two more.
    const grid: string[][] = [
      [HOME_TITLE, '', 'Today, updated', 'Bugün, güncel', ''],
      [PAYWALL_CTA, '', 'Start free trial', 'Ücretsizce deneyin', ''],
      [HOME_SUBTITLE, '', 'Keep going', 'Devam et', ''],
      ['app.home.footer', '', 'All rights reserved', '', ''],
    ];
    const plan = await planAgainstStored(project, grid);
    expect(plan.writes.map((write) => write.keyName)).toEqual([
      HOME_TITLE,
      PAYWALL_CTA,
      HOME_SUBTITLE,
      'app.home.footer',
    ]);

    // …and now the project moves under it, for real, before the commit runs.
    const interference = writeBatch(primaryDb);
    // Somebody else claimed the name the import meant to create.
    interference.set(doc(primaryDb, 'projects', project.projectId, 'keys', HOME_SUBTITLE), {
      name: HOME_SUBTITLE,
      namespace: 'app',
      description: '',
      tags: [],
      type: 'text',
      placeholders: [],
      translations: { en: 'Somebody else wrote this', tr: '', de: '' },
      status: { en: 'source', tr: 'empty', de: 'empty' },
      dirty: false,
      updatedBy: member.uid,
      sourceUpdatedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    // …and somebody else deleted a key the import meant to update.
    interference.delete(doc(primaryDb, 'projects', project.projectId, 'keys', PAYWALL_CTA));
    await interference.commit();

    const before = await readDoc(primaryDb, ['projects', project.projectId]);
    const result = await commit(project, plan, member);

    expect(result.conflicts).toEqual([
      { keyName: PAYWALL_CTA, reason: 'deleted_elsewhere' },
      { keyName: HOME_SUBTITLE, reason: 'created_elsewhere' },
    ]);
    // A conflict is not a failure: nothing was refused, the plan was trimmed.
    expect(result.failure).toBeUndefined();
    expect(result.complete).toBe(false);
    expect(result).toMatchObject({ created: 1, updated: 1, committedChunks: 1 });

    const stored = new Map(
      (await fetchKeys(primaryDb, project.projectId)).map((key) => [key.id, key]),
    );
    // The rest of the batch landed.
    expect(stored.get(HOME_TITLE)?.translations.tr).toBe('Bugün, güncel');
    expect(stored.get('app.home.footer')?.translations.en).toBe('All rights reserved');
    // The other person's key was NOT overwritten — the whole point of the re-read.
    expect(stored.get(HOME_SUBTITLE)?.translations.en).toBe('Somebody else wrote this');
    // And the deleted key was not resurrected by an `update` that would have
    // taken the entire batch down with it.
    expect(stored.has(PAYWALL_CTA)).toBe(false);

    // One new key really landed, so `keyCount` moved by exactly one.
    const after = await readDoc(primaryDb, ['projects', project.projectId]);
    expect((after?.keyCount as number) - (before?.keyCount as number)).toBe(1);

    await context.annotate(
      'two conflicts reported against real interference; the other two keys committed in the same batch',
    );
  });
});

/* -------------------------------------------------------------------------- */
/* 5. A partial import, provoked by a real server refusal                     */
/* -------------------------------------------------------------------------- */

/**
 * HOW THE FAILURE IS PROVOKED, AND WHY IT IS HONEST.
 *
 * Nothing here reaches into `commitImportPlan` to make a batch fail. The plan is
 * built from a real grid by the real diff, and one of its 500 rows carries a
 * source string a little over Firestore's 1 MiB document limit — a cell a real
 * spreadsheet can hold and a real import would hit. Firestore accepts the
 * `set()` and then rejects the COMMIT (measured: `invalid-argument`,
 * "Property translations contains an invalid nested entity"), which is exactly
 * the shape of failure the chunk loop is written to survive: the batch applies
 * nothing, the loop stops, and what landed before it is reported.
 *
 * 500 keys is the smallest count that puts the oversized row in a chunk that is
 * neither the first nor the last, so all three states can be seen at once — a
 * committed prefix, a failed chunk, and keys never attempted.
 */
const PARTIAL_KEYS = 2 * KEYS_PER_CHUNK + 2;
/** Over 1 MiB on its own, so the document carrying it cannot be stored. */
const OVERSIZED_SOURCE = 'x'.repeat(1_200_000);

describe('a partial import', () => {
  it('reports what landed, names the failed chunk, and leaves notAttempted genuinely re-importable', async (context) => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('import-partial'));
    const project = await seedProject(member, 'import-partial', {
      sourceLocale: SOURCE_LOCALE,
      locales: TARGET_LOCALES,
    });

    const grid = bulkGrid(PARTIAL_KEYS);
    // The first row of chunk 1. Chunk 0 commits before Firestore ever sees it.
    const poisonedIndex = KEYS_PER_CHUNK;
    grid[poisonedIndex] = [bulkName(poisonedIndex), '', OVERSIZED_SOURCE, '', ''];

    const plan = await planAgainstStored(project, grid);
    expect(plan.writes).toHaveLength(PARTIAL_KEYS);

    const result = await commit(project, plan, member);

    expect(result.complete).toBe(false);
    expect(result.chunkCount).toBe(3);
    expect(result.committedChunks).toBe(1);
    expect(result.failure?.chunkIndex).toBe(1);
    expect(result.failure?.keyNames).toHaveLength(KEYS_PER_CHUNK);
    expect(result.failure?.keyNames[0]).toBe(bulkName(poisonedIndex));
    // Counted over committed chunks only.
    expect(result.created).toBe(KEYS_PER_CHUNK);
    expect(result.keyCountDelta).toBe(KEYS_PER_CHUNK);

    // The committed prefix is really there, and the failed chunk really is not:
    // a rejected batch applies nothing, not even the 248 innocent keys beside
    // the oversized one.
    const stored = await fetchKeys(primaryDb, project.projectId);
    expect(stored).toHaveLength(KEYS_PER_CHUNK);
    expect(stored.at(-1)?.id).toBe(bulkName(KEYS_PER_CHUNK - 1));
    // The project's own count follows what landed, because the increment rides
    // inside each chunk rather than in a batch of its own at the end.
    expect((await readDoc(primaryDb, ['projects', project.projectId]))?.keyCount).toBe(
      KEYS_PER_CHUNK,
    );

    // `notAttempted` is the report's promise to the user. Test it by keeping it:
    // re-import exactly those keys, from a fresh plan against the project as it
    // now stands, and they have to land as new keys.
    expect(result.notAttempted).toEqual([bulkName(PARTIAL_KEYS - 2), bulkName(PARTIAL_KEYS - 1)]);
    const retryGrid = grid.filter((row) => result.notAttempted.includes(row[0] ?? ''));
    expect(retryGrid).toHaveLength(result.notAttempted.length);

    const retryPlan = await planAgainstStored(project, retryGrid);
    expect(retryPlan.writes.every((write) => write.isNew)).toBe(true);
    const retry = await commit(project, retryPlan, member);

    expect(retry.complete).toBe(true);
    expect(retry.created).toBe(result.notAttempted.length);
    const afterRetry = await fetchKeys(primaryDb, project.projectId);
    expect(afterRetry.map((key) => key.id)).toEqual(
      expect.arrayContaining(result.notAttempted.slice()),
    );
    expect(afterRetry).toHaveLength(KEYS_PER_CHUNK + result.notAttempted.length);
    expect((await readDoc(primaryDb, ['projects', project.projectId]))?.keyCount).toBe(
      KEYS_PER_CHUNK + result.notAttempted.length,
    );

    await context.annotate(
      `chunk 1 of 3 refused by Firestore (${result.failure?.message.slice(0, 100) ?? ''}); ${String(KEYS_PER_CHUNK)} keys landed, ${String(result.notAttempted.length)} never attempted and re-imported cleanly afterwards`,
    );
  });
});

/* -------------------------------------------------------------------------- */
/* 6. The queue the commit must not touch                                     */
/* -------------------------------------------------------------------------- */

describe('machine translation', () => {
  it('is returned as a payload while the queue stays server-only', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('import-mt'));
    const project = await seedProject(member, 'import-mt', {
      sourceLocale: SOURCE_LOCALE,
      locales: TARGET_LOCALES,
    });

    const plan = await planAgainstStored(project, [
      [HOME_SUBTITLE, '', 'Keep going', 'Devam et', ''],
    ]);
    const result = await commit(project, plan, member);

    expect(result.complete).toBe(true);
    // `de` is the hole this import left, so the payload owes exactly that cell.
    expect(result.machineTranslation.cellList).toEqual([
      { keyId: HOME_SUBTITLE, locale: 'de', reason: 'empty' },
    ]);

    // …and the commit wrote none of it. A member cannot even READ `mtQueue`
    // (firestore.rules L116 denies both), which is the same refusal that proves
    // no client write could have created a document there.
    const refusal = await expectRefused(() =>
      getDocs(collection(primaryDb, 'projects', project.projectId, 'mtQueue')),
    );
    expectPermissionDenied(refusal);
  });
});
