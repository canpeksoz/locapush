/**
 * M4: who may read and write a bulk-translate run.
 *
 * The run document is the panel's progress source, so a member must be able to READ it; every
 * write belongs to Cloud Functions (stop and undo are callables), and the undo record under
 * `previousValues/` is server-only. Each refusal has a paired success on the same path, so a
 * misconfigured fixture cannot make the denials pass for the wrong reason.
 */

import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import {
  createTestEnvironment,
  firestoreAnonymous,
  firestoreAs,
  LOOKALIKE_DOMAIN,
  MEMBER,
  NON_MEMBER,
  OUTSIDE_DOMAIN,
  PROJECT,
} from './test-env';

const WS = 'ws-runs';
const VIEWER = { uid: 'runs-viewer-uid', email: 'runs.viewer@locapush.com' };
const projectPath = `projects/${PROJECT}`;
const runPath = `${projectPath}/translationRuns/run1`;
const previousPath = `${runPath}/previousValues/greeting`;

let env: RulesTestEnvironment;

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
    // Item 1: membership is the workspace's. MEMBER is an admin there and VIEWER a viewer; the
    // outside-domain user holds one too, so the domain check is what must refuse them; NON_MEMBER
    // holds only the legacy project document, which grants nothing.
    await db.doc(projectPath).set({ name: 'Demo', workspaceId: WS, memberUids: [NON_MEMBER.uid] });
    for (const [user, role] of [
      [MEMBER, 'admin'],
      [VIEWER, 'viewer'],
      [OUTSIDE_DOMAIN, 'admin'],
    ] as const) {
      await db.doc(`workspaces/${WS}/members/${user.uid}`).set({ email: user.email, role });
    }
    await db
      .doc(`${projectPath}/members/${NON_MEMBER.uid}`)
      .set({ email: NON_MEMBER.email, role: 'admin' });
    await db.doc(runPath).set({ status: 'running', total: 10, done: 3, skipped: 0, failed: 0 });
    await db.doc(previousPath).set({ values: { tr: '' }, written: { tr: 'Merhaba' } });
  });
});

describe('translationRuns', () => {
  it('lets a member read a run, and list the runs of the project', async () => {
    const db = firestoreAs(env, MEMBER);
    await assertSucceeds(db.doc(runPath).get());
    await assertSucceeds(db.collection(`${projectPath}/translationRuns`).get());
  });

  it('lets a workspace viewer read a run too: every role reads', async () => {
    await assertSucceeds(firestoreAs(env, VIEWER).doc(runPath).get());
    await assertFails(firestoreAs(env, VIEWER).doc(runPath).update({ status: 'stopped' }));
  });

  it('refuses a non-member, an outside-domain account, a lookalike domain and anonymous', async () => {
    for (const db of [
      firestoreAs(env, NON_MEMBER),
      firestoreAs(env, OUTSIDE_DOMAIN),
      firestoreAs(env, LOOKALIKE_DOMAIN),
      firestoreAnonymous(env),
    ]) {
      await assertFails(db.doc(runPath).get());
    }
  });

  it('refuses every client write, a member included — Stop and Undo are callables', async () => {
    const db = firestoreAs(env, MEMBER);
    await assertFails(db.doc(runPath).update({ status: 'stopped' }));
    await assertFails(db.doc(runPath).update({ stopRequested: true }));
    await assertFails(db.doc(`${projectPath}/translationRuns/forged`).set({ status: 'done' }));
    await assertFails(db.doc(runPath).delete());
  });

  it('keeps the undo record server-only, even from a member who can read the run', async () => {
    const db = firestoreAs(env, MEMBER);
    // The paired control: the same member reads the run document itself.
    await assertSucceeds(db.doc(runPath).get());
    await assertFails(db.doc(previousPath).get());
    await assertFails(db.doc(previousPath).set({ values: { tr: 'forged' } }));
  });
});
