/**
 * `writeCellEdit` against the real rules — both halves of it.
 *
 * A cell edit is three writes in one batch across three documents: the key, a
 * new document in the key's `history` subcollection, and the project. The
 * subcollection is the interesting one: `firestore.rules` has to grant
 * `keys/{keyId}/history/{historyId}` EXPLICITLY, because a rule on the parent
 * does not reach a subcollection. Delete that block from the rules and every
 * unit test in the repo stays green while every edit in the app fails.
 */

import { Timestamp, type DocumentData } from 'firebase/firestore';
import { afterAll, describe, expect, it } from 'vitest';
import { fetchKeys, writeCellEdit, writeKeyDetails } from '@/lib/keys';
import {
  disposeExtraApps,
  emulatorGate,
  memberIdentity,
  primaryAuth,
  primaryDb,
  readCollection,
  readDoc,
  seedKeys,
  seedProject,
  signIn,
} from './setup';

emulatorGate();

afterAll(async () => {
  await disposeExtraApps();
});

/** A timestamp old enough that "did this field move?" cannot be a coin toss. */
const LONG_AGO = Timestamp.fromDate(new Date('2020-01-01T00:00:00Z'));

function millis(value: unknown): number {
  const timestamp = value as { toMillis?: () => number } | undefined;
  return typeof timestamp?.toMillis === 'function' ? timestamp.toMillis() : Number.NaN;
}

describe('writeCellEdit on a target cell', () => {
  it('marks the cell reviewed, dirties the key and the project, and records history', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('edit-target'));
    const project = await seedProject(member, 'edit-target', {
      sourceLocale: 'en',
      locales: ['tr', 'de'],
    });
    await seedKeys(member, project, [{ name: 'app.home.title', sourceUpdatedAt: LONG_AGO }]);

    const before = await fetchKeys(primaryDb, project.projectId);
    const record = before[0];
    expect(record?.status.tr).toBe('empty');
    if (record === undefined) return;

    const plan = await writeCellEdit(primaryDb, {
      projectId: project.projectId,
      keyId: record.id,
      state: record,
      locale: 'tr',
      sourceLocale: project.sourceLocale,
      text: 'Merhaba',
      uid: member.uid,
    });
    expect(plan.changed).toBe(true);
    expect(plan.kind).toBe('target');

    const stored = await readDoc(primaryDb, [
      'projects',
      project.projectId,
      'keys',
      'app.home.title',
    ]);
    // The cell became `reviewed` — a human typing in a target cell is the only
    // thing that produces that status.
    expect(stored?.status).toEqual({ en: 'source', tr: 'reviewed', de: 'empty' });
    expect(stored?.translations).toEqual({ en: 'Source of app.home.title', tr: 'Merhaba', de: '' });
    expect(stored?.dirty).toBe(true);
    expect(stored?.updatedBy).toBe(member.uid);
    // A target edit does NOT move the source yardstick.
    expect(millis(stored?.sourceUpdatedAt)).toBe(LONG_AGO.toMillis());

    const history = await readCollection(primaryDb, [
      'projects',
      project.projectId,
      'keys',
      'app.home.title',
      'history',
    ]);
    expect(history.length).toBe(1);
    expect(history[0]?.data).toMatchObject({
      kind: 'edited',
      locale: 'tr',
      before: '',
      after: 'Merhaba',
      status: 'reviewed',
      by: member.uid,
    });

    const storedProject = await readDoc(primaryDb, ['projects', project.projectId]);
    expect(storedProject?.draftDirty).toBe(true);
  });
});

describe('writeCellEdit on the source cell', () => {
  it('outdates every reviewed and machine target, leaves holes alone, and moves sourceUpdatedAt', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('edit-source'));
    const project = await seedProject(member, 'edit-source', {
      sourceLocale: 'en',
      locales: ['tr', 'de', 'fr'],
    });
    // Seeded rather than typed in: `machine` is a status only the server's
    // translation worker produces, and the point of the test is what happens to
    // a target in EVERY state when the source moves under it.
    await seedKeys(member, project, [
      {
        name: 'app.home.title',
        translations: { en: 'Hello', tr: 'Merhaba', de: 'Hallo', fr: '' },
        status: { en: 'source', tr: 'reviewed', de: 'machine', fr: 'empty' },
        sourceUpdatedAt: LONG_AGO,
      },
    ]);

    const record = (await fetchKeys(primaryDb, project.projectId))[0];
    expect(record).toBeDefined();
    if (record === undefined) return;

    const plan = await writeCellEdit(primaryDb, {
      projectId: project.projectId,
      keyId: record.id,
      state: record,
      locale: 'en',
      sourceLocale: project.sourceLocale,
      text: 'Hello again',
      uid: member.uid,
    });
    expect(plan.kind).toBe('source');
    expect(plan.outdatedLocales.sort()).toEqual(['de', 'tr']);

    const stored: DocumentData | undefined = await readDoc(primaryDb, [
      'projects',
      project.projectId,
      'keys',
      'app.home.title',
    ]);
    // Both translations that CLAIMED to render the old source are now invalid;
    // the hole stays a hole, and the source stays the source.
    expect(stored?.status).toEqual({
      en: 'source',
      tr: 'outdated',
      de: 'outdated',
      fr: 'empty',
    });
    // Outdated does not mean erased: the text stays so a reviewer can see what
    // it used to say.
    expect(stored?.translations).toEqual({
      en: 'Hello again',
      tr: 'Merhaba',
      de: 'Hallo',
      fr: '',
    });
    expect(stored?.dirty).toBe(true);
    // The yardstick moved, and it is the same write that outdated the targets.
    expect(millis(stored?.sourceUpdatedAt)).toBeGreaterThan(LONG_AGO.toMillis());
    expect(millis(stored?.updatedAt)).toBe(millis(stored?.sourceUpdatedAt));

    const history = await readCollection(primaryDb, [
      'projects',
      project.projectId,
      'keys',
      'app.home.title',
      'history',
    ]);
    expect(history.length).toBe(1);
    expect(history[0]?.data).toMatchObject({
      kind: 'edited',
      locale: 'en',
      before: 'Hello',
      after: 'Hello again',
      status: 'source',
      by: member.uid,
    });

    const storedProject = await readDoc(primaryDb, ['projects', project.projectId]);
    expect(storedProject?.draftDirty).toBe(true);
  });
});

describe('writeKeyDetails', () => {
  it('saves the drawer’s metadata and its plural edit in one batch', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('key-details'));
    const project = await seedProject(member, 'key-details', {
      sourceLocale: 'en',
      locales: ['tr'],
    });
    await seedKeys(member, project, [{ name: 'app.cart.items', sourceUpdatedAt: LONG_AGO }]);

    const record = (await fetchKeys(primaryDb, project.projectId))[0];
    expect(record).toBeDefined();
    if (record === undefined) return;

    const plan = await writeKeyDetails(
      primaryDb,
      {
        projectId: project.projectId,
        keyId: record.id,
        uid: member.uid,
        state: record,
        description: 'Item count in the cart',
        tags: ['cart', 'plural'],
        type: 'plural',
        placeholders: [{ name: 'count', type: 'int' }],
        translation: { locale: 'tr', text: '{count, plural, other{{count} ürün}}' },
      },
      {
        description: record.description,
        tags: record.tags,
        type: record.type,
        placeholders: record.placeholders,
      },
    );
    expect(plan.metadataChanged).toBe(true);
    expect(plan.translationChanged).toBe(true);

    const stored = await readDoc(primaryDb, [
      'projects',
      project.projectId,
      'keys',
      'app.cart.items',
    ]);
    expect(stored?.description).toBe('Item count in the cart');
    expect(stored?.tags).toEqual(['cart', 'plural']);
    expect(stored?.type).toBe('plural');
    expect(stored?.placeholders).toEqual([{ name: 'count', type: 'int' }]);
    // The plural string went through `editTarget`, so the cell is reviewed.
    expect(stored?.status).toEqual({ en: 'source', tr: 'reviewed' });
    expect(stored?.dirty).toBe(true);

    const history = await readCollection(primaryDb, [
      'projects',
      project.projectId,
      'keys',
      'app.cart.items',
      'history',
    ]);
    expect(history.length).toBe(1);
    expect(history[0]?.data).toMatchObject({ kind: 'edited', locale: 'tr', status: 'reviewed' });

    const storedProject = await readDoc(primaryDb, ['projects', project.projectId]);
    expect(storedProject?.draftDirty).toBe(true);
  });
});
