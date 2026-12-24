/**
 * Company domains (ruling 2026-11-09), the browser half: who reads
 * `workspaces/{ws}/companies/{domain}`, that no client writes it, and that the rules' direct
 * invite branch admits only the built-in domain or a registered company (the callable makes the
 * same check; this is the path a client could take around it).
 *
 * Every refusal has a paired admission one step away (a member of the workspace next to a
 * non-member, a registered domain next to an unregistered one), so a rule that refused everything
 * would turn the positive rows red.
 */

import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import firebase from 'firebase/compat/app';
import 'firebase/compat/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestEnvironment, firestoreAnonymous, firestoreAs, type TestUser } from './test-env';

const WS = 'ws1';
const OTHER_WS = 'ws2';
const wsPath = `workspaces/${WS}`;
const companyPath = `${wsPath}/companies/harbor.studio`;

const OWNER: TestUser = { uid: 'owner-uid', email: 'owner@locapush.com' };
const ADMIN: TestUser = { uid: 'admin-uid', email: 'admin@locapush.com' };
const VIEWER: TestUser = { uid: 'viewer-uid', email: 'viewer@locapush.com' };
/** In the domain, a member of the OTHER workspace only. */
const OUTSIDER: TestUser = { uid: 'outsider-uid', email: 'outsider@locapush.com' };

let env: RulesTestEnvironment;

const serverTime = (): firebase.firestore.FieldValue =>
  firebase.firestore.FieldValue.serverTimestamp();

async function seed(): Promise<void> {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const at = new Date('2026-11-09T09:00:00Z');
    const member = (role: string, email: string) => ({
      role,
      locales: [],
      invitedBy: null,
      joinedAt: at,
      lastActiveAt: null,
      email,
    });
    await db.doc(wsPath).set({
      name: 'Operator',
      slug: 'operator',
      createdAt: at,
      createdBy: OWNER.uid,
      memberUids: [OWNER.uid, ADMIN.uid, VIEWER.uid],
    });
    await db.doc(`${wsPath}/members/${OWNER.uid}`).set(member('owner', OWNER.email));
    await db.doc(`${wsPath}/members/${ADMIN.uid}`).set(member('admin', ADMIN.email));
    await db.doc(`${wsPath}/members/${VIEWER.uid}`).set(member('viewer', VIEWER.email));
    await db.doc(`workspaces/${OTHER_WS}`).set({
      name: 'Other',
      slug: 'other',
      createdAt: at,
      createdBy: OUTSIDER.uid,
      memberUids: [OUTSIDER.uid],
    });
    await db
      .doc(`workspaces/${OTHER_WS}/members/${OUTSIDER.uid}`)
      .set(member('owner', OUTSIDER.email));
    await db.doc(companyPath).set({
      name: 'Harbor Studio',
      domain: 'harbor.studio',
      createdBy: OWNER.uid,
      createdAt: at,
    });
    await db.doc('config/auth').set({ allowedDomains: ['harbor.studio'] });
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

describe('companies are readable by workspace members', () => {
  it('owner, admin and viewer read one company and the list', async () => {
    for (const user of [OWNER, ADMIN, VIEWER]) {
      await assertSucceeds(as(user).doc(companyPath).get());
      const list = await assertSucceeds(as(user).collection(`${wsPath}/companies`).get());
      expect(list.size).toBe(1);
    }
  });

  it('a member of another workspace and the signed-out read nothing', async () => {
    await assertFails(as(OUTSIDER).doc(companyPath).get());
    await assertFails(as(OUTSIDER).collection(`${wsPath}/companies`).get());
    await assertFails(firestoreAnonymous(env).doc(companyPath).get());
    // Paired control: the outsider reads their OWN workspace's (empty) list.
    await assertSucceeds(as(OUTSIDER).collection(`workspaces/${OTHER_WS}/companies`).get());
  });
});

describe('no client writes a company', () => {
  it('not even the owner: create, update and delete are the callables’ alone', async () => {
    const record = {
      name: 'Acme',
      domain: 'acme.com',
      createdBy: OWNER.uid,
      createdAt: serverTime(),
    };
    await assertFails(as(OWNER).doc(`${wsPath}/companies/acme.com`).set(record));
    await assertFails(as(OWNER).doc(companyPath).update({ name: 'Renamed' }));
    await assertFails(as(OWNER).doc(companyPath).delete());
    await assertFails(as(ADMIN).doc(`${wsPath}/companies/acme.com`).set(record));
    // Paired control: the same owner may write what the rules do grant (the workspace name).
    await assertSucceeds(as(OWNER).doc(wsPath).update({ name: 'Operator Studio' }));
  });
});

describe('the direct invite branch admits only invitable domains', () => {
  const invite = (email: string) => ({
    email,
    role: 'translator',
    locales: ['de'],
    token: 't'.repeat(40),
    createdAt: serverTime(),
    invitedBy: ADMIN.uid,
  });

  it('the built-in domain and a registered company are admitted', async () => {
    await assertSucceeds(as(ADMIN).doc(`${wsPath}/invites/i1`).set(invite('new@locapush.com')));
    await assertSucceeds(as(ADMIN).doc(`${wsPath}/invites/i2`).set(invite('ana@harbor.studio')));
  });

  it('an unregistered domain is refused even though config/auth lists it', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await context
        .firestore()
        .doc('config/auth')
        .set({ allowedDomains: ['harbor.studio', 'northwind.co'] });
    });
    await assertFails(as(ADMIN).doc(`${wsPath}/invites/i3`).set(invite('zeynep@northwind.co')));
    await assertFails(as(ADMIN).doc(`${wsPath}/invites/i4`).set(invite('someone@gmail.com')));
  });

  it('a company registered in ANOTHER workspace does not count here', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await context.firestore().doc(`workspaces/${OTHER_WS}/companies/northwind.co`).set({
        name: 'northwind',
        domain: 'northwind.co',
        createdBy: OUTSIDER.uid,
        createdAt: new Date(),
      });
    });
    await assertFails(as(ADMIN).doc(`${wsPath}/invites/i5`).set(invite('zeynep@northwind.co')));
  });

  it('refuses lookalikes, a second @, a missing local part and a path in the domain', async () => {
    for (const email of [
      'ana@harbor.studio.attacker.com',
      'a@b@harbor.studio',
      '@harbor.studio',
      'new@locapush.com.attacker.com',
      'ana@x/../../companies/harbor.studio',
    ]) {
      await assertFails(as(ADMIN).doc(`${wsPath}/invites/bad`).set(invite(email)));
    }
  });

  it('removing the company closes the branch again (paired with the admission above)', async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      await context.firestore().doc(companyPath).delete();
    });
    await assertFails(as(ADMIN).doc(`${wsPath}/invites/i6`).set(invite('ana@harbor.studio')));
  });
});
