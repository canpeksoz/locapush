/**
 * The bulk write paths against the real rules, at a size that crosses their
 * batch boundaries.
 *
 * Firestore commits at most 500 writes per batch, and every function here chunks
 * by WRITES, not keys: `writeMarkReviewed` spends two writes per key and so
 * chunks at 250 keys, `writeDeleteKeys` spends one plus the project update and
 * so chunks at 499, `writeAddTag` spends one and writes no history and so chunks
 * at 500. Each test deliberately runs one key PAST its own boundary.
 *
 * WHAT THAT DOES AND DOES NOT PROVE, corrected 2026-09-14. This file used to say
 * the real SDK refuses an oversized batch and a mock does not. It is not that
 * simple, and the repo already held the measurement: on 2026-09-10 the EMULATOR
 * accepted a 501-write batch and applied all of it (DEPLOY.md, "Where the
 * emulator is more permissive than production"). So nothing here can fail
 * because a chunker is missing — production would refuse, and this emulator will
 * not. What crossing the boundary does prove is that the chunking path RUNS:
 * more than one commit, against real rules, with the totals still adding up
 * across chunks, which is where an off-by-one in the arithmetic would show.
 */

import { collection, doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { afterAll, describe, expect, it } from 'vitest';
import {
  fetchKeys,
  MAX_BATCH_WRITES,
  writeAddTag,
  writeDeleteKeys,
  writeMarkReviewed,
} from '@/lib/keys';
import {
  emulatorGate,
  memberIdentity,
  primaryAuth,
  primaryDb,
  readCollection,
  readDoc,
  seedKeys,
  seedProject,
  signIn,
  type SeedKeyInput,
} from './setup';

emulatorGate();

afterAll(async () => {
  // Nothing to dispose: these tests use the primary app only.
});

/** 250 keys per batch at two writes each, so 251 keys means two batches. */
const KEYS_PER_REVIEW_BATCH = MAX_BATCH_WRITES / 2;
const REVIEW_KEY_COUNT = KEYS_PER_REVIEW_BATCH + 1;

/** 499 keys per batch, the 500th write being the project's `keyCount`. */
const KEYS_PER_DELETE_BATCH = MAX_BATCH_WRITES - 1;

/** One write per key and no history entry, so the chunk is the whole batch. */
const TAG_KEY_COUNT = MAX_BATCH_WRITES + 1;

function name(index: number): string {
  return `bulk.key_${String(index).padStart(4, '0')}`;
}

describe('writeMarkReviewed in bulk', () => {
  it('reviews every visible locale of 251 keys across two batches, and records one entry per key', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('mark-reviewed'));
    const project = await seedProject(member, 'mark-reviewed', {
      sourceLocale: 'en',
      locales: ['tr', 'de'],
    });

    // Text present, status not yet reviewed: that is the population `Mark
    // reviewed` is meant to move. (An empty cell must NOT be reviewed into
    // existence, which is asserted at the end.)
    const seeds: SeedKeyInput[] = Array.from({ length: REVIEW_KEY_COUNT }, (_unused, index) => ({
      name: name(index),
      translations: { en: `Source ${String(index)}`, tr: `Merhaba ${String(index)}`, de: '' },
      status: { en: 'source', tr: 'empty', de: 'empty' } as const,
    }));
    await seedKeys(member, project, seeds);

    const before = await fetchKeys(primaryDb, project.projectId);
    expect(before.length).toBe(REVIEW_KEY_COUNT);

    const changed = await writeMarkReviewed(primaryDb, {
      projectId: project.projectId,
      uid: member.uid,
      keys: before,
      locales: project.locales,
    });
    // Every key changed, and the count proves the second chunk committed: a
    // batch-size failure would have thrown, and a silently dropped chunk would
    // show up in the read-back below.
    expect(changed).toBe(REVIEW_KEY_COUNT);
    expect(changed).toBeGreaterThan(KEYS_PER_REVIEW_BATCH);

    const after = await fetchKeys(primaryDb, project.projectId);
    expect(after.length).toBe(REVIEW_KEY_COUNT);
    for (const record of after) {
      expect(record.status.tr).toBe('reviewed');
      // `de` was blank, so review could not be asserted over it: it stays a hole.
      expect(record.status.de).toBe('empty');
      expect(record.status.en).toBe('source');
      expect(record.dirty).toBe(true);
      expect(record.updatedBy).toBe(member.uid);
    }

    // One history entry per key, not per locale — and specifically for keys on
    // both sides of the chunk boundary.
    for (const index of [0, KEYS_PER_REVIEW_BATCH - 1, KEYS_PER_REVIEW_BATCH]) {
      const history = await readCollection(primaryDb, [
        'projects',
        project.projectId,
        'keys',
        name(index),
        'history',
      ]);
      expect(history.length, `history for ${name(index)}`).toBe(1);
      expect(history[0]?.data).toMatchObject({
        kind: 'reviewed',
        before: '',
        after: '',
        status: 'reviewed',
        by: member.uid,
      });
      // Two locales were asserted over in one gesture, so the entry belongs to
      // no single locale.
      expect(history[0]?.data.locale).toBeUndefined();
    }

    const storedProject = await readDoc(primaryDb, ['projects', project.projectId]);
    expect(storedProject?.draftDirty).toBe(true);
  });
});

describe('writeDeleteKeys', () => {
  it('deletes the keys, takes keyCount down with them, and orphans their history', async (context) => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('delete-keys'));
    const project = await seedProject(member, 'delete-keys', {
      sourceLocale: 'en',
      locales: ['tr'],
    });
    await seedKeys(member, project, [{ name: name(1) }, { name: name(2) }, { name: name(3) }]);
    // Two history entries per key, so the orphaning question below is asked of
    // real documents.
    await seedHistory(member.uid, project.projectId, [name(1), name(2), name(3)]);

    await writeDeleteKeys(primaryDb, { projectId: project.projectId, keyIds: [name(1), name(2)] });

    // The key documents are gone, and the survivor survived.
    const remaining = await fetchKeys(primaryDb, project.projectId);
    expect(remaining.map((entry) => entry.id)).toEqual([name(3)]);

    // `keyCount` fell by exactly the number deleted, through `increment(-n)`.
    const storedProject = await readDoc(primaryDb, ['projects', project.projectId]);
    expect(storedProject?.keyCount).toBe(1);
    expect(storedProject?.draftDirty).toBe(true);

    // WHAT HAPPENS TO THE HISTORY. A client cannot delete a subcollection, and
    // `writeDeleteKeys` does not try: it deletes the key document only. So the
    // history documents of a deleted key are still there, still readable by any
    // member, and no longer reachable from any key — ORPHANED until a Cloud
    // Function reaps them. This test states the number rather than pretending
    // it is zero.
    let orphaned = 0;
    for (const keyName of [name(1), name(2)]) {
      const history = await readCollection(primaryDb, [
        'projects',
        project.projectId,
        'keys',
        keyName,
        'history',
      ]);
      orphaned += history.length;
    }
    expect(orphaned).toBe(4);
    await context.annotate(
      `${String(orphaned)} history documents under 2 deleted keys are orphaned (readable, unreachable from any key)`,
    );

    // The survivor's history is untouched, so the deletion was not a blunt
    // sweep of the subcollection tree.
    const survivor = await readCollection(primaryDb, [
      'projects',
      project.projectId,
      'keys',
      name(3),
      'history',
    ]);
    expect(survivor.length).toBe(2);
  });

  it('crosses its own 499-keys-per-batch boundary', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('delete-chunked'));
    const project = await seedProject(member, 'delete-chunked', {
      sourceLocale: 'en',
      locales: ['tr'],
    });
    const total = KEYS_PER_DELETE_BATCH + 2;
    await seedKeys(
      member,
      project,
      Array.from({ length: total }, (_unused, index) => ({ name: name(index) })),
    );

    await writeDeleteKeys(primaryDb, {
      projectId: project.projectId,
      keyIds: Array.from({ length: total }, (_unused, index) => name(index)),
    });

    expect((await fetchKeys(primaryDb, project.projectId)).length).toBe(0);
    // Two batches, two `increment(-n)` calls, and they still add up.
    const storedProject = await readDoc(primaryDb, ['projects', project.projectId]);
    expect(storedProject?.keyCount).toBe(0);
  });
});

describe('writeAddTag in bulk', () => {
  it('merges the tag into 501 keys across two batches, then adds a second without losing the first', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('add-tag'));
    const project = await seedProject(member, 'add-tag', {
      sourceLocale: 'en',
      locales: ['tr'],
    });
    await seedKeys(
      member,
      project,
      Array.from({ length: TAG_KEY_COUNT }, (_unused, index) => ({ name: name(index) })),
    );

    const seeded = await fetchKeys(primaryDb, project.projectId);
    expect(seeded.length).toBe(TAG_KEY_COUNT);
    // Liveness control: the plan below is "keys that do not have the tag", so a
    // population that already carried it would make every count meaningless.
    expect(seeded.every((key) => key.tags.length === 0)).toBe(true);

    const first = await writeAddTag(primaryDb, {
      projectId: project.projectId,
      uid: member.uid,
      keys: seeded,
      tag: 'wave1',
    });
    expect(first).toBe(TAG_KEY_COUNT);

    const tagged = await fetchKeys(primaryDb, project.projectId);
    expect(tagged.every((key) => key.tags.includes('wave1'))).toBe(true);

    // (a) IDEMPOTENT, and it costs nothing to be: every key already carries the
    // tag, so the plan is empty and not one batch is committed.
    expect(
      await writeAddTag(primaryDb, {
        projectId: project.projectId,
        uid: member.uid,
        keys: tagged,
        tag: 'wave1',
      }),
    ).toBe(0);

    // (b) `arrayUnion` MERGES rather than replaces. A read-modify-write would
    // pass this too when it read fresh rows -- what it could not pass is the
    // stale-row case below.
    expect(
      await writeAddTag(primaryDb, {
        projectId: project.projectId,
        uid: member.uid,
        keys: tagged,
        tag: 'wave2',
      }),
    ).toBe(TAG_KEY_COUNT);
    const twice = await fetchKeys(primaryDb, project.projectId);
    expect(twice.every((key) => key.tags.includes('wave1') && key.tags.includes('wave2'))).toBe(
      true,
    );

    // (c) THE STALE-ROW CASE, which is the whole reason for the sentinel: the
    // rows handed in are the ones read BEFORE `wave2` landed, and tagging from
    // them still must not roll `wave2` back. `[...record.tags, tag]` would write
    // `['wave1', 'wave3']` here and silently drop a tag somebody else added.
    expect(
      await writeAddTag(primaryDb, {
        projectId: project.projectId,
        uid: member.uid,
        keys: tagged,
        tag: 'wave3',
      }),
    ).toBe(TAG_KEY_COUNT);
    const thrice = await fetchKeys(primaryDb, project.projectId);
    expect(thrice.every((key) => key.tags.includes('wave2'))).toBe(true);
    expect(thrice.every((key) => key.tags.length === 3)).toBe(true);

    // (d) A TAG IS NOT AN UNPUBLISHED CHANGE. Three runs over 501 keys, and the
    // project still has nothing to publish -- `tags` is absent from
    // `LocaleBundle`, so a publish would carry none of this.
    expect(thrice.every((key) => key.dirty === false)).toBe(true);
    const storedProject = await readDoc(primaryDb, ['projects', project.projectId]);
    expect(storedProject?.draftDirty).toBe(false);
    expect(storedProject?.updatedAt).toBeDefined();

    // (e) No history was written: metadata changes never have been, here or in
    // the drawer. This is the assertion that would fail if that rule changed.
    const history = await readCollection(primaryDb, [
      'projects',
      project.projectId,
      'keys',
      name(0),
      'history',
    ]);
    expect(history.length).toBe(0);
  });
});

/**
 * Two history entries per key, written as the member.
 *
 * The panel's own history writes ride inside `writeCreateKey` and
 * `writeCellEdit`; this seeds them directly so the delete test can count what it
 * leaves behind without also depending on those two functions.
 */
async function seedHistory(uid: string, projectId: string, keyNames: string[]): Promise<void> {
  const batch = writeBatch(primaryDb);
  for (const keyName of keyNames) {
    for (const kind of ['created', 'edited'] as const) {
      batch.set(
        doc(collection(doc(primaryDb, 'projects', projectId, 'keys', keyName), 'history')),
        {
          kind,
          before: '',
          after: 'x',
          status: 'source',
          at: serverTimestamp(),
          by: uid,
        },
      );
    }
  }
  await batch.commit();
}
