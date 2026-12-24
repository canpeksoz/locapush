/**
 * BYO key (option B): `projects/{p}/engineKeys/{engine}` is server-only for every role, the
 * workspace owner included. The only way in or out is the callables, which never return the key.
 *
 * CONTROLS. Each "cannot read" has a sibling that the SAME user CAN read the project and a key in
 * it, so a refusal here is the engineKeys rule and not a broken fixture or an outsider.
 */

import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestEnvironment, firestoreAs, type TestUser } from './test-env';

const WS = 'ws-byo';
const PROJECT = 'byo';
const projectPath = `projects/${PROJECT}`;
const keyDoc = `${projectPath}/engineKeys/deepl`;

const OWNER: TestUser = { uid: 'b-owner', email: 'b-owner@locapush.com' };
const ADMIN: TestUser = { uid: 'b-admin', email: 'b-admin@locapush.com' };
const DEVELOPER: TestUser = { uid: 'b-dev', email: 'b-dev@locapush.com' };
const TRANSLATOR: TestUser = { uid: 'b-tr', email: 'b-tr@locapush.com' };
const VIEWER: TestUser = { uid: 'b-viewer', email: 'b-viewer@locapush.com' };
const STRANGER: TestUser = { uid: 'b-stranger', email: 'b-stranger@locapush.com' };

const MEMBERS: readonly [TestUser, string][] = [
  [OWNER, 'owner'],
  [ADMIN, 'admin'],
  [DEVELOPER, 'developer'],
  [TRANSLATOR, 'translator'],
  [VIEWER, 'viewer'],
];

const SEALED = {
  v: 1,
  kekId: 'abcdefabcdef',
  iv: 'AAAAAAAAAAAAAAAA',
  ciphertext: 'c2VhbGVk',
  tag: 'AAAAAAAAAAAAAAAAAAAAAA==',
  suffix: 'k:fx',
  verifiedAt: null,
  setBy: OWNER.uid,
  setAt: new Date('2026-11-06T09:00:00Z'),
};

const BY_ROLE = MEMBERS.map(([user, role]) => [role, user] as const);

let env: RulesTestEnvironment;
const as = (user: TestUser) => firestoreAs(env, user);

beforeAll(async () => {
  env = await createTestEnvironment();
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const at = new Date('2026-11-06T09:00:00Z');
    await db.doc(`workspaces/${WS}`).set({
      name: 'BYO',
      slug: 'byo',
      createdAt: at,
      createdBy: OWNER.uid,
      memberUids: MEMBERS.map(([user]) => user.uid),
    });
    for (const [user, role] of MEMBERS) {
      await db.doc(`workspaces/${WS}/members/${user.uid}`).set({
        role,
        locales: role === 'translator' ? ['tr'] : [],
        invitedBy: null,
        joinedAt: at,
        lastActiveAt: null,
        email: user.email,
      });
    }
    await db.doc(projectPath).set({
      name: 'Byo',
      sourceLocale: 'en',
      locales: ['tr'],
      memberUids: [],
      workspaceId: WS,
    });
    await db.doc(`${projectPath}/keys/hello`).set({ source: 'Hello' });
    await db.doc(keyDoc).set(SEALED);
  });
});

describe('engineKeys is server-only', () => {
  it('the seeded document exists, so every refusal below is about access, not absence', async () => {
    let exists = false;
    await env.withSecurityRulesDisabled(async (context) => {
      exists = (await context.firestore().doc(keyDoc).get()).exists;
    });
    expect(exists).toBe(true);
  });

  it.each(BY_ROLE)('%s reads the project and a key, but not an engine key', async (_role, user) => {
    await assertSucceeds(as(user).doc(projectPath).get());
    await assertSucceeds(as(user).doc(`${projectPath}/keys/hello`).get());
    await assertFails(as(user).doc(keyDoc).get());
    await assertFails(as(user).collection(`${projectPath}/engineKeys`).get());
  });

  it.each(BY_ROLE)('%s cannot create, overwrite or delete an engine key', async (_role, user) => {
    await assertFails(as(user).doc(`${projectPath}/engineKeys/claude`).set(SEALED));
    await assertFails(as(user).doc(keyDoc).set(SEALED));
    await assertFails(as(user).doc(keyDoc).update({ suffix: 'abcd' }));
    await assertFails(as(user).doc(keyDoc).delete());
  });

  it('a stranger cannot read it either', async () => {
    await assertFails(as(STRANGER).doc(keyDoc).get());
  });
});
