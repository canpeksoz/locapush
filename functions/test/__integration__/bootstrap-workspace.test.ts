/**
 * `scripts/bootstrap-workspace.mjs` against the Firestore emulator: dry run writes nothing, the
 * first apply produces the brief's state, the SECOND apply plans zero writes and leaves every
 * document byte-identical.
 *
 * Own Firestore namespace (`demo-locapush-bootstrap`): the script reads EVERY project in the database,
 * so it must not see other suites' fixtures, and the namespace is wiped before each test.
 */

import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type CollectionReference, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_WORKSPACE_ID } from '@locapush/shared';
import { isPublishError } from '../../src/publish/errors';
import { assertProjectCapability } from '../../src/workspaces/authorize';

const NAMESPACE = 'demo-locapush-bootstrap';
const NOW = new Date('2026-11-05T10:00:00.000Z');

interface Plan {
  workspaceId: string;
  createWorkspace: boolean;
  ownerUid?: string;
  ownerUnresolved: boolean;
  ownerIgnored: boolean;
  allowedDomains?: string[];
  memberCreates: { uid: string; email: string; role: string }[];
  projectUpdates: string[];
  conflicts: { projectId: string; workspaceId: string }[];
}

interface BootstrapModule {
  WORKSPACE_ID: string;
  bootstrapWorkspace(
    db: Firestore,
    options: { apply: boolean; now: Date; owner?: { uid: string; email: string } },
  ): Promise<Plan>;
  writeCount(plan: Plan): number;
}

let app: App;
let db: Firestore;
let script: BootstrapModule;

async function clearNamespace(): Promise<void> {
  const host = process.env.FIRESTORE_EMULATOR_HOST!;
  const response = await fetch(
    `http://${host}/emulator/v1/projects/${NAMESPACE}/databases/(default)/documents`,
    { method: 'DELETE' },
  );
  expect(response.ok).toBe(true);
}

/** Every document in the namespace, path → data, for a whole-database comparison. */
async function dump(): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  async function walk(collections: CollectionReference[]): Promise<void> {
    for (const collection of collections) {
      for (const ref of await collection.listDocuments()) {
        const snapshot = await ref.get();
        if (snapshot.exists) out[ref.path] = snapshot.data();
        await walk(await ref.listCollections());
      }
    }
  }
  await walk(await db.listCollections());
  return out;
}

const ts = (iso: string) => new Date(iso);

/** Two projects as the old UI creates them, plus a third in another workspace. */
async function seedLegacy(): Promise<void> {
  // The OLDER project, created by cem -> cem is the owner.
  await db.doc('projects/cobalt').set({
    name: 'Cobalt',
    memberUids: ['cem-uid', 'ece-uid'],
    createdAt: ts('2026-09-01T00:00:00Z'),
  });
  await db.doc('projects/cobalt/members/cem-uid').set({ role: 'admin', email: 'Cem@locapush.com' });
  await db
    .doc('projects/cobalt/members/ece-uid')
    .set({ role: 'viewer', email: 'ece@locapush.com' });
  await db.doc('projects/loop').set({
    name: 'Loop',
    memberUids: ['efe-uid', 'cem-uid'],
    createdAt: ts('2026-10-01T00:00:00Z'),
  });
  await db.doc('projects/loop/members/efe-uid').set({ role: 'admin', email: 'efe@locapush.com' });
  await db.doc('projects/loop/members/cem-uid').set({ role: 'admin', email: 'cem@locapush.com' });
  await db.doc('projects/elsewhere').set({ name: 'X', memberUids: [], workspaceId: 'other-ws' });
}

beforeAll(async () => {
  if (process.env.FIRESTORE_EMULATOR_HOST === undefined) {
    throw new Error('FIRESTORE_EMULATOR_HOST is unset; this suite must never quietly skip.');
  }
  app = initializeApp({ projectId: NAMESPACE }, `bootstrap-${String(Date.now())}`);
  db = getFirestore(app);
  // A computed specifier: the script is plain JS outside this package, typed by the interface above.
  const path = new URL('../../../scripts/bootstrap-workspace.mjs', import.meta.url).href;
  script = (await import(path)) as BootstrapModule;
});

afterAll(async () => {
  await deleteApp(app);
});

beforeEach(async () => {
  await clearNamespace();
  await seedLegacy();
});

describe('bootstrap-workspace.mjs', () => {
  it('uses the shared default workspace id', () => {
    expect(script.WORKSPACE_ID).toBe(DEFAULT_WORKSPACE_ID);
  });

  it('a dry run writes nothing', async () => {
    const before = await dump();
    const plan = await script.bootstrapWorkspace(db, { apply: false, now: NOW });
    expect(script.writeCount(plan)).toBe(1 + 3 + 2); // workspace + three members + two projects
    expect(await dump()).toEqual(before);
  });

  it('applies the brief’s state: Operator workspace, admins, the earliest creator as owner', async () => {
    const plan = await script.bootstrapWorkspace(db, { apply: true, now: NOW });
    expect(plan.ownerUid).toBe('cem-uid');
    expect(plan.conflicts).toEqual([{ projectId: 'elsewhere', workspaceId: 'other-ws' }]);

    const ws = (await db.doc('workspaces/operator').get()).data();
    expect(ws).toMatchObject({ name: 'Operator', slug: 'operator', createdBy: 'cem-uid' });
    expect([...(ws?.['memberUids'] as string[])].sort()).toEqual(['cem-uid', 'ece-uid', 'efe-uid']);

    const role = async (uid: string) =>
      (await db.doc(`workspaces/operator/members/${uid}`).get()).data();
    expect(await role('cem-uid')).toMatchObject({
      role: 'owner',
      email: 'cem@locapush.com',
      locales: [],
      invitedBy: null,
      lastActiveAt: null,
    });
    // A legacy viewer becomes an admin: the legacy role never restricted anything.
    expect(await role('ece-uid')).toMatchObject({ role: 'admin', email: 'ece@locapush.com' });
    expect(await role('efe-uid')).toMatchObject({ role: 'admin' });

    expect((await db.doc('projects/cobalt').get()).get('workspaceId')).toBe('operator');
    expect((await db.doc('projects/loop').get()).get('workspaceId')).toBe('operator');
    expect((await db.doc('projects/elsewhere').get()).get('workspaceId')).toBe('other-ws');
    // Legacy membership documents are untouched.
    expect((await db.doc('projects/cobalt/members/ece-uid').get()).data()).toEqual({
      role: 'viewer',
      email: 'ece@locapush.com',
    });
  });

  it('running it twice leaves an identical database, and the second run plans zero writes', async () => {
    await script.bootstrapWorkspace(db, { apply: true, now: NOW });
    const afterFirst = await dump();
    const second = await script.bootstrapWorkspace(db, {
      apply: true,
      now: new Date('2027-01-01T00:00:00.000Z'),
    });
    expect(script.writeCount(second)).toBe(0);
    expect(await dump()).toEqual(afterFirst);
  });

  it('never overwrites a role changed after the first run, and picks up a new legacy member', async () => {
    await script.bootstrapWorkspace(db, { apply: true, now: NOW });
    await db
      .doc('workspaces/operator/members/ece-uid')
      .update({ role: 'translator', locales: ['tr'] });
    await db
      .doc('projects/loop/members/mert-uid')
      .set({ role: 'editor', email: 'mert@locapush.com' });
    const plan = await script.bootstrapWorkspace(db, { apply: true, now: NOW });
    expect(plan.memberCreates).toEqual([
      { uid: 'mert-uid', email: 'mert@locapush.com', role: 'admin' },
    ]);
    expect((await db.doc('workspaces/operator/members/ece-uid').get()).get('role')).toBe(
      'translator',
    );
    expect((await db.doc('workspaces/operator').get()).get('memberUids')).toContain('mert-uid');
  });

  it('Item 1: every legacy member is refused before the bootstrap and has every capability after it', async () => {
    const caller = (uid: string, email: string) => ({ uid, email, emailVerified: true });
    // Every (legacy member, project) pair the old rules granted full access to.
    const legacy: [ReturnType<typeof caller>, string][] = [
      [caller('cem-uid', 'cem@locapush.com'), 'cobalt'],
      [caller('ece-uid', 'ece@locapush.com'), 'cobalt'],
      [caller('efe-uid', 'efe@locapush.com'), 'loop'],
      [caller('cem-uid', 'cem@locapush.com'), 'loop'],
    ];
    const capabilities = ['read', 'editKeys', 'publish', 'editSettings'] as const;
    const outcome = async (work: Promise<unknown>) => {
      try {
        await work;
        return 'passed';
      } catch (error) {
        if (isPublishError(error)) return error.code;
        throw error;
      }
    };

    for (const [who, projectId] of legacy) {
      for (const capability of capabilities) {
        expect(await outcome(assertProjectCapability(db, projectId, who, capability))).toBe(
          'permission-denied',
        );
      }
    }
    await script.bootstrapWorkspace(db, { apply: true, now: NOW });
    for (const [who, projectId] of legacy) {
      for (const capability of capabilities) {
        expect(
          await outcome(assertProjectCapability(db, projectId, who, capability)),
          `${who.uid} ${capability} on ${projectId}`,
        ).toBe('passed');
      }
    }
    // The conflict the dry run reports: a project already in another workspace is left alone, so
    // a operator admin gets nothing there.
    expect(
      await outcome(
        assertProjectCapability(db, 'elsewhere', caller('cem-uid', 'cem@locapush.com'), 'read'),
      ),
    ).toBe('permission-denied');
  });

  it('refuses to create a workspace it cannot name an owner for, and writes nothing', async () => {
    await clearNamespace();
    await db.doc('projects/orphan').set({ name: 'O', memberUids: ['ghost-uid'] });
    await db.doc('projects/orphan/members/someone').set({ role: 'admin', email: 's@locapush.com' });
    const before = await dump();
    await expect(script.bootstrapWorkspace(db, { apply: true, now: NOW })).rejects.toThrow(
      /no owner/,
    );
    expect(await dump()).toEqual(before);
  });

  describe('--owner', () => {
    const owner = { uid: 'new-uid', email: 'Owner@Example.com' };

    it('names the first owner of an empty database and lets their domain sign in', async () => {
      await clearNamespace();
      const plan = await script.bootstrapWorkspace(db, { apply: true, now: NOW, owner });
      expect(script.writeCount(plan)).toBe(1 + 1 + 1); // workspace, member, config/auth
      expect((await db.doc('workspaces/operator').get()).data()).toMatchObject({
        createdBy: 'new-uid',
        memberUids: ['new-uid'],
      });
      expect((await db.doc('workspaces/operator/members/new-uid').get()).data()).toMatchObject({
        role: 'owner',
        email: 'owner@example.com',
      });
      expect((await db.doc('config/auth').get()).data()).toEqual({
        allowedDomains: ['example.com'],
      });

      // What the callables ask, for a project in the new workspace.
      await db.doc('projects/first').set({ name: 'First', workspaceId: 'operator' });
      const caller = { uid: 'new-uid', email: 'owner@example.com', emailVerified: true };
      await expect(assertProjectCapability(db, 'first', caller, 'publish')).resolves.toBeDefined();

      const before = await dump();
      const again = await script.bootstrapWorkspace(db, { apply: true, now: NOW, owner });
      expect(script.writeCount(again)).toBe(0);
      expect(await dump()).toEqual(before);
    });

    it('keeps the domains already allowed, and never lists the operator domain', async () => {
      await clearNamespace();
      await db.doc('config/auth').set({ allowedDomains: ['other.com'] });
      await script.bootstrapWorkspace(db, { apply: true, now: NOW, owner });
      expect((await db.doc('config/auth').get()).get('allowedDomains')).toEqual([
        'other.com',
        'example.com',
      ]);

      await clearNamespace();
      const inside = { uid: 'new-uid', email: 'owner@locapush.com' };
      await script.bootstrapWorkspace(db, { apply: true, now: NOW, owner: inside });
      expect((await db.doc('config/auth').get()).exists).toBe(false);
    });

    it('changes nothing when the workspace already has an owner', async () => {
      await script.bootstrapWorkspace(db, { apply: true, now: NOW });
      const before = await dump();
      const plan = await script.bootstrapWorkspace(db, { apply: true, now: NOW, owner });
      expect(plan.ownerIgnored).toBe(true);
      expect(await dump()).toEqual(before);
    });
  });
});
