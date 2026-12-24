/**
 * Item 1 (2026-11-05): project access derives ONLY from workspace membership and role.
 *
 * The product decision, verbatim: "Non members cannot read any project document, version, key or run.
 * Translators may write only translation fields for their own locales. Add Firestore rules unit
 * tests for: non member read denied, viewer write denied, translator cross locale write denied,
 * translator key/publish write denied." The first four `describe` blocks carry those four names.
 *
 * FIXTURE. Workspace `ws-item1` with one member per role; project `p-item1` (en → tr, de) filed
 * under it, with one document in every subcollection. The NON-MEMBER is the worst case the old
 * rules had: an in-domain, verified user who holds a LEGACY `projects/p-item1/members/{uid}`
 * document AND sits in the project's `memberUids` — everything that used to grant full access.
 * Every refusal has a paired success on the same path for a role one step up (or the same role on
 * its permitted field), so a rule that refused everything would turn the positive rows red.
 *
 * The callable half ("a translator cannot publish from the API") cannot be proved here: callables
 * run on the Admin SDK. It is in `functions/test/__integration__/workspaces.test.ts`.
 */

import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import firebase from 'firebase/compat/app';
import 'firebase/compat/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestEnvironment, firestoreAs, type TestUser } from './test-env';

const WS = 'ws-item1';
const PROJECT = 'p-item1';
const wsPath = `workspaces/${WS}`;
const projectPath = `projects/${PROJECT}`;
const keyPath = `${projectPath}/keys/greeting`;
const historyPath = `${keyPath}/history/h1`;
const releasePath = `${projectPath}/releases/000001`;
const runPath = `${projectPath}/translationRuns/run1`;
const legacyMembersPath = `${projectPath}/members`;

const OWNER: TestUser = { uid: 'i1-owner', email: 'i1.owner@locapush.com' };
const ADMIN: TestUser = { uid: 'i1-admin', email: 'i1.admin@locapush.com' };
const DEVELOPER: TestUser = { uid: 'i1-dev', email: 'i1.dev@locapush.com' };
const TRANSLATOR: TestUser = { uid: 'i1-tr', email: 'i1.translator@locapush.com' };
const VIEWER: TestUser = { uid: 'i1-viewer', email: 'i1.viewer@locapush.com' };
/** In the domain, verified, legacy member document + memberUids — and NO workspace membership. */
const NON_MEMBER: TestUser = { uid: 'i1-stranger', email: 'i1.stranger@locapush.com' };

const ROLES = {
  owner: OWNER,
  admin: ADMIN,
  developer: DEVELOPER,
  translator: TRANSLATOR,
  viewer: VIEWER,
};
const EDITORS = [OWNER, ADMIN, DEVELOPER] as const;

let env: RulesTestEnvironment;

const serverTime = (): firebase.firestore.FieldValue =>
  firebase.firestore.FieldValue.serverTimestamp();

async function seed(): Promise<void> {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const at = new Date('2026-11-05T09:00:00Z');
    await db.doc(wsPath).set({
      name: 'Item 1',
      slug: WS,
      createdAt: at,
      createdBy: OWNER.uid,
      memberUids: Object.values(ROLES).map((u) => u.uid),
    });
    for (const [role, user] of Object.entries(ROLES)) {
      await db.doc(`${wsPath}/members/${user.uid}`).set({
        role,
        locales: role === 'translator' ? ['tr'] : [],
        invitedBy: null,
        joinedAt: at,
        lastActiveAt: null,
        email: user.email,
      });
    }
    await db.doc(projectPath).set({
      name: 'Item 1',
      sourceLocale: 'en',
      locales: ['tr', 'de'],
      workspaceId: WS,
      memberUids: [OWNER.uid, NON_MEMBER.uid],
      draftDirty: false,
      keyCount: 1,
    });
    await db.doc(`${legacyMembersPath}/${OWNER.uid}`).set({ role: 'admin', email: OWNER.email });
    await db
      .doc(`${legacyMembersPath}/${NON_MEMBER.uid}`)
      .set({ role: 'admin', email: NON_MEMBER.email });
    await db.doc(keyPath).set({
      name: 'greeting',
      description: '',
      tags: [],
      translations: { en: 'Hello', tr: 'Merhaba', de: 'Hallo' },
      status: { en: 'source', tr: 'machine', de: 'machine' },
      dirty: false,
      updatedBy: OWNER.uid,
    });
    await db.doc(historyPath).set({ kind: 'edited', locale: 'tr', by: OWNER.uid });
    await db.doc(releasePath).set({ version: 1 });
    await db.doc(runPath).set({ status: 'done', total: 1, done: 1, skipped: 0, failed: 0 });
    await db
      .doc('activity/i1')
      .set({ workspaceId: WS, projectId: PROJECT, actor: OWNER.uid, type: 'x', payload: {}, at });
  });
}

beforeAll(async () => {
  env = await createTestEnvironment();
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await seed();
});

const as = (user: TestUser) => firestoreAs(env, user);

type Db = ReturnType<typeof as>;

/** Every read a project member makes, as one list, so "denied" and "allowed" cover the same set. */
const EVERY_READ: ReadonlyArray<readonly [string, (db: Db) => Promise<unknown>]> = [
  ['the project document', (db) => db.doc(projectPath).get()],
  [
    'the project list for the workspace',
    (db) => db.collection('projects').where('workspaceId', '==', WS).get(),
  ],
  ['a key', (db) => db.doc(keyPath).get()],
  ['the keys collection', (db) => db.collection(`${projectPath}/keys`).get()],
  ['a key history entry', (db) => db.doc(historyPath).get()],
  ['a release (version)', (db) => db.doc(releasePath).get()],
  ['the releases collection', (db) => db.collection(`${projectPath}/releases`).get()],
  ['a translation run', (db) => db.doc(runPath).get()],
  ['the translation runs', (db) => db.collection(`${projectPath}/translationRuns`).get()],
  ['the legacy members', (db) => db.collection(legacyMembersPath).get()],
  ['the workspace members', (db) => db.collection(`${wsPath}/members`).get()],
  ['the activity feed', (db) => db.collection('activity').where('workspaceId', '==', WS).get()],
];

/** A translator-shaped cell edit of `locale`, the exact batch `writeCellEdit` commits. */
function cellEdit(db: Db, user: TestUser, locale: string, text: string) {
  const batch = db.batch();
  batch.update(db.doc(keyPath), {
    [`translations.${locale}`]: text,
    [`status.${locale}`]: 'reviewed',
    dirty: true,
    updatedAt: serverTime(),
    updatedBy: user.uid,
  });
  batch.set(db.doc(`${keyPath}/history/${locale}-${user.uid}`), {
    kind: 'edited',
    locale,
    before: '',
    after: text,
    status: 'reviewed',
    at: serverTime(),
    by: user.uid,
  });
  batch.update(db.doc(projectPath), { draftDirty: true, updatedAt: serverTime() });
  return batch.commit();
}

describe('non member read denied', () => {
  for (const [what, read] of EVERY_READ) {
    it(`a non-member holding a legacy membership cannot read ${what}`, async () => {
      await assertFails(read(as(NON_MEMBER)));
    });
  }

  it('the legacy memberUids query is refused to the uid it names', async () => {
    await assertFails(
      as(NON_MEMBER)
        .collection('projects')
        .where('memberUids', 'array-contains', NON_MEMBER.uid)
        .get(),
    );
  });

  it('control: every role of the workspace makes every one of those reads', async () => {
    for (const user of Object.values(ROLES)) {
      for (const [what, read] of EVERY_READ) {
        await assertSucceeds(read(as(user))).catch((error: unknown) => {
          throw new Error(`${user.email} could not read ${what}: ${String(error)}`);
        });
      }
    }
  });

  it('a legacy self-join grants nothing: the create is refused, and a planted one opens nothing', async () => {
    const db = as(NON_MEMBER);
    await env.withSecurityRulesDisabled(async (context) => {
      await context.firestore().doc(`${legacyMembersPath}/${NON_MEMBER.uid}`).delete();
    });
    await assertFails(
      db
        .doc(`${legacyMembersPath}/${NON_MEMBER.uid}`)
        .set({ role: 'admin', email: NON_MEMBER.email }),
    );
    // Planted with rules off, as the old self-join would have left it: still nothing.
    await env.withSecurityRulesDisabled(async (context) => {
      await context
        .firestore()
        .doc(`${legacyMembersPath}/${NON_MEMBER.uid}`)
        .set({ role: 'admin', email: NON_MEMBER.email });
    });
    await assertFails(db.doc(projectPath).get());
    await assertFails(db.doc(keyPath).update({ description: 'mine now' }));
  });

  it('a non-member writes nothing either', async () => {
    const db = as(NON_MEMBER);
    await assertFails(db.doc(projectPath).update({ name: 'x' }));
    await assertFails(db.doc(keyPath).update({ 'translations.tr': 'x' }));
    await assertFails(db.doc(`${projectPath}/keys/new`).set({ name: 'new' }));
    await assertFails(db.doc(`${keyPath}/history/x`).set({ locale: 'tr', by: NON_MEMBER.uid }));
  });
});

describe('viewer write denied', () => {
  it('a viewer cannot write the project, a key, history, a release, a run or a legacy member', async () => {
    const db = as(VIEWER);
    await assertFails(cellEdit(db, VIEWER, 'tr', 'Selam'));
    await assertFails(db.doc(keyPath).update({ 'translations.tr': 'Selam' }));
    await assertFails(db.doc(keyPath).update({ description: 'x' }));
    await assertFails(db.doc(`${projectPath}/keys/new`).set({ name: 'new' }));
    await assertFails(db.doc(keyPath).delete());
    await assertFails(db.doc(`${keyPath}/history/v`).set({ locale: 'tr', by: VIEWER.uid }));
    await assertFails(db.doc(projectPath).update({ name: 'x' }));
    await assertFails(db.doc(projectPath).update({ draftDirty: true, updatedAt: serverTime() }));
    await assertFails(db.doc(projectPath).update({ locales: ['tr'] }));
    await assertFails(db.doc(projectPath).delete());
    await assertFails(db.doc(`${projectPath}/releases/000002`).set({ version: 2 }));
    await assertFails(db.doc(runPath).update({ status: 'stopped' }));
    await assertFails(
      db.doc(`${legacyMembersPath}/${VIEWER.uid}`).set({ role: 'admin', email: VIEWER.email }),
    );
    await assertFails(db.doc(`${legacyMembersPath}/${OWNER.uid}`).delete());
    await assertFails(db.doc('projects/viewer-made').set({ name: 'x', workspaceId: WS }));
  });

  it('a viewer cannot write the workspace, its members or its invites', async () => {
    const db = as(VIEWER);
    await assertFails(db.doc(wsPath).update({ name: 'x' }));
    await assertFails(db.doc(`${wsPath}/members/${VIEWER.uid}`).update({ role: 'admin' }));
    await assertFails(
      db.doc(`${wsPath}/invites/v1`).set({
        email: 'x@locapush.com',
        role: 'viewer',
        locales: [],
        token: 't'.repeat(40),
        createdAt: serverTime(),
        invitedBy: VIEWER.uid,
      }),
    );
  });

  it('control: a developer makes the same project writes', async () => {
    const db = as(DEVELOPER);
    await assertSucceeds(cellEdit(db, DEVELOPER, 'tr', 'Selam'));
    await assertSucceeds(db.doc(keyPath).update({ description: 'x' }));
    await assertSucceeds(db.doc(`${projectPath}/keys/new`).set({ name: 'new' }));
    await assertSucceeds(db.doc(projectPath).update({ name: 'x' }));
  });
});

describe('translator cross locale write denied', () => {
  it('a translator (tr) cannot write de, through the panel batch or the key alone', async () => {
    const db = as(TRANSLATOR);
    await assertFails(cellEdit(db, TRANSLATOR, 'de', 'Servus'));
    await assertFails(
      db.doc(keyPath).update({ 'translations.de': 'Servus', updatedBy: TRANSLATOR.uid }),
    );
    await assertFails(
      db.doc(keyPath).update({ 'status.de': 'reviewed', updatedBy: TRANSLATOR.uid }),
    );
    await assertFails(
      db.doc(`${keyPath}/history/de`).set({ kind: 'edited', locale: 'de', by: TRANSLATOR.uid }),
    );
  });

  it('a translator cannot write the source locale', async () => {
    const db = as(TRANSLATOR);
    await assertFails(cellEdit(db, TRANSLATOR, 'en', 'Hi'));
    await assertFails(
      db.doc(keyPath).update({ 'translations.en': 'Hi', updatedBy: TRANSLATOR.uid }),
    );
  });

  it('control: the same translator writes their own locale (tr)', async () => {
    const db = as(TRANSLATOR);
    await assertSucceeds(cellEdit(db, TRANSLATOR, 'tr', 'Selam'));
    const stored = await assertSucceeds(db.doc(keyPath).get());
    expect((stored.data()?.['translations'] as Record<string, string>)['tr']).toBe('Selam');
  });
});

describe('translator key/publish write denied', () => {
  it('a translator cannot create or delete a key', async () => {
    const db = as(TRANSLATOR);
    await assertFails(
      db.doc(`${projectPath}/keys/new`).set({ name: 'new', translations: { tr: 'x' } }),
    );
    await assertFails(db.doc(keyPath).delete());
  });

  it('a translator cannot edit a non-translation field of a key, even beside a permitted edit', async () => {
    const db = as(TRANSLATOR);
    const allowed = { 'translations.tr': 'Selam', updatedBy: TRANSLATOR.uid };
    for (const extra of [
      { description: 'x' },
      { tags: ['a'] },
      { name: 'renamed' },
      { placeholders: [] },
      { type: 'plural' },
    ]) {
      await assertFails(db.doc(keyPath).update({ ...allowed, ...extra }));
    }
    await assertSucceeds(db.doc(keyPath).update(allowed));
  });

  it('a translator cannot publish: no release write, no published-version move', async () => {
    const db = as(TRANSLATOR);
    await assertFails(db.doc(`${projectPath}/releases/000002`).set({ version: 2 }));
    await assertFails(db.doc(releasePath).update({ version: 9 }));
    await assertFails(db.doc(projectPath).update({ publishedVersion: 2 }));
    // Cleaning a dirty project is what a publish does; a translator may never do it.
    await env.withSecurityRulesDisabled(async (context) => {
      await context.firestore().doc(projectPath).update({ draftDirty: true });
    });
    await assertFails(db.doc(projectPath).update({ draftDirty: false, updatedAt: serverTime() }));
  });

  it('a translator cannot change project settings or create a project', async () => {
    const db = as(TRANSLATOR);
    await assertFails(db.doc(projectPath).update({ locales: ['tr'] }));
    await assertFails(db.doc(projectPath).update({ name: 'x' }));
    await assertFails(db.doc(projectPath).update({ mtProviderChain: ['google'] }));
    await assertFails(db.doc(projectPath).delete());
    await assertFails(db.doc('projects/tr-made').set({ name: 'x', workspaceId: WS }));
  });
});

describe('owner, admin and developer keep their paths', () => {
  it.each(EDITORS.map((u) => [u.email, u] as const))(
    '%s creates, edits and deletes keys, edits settings and creates a project with its legacy pair',
    async (_email, user) => {
      const db = as(user);
      await assertSucceeds(db.doc(`${projectPath}/keys/k-${user.uid}`).set({ name: 'k' }));
      await assertSucceeds(db.doc(keyPath).update({ description: user.uid }));
      await assertSucceeds(
        db.doc(`${keyPath}/history/e-${user.uid}`).set({ locale: 'de', by: user.uid }),
      );
      await assertSucceeds(db.doc(projectPath).update({ locales: ['tr', 'de', 'es'] }));
      await assertSucceeds(db.doc(`${projectPath}/keys/k-${user.uid}`).delete());
      // createProject's exact batch shape: the project + the creator's own legacy document.
      const batch = db.batch();
      batch.set(db.doc(`projects/new-${user.uid}`), {
        name: 'New',
        workspaceId: WS,
        memberUids: [user.uid],
      });
      batch.set(db.doc(`projects/new-${user.uid}/members/${user.uid}`), {
        role: 'admin',
        email: user.email,
      });
      await assertSucceeds(batch.commit());
    },
  );

  it('nobody deletes the project, its owner included; nobody writes a release or a run', async () => {
    // A freed project id could be created again in another workspace, whose publish would then reach
    // the apps that still read it.
    for (const user of EDITORS) {
      await assertFails(as(user).doc(projectPath).delete());
      await assertFails(as(user).doc(`${projectPath}/releases/000002`).set({ version: 2 }));
      await assertFails(as(user).doc(runPath).update({ status: 'stopped' }));
    }
  });

  it('only owner/admin manage the legacy member documents', async () => {
    await assertFails(as(DEVELOPER).doc(`${legacyMembersPath}/${NON_MEMBER.uid}`).delete());
    await assertSucceeds(as(ADMIN).doc(`${legacyMembersPath}/${NON_MEMBER.uid}`).delete());
  });
});
