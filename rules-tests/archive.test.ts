/**
 * Item 5b: archiving a workspace project, against the Firestore emulator.
 *
 * FIXTURE. One workspace `ws-arch` with one member per role and a project `ap` filed under it with
 * NO legacy `memberUids`, so every answer below comes from the workspace branches and the archive
 * branch, never from the legacy `isMember` branch (which admits any update by a legacy member until
 * project access becomes workspace-role-only; that is another lane's change, not this one's).
 *
 * Every "cannot" has a sibling "can": the owner/admin rows go green only if the archive branch
 * admits the exact write the panel commits (`lib/projects.ts` `writeProjectArchived`), and the
 * developer row's ordinary settings write proves the editor branch still works with the archive
 * exclusion added.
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

const WS = 'ws-arch';
const PROJECT = 'ap';
const projectPath = `projects/${PROJECT}`;

const OWNER: TestUser = { uid: 'a-owner', email: 'a-owner@locapush.com' };
const ADMIN: TestUser = { uid: 'a-admin', email: 'a-admin@locapush.com' };
const DEVELOPER: TestUser = { uid: 'a-dev', email: 'a-dev@locapush.com' };
const TRANSLATOR: TestUser = { uid: 'a-tr', email: 'a-tr@locapush.com' };
const VIEWER: TestUser = { uid: 'a-viewer', email: 'a-viewer@locapush.com' };

const MEMBERS: readonly [TestUser, string][] = [
  [OWNER, 'owner'],
  [ADMIN, 'admin'],
  [DEVELOPER, 'developer'],
  [TRANSLATOR, 'translator'],
  [VIEWER, 'viewer'],
];

let env: RulesTestEnvironment;

const serverTime = (): firebase.firestore.FieldValue =>
  firebase.firestore.FieldValue.serverTimestamp();
const remove = (): firebase.firestore.FieldValue => firebase.firestore.FieldValue.delete();

/** The archive write the panel commits, as `user`. */
const archive = (user: TestUser) => ({
  archived: true,
  archivedAt: serverTime(),
  archivedBy: user.uid,
  updatedAt: serverTime(),
});

/** The unarchive write the panel commits. */
const unarchive = () => ({
  archived: false,
  archivedAt: remove(),
  archivedBy: remove(),
  updatedAt: serverTime(),
});

async function seed(archived: boolean): Promise<void> {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const at = new Date('2026-11-05T09:00:00Z');
    await db.doc(`workspaces/${WS}`).set({
      name: 'Archive',
      slug: 'archive',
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
      name: 'Archivable',
      sourceLocale: 'en',
      locales: ['tr'],
      memberUids: [],
      workspaceId: WS,
      draftDirty: false,
      keyCount: 0,
      publishedVersion: 2,
      ...(archived ? { archived: true, archivedAt: at, archivedBy: OWNER.uid } : {}),
    });
    await db.doc(`${projectPath}/releases/000002`).set({ version: 2 });
  });
}

async function stored(): Promise<Record<string, unknown>> {
  let data: Record<string, unknown> = {};
  await env.withSecurityRulesDisabled(async (context) => {
    data = (await context.firestore().doc(projectPath).get()).data() ?? {};
  });
  return data;
}

const as = (user: TestUser) => firestoreAs(env, user);

beforeAll(async () => {
  env = await createTestEnvironment();
});

afterAll(async () => {
  await env.cleanup();
});

describe('archiving an active project', () => {
  beforeEach(async () => {
    await env.clearFirestore();
    await seed(false);
  });

  it('the owner archives it, and the stored fields name the owner', async () => {
    await assertSucceeds(as(OWNER).doc(projectPath).update(archive(OWNER)));
    const data = await stored();
    expect(data.archived).toBe(true);
    expect(data.archivedBy).toBe(OWNER.uid);
    expect(data.archivedAt).toBeDefined();
  });

  it('an admin archives it', async () => {
    await assertSucceeds(as(ADMIN).doc(projectPath).update(archive(ADMIN)));
  });

  it('a developer cannot, though the same developer can still change a setting', async () => {
    await assertFails(as(DEVELOPER).doc(projectPath).update(archive(DEVELOPER)));
    await assertSucceeds(
      as(DEVELOPER)
        .doc(projectPath)
        .update({ locales: ['tr', 'de'] }),
    );
  });

  it('a developer cannot slip the archive flag into an ordinary settings write', async () => {
    await assertFails(
      as(DEVELOPER)
        .doc(projectPath)
        .update({ locales: ['tr', 'de'], archived: true }),
    );
  });

  it('a translator and a viewer cannot', async () => {
    await assertFails(as(TRANSLATOR).doc(projectPath).update(archive(TRANSLATOR)));
    await assertFails(as(VIEWER).doc(projectPath).update(archive(VIEWER)));
  });

  it('an owner cannot record somebody else as the archiver', async () => {
    await assertFails(
      as(OWNER)
        .doc(projectPath)
        .update({ ...archive(OWNER), archivedBy: 'x' }),
    );
  });

  it('an owner cannot backdate it with a client clock', async () => {
    await assertFails(
      as(OWNER)
        .doc(projectPath)
        .update({ ...archive(OWNER), archivedAt: new Date('2020-01-01T00:00:00Z') }),
    );
  });

  it('an owner cannot archive without the time and the archiver', async () => {
    await assertFails(as(OWNER).doc(projectPath).update({ archived: true }));
  });

  it('the archive branch admits nothing beyond the archive fields', async () => {
    // Admin is not an editor-branch outsider, so this proves the archive branch alone refuses it:
    // the editor branch refuses because an archive field moves, the archive branch because `name`
    // does.
    await assertFails(
      as(ADMIN)
        .doc(projectPath)
        .update({ ...archive(ADMIN), name: 'Renamed' }),
    );
  });
});

describe('an archived project', () => {
  beforeEach(async () => {
    await env.clearFirestore();
    await seed(true);
  });

  it('is still readable and listable by every role, releases included', async () => {
    for (const [user] of MEMBERS) {
      await assertSucceeds(as(user).doc(projectPath).get());
      await assertSucceeds(as(user).doc(`${projectPath}/releases/000002`).get());
      const listed = await assertSucceeds(
        as(user).collection('projects').where('workspaceId', '==', WS).get(),
      );
      expect(listed.docs.map((d) => d.id)).toEqual([PROJECT]);
    }
  });

  it('the owner and an admin unarchive it, which removes the time and the archiver', async () => {
    await assertSucceeds(as(ADMIN).doc(projectPath).update(unarchive()));
    const data = await stored();
    expect(data.archived).toBe(false);
    expect('archivedAt' in data).toBe(false);
    expect('archivedBy' in data).toBe(false);
    await assertSucceeds(as(OWNER).doc(projectPath).update(archive(OWNER)));
    await assertSucceeds(as(OWNER).doc(projectPath).update(unarchive()));
  });

  it('a developer cannot unarchive it', async () => {
    await assertFails(as(DEVELOPER).doc(projectPath).update(unarchive()));
  });

  it('an unarchive that leaves the archiver behind is refused', async () => {
    await assertFails(
      as(OWNER)
        .doc(projectPath)
        .update({ archived: false, archivedAt: remove(), updatedAt: serverTime() }),
    );
  });

  it('a developer still edits an archived project’s settings, which leave the flag alone', async () => {
    await assertSucceeds(
      as(DEVELOPER)
        .doc(projectPath)
        .update({ locales: ['tr', 'fr'] }),
    );
    expect((await stored()).archived).toBe(true);
  });
});
