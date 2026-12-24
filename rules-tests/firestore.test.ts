import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestEnvironment,
  firestoreAnonymous,
  firestoreAs,
  firestoreAsUnverified,
  LOOKALIKE_DOMAIN,
  MEMBER,
  NON_MEMBER,
  OUTSIDE_DOMAIN,
  PROJECT,
  UNVERIFIED,
  type TestUser,
} from './test-env';

const WS = 'ws-core';
const projectPath = `projects/${PROJECT}`;
const keyPath = `${projectPath}/keys/greeting`;
const historyPath = `${keyPath}/history/h1`;
const releasePath = `${projectPath}/releases/1`;
const queuePath = `${projectPath}/mtQueue/q1`;

let env: RulesTestEnvironment;

/**
 * Seed one workspace project with one member and one document in every subcollection.
 *
 * Item 1: MEMBER is a member through the WORKSPACE (`workspaces/ws-core/members/{uid}`, admin);
 * that is the only membership that grants anything. Workspace memberships are seeded for the
 * rejected identities too -- the outside-domain, lookalike-domain and unverified users -- so when
 * their requests are denied, the denial can only come from the identity check. And NON_MEMBER is
 * given a LEGACY `projects/{id}/members/{uid}` document plus a place in `memberUids`: every
 * refusal of NON_MEMBER below is therefore a refusal of somebody holding the document that used
 * to grant full access.
 */
async function seed(): Promise<void> {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.doc(`workspaces/${WS}`).set({
      name: 'Core',
      slug: WS,
      memberUids: [MEMBER.uid, OUTSIDE_DOMAIN.uid, LOOKALIKE_DOMAIN.uid, UNVERIFIED.uid],
    });
    for (const user of [MEMBER, OUTSIDE_DOMAIN, LOOKALIKE_DOMAIN, UNVERIFIED]) {
      await db
        .doc(`workspaces/${WS}/members/${user.uid}`)
        .set({ email: user.email, role: 'admin', locales: [] });
    }
    await db.doc(projectPath).set({
      name: 'Demo',
      createdBy: MEMBER.uid,
      workspaceId: WS,
      // The legacy index, NON_MEMBER included: it grants nothing since Item 1.
      memberUids: [MEMBER.uid, NON_MEMBER.uid],
    });
    for (const user of [MEMBER, NON_MEMBER]) {
      await db.doc(`${projectPath}/members/${user.uid}`).set({ email: user.email, role: 'owner' });
    }
    await db.doc(keyPath).set({ en: 'Hello' });
    await db.doc(historyPath).set({ en: 'Hi' });
    await db.doc(releasePath).set({ bundlePath: `bundles/${PROJECT}/1.json` });
    await db.doc(queuePath).set({ keyId: 'greeting', locale: 'tr' });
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

describe('a member of the project', () => {
  it('reads the project document', async () => {
    const snapshot = await assertSucceeds(firestoreAs(env, MEMBER).doc(projectPath).get());
    expect(snapshot.exists).toBe(true);
  });

  it('updates the project document', async () => {
    await assertSucceeds(firestoreAs(env, MEMBER).doc(projectPath).update({ name: 'Renamed' }));
  });

  it('cannot set or clear the publish lease, which only the publish functions own', async () => {
    const db = firestoreAs(env, MEMBER);
    // A far-future lease would block every publish; deleting a live one would let two overlap.
    await assertFails(
      db
        .doc(projectPath)
        .update({ publishLease: { owner: 'x', expiresAt: new Date('3000-01-01') } }),
    );
    await env.withSecurityRulesDisabled(async (context) => {
      await context
        .firestore()
        .doc(projectPath)
        .update({ publishLease: { owner: 'publish', expiresAt: new Date('3000-01-01') } });
    });
    await assertFails(db.doc(projectPath).update({ publishLease: null }));
    // An ordinary edit still works while a publish holds the lease.
    await assertSucceeds(db.doc(projectPath).update({ name: 'Renamed' }));
    await assertFails(
      db.doc('projects/p-leased').set({ name: 'X', workspaceId: WS, publishLease: { owner: 'x' } }),
    );
  });

  it('reads a key', async () => {
    const snapshot = await assertSucceeds(firestoreAs(env, MEMBER).doc(keyPath).get());
    expect(snapshot.data()).toEqual({ en: 'Hello' });
  });

  it('writes a key', async () => {
    await assertSucceeds(firestoreAs(env, MEMBER).doc(keyPath).set({ en: 'Hello', tr: 'Merhaba' }));
  });

  it('reads and writes a key history entry', async () => {
    const db = firestoreAs(env, MEMBER);
    await assertSucceeds(db.doc(historyPath).get());
    await assertSucceeds(db.doc(`${keyPath}/history/h2`).set({ en: 'Hello there' }));
  });

  it('lists every membership of the project', async () => {
    const snapshot = await assertSucceeds(
      firestoreAs(env, MEMBER).collection(`${projectPath}/members`).get(),
    );
    expect(snapshot.size).toBeGreaterThan(1);
  });
});

describe('a domain user whose only membership is the legacy document (Item 1)', () => {
  it('cannot read the project document', async () => {
    await assertFails(firestoreAs(env, NON_MEMBER).doc(projectPath).get());
  });

  it('cannot read a key', async () => {
    await assertFails(firestoreAs(env, NON_MEMBER).doc(keyPath).get());
  });

  it('cannot write a key', async () => {
    await assertFails(firestoreAs(env, NON_MEMBER).doc(keyPath).set({ en: 'defaced' }));
  });

  it('cannot read a key history entry', async () => {
    await assertFails(firestoreAs(env, NON_MEMBER).doc(historyPath).get());
  });

  it('cannot update the project or read its members', async () => {
    const db = firestoreAs(env, NON_MEMBER);
    await assertFails(db.doc(projectPath).update({ name: 'Renamed' }));
    await assertFails(db.collection(`${projectPath}/members`).get());
  });
});

describe('an identity outside the access model', () => {
  const rejected: ReadonlyArray<readonly [string, TestUser]> = [
    ['an email outside the allowed domain', OUTSIDE_DOMAIN],
    ['a domain that only looks like the allowed one', LOOKALIKE_DOMAIN],
  ];

  for (const [label, user] of rejected) {
    it(`is denied: ${label} (${user.email})`, async () => {
      const db = firestoreAs(env, user);
      await assertFails(db.doc(keyPath).get());
      await assertFails(db.doc(keyPath).set({ en: 'defaced' }));
    });
  }

  it(`is denied: an unverified email in the allowed domain (${UNVERIFIED.email})`, async () => {
    const db = firestoreAsUnverified(env, UNVERIFIED);
    await assertFails(db.doc(keyPath).get());
    await assertFails(db.doc(keyPath).set({ en: 'defaced' }));
  });

  it('is denied: an unauthenticated request', async () => {
    const db = firestoreAnonymous(env);
    await assertFails(db.doc(keyPath).get());
    await assertFails(db.doc(keyPath).set({ en: 'defaced' }));
  });

  it('cannot create a project, even in a workspace it holds a membership of', async () => {
    await assertFails(
      firestoreAs(env, LOOKALIKE_DOMAIN).doc('projects/p-evil').set({ name: 'X', workspaceId: WS }),
    );
  });
});

describe('bootstrapping a project', () => {
  it('lets a workspace editor create a project and their own legacy membership in one batch', async () => {
    const db = firestoreAs(env, MEMBER);
    const batch = db.batch();
    batch.set(db.doc('projects/p2'), {
      name: 'Second',
      createdBy: MEMBER.uid,
      workspaceId: WS,
      memberUids: [MEMBER.uid],
    });
    batch.set(db.doc(`projects/p2/members/${MEMBER.uid}`), { email: MEMBER.email, role: 'owner' });
    await assertSucceeds(batch.commit());
  });

  it('refuses the same batch from a domain user with no workspace membership', async () => {
    const db = firestoreAs(env, NON_MEMBER);
    const batch = db.batch();
    batch.set(db.doc('projects/p2'), {
      name: 'Second',
      createdBy: NON_MEMBER.uid,
      workspaceId: WS,
      memberUids: [NON_MEMBER.uid],
    });
    batch.set(db.doc(`projects/p2/members/${NON_MEMBER.uid}`), {
      email: NON_MEMBER.email,
      role: 'owner',
    });
    await assertFails(batch.commit());
  });

  it('does not let a domain user create a membership for a different uid', async () => {
    const db = firestoreAs(env, MEMBER);
    await assertFails(
      db.doc(`${projectPath}/members/someone-else`).set({ email: 'x@locapush.com', role: 'owner' }),
    );
  });
});

describe('releases', () => {
  it('are readable by a member', async () => {
    const snapshot = await assertSucceeds(firestoreAs(env, MEMBER).doc(releasePath).get());
    expect(snapshot.exists).toBe(true);
  });

  it('are not creatable by a member (Cloud Functions publish them)', async () => {
    await assertFails(
      firestoreAs(env, MEMBER).doc(`${projectPath}/releases/2`).set({ bundlePath: 'x' }),
    );
  });

  it('are not updatable by a member', async () => {
    await assertFails(firestoreAs(env, MEMBER).doc(releasePath).update({ bundlePath: 'tampered' }));
  });

  it('are not deletable by a member', async () => {
    await assertFails(firestoreAs(env, MEMBER).doc(releasePath).delete());
  });

  it('are not readable by a non-member', async () => {
    await assertFails(firestoreAs(env, NON_MEMBER).doc(releasePath).get());
  });
});

describe('the machine translation queue', () => {
  it('is not readable by a member', async () => {
    await assertFails(firestoreAs(env, MEMBER).doc(queuePath).get());
  });

  it('is not writable by a member', async () => {
    await assertFails(firestoreAs(env, MEMBER).doc(`${projectPath}/mtQueue/q2`).set({ i: 1 }));
  });

  it('is not readable by an unauthenticated request', async () => {
    await assertFails(firestoreAnonymous(env).doc(queuePath).get());
  });
});

/**
 * Listing projects is a different rule from reading one, because a collection query's rule is
 * evaluated against the query's filters rather than a stored document. Item 1: the only filter
 * the rule reads is `workspaceId`, so the old `memberUids` query is refused even for a member.
 */
describe('listing the projects collection', () => {
  it('succeeds for a workspace member whose query filters on the workspace', async () => {
    const snapshot = await assertSucceeds(
      firestoreAs(env, MEMBER).collection('projects').where('workspaceId', '==', WS).get(),
    );
    expect(snapshot.docs).toHaveLength(1);
  });

  it('fails for a member who asks for the whole collection', async () => {
    await assertFails(firestoreAs(env, MEMBER).collection('projects').get());
  });

  it('refuses the legacy memberUids query, even to somebody listed in memberUids', async () => {
    await assertFails(
      firestoreAs(env, MEMBER)
        .collection('projects')
        .where('memberUids', 'array-contains', MEMBER.uid)
        .get(),
    );
    await assertFails(
      firestoreAs(env, NON_MEMBER)
        .collection('projects')
        .where('memberUids', 'array-contains', NON_MEMBER.uid)
        .get(),
    );
  });

  it('fails for a domain user who filters on a workspace that is not theirs', async () => {
    await assertFails(
      firestoreAs(env, NON_MEMBER).collection('projects').where('workspaceId', '==', WS).get(),
    );
  });

  it('fails for an address outside the allowed domain, filter or not', async () => {
    await assertFails(
      firestoreAs(env, OUTSIDE_DOMAIN).collection('projects').where('workspaceId', '==', WS).get(),
    );
  });
});

describe('creating a project', () => {
  it('requires a workspaceId: a project outside every workspace is refused', async () => {
    await assertFails(
      firestoreAs(env, MEMBER)
        .doc('projects/p-no-ws')
        .set({ name: 'Orphan', memberUids: [MEMBER.uid] }),
    );
  });

  it('succeeds in a workspace the creator edits', async () => {
    await assertSucceeds(
      firestoreAs(env, MEMBER)
        .doc('projects/p-with-ws')
        .set({ name: 'Mine', workspaceId: WS, memberUids: [MEMBER.uid] }),
    );
  });

  it('fails in a workspace the creator is not a member of', async () => {
    await assertFails(
      firestoreAs(env, MEMBER).doc('projects/p-other-ws').set({ name: 'X', workspaceId: 'ws-x' }),
    );
  });
});
