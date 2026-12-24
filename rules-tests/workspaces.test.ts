/**
 * M2/M6 workspace, role and invite rules (brief section 7.6), against the Firestore emulator.
 *
 * FIXTURE. One workspace `ws1` with one member per role, a project `wp` linked to it, and a legacy
 * project member of `wp` who holds NO workspace membership (since Item 1 that legacy document
 * grants nothing). Every denial below is therefore a denial of a caller who is a member of
 * SOMETHING — the role is what refuses them, not a missing document. Every "cannot" has a sibling "can" for a role one step up or for the same role on the
 * permitted field, so a rule that refused everything would turn the positive rows red.
 *
 * What these tests cannot prove: that the callables refuse a translator. Rules do not protect a
 * callable (the Admin SDK bypasses them); that half lives in
 * `functions/test/__integration__/workspaces.test.ts`.
 */

import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import firebase from 'firebase/compat/app';
import 'firebase/compat/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestEnvironment,
  firestoreAnonymous,
  firestoreAs,
  firestoreAsUnverified,
  type TestUser,
} from './test-env';

const WS = 'ws1';
const PROJECT = 'wp';
const LEGACY_ONLY_PROJECT = 'legacy-p';
const wsPath = `workspaces/${WS}`;
const projectPath = `projects/${PROJECT}`;
const keyPath = `${projectPath}/keys/greeting`;
const historyPath = `${keyPath}/history/h1`;
const releasePath = `${projectPath}/releases/000001`;

const OWNER: TestUser = { uid: 'owner-uid', email: 'owner@locapush.com' };
const ADMIN: TestUser = { uid: 'admin-uid', email: 'admin@locapush.com' };
const DEVELOPER: TestUser = { uid: 'dev-uid', email: 'dev@locapush.com' };
const TRANSLATOR: TestUser = { uid: 'tr-uid', email: 'translator@locapush.com' };
const VIEWER: TestUser = { uid: 'viewer-uid', email: 'viewer@locapush.com' };
/** A legacy project member of `wp` with no workspace membership. */
const LEGACY: TestUser = { uid: 'legacy-uid', email: 'legacy@locapush.com' };
/** In the domain, in nothing. */
const STRANGER: TestUser = { uid: 'stranger-uid', email: 'stranger@locapush.com' };
/** Signed in and verified, but on no allowed domain. */
const OUTSIDER: TestUser = { uid: 'outsider-uid', email: 'someone@example.org' };
/** Outside the hard-locked domain; a workspace translator once `config/auth` opens their domain. */
const EXTERNAL: TestUser = { uid: 'ext-uid', email: 'ana@harbor.studio' };
/** The lookalike attack against a configured domain. */
const EXTERNAL_LOOKALIKE: TestUser = {
  uid: 'ext-evil-uid',
  email: 'evil@harbor.studio.attacker.com',
};

const ROLES: Record<string, { user: TestUser; role: string; locales: string[] }> = {
  owner: { user: OWNER, role: 'owner', locales: [] },
  admin: { user: ADMIN, role: 'admin', locales: [] },
  developer: { user: DEVELOPER, role: 'developer', locales: [] },
  // `en` is listed on purpose: the source locale must stay unwritable even when listed.
  translator: { user: TRANSLATOR, role: 'translator', locales: ['tr', 'en'] },
  viewer: { user: VIEWER, role: 'viewer', locales: [] },
};

let env: RulesTestEnvironment;

const serverTime = (): firebase.firestore.FieldValue =>
  firebase.firestore.FieldValue.serverTimestamp();

async function seed(): Promise<void> {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const at = new Date('2026-11-05T09:00:00Z');
    await db.doc(wsPath).set({
      name: 'Operator',
      slug: 'operator',
      createdAt: at,
      createdBy: OWNER.uid,
      memberUids: [
        ...Object.values(ROLES).map((r) => r.user.uid),
        EXTERNAL.uid,
        EXTERNAL_LOOKALIKE.uid,
      ],
    });
    for (const { user, role, locales } of Object.values(ROLES)) {
      await db.doc(`${wsPath}/members/${user.uid}`).set({
        role,
        locales,
        invitedBy: null,
        joinedAt: at,
        lastActiveAt: null,
        email: user.email,
      });
    }
    for (const user of [EXTERNAL, EXTERNAL_LOOKALIKE]) {
      await db.doc(`${wsPath}/members/${user.uid}`).set({
        role: 'translator',
        locales: ['tr'],
        invitedBy: OWNER.uid,
        joinedAt: at,
        lastActiveAt: null,
        email: user.email,
      });
    }
    await db.doc(projectPath).set({
      name: 'Cobalt',
      sourceLocale: 'en',
      locales: ['tr', 'de'],
      memberUids: [LEGACY.uid],
      workspaceId: WS,
      draftDirty: false,
      keyCount: 1,
    });
    await db
      .doc(`${projectPath}/members/${LEGACY.uid}`)
      .set({ role: 'admin', email: LEGACY.email });
    await db.doc(`projects/${LEGACY_ONLY_PROJECT}`).set({
      name: 'Loop',
      sourceLocale: 'en',
      locales: ['tr'],
      memberUids: [LEGACY.uid],
    });
    await db
      .doc(`projects/${LEGACY_ONLY_PROJECT}/members/${LEGACY.uid}`)
      .set({ role: 'admin', email: LEGACY.email });
    await db.doc(keyPath).set({
      name: 'greeting',
      translations: { en: 'Hello', tr: 'Merhaba', de: 'Hallo' },
      status: { en: 'source', tr: 'machine', de: 'machine' },
      tags: [],
      description: '',
      dirty: false,
      updatedBy: OWNER.uid,
    });
    await db.doc(historyPath).set({ kind: 'edited', locale: 'tr', by: OWNER.uid });
    await db.doc(releasePath).set({ version: 1 });
    await db.doc(`${wsPath}/invites/pending`).set({
      email: 'invitee@locapush.com',
      role: 'translator',
      locales: ['de'],
      token: 'x'.repeat(40),
      createdAt: at,
      invitedBy: OWNER.uid,
    });
    await db
      .doc('activity/a1')
      .set({ workspaceId: WS, actor: OWNER.uid, type: 'publish', payload: {}, at });
    await db
      .doc('activity/other')
      .set({ workspaceId: 'ws-other', actor: 'x', type: 'publish', payload: {}, at });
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

/** A translator's cell edit, the exact shape `writeCellEdit` in the panel commits. */
function cellEdit(db: ReturnType<typeof as>, user: TestUser, locale: string, text: string) {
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

describe('every workspace role reads a workspace project', () => {
  it.each(Object.keys(ROLES))(
    '%s reads the project, its keys, history and releases',
    async (name) => {
      const db = as(ROLES[name]!.user);
      await assertSucceeds(db.doc(projectPath).get());
      await assertSucceeds(db.doc(keyPath).get());
      await assertSucceeds(db.doc(historyPath).get());
      await assertSucceeds(db.doc(releasePath).get());
      await assertSucceeds(db.collection(`${projectPath}/keys`).get());
    },
  );

  it('lists the workspace projects by workspaceId', async () => {
    const snapshot = await assertSucceeds(
      as(VIEWER).collection('projects').where('workspaceId', '==', WS).get(),
    );
    expect(snapshot.docs.map((d) => d.id)).toEqual([PROJECT]);
  });

  it('cannot list projects without the workspace filter', async () => {
    await assertFails(as(VIEWER).collection('projects').get());
  });

  it('a stranger in the domain reads nothing of a workspace project', async () => {
    const db = as(STRANGER);
    await assertFails(db.doc(projectPath).get());
    await assertFails(db.doc(keyPath).get());
    await assertFails(db.collection('projects').where('workspaceId', '==', WS).get());
  });

  it('a workspace member reads nothing of a project outside the workspace', async () => {
    await assertFails(as(OWNER).doc(`projects/${LEGACY_ONLY_PROJECT}`).get());
  });
});

describe('Viewer cannot write', () => {
  it('cannot edit a translation, a key, the project, or create/delete a key', async () => {
    const db = as(VIEWER);
    await assertFails(cellEdit(db, VIEWER, 'tr', 'Selam'));
    await assertFails(db.doc(keyPath).update({ description: 'x' }));
    await assertFails(db.doc(`${projectPath}/keys/new`).set({ name: 'new' }));
    await assertFails(db.doc(keyPath).delete());
    await assertFails(db.doc(projectPath).update({ name: 'x' }));
    await assertFails(db.doc(projectPath).update({ draftDirty: true }));
    await assertFails(db.doc(projectPath).delete());
  });
});

describe('Translator writes only their locales and only translation fields', () => {
  it('edits a cell in their own locale, history and project flag included', async () => {
    await assertSucceeds(cellEdit(as(TRANSLATOR), TRANSLATOR, 'tr', 'Selam'));
  });

  it('cannot edit a locale that is not theirs', async () => {
    await assertFails(cellEdit(as(TRANSLATOR), TRANSLATOR, 'de', 'Servus'));
  });

  // The batch above also carries a history entry, which has its own locale check; these two
  // isolate the KEY rule (found by mutation: dropping the key's locale clause left the batch test
  // green because the history write failed instead).
  it('key alone: writes their own locale, and not another', async () => {
    const db = as(TRANSLATOR);
    await assertSucceeds(
      db.doc(keyPath).update({ 'translations.tr': 'Selam', updatedBy: TRANSLATOR.uid }),
    );
    await assertFails(
      db.doc(keyPath).update({ 'translations.de': 'Servus', updatedBy: TRANSLATOR.uid }),
    );
    await assertFails(
      db.doc(keyPath).update({ 'status.de': 'reviewed', updatedBy: TRANSLATOR.uid }),
    );
  });

  it('cannot edit the source locale even though it is listed in their locales', async () => {
    await assertFails(cellEdit(as(TRANSLATOR), TRANSLATOR, 'en', 'Hi'));
  });

  it('cannot touch a non-translation field of a key', async () => {
    // Each write is a PERMITTED translation edit plus one forbidden field, so the forbidden field
    // is the only thing that can refuse it (the permitted half alone succeeds in the test above).
    const db = as(TRANSLATOR);
    const allowed = { 'translations.tr': 'Selam', updatedBy: TRANSLATOR.uid };
    await assertFails(db.doc(keyPath).update({ ...allowed, description: 'x' }));
    await assertFails(db.doc(keyPath).update({ ...allowed, tags: ['a'] }));
    await assertFails(db.doc(keyPath).update({ ...allowed, name: 'renamed' }));
    await assertFails(db.doc(keyPath).update({ ...allowed, placeholders: [] }));
  });

  it('cannot attribute an edit to somebody else', async () => {
    await assertFails(
      as(TRANSLATOR).doc(keyPath).update({ 'translations.tr': 'Selam', updatedBy: OWNER.uid }),
    );
  });

  it('cannot create or delete a key', async () => {
    const db = as(TRANSLATOR);
    await assertFails(
      db.doc(`${projectPath}/keys/new`).set({ name: 'new', translations: { tr: 'x' } }),
    );
    await assertFails(db.doc(keyPath).delete());
  });

  it('cannot change project settings or delete the project', async () => {
    const db = as(TRANSLATOR);
    await assertFails(db.doc(projectPath).update({ locales: ['tr'] }));
    await assertFails(db.doc(projectPath).update({ draftDirty: true, name: 'x' }));
    await assertFails(db.doc(projectPath).update({ draftDirty: false }));
    await assertFails(db.doc(projectPath).delete());
  });

  it('may move only updatedAt on a clean project (a status-only review), never clean it', async () => {
    const db = as(TRANSLATOR);
    // `writeMarkReviewed`'s project write when nothing shippable moved: draftDirty stays false.
    await assertSucceeds(db.doc(projectPath).update({ updatedAt: serverTime() }));
    // Still nothing else alongside it, and no cleaning a dirty project.
    await assertFails(db.doc(projectPath).update({ updatedAt: serverTime(), name: 'x' }));
    await env.withSecurityRulesDisabled(async (context) => {
      await context.firestore().doc(projectPath).update({ draftDirty: true });
    });
    await assertFails(db.doc(projectPath).update({ draftDirty: false, updatedAt: serverTime() }));
    await assertFails(db.doc(projectPath).update({ draftDirty: false }));
  });

  it('cannot write history for another locale or as somebody else', async () => {
    const db = as(TRANSLATOR);
    await assertFails(
      db.doc(`${keyPath}/history/x`).set({ kind: 'edited', locale: 'de', by: TRANSLATOR.uid }),
    );
    await assertFails(
      db.doc(`${keyPath}/history/y`).set({ kind: 'edited', locale: 'tr', by: OWNER.uid }),
    );
    await assertSucceeds(
      db.doc(`${keyPath}/history/z`).set({ kind: 'edited', locale: 'tr', by: TRANSLATOR.uid }),
    );
  });

  it('cannot write a release (publishing is a server write the callable refuses them)', async () => {
    await assertFails(as(TRANSLATOR).doc(`${projectPath}/releases/000002`).set({ version: 2 }));
  });
});

describe('Developer edits keys and settings', () => {
  it('creates, edits and deletes keys and updates the project', async () => {
    const db = as(DEVELOPER);
    await assertSucceeds(db.doc(`${projectPath}/keys/new`).set({ name: 'new' }));
    await assertSucceeds(db.doc(keyPath).update({ description: 'x', 'translations.en': 'Hi' }));
    await assertSucceeds(cellEdit(db, DEVELOPER, 'de', 'Servus'));
    await assertSucceeds(db.doc(projectPath).update({ locales: ['tr', 'de', 'es'] }));
    await assertSucceeds(db.doc(`${projectPath}/keys/new`).delete());
  });

  it('cannot move the project to another workspace or detach it', async () => {
    const db = as(DEVELOPER);
    await assertFails(db.doc(projectPath).update({ workspaceId: 'ws-other' }));
    await assertFails(
      db.doc(projectPath).update({ workspaceId: firebase.firestore.FieldValue.delete() }),
    );
  });

  it('cannot delete the project, and cannot write a release directly', async () => {
    const db = as(DEVELOPER);
    await assertFails(db.doc(projectPath).delete());
    await assertFails(db.doc(`${projectPath}/releases/000002`).set({ version: 2 }));
  });

  it('can start a project in the workspace; a translator cannot', async () => {
    const project = {
      name: 'New',
      sourceLocale: 'en',
      locales: [],
      memberUids: [],
      workspaceId: WS,
    };
    await assertSucceeds(as(DEVELOPER).doc('projects/fresh').set(project));
    await assertFails(as(TRANSLATOR).doc('projects/fresh2').set(project));
  });
});

describe('Nobody deletes a project: installed apps read by its id, so the id is never freed', () => {
  it.each([
    ['admin', ADMIN],
    ['owner', OWNER],
  ])('%s cannot delete', async (_role, user) => {
    await assertFails(as(user).doc(projectPath).delete());
  });
});

describe('Admin manages members', () => {
  const memberPath = (user: TestUser) => `${wsPath}/members/${user.uid}`;

  it('every member reads the team', async () => {
    await assertSucceeds(as(VIEWER).collection(`${wsPath}/members`).get());
    await assertFails(as(STRANGER).collection(`${wsPath}/members`).get());
  });

  it('admin changes a non-owner role and a translator’s locales', async () => {
    const db = as(ADMIN);
    await assertSucceeds(db.doc(memberPath(VIEWER)).update({ role: 'developer' }));
    await assertSucceeds(db.doc(memberPath(TRANSLATOR)).update({ locales: ['tr', 'de'] }));
  });

  it('admin can neither make an owner nor touch the owner', async () => {
    const db = as(ADMIN);
    await assertFails(db.doc(memberPath(VIEWER)).update({ role: 'owner' }));
    await assertFails(db.doc(memberPath(OWNER)).update({ role: 'viewer' }));
  });

  it('admin cannot rewrite anything but role and locales', async () => {
    await assertFails(as(ADMIN).doc(memberPath(VIEWER)).update({ email: 'x@locapush.com' }));
  });

  it('developer, translator and viewer cannot change roles — not even their own', async () => {
    await assertFails(as(DEVELOPER).doc(memberPath(VIEWER)).update({ role: 'admin' }));
    await assertFails(
      as(TRANSLATOR)
        .doc(memberPath(TRANSLATOR))
        .update({ locales: ['tr', 'de'] }),
    );
    await assertFails(as(VIEWER).doc(memberPath(VIEWER)).update({ role: 'admin' }));
  });

  it('membership is created and deleted only by the server', async () => {
    await assertFails(
      as(STRANGER)
        .doc(memberPath(STRANGER))
        .set({ role: 'viewer', locales: [], email: STRANGER.email }),
    );
    await assertFails(as(OWNER).doc(memberPath(STRANGER)).set({ role: 'viewer', locales: [] }));
    await assertFails(as(OWNER).doc(memberPath(VIEWER)).delete());
  });

  it('a member stamps their own lastActiveAt and only that', async () => {
    await assertSucceeds(as(VIEWER).doc(memberPath(VIEWER)).update({ lastActiveAt: serverTime() }));
    await assertFails(as(VIEWER).doc(memberPath(ADMIN)).update({ lastActiveAt: serverTime() }));
  });

  it('owner/admin rename the workspace; nobody edits memberUids', async () => {
    await assertSucceeds(as(ADMIN).doc(wsPath).update({ name: 'Operator Inc' }));
    await assertFails(as(DEVELOPER).doc(wsPath).update({ name: 'x' }));
    await assertFails(
      as(OWNER)
        .doc(wsPath)
        .update({ memberUids: [OWNER.uid] }),
    );
    await assertFails(
      as(OWNER)
        .doc('workspaces/new')
        .set({ name: 'x', memberUids: [OWNER.uid] }),
    );
  });

  it('lists my workspaces by memberUids only', async () => {
    await assertSucceeds(
      as(VIEWER).collection('workspaces').where('memberUids', 'array-contains', VIEWER.uid).get(),
    );
    await assertFails(as(VIEWER).collection('workspaces').get());
    await assertFails(as(STRANGER).doc(wsPath).get());
  });
});

describe('invites', () => {
  const invite = (overrides: Record<string, unknown> = {}) => ({
    email: 'new@locapush.com',
    role: 'translator',
    locales: ['de'],
    token: 't'.repeat(40),
    createdAt: serverTime(),
    invitedBy: ADMIN.uid,
    ...overrides,
  });

  it('admin creates and revokes an invite', async () => {
    const db = as(ADMIN);
    await assertSucceeds(db.doc(`${wsPath}/invites/i1`).set(invite()));
    await assertSucceeds(db.doc(`${wsPath}/invites/i1`).delete());
  });

  it('keeps an accepted invite: nobody deletes the record of who let a member in', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await context
        .firestore()
        .doc(`${wsPath}/invites/done`)
        .set({ ...invite(), createdAt: new Date(), acceptedAt: new Date(), acceptedBy: 'x' });
    });
    await assertFails(as(ADMIN).doc(`${wsPath}/invites/done`).delete());
  });

  it('refuses an owner invite, an uppercase address, a short token, a forged inviter, acceptance fields', async () => {
    const db = as(ADMIN);
    await assertFails(db.doc(`${wsPath}/invites/i2`).set(invite({ role: 'owner' })));
    await assertFails(db.doc(`${wsPath}/invites/i3`).set(invite({ email: 'New@locapush.com' })));
    await assertFails(db.doc(`${wsPath}/invites/i4`).set(invite({ token: 'short' })));
    await assertFails(db.doc(`${wsPath}/invites/i5`).set(invite({ invitedBy: OWNER.uid })));
    await assertFails(db.doc(`${wsPath}/invites/i6`).set(invite({ acceptedAt: serverTime() })));
  });

  it('developer cannot invite or see invites', async () => {
    const db = as(DEVELOPER);
    await assertFails(db.doc(`${wsPath}/invites/i7`).set(invite({ invitedBy: DEVELOPER.uid })));
    await assertFails(db.collection(`${wsPath}/invites`).get());
  });

  it('the invitee reads their own invite by verified email, directly and by collection group', async () => {
    const invitee: TestUser = { uid: 'invitee-uid', email: 'Invitee@locapush.com' };
    await assertSucceeds(as(invitee).doc(`${wsPath}/invites/pending`).get());
    const found = await assertSucceeds(
      as(invitee).collectionGroup('invites').where('email', '==', 'invitee@locapush.com').get(),
    );
    expect(found.size).toBe(1);
  });

  it('nobody else reads it, an unverified invitee included, and nobody accepts it client-side', async () => {
    const invitee: TestUser = { uid: 'invitee-uid', email: 'invitee@locapush.com' };
    await assertFails(as(STRANGER).doc(`${wsPath}/invites/pending`).get());
    await assertFails(firestoreAsUnverified(env, invitee).doc(`${wsPath}/invites/pending`).get());
    await assertFails(
      as(STRANGER).collectionGroup('invites').where('email', '==', 'invitee@locapush.com').get(),
    );
    await assertFails(
      as(invitee).doc(`${wsPath}/invites/pending`).update({ acceptedAt: serverTime() }),
    );
    await assertFails(
      as(invitee)
        .doc(`${wsPath}/members/${invitee.uid}`)
        .set({ role: 'translator', locales: ['de'] }),
    );
  });
});

describe('the configurable allow-list', () => {
  const openDomain = (domains: unknown) =>
    env.withSecurityRulesDisabled(async (context) => {
      await context.firestore().doc('config/auth').set({ allowedDomains: domains });
    });

  it('by default an external workspace member reads nothing — today’s behaviour', async () => {
    await assertFails(as(EXTERNAL).doc(projectPath).get());
    await assertFails(as(EXTERNAL).doc(keyPath).get());
  });

  it('opening their domain admits them to the workspace branches', async () => {
    await openDomain(['harbor.studio']);
    await assertSucceeds(as(EXTERNAL).doc(projectPath).get());
    await assertSucceeds(cellEdit(as(EXTERNAL), EXTERNAL, 'tr', 'Selam'));
  });

  it('opening a domain admits nobody through a legacy document (Item 1: it grants nothing)', async () => {
    await openDomain(['harbor.studio']);
    await env.withSecurityRulesDisabled(async (context) => {
      await context
        .firestore()
        .doc(`projects/${LEGACY_ONLY_PROJECT}/members/${EXTERNAL.uid}`)
        .set({ role: 'admin', email: EXTERNAL.email });
    });
    await assertFails(as(EXTERNAL).doc(`projects/${LEGACY_ONLY_PROJECT}`).get());
  });

  it('the lookalike of a configured domain stays out', async () => {
    await openDomain(['harbor.studio']);
    await assertFails(as(EXTERNAL_LOOKALIKE).doc(projectPath).get());
  });

  it('an uppercase or malformed entry admits nobody, because the comparison is exact', async () => {
    await openDomain(['Harbor.Studio', ' harbor.studio']);
    await assertFails(as(EXTERNAL).doc(projectPath).get());
  });

  it('an unverified address in a configured domain stays out', async () => {
    await openDomain(['harbor.studio']);
    await assertFails(firestoreAsUnverified(env, EXTERNAL).doc(projectPath).get());
  });

  it('config/auth is readable by the accounts it admits and writable by nobody', async () => {
    await openDomain(['harbor.studio']);
    await assertSucceeds(as(STRANGER).doc('config/auth').get());
    await assertSucceeds(as(EXTERNAL).doc('config/auth').get());
    // It names customers' domains: a signed-in account it does not admit learns none of them.
    await assertFails(as(OUTSIDER).doc('config/auth').get());
    await assertFails(as(EXTERNAL_LOOKALIKE).doc('config/auth').get());
    await assertFails(firestoreAnonymous(env).doc('config/auth').get());
    await assertFails(
      as(OWNER)
        .doc('config/auth')
        .set({ allowedDomains: ['evil.com'] }),
    );
  });
});

describe('Item 1: the legacy membership grants nothing', () => {
  it('a legacy member of a workspace project, with no workspace membership, is refused everything', async () => {
    const db = as(LEGACY);
    await assertFails(db.doc(projectPath).get());
    await assertFails(db.doc(keyPath).get());
    await assertFails(db.doc(keyPath).update({ description: 'legacy edit' }));
    await assertFails(
      db.collection('projects').where('memberUids', 'array-contains', LEGACY.uid).get(),
    );
    await assertFails(db.doc(`projects/${LEGACY_ONLY_PROJECT}`).get());
    await assertFails(db.doc(`projects/${LEGACY_ONLY_PROJECT}`).update({ name: 'Loop 2' }));
    await assertFails(db.doc(projectPath).delete());
  });

  it('FORMER KNOWN HOLE, now closed: a translator cannot self-join through the legacy document', async () => {
    // Until Item 1 this was `assertSucceeds` twice: any domain user could create their own
    // legacy document, and it granted full access. Now the create is refused...
    const db = as(TRANSLATOR);
    await assertFails(
      db
        .doc(`${projectPath}/members/${TRANSLATOR.uid}`)
        .set({ role: 'admin', email: TRANSLATOR.email }),
    );
    // ...and even a legacy document that exists (written here with rules off) changes nothing:
    // the translator is still limited to their own locales' translation fields.
    await env.withSecurityRulesDisabled(async (context) => {
      await context
        .firestore()
        .doc(`${projectPath}/members/${TRANSLATOR.uid}`)
        .set({ role: 'admin', email: TRANSLATOR.email });
    });
    await assertFails(db.doc(keyPath).update({ description: 'now I can' }));
    // Control: the same caller's permitted write still passes, so the refusal above is the field.
    await assertSucceeds(
      db.doc(keyPath).update({ 'translations.tr': 'Selam', updatedBy: TRANSLATOR.uid }),
    );
  });
});

describe('activity, waitlist, metrics', () => {
  it('workspace members read their activity by workspaceId; others do not', async () => {
    await assertSucceeds(as(VIEWER).collection('activity').where('workspaceId', '==', WS).get());
    await assertFails(as(VIEWER).collection('activity').get());
    await assertFails(as(VIEWER).doc('activity/other').get());
    await assertFails(as(STRANGER).doc('activity/a1').get());
    await assertFails(as(OWNER).doc('activity/new').set({ workspaceId: WS }));
  });

  it('a signed-in user joins the waitlist; nobody reads it back; anonymous cannot', async () => {
    const entry = { email: 'x@locapush.com', platform: 'react_native', at: serverTime() };
    await assertSucceeds(as(STRANGER).doc('waitlist/w1').set(entry));
    await assertFails(as(OWNER).doc('waitlist/w1').get());
    await assertFails(as(STRANGER).doc('waitlist/w1').update({ platform: 'x' }));
    await assertFails(firestoreAnonymous(env).doc('waitlist/w2').set(entry));
    // A signed-in account outside every allowed domain is refused too.
    await assertFails(as(OUTSIDER).doc('waitlist/w4').set(entry));
    await assertFails(
      as(STRANGER)
        .doc('waitlist/w3')
        .set({ ...entry, extra: 1 }),
    );
  });

  it('metrics are create-only for signed-in users', async () => {
    const event = { name: 'first_publish', props: { projectId: PROJECT }, at: serverTime() };
    await assertSucceeds(as(VIEWER).doc('metrics/m1').set(event));
    await assertFails(as(VIEWER).doc('metrics/m1').get());
    await assertFails(as(VIEWER).collection('metrics').get());
    await assertFails(as(VIEWER).doc('metrics/m1').delete());
    await assertFails(firestoreAnonymous(env).doc('metrics/m2').set(event));
    await assertFails(as(OUTSIDER).doc('metrics/m4').set(event));
    const manyProps = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`p${i}`, i]));
    await assertFails(
      as(VIEWER)
        .doc('metrics/m5')
        .set({ ...event, props: manyProps }),
    );
    await assertFails(
      as(VIEWER)
        .doc('metrics/m3')
        .set({ ...event, at: new Date(0) }),
    );
  });
});
