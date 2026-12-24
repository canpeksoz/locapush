import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { addMemberWrites, removeMemberWrites, type MemberWrite } from '@locapush/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestEnvironment,
  firestoreAs,
  MEMBER,
  NON_MEMBER,
  PROJECT,
  type CompatFirestore,
  type TestUser,
} from './test-env';

/**
 * A second domain user whose membership DOCUMENT is seeded but who is missing from the project's
 * `memberUids`. That is not a contrived fixture: it is exactly the state the honest control at the
 * bottom of this file produces, and the state the shared module exists to prevent.
 */
const SECOND: TestUser = { uid: 'second-uid', email: 'second@locapush.com' };

/** A workspace developer with no legacy document: the one kind of caller who may still create one. */
const DEVELOPER: TestUser = { uid: 'developer-uid', email: 'developer@locapush.com' };

const WS = 'ws-members';

const projectPath = `projects/${PROJECT}`;
const memberPath = (uid: string): string => `${projectPath}/members/${uid}`;

let env: RulesTestEnvironment;

/**
 * Apply a `MemberWrite[]` as ONE batch, which is the only way the pair may ever be committed.
 * Nothing here may reorder or drop a write: the helper is a dumb translator from the shared
 * description to the compat SDK.
 */
function commitWrites(db: CompatFirestore, writes: readonly MemberWrite[]): Promise<void> {
  const batch = db.batch();
  for (const write of writes) {
    const ref = db.doc(write.path);
    if (write.kind === 'delete') {
      batch.delete(ref);
    } else if (write.kind === 'set') {
      batch.set(ref, write.data ?? {});
    } else {
      batch.update(ref, write.data ?? {});
    }
  }
  return batch.commit();
}

/** Read the stored index with rules off, so the assertion never depends on a read rule. */
async function storedMemberUids(): Promise<string[]> {
  let uids: string[] = [];
  await env.withSecurityRulesDisabled(async (context) => {
    const snapshot = await context.firestore().doc(projectPath).get();
    uids = (snapshot.data()?.['memberUids'] ?? []) as string[];
  });
  return uids;
}

/** Read the membership document with rules off, for the same reason. */
async function storedMember(uid: string): Promise<Record<string, unknown> | undefined> {
  let data: Record<string, unknown> | undefined;
  await env.withSecurityRulesDisabled(async (context) => {
    const snapshot = await context.firestore().doc(memberPath(uid)).get();
    data = snapshot.data();
  });
  return data;
}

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
    // Item 1: MEMBER manages these legacy documents because they are a workspace ADMIN of the
    // project's workspace; the legacy documents themselves grant nothing.
    await db.doc(projectPath).set({ name: 'Demo', workspaceId: WS, memberUids: [MEMBER.uid] });
    await db
      .doc(`workspaces/${WS}/members/${MEMBER.uid}`)
      .set({ email: MEMBER.email, role: 'admin', locales: [] });
    await db
      .doc(`workspaces/${WS}/members/${DEVELOPER.uid}`)
      .set({ email: DEVELOPER.email, role: 'developer', locales: [] });
    await db.doc(memberPath(MEMBER.uid)).set({ email: MEMBER.email, role: 'admin' });
    await db.doc(memberPath(SECOND.uid)).set({ email: SECOND.email, role: 'viewer' });
  });
});

/**
 * The `memberUids` invariant, proven against the emulator with the shared helpers doing the work.
 *
 * WHO CAN COMMIT THE PAIR since Item 1, because it constrains every test below: the project update
 * needs an editor role in the project's workspace, updating or deleting somebody's legacy document
 * needs owner/admin there, and a legacy document may only be CREATED by its own uid, as a
 * workspace editor. (Before Item 1 it was `isMember(projectId)`, i.e. the legacy document itself.)
 * A rule cannot see a sibling write in the same batch, so a brand-new user cannot join and update
 * the index in one commit -- `isMember()` is evaluated before their own membership exists -- and an
 * existing member cannot create somebody else's membership document at all. What the rules do
 * allow, and what these tests exercise, is an existing member committing the pair over a membership
 * document that already exists. That the rules are this narrow is an M0 property of the access
 * model, not a property of the shared module: the module returns both writes regardless of who
 * ends up applying them.
 */
describe('the memberUids invariant', () => {
  it('commits addMemberWrites as one batch and leaves the pair in sync', async () => {
    const db = firestoreAs(env, MEMBER);
    await assertSucceeds(
      commitWrites(
        db,
        addMemberWrites({
          projectId: PROJECT,
          uid: SECOND.uid,
          email: SECOND.email,
          role: 'editor',
          currentMemberUids: [MEMBER.uid],
        }),
      ),
    );

    expect(await storedMember(SECOND.uid)).toEqual({ email: SECOND.email, role: 'editor' });
    expect(await storedMemberUids()).toEqual([MEMBER.uid, SECOND.uid]);
  });

  it('commits removeMemberWrites as one batch and takes both halves away', async () => {
    const db = firestoreAs(env, MEMBER);
    // Bring the pair in sync first: the rules do not let a member re-create somebody else's
    // membership document, so the removal has to be measured from a state reached by an add.
    await assertSucceeds(
      commitWrites(
        db,
        addMemberWrites({
          projectId: PROJECT,
          uid: SECOND.uid,
          email: SECOND.email,
          role: 'editor',
          currentMemberUids: [MEMBER.uid],
        }),
      ),
    );
    expect(await storedMemberUids()).toContain(SECOND.uid);

    await assertSucceeds(
      commitWrites(
        db,
        removeMemberWrites({
          projectId: PROJECT,
          uid: SECOND.uid,
          currentMemberUids: [MEMBER.uid, SECOND.uid],
        }),
      ),
    );

    expect(await storedMember(SECOND.uid)).toBeUndefined();
    expect(await storedMemberUids()).toEqual([MEMBER.uid]);
  });

  /**
   * THE HONEST CONTROL, AFTER ITEM 1. Do not delete it.
   *
   * Before Item 1 this recorded that ANY domain user could write their own membership document,
   * alone, and so join any project with full access (the self-join hole). Now the same lone write
   * by somebody with no workspace role is REFUSED -- and it would grant nothing if it landed.
   *
   * What is still true, and still recorded: a workspace EDITOR may create their own legacy
   * document without the `memberUids` half, and no rule objects, because no rule can require a
   * sibling write. The two halves are then out of sync. That costs nothing any more (neither half
   * grants access), but `packages/shared/src/members.ts` is still the only guard of the pair.
   */
  it('refuses a lone self-join by a domain user with no workspace role (the closed hole)', async () => {
    const db = firestoreAs(env, NON_MEMBER);
    await assertFails(
      db.doc(memberPath(NON_MEMBER.uid)).set({ email: NON_MEMBER.email, role: 'viewer' }),
    );
    expect(await storedMember(NON_MEMBER.uid)).toBeUndefined();
  });

  it('records that a workspace editor CAN write their lone legacy half, leaving the pair out of sync', async () => {
    const db = firestoreAs(env, DEVELOPER);
    await assertSucceeds(
      db.doc(memberPath(DEVELOPER.uid)).set({ email: DEVELOPER.email, role: 'viewer' }),
    );
    expect(await storedMember(DEVELOPER.uid)).toEqual({ email: DEVELOPER.email, role: 'viewer' });
    expect(await storedMemberUids()).not.toContain(DEVELOPER.uid);
  });
});
