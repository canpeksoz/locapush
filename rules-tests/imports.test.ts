/**
 * Item 5a: `projects/{p}/imports/{id}`, the import history. Every role of the project's workspace
 * reads it; no client writes it (the `recordImport` callable does, as the Admin SDK); a legacy
 * project membership grants nothing.
 *
 * Every refusal has a sibling success on the same document, so a rule that refused everything
 * turns the positive rows red, and a rule that admitted everything turns the negative rows red.
 */

import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import firebase from 'firebase/compat/app';
import 'firebase/compat/firestore';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { createTestEnvironment, firestoreAnonymous, firestoreAs, type TestUser } from './test-env';

const WS = 'ws-imports';
const PROJECT = 'imports-p';
const NO_WS_PROJECT = 'imports-legacy-p';
const entryPath = `projects/${PROJECT}/imports/i1`;
const legacyEntryPath = `projects/${NO_WS_PROJECT}/imports/i1`;

const DEVELOPER: TestUser = { uid: 'imp-dev', email: 'dev@locapush.com' };
const VIEWER: TestUser = { uid: 'imp-viewer', email: 'viewer@locapush.com' };
const TRANSLATOR: TestUser = { uid: 'imp-tr', email: 'tr@locapush.com' };
/** A legacy member of both projects, with no workspace membership. */
const LEGACY: TestUser = { uid: 'imp-legacy', email: 'legacy@locapush.com' };
/** A member of another workspace. */
const OUTSIDER: TestUser = { uid: 'imp-out', email: 'out@locapush.com' };

let env: RulesTestEnvironment;

function entry(by: string): Record<string, unknown> {
  return {
    by,
    byName: 'Dev',
    at: firebase.firestore.FieldValue.serverTimestamp(),
    fileName: 'app_en.arb',
    format: 'arb',
    added: 1,
    updated: 2,
    unchanged: 3,
    locales: ['en'],
    complete: true,
  };
}

async function seed(): Promise<void> {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const at = new Date('2026-11-05T09:00:00Z');
    await db.doc(`workspaces/${WS}`).set({
      name: 'Operator',
      slug: 'operator',
      memberUids: [DEVELOPER.uid, VIEWER.uid, TRANSLATOR.uid],
    });
    for (const [user, role] of [
      [DEVELOPER, 'developer'],
      [VIEWER, 'viewer'],
      [TRANSLATOR, 'translator'],
    ] as const) {
      await db.doc(`workspaces/${WS}/members/${user.uid}`).set({
        role,
        locales: role === 'translator' ? ['tr'] : [],
        email: user.email,
        joinedAt: at,
      });
    }
    await db.doc(`workspaces/other-ws/members/${OUTSIDER.uid}`).set({
      role: 'owner',
      locales: [],
      email: OUTSIDER.email,
    });
    for (const [id, ws] of [
      [PROJECT, WS],
      [NO_WS_PROJECT, null],
    ] as const) {
      await db.doc(`projects/${id}`).set({
        name: id,
        sourceLocale: 'en',
        locales: ['tr'],
        memberUids: [LEGACY.uid],
        ...(ws === null ? {} : { workspaceId: ws }),
      });
      await db.doc(`projects/${id}/members/${LEGACY.uid}`).set({ role: 'admin' });
      await db.doc(`projects/${id}/imports/i1`).set({ ...entry(DEVELOPER.uid), at });
    }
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

describe('import history: read', () => {
  it('every workspace role reads it, the lowest included', async () => {
    await assertSucceeds(as(DEVELOPER).doc(entryPath).get());
    await assertSucceeds(as(TRANSLATOR).doc(entryPath).get());
    await assertSucceeds(as(VIEWER).doc(entryPath).get());
    // The page's own query: the whole collection.
    await assertSucceeds(as(VIEWER).collection(`projects/${PROJECT}/imports`).get());
  });

  it('a legacy project member, an outsider and an anonymous caller read nothing', async () => {
    await assertFails(as(LEGACY).doc(entryPath).get());
    await assertFails(as(LEGACY).doc(legacyEntryPath).get());
    await assertFails(as(OUTSIDER).doc(entryPath).get());
    await assertFails(firestoreAnonymous(env).doc(entryPath).get());
  });
});

describe('import history: write', () => {
  it('no client creates an entry, not even an editor writing as themselves', async () => {
    // Control for the refusal: the same editor CAN write a key of this project, so what refuses
    // the entry below is the imports rule, not a missing role.
    await assertSucceeds(
      as(DEVELOPER)
        .doc(`projects/${PROJECT}/keys/k1`)
        .set({ name: 'k1', translations: { en: 'Hi' } }),
    );
    await assertFails(
      as(DEVELOPER).doc(`projects/${PROJECT}/imports/i2`).set(entry(DEVELOPER.uid)),
    );
    await assertFails(as(LEGACY).doc(`projects/${PROJECT}/imports/i2`).set(entry(LEGACY.uid)));
  });

  it('no client edits or deletes one', async () => {
    await assertFails(as(DEVELOPER).doc(entryPath).update({ added: 99 }));
    await assertFails(as(DEVELOPER).doc(entryPath).delete());
  });
});
