/**
 * Company domains (ruling 2026-11-09), server side, against a real Firestore emulator: the
 * cores of `registerCompany` / `removeCompany` (the exact functions the callables run, handed the
 * actor the callable's gate hands them), the invite check, and acceptance after a removal.
 *
 * Own Firestore namespace (`demo-locapush-companies`): `config/auth` is global, and other suites share
 * the emulator. NO SKIP PATH: the suite fails without FIRESTORE_EMULATOR_HOST and writes and reads
 * back a control document before trusting any absence.
 */

import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { COMPANY_NOT_REGISTERED } from '@locapush/shared';
import type { CallerIdentity } from '../../src/publish/membership';
import { isPublishError, type PublishError } from '../../src/publish/errors';
import { assertSignedInCaller, assertWorkspaceCaller } from '../../src/workspaces/authorize';
import { registerCompany, removeCompany } from '../../src/workspaces/companies';
import { acceptInvites, createInvite, type WorkspaceDeps } from '../../src/workspaces/members';

const NAMESPACE = 'demo-locapush-companies';
const WS = 'ws1';
const OTHER_WS = 'ws2';
const AT = new Date('2026-11-09T09:00:00.000Z');

let app: App;
let db: Firestore;

const who = (uid: string, email: string): CallerIdentity => ({ uid, email, emailVerified: true });

const OWNER = who('owner-uid', 'owner@locapush.com');
const ADMIN = who('admin-uid', 'admin@locapush.com');
const DEVELOPER = who('dev-uid', 'dev@locapush.com');
const OTHER_OWNER = who('other-owner-uid', 'other@locapush.com');
/** Somebody at the company, not yet a member of anything. */
const ANA = who('ana-uid', 'ana@harbor.studio');

function deps(): WorkspaceDeps {
  return { db, now: () => AT, token: () => 't'.repeat(32) };
}

async function clearNamespace(): Promise<void> {
  const host = process.env.FIRESTORE_EMULATOR_HOST!;
  const response = await fetch(
    `http://${host}/emulator/v1/projects/${NAMESPACE}/databases/(default)/documents`,
    { method: 'DELETE' },
  );
  expect(response.ok).toBe(true);
}

async function seedWorkspace(id: string, members: [CallerIdentity, string][]): Promise<void> {
  await db.doc(`workspaces/${id}`).set({
    name: id,
    slug: id,
    createdAt: AT,
    createdBy: members[0]![0].uid,
    memberUids: members.map(([user]) => user.uid),
  });
  for (const [user, role] of members) {
    await db.doc(`workspaces/${id}/members/${user.uid}`).set({
      role,
      locales: [],
      invitedBy: null,
      joinedAt: AT,
      lastActiveAt: null,
      email: user.email,
    });
  }
}

/** The thrown error, or 'passed'. */
async function refusal(work: Promise<unknown>): Promise<PublishError | 'passed'> {
  try {
    await work;
    return 'passed';
  } catch (error) {
    if (isPublishError(error)) return error;
    throw error;
  }
}

async function code(work: Promise<unknown>): Promise<string> {
  const result = await refusal(work);
  return result === 'passed' ? result : result.code;
}

async function allowedDomains(): Promise<unknown> {
  return (await db.doc('config/auth').get()).get('allowedDomains');
}

const actorFor = (user: CallerIdentity, ws = WS) => assertWorkspaceCaller(db, ws, user);

const register = async (user = OWNER, domain = 'harbor.studio', name = 'Harbor Studio') =>
  registerCompany(deps(), await actorFor(user), { workspaceId: WS, name, domain });

const invite = async (email: string, user = ADMIN) =>
  createInvite(deps(), await actorFor(user), { workspaceId: WS, email, role: 'viewer' });

beforeAll(async () => {
  if (process.env.FIRESTORE_EMULATOR_HOST === undefined) {
    throw new Error(
      'FIRESTORE_EMULATOR_HOST is unset. Run this suite through `firebase emulators:exec --only firestore`; it must never quietly skip.',
    );
  }
  app = initializeApp({ projectId: NAMESPACE }, `companies-${String(Date.now())}`);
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
  await seedWorkspace(WS, [
    [OWNER, 'owner'],
    [ADMIN, 'admin'],
    [DEVELOPER, 'developer'],
  ]);
  await seedWorkspace(OTHER_WS, [[OTHER_OWNER, 'owner']]);
});

describe('registerCompany', () => {
  it('owner registers: the record and config/auth move together, then an invite works', async () => {
    // Before: the invite is refused with the machine-readable reason the panel branches on.
    const before = await refusal(invite('ana@harbor.studio'));
    expect(before).not.toBe('passed');
    if (before !== 'passed') {
      expect(before.code).toBe('failed-precondition');
      expect(before.details).toEqual({ reason: COMPANY_NOT_REGISTERED, domain: 'harbor.studio' });
      expect(before.message).toContain('Settings › Companies');
    }
    expect(await allowedDomains()).toBeUndefined();

    expect(await register(OWNER, '  Harbor.Studio ', ' Harbor   Studio ')).toEqual({
      domain: 'harbor.studio',
      name: 'Harbor Studio',
    });
    const record = await db.doc(`workspaces/${WS}/companies/harbor.studio`).get();
    expect(record.data()).toMatchObject({
      name: 'Harbor Studio',
      domain: 'harbor.studio',
      createdBy: OWNER.uid,
    });
    expect(await allowedDomains()).toEqual(['harbor.studio']);
    expect(await code(invite('ana@harbor.studio'))).toBe('passed');
    // The invitee can now sign in (the server's own admission check reads config/auth).
    expect(await code(assertSignedInCaller(db, ANA))).toBe('passed');
  });

  it('keeps entries config/auth already held, and does not duplicate one', async () => {
    await db.doc('config/auth').set({ allowedDomains: ['northwind.co', 'harbor.studio'] });
    await register();
    expect(await allowedDomains()).toEqual(['northwind.co', 'harbor.studio']);
    await register(OWNER, 'acme.io', 'Acme');
    expect(await allowedDomains()).toEqual(['northwind.co', 'harbor.studio', 'acme.io']);
  });

  it('an admin and a developer are refused, and nothing is written (paired with the owner)', async () => {
    expect(await code(register(ADMIN))).toBe('permission-denied');
    expect(await code(register(DEVELOPER))).toBe('permission-denied');
    expect((await db.doc(`workspaces/${WS}/companies/harbor.studio`).get()).exists).toBe(false);
    expect(await allowedDomains()).toBeUndefined();
    expect(await code(register(OWNER))).toBe('passed');
  });

  it('the owner of a connector space is refused, and nothing is written', async () => {
    // Anyone who connects the MCP connector owns mcp-{uid}; a company domain opens sign-in for all.
    await seedWorkspace('mcp-owner-uid', [[OWNER, 'owner']]);
    const actor = await actorFor(OWNER, 'mcp-owner-uid');
    expect(
      await code(
        registerCompany(deps(), actor, {
          workspaceId: 'mcp-owner-uid',
          name: 'Acme',
          domain: 'acme.io',
        }),
      ),
    ).toBe('permission-denied');
    expect(await allowedDomains()).toBeUndefined();
  });

  it('refuses a duplicate, the built-in domain, a public provider and a non-domain', async () => {
    await register();
    expect(await code(register(OWNER, 'HARBOR.studio'))).toBe('already-exists');
    expect(await code(register(OWNER, 'locapush.com', 'Operator'))).toBe('invalid-argument');
    expect(await code(register(OWNER, 'gmail.com', 'Google'))).toBe('invalid-argument');
    expect(await code(register(OWNER, '@acme.io', 'Acme'))).toBe('invalid-argument');
    expect(await code(register(OWNER, 'acme.io', '   '))).toBe('invalid-argument');
    expect(await allowedDomains()).toEqual(['harbor.studio']);
  });

  it('records an activity entry', async () => {
    await register();
    const feed = await db.collection('activity').where('workspaceId', '==', WS).get();
    const entry = feed.docs.map((d) => d.data()).find((d) => d.type === 'company.registered');
    expect(entry).toMatchObject({
      actor: OWNER.uid,
      payload: {
        companyName: 'Harbor Studio',
        domain: 'harbor.studio',
        summary: 'registered Harbor Studio (harbor.studio)',
      },
    });
  });
});

describe('createInvite and the built-in domain', () => {
  it('locapush.com needs no registration; an unregistered domain is refused even if config/auth lists it', async () => {
    expect(await code(invite('mert@locapush.com'))).toBe('passed');
    await db.doc('config/auth').set({ allowedDomains: ['northwind.co'] });
    const refused = await refusal(invite('zeynep@northwind.co'));
    expect(refused === 'passed' ? refused : refused.details?.reason).toBe(COMPANY_NOT_REGISTERED);
  });

  it('a company registered in another workspace does not make it invitable here', async () => {
    await registerCompany(deps(), await actorFor(OTHER_OWNER, OTHER_WS), {
      workspaceId: OTHER_WS,
      name: 'Harbor Studio',
      domain: 'harbor.studio',
    });
    expect(await code(invite('ana@harbor.studio'))).toBe('failed-precondition');
    expect(
      await code(
        createInvite(deps(), await actorFor(OTHER_OWNER, OTHER_WS), {
          workspaceId: OTHER_WS,
          email: 'ana@harbor.studio',
          role: 'viewer',
        }),
      ),
    ).toBe('passed');
  });
});

describe('removeCompany', () => {
  it('is refused while a member uses the domain, naming them; allowed once they are gone', async () => {
    await register();
    await invite('ana@harbor.studio');
    expect((await acceptInvites(deps(), { ...ANA, email: ANA.email! })).accepted).toHaveLength(1);

    const refused = await refusal(
      removeCompany(deps(), await actorFor(OWNER), { workspaceId: WS, domain: 'harbor.studio' }),
    );
    expect(refused).not.toBe('passed');
    if (refused !== 'passed') {
      expect(refused.code).toBe('failed-precondition');
      expect(refused.message).toContain('ana@harbor.studio');
    }
    // Nothing moved.
    expect((await db.doc(`workspaces/${WS}/companies/harbor.studio`).get()).exists).toBe(true);
    expect(await allowedDomains()).toEqual(['harbor.studio']);

    await db.doc(`workspaces/${WS}/members/${ANA.uid}`).delete();
    expect(
      await removeCompany(deps(), await actorFor(OWNER), {
        workspaceId: WS,
        domain: 'harbor.studio',
      }),
    ).toEqual({ removed: true, revokedInvites: 0, signInClosed: true });
    expect((await db.doc(`workspaces/${WS}/companies/harbor.studio`).get()).exists).toBe(false);
    expect(await allowedDomains()).toEqual([]);
    // Signed out for real: the server's admission check now refuses the address.
    expect(await code(assertSignedInCaller(db, ANA))).toBe('permission-denied');
  });

  it('revokes pending invites to the domain, and leaves other invites alone', async () => {
    await register();
    await invite('ana@harbor.studio');
    await invite('mert@locapush.com');
    const result = await removeCompany(deps(), await actorFor(OWNER), {
      workspaceId: WS,
      domain: 'harbor.studio',
    });
    expect(result.revokedInvites).toBe(1);
    const left = await db.collection(`workspaces/${WS}/invites`).get();
    expect(left.docs.map((d): unknown => d.get('email'))).toEqual(['mert@locapush.com']);
  });

  it('keeps the domain in config/auth while another workspace still registers it', async () => {
    await register();
    await registerCompany(deps(), await actorFor(OTHER_OWNER, OTHER_WS), {
      workspaceId: OTHER_WS,
      name: 'Harbor',
      domain: 'harbor.studio',
    });
    const result = await removeCompany(deps(), await actorFor(OWNER), {
      workspaceId: WS,
      domain: 'harbor.studio',
    });
    expect(result.signInClosed).toBe(false);
    expect(await allowedDomains()).toEqual(['harbor.studio']);
    // Paired: removing the last registration closes it.
    await removeCompany(deps(), await actorFor(OTHER_OWNER, OTHER_WS), {
      workspaceId: OTHER_WS,
      domain: 'harbor.studio',
    });
    expect(await allowedDomains()).toEqual([]);
  });

  it('only the owner removes; locapush.com and an unknown domain are refused', async () => {
    await register();
    const input = { workspaceId: WS, domain: 'harbor.studio' };
    expect(await code(removeCompany(deps(), await actorFor(ADMIN), input))).toBe(
      'permission-denied',
    );
    const owner = await actorFor(OWNER);
    expect(
      await code(removeCompany(deps(), owner, { workspaceId: WS, domain: 'locapush.com' })),
    ).toBe('failed-precondition');
    expect(await code(removeCompany(deps(), owner, { workspaceId: WS, domain: 'acme.io' }))).toBe(
      'not-found',
    );
    expect(await code(removeCompany(deps(), owner, input))).toBe('passed');
    const feed = await db.collection('activity').where('workspaceId', '==', WS).get();
    expect(feed.docs.map((d): unknown => d.get('type'))).toContain('company.removed');
  });
});

describe('acceptInvites after a removal', () => {
  it('an invite whose company is gone from this workspace is not honoured; it is after re-registering', async () => {
    await register();
    await registerCompany(deps(), await actorFor(OTHER_OWNER, OTHER_WS), {
      workspaceId: OTHER_WS,
      name: 'Harbor',
      domain: 'harbor.studio',
    });
    // An invite that survived the removal (written straight to the store, as the rules' direct
    // branch or a race could leave one): the domain can still sign in thanks to ws2.
    await removeCompany(deps(), await actorFor(OWNER), {
      workspaceId: WS,
      domain: 'harbor.studio',
    });
    await db.doc(`workspaces/${WS}/invites/stale`).set({
      email: 'ana@harbor.studio',
      role: 'viewer',
      locales: [],
      token: 's'.repeat(32),
      createdAt: AT,
      invitedBy: ADMIN.uid,
    });
    const allowed = await assertSignedInCaller(db, ANA);
    expect((await acceptInvites(deps(), allowed)).accepted).toEqual([]);
    expect((await db.doc(`workspaces/${WS}/members/${ANA.uid}`).get()).exists).toBe(false);
    expect(
      (await db.doc(`workspaces/${WS}/invites/stale`).get()).get('acceptedAt'),
    ).toBeUndefined();

    // Paired control: the same invite is honoured once the company is registered again.
    await register();
    const accepted = (await acceptInvites(deps(), allowed)).accepted;
    expect(accepted.map((a) => a.workspaceId)).toEqual([WS]);
  });
});
