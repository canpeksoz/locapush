/**
 * Item 5a, against a real Firestore emulator: `recordImport` (import history + its activity entry)
 * and the activity entries the team callables now write. The cores are the exact functions the
 * callables run, handed the actor their gate returns.
 *
 * Own namespace (`demo-locapush-item5a`), so the activity collection holds only what these tests wrote
 * and an absence means something. NO SKIP PATH: the suite fails without FIRESTORE_EMULATOR_HOST
 * and reads back a control document before trusting any absence.
 */

import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isPublishError } from '../../src/publish/errors';
import type { CallerIdentity } from '../../src/publish/membership';
import { assertProjectEditor, assertWorkspaceCaller } from '../../src/workspaces/authorize';
import { recordImport, type RecordImportInput } from '../../src/workspaces/imports';
import {
  acceptInvites,
  createInvite,
  removeMember,
  setMemberRole,
  type WorkspaceDeps,
} from '../../src/workspaces/members';

const NAMESPACE = 'demo-locapush-item5a';
const WS = 'ws5a';
const PROJECT = 'cobalt';
const NO_WS_PROJECT = 'loop';
const AT = new Date('2026-11-05T09:00:00.000Z');

let app: App;
let db: Firestore;

const who = (uid: string, email: string): CallerIdentity => ({ uid, email, emailVerified: true });
const OWNER = who('owner-uid', 'cem.p@locapush.com');
const ADMIN = who('admin-uid', 'ece.k@locapush.com');
const DEVELOPER = who('dev-uid', 'mert@locapush.com');
const TRANSLATOR = who('tr-uid', 'ayla@locapush.com');
const VIEWER = who('viewer-uid', 'deniz@locapush.com');
/** A legacy project member of both projects, in no workspace. */
const LEGACY = who('legacy-uid', 'legacy@locapush.com');

const SEEDED: [CallerIdentity, string, string[]][] = [
  [OWNER, 'owner', []],
  [ADMIN, 'admin', []],
  [DEVELOPER, 'developer', []],
  [TRANSLATOR, 'translator', ['tr']],
  [VIEWER, 'viewer', []],
];

function deps(): WorkspaceDeps {
  return { db, now: () => AT, token: () => 't'.repeat(32) };
}

const actorFor = (user: CallerIdentity) => assertWorkspaceCaller(db, WS, user);

async function clearNamespace(): Promise<void> {
  const host = process.env.FIRESTORE_EMULATOR_HOST!;
  const response = await fetch(
    `http://${host}/emulator/v1/projects/${NAMESPACE}/databases/(default)/documents`,
    { method: 'DELETE' },
  );
  expect(response.ok).toBe(true);
}

async function seed(): Promise<void> {
  await db.doc(`workspaces/${WS}`).set({
    name: 'Operator',
    slug: 'operator',
    memberUids: SEEDED.map(([user]) => user.uid),
  });
  for (const [user, role, locales] of SEEDED) {
    await db.doc(`workspaces/${WS}/members/${user.uid}`).set({
      role,
      locales,
      invitedBy: null,
      joinedAt: AT,
      lastActiveAt: null,
      email: user.email,
    });
  }
  await db.doc(`projects/${PROJECT}`).set({
    name: 'Cobalt',
    workspaceId: WS,
    sourceLocale: 'en',
    locales: ['tr', 'de'],
    memberUids: [LEGACY.uid],
  });
  await db.doc(`projects/${NO_WS_PROJECT}`).set({
    name: 'Loop',
    sourceLocale: 'en',
    locales: ['tr'],
    memberUids: [LEGACY.uid],
  });
  for (const id of [PROJECT, NO_WS_PROJECT]) {
    await db.doc(`projects/${id}/members/${LEGACY.uid}`).set({ role: 'admin' });
  }
}

async function outcome(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return 'passed';
  } catch (error) {
    if (isPublishError(error)) return error.code;
    throw error;
  }
}

async function activity(): Promise<Record<string, unknown>[]> {
  const snapshot = await db.collection('activity').where('workspaceId', '==', WS).get();
  return snapshot.docs.map((doc) => doc.data());
}

async function imports(projectId = PROJECT): Promise<Record<string, unknown>[]> {
  const snapshot = await db.collection(`projects/${projectId}/imports`).get();
  return snapshot.docs.map((doc) => doc.data());
}

const INPUT: RecordImportInput = {
  fileName: 'app_en.arb',
  format: 'arb',
  added: 12,
  updated: 40,
  unchanged: 3,
  locales: ['en', 'tr'],
  complete: true,
};

async function recordAs(
  user: CallerIdentity,
  input: Partial<RecordImportInput> = {},
  project = PROJECT,
) {
  const editor = await assertProjectEditor(db, project, user);
  return recordImport({ db }, editor, { ...INPUT, ...input });
}

beforeAll(async () => {
  if (process.env.FIRESTORE_EMULATOR_HOST === undefined) {
    throw new Error(
      'FIRESTORE_EMULATOR_HOST is unset. Run this suite through `firebase emulators:exec --only firestore`; it must never quietly skip.',
    );
  }
  app = initializeApp({ projectId: NAMESPACE }, `item5a-${String(Date.now())}`);
  db = getFirestore(app);
  const control = db.doc('control/c');
  await control.set({ ok: true });
  expect((await control.get()).data()).toEqual({ ok: true });
});

afterAll(async () => {
  await deleteApp(app);
});

beforeEach(async () => {
  await clearNamespace();
  await seed();
});

describe('recordImport', () => {
  it('a developer records an import: one history entry, stamped by the server, and one feed entry', async () => {
    const { importId } = await recordAs(DEVELOPER);

    const history = await db.doc(`projects/${PROJECT}/imports/${importId}`).get();
    expect(history.data()).toMatchObject({
      by: DEVELOPER.uid,
      byName: 'Mert',
      fileName: 'app_en.arb',
      format: 'arb',
      added: 12,
      updated: 40,
      unchanged: 3,
      locales: ['en', 'tr'],
      complete: true,
    });
    expect(history.get('at')).toBeDefined();

    const feed = await activity();
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({
      workspaceId: WS,
      projectId: PROJECT,
      actor: DEVELOPER.uid,
      type: 'import.committed',
      payload: {
        importId,
        actorName: 'Mert',
        summary: 'imported app_en.arb into Cobalt (+12 new, 40 updated)',
      },
    });
  });

  it('keeps only the base name of a file sent with a path', async () => {
    await recordAs(OWNER, { fileName: 'C:\\Users\\can\\Desktop\\tr.csv', format: 'csv' });
    expect((await imports())[0]?.fileName).toBe('tr.csv');
  });

  it('refuses a translator, a viewer, a legacy member and a project outside a workspace', async () => {
    expect(await outcome(recordAs(TRANSLATOR))).toBe('permission-denied');
    expect(await outcome(recordAs(VIEWER))).toBe('permission-denied');
    // Workspace-only: a legacy admin document on the project grants nothing.
    expect(await outcome(recordAs(LEGACY))).toBe('permission-denied');
    expect(await outcome(recordAs(OWNER, {}, NO_WS_PROJECT))).toBe('permission-denied');
    expect(await outcome(recordAs(OWNER, {}, 'no-such-project'))).toBe('permission-denied');
    expect(await imports()).toEqual([]);
    expect(await imports(NO_WS_PROJECT)).toEqual([]);
    expect(await activity()).toEqual([]);
    // Control: the same owner on the workspace project passes.
    expect(await outcome(recordAs(OWNER))).toBe('passed');
  });

  it('refuses a malformed entry and writes nothing', async () => {
    for (const bad of [
      { locales: ['fr'] },
      { locales: 'en' },
      { added: -1 },
      { updated: 1.5 },
      { format: 'xls' },
      { fileName: '' },
      { fileName: 'x'.repeat(256) },
      { complete: 'yes' },
    ] as Partial<RecordImportInput>[]) {
      expect(await outcome(recordAs(DEVELOPER, bad)), JSON.stringify(bad)).toBe('invalid-argument');
    }
    expect(await imports()).toEqual([]);
    expect(await activity()).toEqual([]);
  });
});

describe('activity for team changes', () => {
  it('a role change writes one entry naming the member and the new role', async () => {
    await setMemberRole(deps(), await actorFor(ADMIN), {
      workspaceId: WS,
      uid: VIEWER.uid,
      role: 'developer',
    });
    const feed = await activity();
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({
      workspaceId: WS,
      actor: ADMIN.uid,
      type: 'member.role_changed',
      payload: {
        memberUid: VIEWER.uid,
        memberName: 'Deniz',
        fromRole: 'viewer',
        toRole: 'developer',
        actorName: 'Ece',
        summary: 'changed Deniz’s role to Developer',
      },
    });
    expect(feed[0]).not.toHaveProperty('projectId');
  });

  it('a translator’s languages changing is an entry; re-saving the same role and languages is not', async () => {
    const admin = await actorFor(ADMIN);
    await setMemberRole(deps(), admin, {
      workspaceId: WS,
      uid: TRANSLATOR.uid,
      role: 'translator',
      locales: ['tr'],
    });
    expect(await activity()).toEqual([]);
    await setMemberRole(deps(), admin, {
      workspaceId: WS,
      uid: TRANSLATOR.uid,
      role: 'translator',
      locales: ['tr', 'de'],
    });
    const feed = await activity();
    expect(feed).toHaveLength(1);
    expect((feed[0]?.payload as Record<string, unknown>).summary).toBe('changed Ayla’s languages');
  });

  it('a refused role change writes nothing', async () => {
    expect(
      await outcome(
        setMemberRole(deps(), await actorFor(DEVELOPER), {
          workspaceId: WS,
          uid: VIEWER.uid,
          role: 'admin',
        }),
      ),
    ).toBe('permission-denied');
    expect(await activity()).toEqual([]);
  });

  it('removing somebody and leaving are told apart', async () => {
    await removeMember(deps(), await actorFor(OWNER), { workspaceId: WS, uid: VIEWER.uid });
    await removeMember(deps(), await actorFor(DEVELOPER), { workspaceId: WS, uid: DEVELOPER.uid });
    const feed = await activity();
    const byType: Record<string, Record<string, unknown>> = Object.fromEntries(
      feed.map((entry) => [String(entry.type), entry]),
    );
    expect(byType['member.removed']).toMatchObject({
      actor: OWNER.uid,
      payload: {
        memberName: 'Deniz',
        actorName: 'Cem',
        summary: 'removed Deniz from the workspace',
      },
    });
    // The leaver's membership is gone by the time the entry is written; the name still comes
    // through, from the address the removal read.
    expect(byType['member.left']).toMatchObject({
      actor: DEVELOPER.uid,
      payload: { actorName: 'Mert', summary: 'left the workspace' },
    });
  });

  it('an invite and its acceptance write one entry each; an existing member accepting writes none', async () => {
    await createInvite(deps(), await actorFor(ADMIN), {
      workspaceId: WS,
      email: 'Selin.Y@locapush.com',
      role: 'translator',
      locales: ['de'],
    });
    const invitee = who('selin-uid', 'selin.y@locapush.com');
    await acceptInvites(deps(), { ...invitee, email: invitee.email! });

    // An existing member re-invited: the invite is marked accepted, the membership unchanged.
    await db.collection(`workspaces/${WS}/invites`).add({
      email: VIEWER.email,
      role: 'admin',
      locales: [],
      token: 'u'.repeat(32),
      createdAt: AT,
      invitedBy: ADMIN.uid,
    });
    await acceptInvites(deps(), { ...VIEWER, email: VIEWER.email! });

    const summaries = (await activity()).map(
      (entry) =>
        `${entry.type as string}: ${String((entry.payload as Record<string, unknown>).summary)}`,
    );
    expect(summaries.sort()).toEqual([
      'member.invited: invited Selin as Translator',
      'member.joined: joined the workspace as Translator',
    ]);
  });
});
