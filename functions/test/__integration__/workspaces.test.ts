/**
 * M2/M6 server side, against a real Firestore emulator: the publish/settings gate with workspace
 * roles, and the five team callables' cores (the exact functions the callables run, handed the
 * same authorized actor the handler hands them).
 *
 * WHY HERE AND NOT IN rules-tests/. Rules cannot protect a callable — the Admin SDK bypasses them —
 * so "a Translator cannot publish" is a property of `assertProjectCapability`, and it is measured
 * on that function. `rules-tests/workspaces.test.ts` covers the browser half.
 *
 * Own Firestore namespace (`demo-locapush-workspaces`): the config document is global, and other suites
 * share the emulator. NO SKIP PATH: the suite fails without FIRESTORE_EMULATOR_HOST and writes and
 * reads back a control document before trusting any absence.
 */

import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CallerIdentity } from '../../src/publish/membership';
import { isPublishError } from '../../src/publish/errors';
import {
  assertProjectCapability,
  assertSignedInCaller,
  assertWorkspaceCaller,
} from '../../src/workspaces/authorize';
import {
  acceptInvites,
  createInvite,
  removeMember,
  revokeInvite,
  setMemberRole,
  type WorkspaceDeps,
} from '../../src/workspaces/members';

const NAMESPACE = 'demo-locapush-workspaces';
const WS = 'ws1';
const PROJECT = 'wp';
const LEGACY_PROJECT = 'legacy-p';
const AT = new Date('2026-11-05T09:00:00.000Z');

let app: App;
let db: Firestore;

const who = (uid: string, email: string, emailVerified = true): CallerIdentity => ({
  uid,
  email,
  emailVerified,
});

const OWNER = who('owner-uid', 'owner@locapush.com');
const ADMIN = who('admin-uid', 'admin@locapush.com');
const DEVELOPER = who('dev-uid', 'dev@locapush.com');
const TRANSLATOR = who('tr-uid', 'translator@locapush.com');
const VIEWER = who('viewer-uid', 'viewer@locapush.com');
const LEGACY = who('legacy-uid', 'legacy@locapush.com');
const STRANGER = who('stranger-uid', 'stranger@locapush.com');
/** A workspace developer whose domain is outside the hard lock. */
const EXTERNAL = who('ext-uid', 'zeynep@northwind.co');

const SEEDED: [CallerIdentity, string, string[]][] = [
  [OWNER, 'owner', []],
  [ADMIN, 'admin', []],
  [DEVELOPER, 'developer', []],
  [TRANSLATOR, 'translator', ['tr']],
  [VIEWER, 'viewer', []],
  [EXTERNAL, 'developer', []],
];

function deps(token = 't'.repeat(32)): WorkspaceDeps {
  return { db, now: () => AT, token: () => token };
}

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
    createdAt: AT,
    createdBy: OWNER.uid,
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
  await db
    .doc(`projects/${PROJECT}`)
    .set({ name: 'Cobalt', workspaceId: WS, memberUids: [LEGACY.uid] });
  await db
    .doc(`projects/${PROJECT}/members/${LEGACY.uid}`)
    .set({ role: 'admin', email: LEGACY.email });
  await db.doc(`projects/${LEGACY_PROJECT}`).set({ name: 'Loop', memberUids: [LEGACY.uid] });
  await db
    .doc(`projects/${LEGACY_PROJECT}/members/${LEGACY.uid}`)
    .set({ role: 'admin', email: LEGACY.email });
}

/** The code a refusal carried, or 'passed'. */
async function outcome(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return 'passed';
  } catch (error) {
    if (isPublishError(error)) return error.code;
    throw error;
  }
}

const actorFor = (user: CallerIdentity) => assertWorkspaceCaller(db, WS, user);

beforeAll(async () => {
  if (process.env.FIRESTORE_EMULATOR_HOST === undefined) {
    throw new Error(
      'FIRESTORE_EMULATOR_HOST is unset. Run this suite through `firebase emulators:exec --only firestore`; it must never quietly skip.',
    );
  }
  app = initializeApp({ projectId: NAMESPACE }, `workspaces-${String(Date.now())}`);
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

describe('publishing and settings, by workspace role (brief 7.6)', () => {
  it.each([
    ['owner', OWNER],
    ['admin', ADMIN],
    ['developer', DEVELOPER],
  ])('%s can publish and change settings', async (_name, user) => {
    expect(await outcome(assertProjectCapability(db, PROJECT, user, 'publish'))).toBe('passed');
    expect(await outcome(assertProjectCapability(db, PROJECT, user, 'editSettings'))).toBe(
      'passed',
    );
  });

  it.each([
    ['translator', TRANSLATOR],
    ['viewer', VIEWER],
  ])('%s is refused publish and settings', async (_name, user) => {
    expect(await outcome(assertProjectCapability(db, PROJECT, user, 'publish'))).toBe(
      'permission-denied',
    );
    expect(await outcome(assertProjectCapability(db, PROJECT, user, 'editSettings'))).toBe(
      'permission-denied',
    );
  });

  it('Item 1: a legacy member with no workspace membership is refused every capability', async () => {
    for (const capability of ['read', 'editKeys', 'publish', 'editSettings'] as const) {
      expect(await outcome(assertProjectCapability(db, PROJECT, LEGACY, capability))).toBe(
        'permission-denied',
      );
      // A project nobody bootstrapped (no workspaceId) is refused to everybody, its legacy member
      // included: that is the production lockout docs/DEPLOY-ITEM1.md sequences around.
      expect(await outcome(assertProjectCapability(db, LEGACY_PROJECT, LEGACY, capability))).toBe(
        'permission-denied',
      );
    }
  });

  it('translator key/publish write denied (server): read only, no editKeys, no publish', async () => {
    expect(await outcome(assertProjectCapability(db, PROJECT, TRANSLATOR, 'read'))).toBe('passed');
    expect(await outcome(assertProjectCapability(db, PROJECT, TRANSLATOR, 'editKeys'))).toBe(
      'permission-denied',
    );
    expect(await outcome(assertProjectCapability(db, PROJECT, TRANSLATOR, 'publish'))).toBe(
      'permission-denied',
    );
  });

  it('a viewer reads, and nothing else; every editor role edits keys', async () => {
    expect(await outcome(assertProjectCapability(db, PROJECT, VIEWER, 'read'))).toBe('passed');
    expect(await outcome(assertProjectCapability(db, PROJECT, VIEWER, 'editKeys'))).toBe(
      'permission-denied',
    );
    for (const user of [OWNER, ADMIN, DEVELOPER]) {
      expect(await outcome(assertProjectCapability(db, PROJECT, user, 'editKeys'))).toBe('passed');
    }
  });

  it('a legacy document grants a self-joined translator nothing: still no publish', async () => {
    await db
      .doc(`projects/${PROJECT}/members/${TRANSLATOR.uid}`)
      .set({ role: 'admin', email: TRANSLATOR.email });
    expect(await outcome(assertProjectCapability(db, PROJECT, TRANSLATOR, 'publish'))).toBe(
      'permission-denied',
    );
  });

  it('a workspace role grants nothing on a project outside the workspace', async () => {
    expect(await outcome(assertProjectCapability(db, LEGACY_PROJECT, OWNER, 'publish'))).toBe(
      'permission-denied',
    );
  });

  it('refuses strangers, the unverified and the signed-out', async () => {
    expect(await outcome(assertProjectCapability(db, PROJECT, STRANGER, 'publish'))).toBe(
      'permission-denied',
    );
    expect(await outcome(assertProjectCapability(db, PROJECT, STRANGER, 'read'))).toBe(
      'permission-denied',
    );
    expect(
      await outcome(
        assertProjectCapability(
          db,
          PROJECT,
          who(DEVELOPER.uid, DEVELOPER.email!, false),
          'publish',
        ),
      ),
    ).toBe('permission-denied');
    expect(await outcome(assertProjectCapability(db, PROJECT, undefined, 'publish'))).toBe(
      'unauthenticated',
    );
  });

  it('an external developer is refused until config/auth opens their domain, then admitted', async () => {
    expect(await outcome(assertProjectCapability(db, PROJECT, EXTERNAL, 'publish'))).toBe(
      'permission-denied',
    );
    await db.doc('config/auth').set({ allowedDomains: ['northwind.co'] });
    expect(await outcome(assertProjectCapability(db, PROJECT, EXTERNAL, 'publish'))).toBe('passed');
    // The lookalike of the opened domain stays out.
    const lookalike = who(EXTERNAL.uid, 'zeynep@northwind.co.attacker.com');
    expect(await outcome(assertProjectCapability(db, PROJECT, lookalike, 'publish'))).toBe(
      'permission-denied',
    );
  });
});

describe('createInvite / revokeInvite', () => {
  it('an admin invites a translator; the invite is stored lowercase with a server token', async () => {
    const result = await createInvite(deps(), await actorFor(ADMIN), {
      workspaceId: WS,
      email: '  New@Locapush.com ',
      role: 'translator',
      locales: ['TR', 'de'],
    });
    expect(result).toMatchObject({
      email: 'new@locapush.com',
      role: 'translator',
      locales: ['tr', 'de'],
    });
    const stored = (await db.doc(`workspaces/${WS}/invites/${result.inviteId}`).get()).data();
    expect(stored).toMatchObject({
      email: 'new@locapush.com',
      role: 'translator',
      locales: ['tr', 'de'],
      token: 't'.repeat(32),
      invitedBy: ADMIN.uid,
    });
    expect(stored?.['acceptedAt']).toBeUndefined();
  });

  it('refuses a developer, an owner invite, a translator with no languages, a bad address', async () => {
    const input = { workspaceId: WS, email: 'x@locapush.com', role: 'viewer' };
    expect(await outcome(actorFor(DEVELOPER).then((a) => createInvite(deps(), a, input)))).toBe(
      'permission-denied',
    );
    const admin = await actorFor(ADMIN);
    expect(await outcome(createInvite(deps(), admin, { ...input, role: 'owner' }))).toBe(
      'permission-denied',
    );
    expect(await outcome(createInvite(deps(), admin, { ...input, role: 'translator' }))).toBe(
      'invalid-argument',
    );
    expect(
      await outcome(createInvite(deps(), admin, { ...input, email: 'a@b@locapush.com' })),
    ).toBe('invalid-argument');
    expect(await outcome(createInvite(deps(), admin, { ...input, role: 'editor' }))).toBe(
      'invalid-argument',
    );
  });

  it('refuses an address that cannot sign in, until its domain is configured AND registered', async () => {
    const input = {
      workspaceId: WS,
      email: 'ana@harbor.studio',
      role: 'translator',
      locales: ['es'],
    };
    const admin = await actorFor(ADMIN);
    expect(await outcome(createInvite(deps(), admin, input))).toBe('failed-precondition');
    // Since 2026-11-09 (company domains) `config/auth` alone no longer makes a domain invitable:
    // the workspace must register the company. `functions/test/__integration__/companies.test.ts`
    // covers the callable that does both; here each half is written by hand.
    await db.doc('config/auth').set({ allowedDomains: ['harbor.studio'] });
    expect(await outcome(createInvite(deps(), admin, input))).toBe('failed-precondition');
    await db.doc(`workspaces/${WS}/companies/harbor.studio`).set({
      name: 'Harbor Studio',
      domain: 'harbor.studio',
      createdBy: OWNER.uid,
      createdAt: AT,
    });
    expect(await outcome(createInvite(deps(), admin, input))).toBe('passed');
  });

  it('a registered company whose domain cannot sign in (config/auth edited by hand) is refused', async () => {
    await db.doc(`workspaces/${WS}/companies/harbor.studio`).set({
      name: 'Harbor Studio',
      domain: 'harbor.studio',
      createdBy: OWNER.uid,
      createdAt: AT,
    });
    const admin = await actorFor(ADMIN);
    const input = { workspaceId: WS, email: 'ana@harbor.studio', role: 'viewer' };
    expect(await outcome(createInvite(deps(), admin, input))).toBe('failed-precondition');
  });

  it('refuses a second pending invite and an existing member', async () => {
    const admin = await actorFor(ADMIN);
    const input = { workspaceId: WS, email: 'twice@locapush.com', role: 'viewer' };
    expect(await outcome(createInvite(deps(), admin, input))).toBe('passed');
    expect(await outcome(createInvite(deps(), admin, input))).toBe('failed-precondition');
    expect(await outcome(createInvite(deps(), admin, { ...input, email: VIEWER.email! }))).toBe(
      'failed-precondition',
    );
  });

  it('an actor checked against another workspace is refused', async () => {
    const admin = await actorFor(ADMIN);
    expect(
      await outcome(
        createInvite(deps(), admin, {
          workspaceId: 'ws-other',
          email: 'x@locapush.com',
          role: 'viewer',
        }),
      ),
    ).toBe('permission-denied');
  });

  it('revokes a pending invite, not an accepted one, and only as a manager', async () => {
    const admin = await actorFor(ADMIN);
    const { inviteId } = await createInvite(deps(), admin, {
      workspaceId: WS,
      email: 'gone@locapush.com',
      role: 'viewer',
    });
    expect(
      await outcome(revokeInvite(deps(), await actorFor(DEVELOPER), { workspaceId: WS, inviteId })),
    ).toBe('permission-denied');
    expect(await outcome(revokeInvite(deps(), admin, { workspaceId: WS, inviteId }))).toBe(
      'passed',
    );
    expect((await db.doc(`workspaces/${WS}/invites/${inviteId}`).get()).exists).toBe(false);

    const second = await createInvite(deps(), admin, {
      workspaceId: WS,
      email: 'kept@locapush.com',
      role: 'viewer',
    });
    await acceptInvites(
      deps(),
      await assertSignedInCaller(db, who('kept-uid', 'kept@locapush.com')),
    );
    expect(
      await outcome(revokeInvite(deps(), admin, { workspaceId: WS, inviteId: second.inviteId })),
    ).toBe('failed-precondition');
  });
});

describe('acceptInvites', () => {
  const INVITEE = who('invitee-uid', 'Invitee@Locapush.com');

  it('turns a pending invite into a membership and indexes it, exactly once', async () => {
    const { inviteId } = await createInvite(deps(), await actorFor(ADMIN), {
      workspaceId: WS,
      email: 'invitee@locapush.com',
      role: 'translator',
      locales: ['de'],
    });
    const first = await acceptInvites(deps(), await assertSignedInCaller(db, INVITEE));
    expect(first.accepted).toEqual([
      { workspaceId: WS, inviteId, role: 'translator', alreadyMember: false },
    ]);
    const member = (await db.doc(`workspaces/${WS}/members/${INVITEE.uid}`).get()).data();
    expect(member).toMatchObject({
      role: 'translator',
      locales: ['de'],
      invitedBy: ADMIN.uid,
      email: 'invitee@locapush.com',
      lastActiveAt: null,
    });
    const ws = (await db.doc(`workspaces/${WS}`).get()).data();
    expect(ws?.['memberUids']).toContain(INVITEE.uid);
    const invite = (await db.doc(`workspaces/${WS}/invites/${inviteId}`).get()).data();
    expect(invite?.['acceptedBy']).toBe(INVITEE.uid);
    expect(invite?.['acceptedAt']).toBeDefined();

    const second = await acceptInvites(deps(), await assertSignedInCaller(db, INVITEE));
    expect(second.accepted).toEqual([]);
  });

  it('never changes an existing membership: a re-invited viewer is not promoted', async () => {
    await db.doc(`workspaces/${WS}/invites/manual`).set({
      email: VIEWER.email,
      role: 'admin',
      locales: [],
      token: 'x'.repeat(32),
      createdAt: AT,
      invitedBy: OWNER.uid,
    });
    const result = await acceptInvites(deps(), await assertSignedInCaller(db, VIEWER));
    expect(result.accepted).toEqual([
      { workspaceId: WS, inviteId: 'manual', role: 'viewer', alreadyMember: true },
    ]);
    expect((await db.doc(`workspaces/${WS}/members/${VIEWER.uid}`).get()).get('role')).toBe(
      'viewer',
    );
  });

  it('never honours an owner invite written by hand', async () => {
    await db.doc(`workspaces/${WS}/invites/forged`).set({
      email: 'invitee@locapush.com',
      role: 'owner',
      locales: [],
      token: 'x'.repeat(32),
      createdAt: AT,
      invitedBy: OWNER.uid,
    });
    const result = await acceptInvites(deps(), await assertSignedInCaller(db, INVITEE));
    expect(result.accepted).toEqual([]);
    expect((await db.doc(`workspaces/${WS}/members/${INVITEE.uid}`).get()).exists).toBe(false);
  });

  it('accepts nothing for somebody else, and refuses an unverified caller outright', async () => {
    await createInvite(deps(), await actorFor(ADMIN), {
      workspaceId: WS,
      email: 'invitee@locapush.com',
      role: 'viewer',
    });
    const other = await acceptInvites(deps(), await assertSignedInCaller(db, STRANGER));
    expect(other.accepted).toEqual([]);
    expect(await outcome(assertSignedInCaller(db, who(INVITEE.uid, INVITEE.email!, false)))).toBe(
      'permission-denied',
    );
  });
});

describe('setMemberRole / removeMember', () => {
  it('an admin re-roles a non-owner and scopes a translator', async () => {
    const admin = await actorFor(ADMIN);
    await setMemberRole(deps(), admin, {
      workspaceId: WS,
      uid: VIEWER.uid,
      role: 'translator',
      locales: ['fr'],
    });
    expect((await db.doc(`workspaces/${WS}/members/${VIEWER.uid}`).get()).data()).toMatchObject({
      role: 'translator',
      locales: ['fr'],
    });
    // Leaving translator clears the scope.
    await setMemberRole(deps(), admin, {
      workspaceId: WS,
      uid: VIEWER.uid,
      role: 'developer',
      locales: ['fr'],
    });
    expect((await db.doc(`workspaces/${WS}/members/${VIEWER.uid}`).get()).get('locales')).toEqual(
      [],
    );
  });

  it('an admin can neither make nor unmake an owner; a developer can do nothing', async () => {
    const admin = await actorFor(ADMIN);
    expect(
      await outcome(
        setMemberRole(deps(), admin, { workspaceId: WS, uid: VIEWER.uid, role: 'owner' }),
      ),
    ).toBe('permission-denied');
    expect(
      await outcome(
        setMemberRole(deps(), admin, { workspaceId: WS, uid: OWNER.uid, role: 'admin' }),
      ),
    ).toBe('permission-denied');
    expect(
      await outcome(
        setMemberRole(deps(), await actorFor(DEVELOPER), {
          workspaceId: WS,
          uid: VIEWER.uid,
          role: 'admin',
        }),
      ),
    ).toBe('permission-denied');
  });

  it('the last owner cannot be demoted or removed; with a second owner they can', async () => {
    const owner = await actorFor(OWNER);
    expect(
      await outcome(
        setMemberRole(deps(), owner, { workspaceId: WS, uid: OWNER.uid, role: 'admin' }),
      ),
    ).toBe('failed-precondition');
    expect(await outcome(removeMember(deps(), owner, { workspaceId: WS, uid: OWNER.uid }))).toBe(
      'failed-precondition',
    );
    await setMemberRole(deps(), owner, { workspaceId: WS, uid: ADMIN.uid, role: 'owner' });
    expect(
      await outcome(
        setMemberRole(deps(), owner, { workspaceId: WS, uid: OWNER.uid, role: 'admin' }),
      ),
    ).toBe('passed');
  });

  it('removing a member deletes the membership and shrinks memberUids in one commit', async () => {
    await removeMember(deps(), await actorFor(ADMIN), { workspaceId: WS, uid: VIEWER.uid });
    expect((await db.doc(`workspaces/${WS}/members/${VIEWER.uid}`).get()).exists).toBe(false);
    expect((await db.doc(`workspaces/${WS}`).get()).get('memberUids')).not.toContain(VIEWER.uid);
  });

  it('anyone may leave; a non-manager may not remove somebody else; an admin may not remove an owner', async () => {
    expect(
      await outcome(
        removeMember(deps(), await actorFor(VIEWER), { workspaceId: WS, uid: TRANSLATOR.uid }),
      ),
    ).toBe('permission-denied');
    expect(
      await outcome(
        removeMember(deps(), await actorFor(VIEWER), { workspaceId: WS, uid: VIEWER.uid }),
      ),
    ).toBe('passed');
    expect(
      await outcome(
        removeMember(deps(), await actorFor(ADMIN), { workspaceId: WS, uid: OWNER.uid }),
      ),
    ).toBe('permission-denied');
  });
});
