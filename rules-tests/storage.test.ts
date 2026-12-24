/**
 * `storage.rules` over the DEFAULT bucket, which since 2026-09-11 denies
 * everything to every client.
 *
 * WHAT CHANGED AND WHY THIS FILE LOOKS LIKE A WALL OF REFUSALS. This suite used
 * to assert the opposite for one subtree: `bundles/**` was world-readable so
 * shipped apps could download a release. The published bundles now live in a
 * bucket of their own, `__FIREBASE_PROJECT_ID__-bundles`, which is governed by IAM and
 * never consults `storage.rules` at all -- the move was forced by IAM not being
 * scopeable to a prefix, so a public binding would have been bucket-wide.
 * `storage.rules` and `DEPLOY.md` carry the full reasoning. The default bucket
 * therefore holds nothing a client has any business reading, and this file is
 * what stops the old clause coming back.
 *
 * THE TWO HALVES EVERY TEST BELOW ASSERTS. A refusal is checked for an
 * anonymous caller AND for the strongest client this system can produce: a
 * signed-in user with a verified address in the allowed domain who really does
 * hold a membership document in the project. "Anonymous users are denied" is
 * precisely the assertion that would still pass if somebody re-opened the
 * bucket to signed-in users, which is the likeliest way this regresses.
 *
 * AND THE CONTROL THAT MAKES THE REFUSALS MEAN ANYTHING. A suite of
 * `assertFails` calls passes perfectly against an empty bucket, a wrong bucket
 * or a typo'd path -- it is the classic instrument that reports success while
 * measuring nothing. So every path asserted here is first written, and then
 * read back through a rules-disabled context, so a refusal below is the rules
 * refusing a real object rather than the emulator failing to find one.
 */

import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestEnvironment,
  MEMBER,
  PROJECT,
  storageAnonymous,
  storageAs,
  upload,
} from './test-env';

/**
 * A path in the shape the old public clause matched. Anything re-added as
 * `match /bundles/{allPaths=**} { allow read: if true; }` grants exactly this
 * object, so the refusals below are what goes red when it comes back.
 */
const bundlePath = `bundles/${PROJECT}/manifest.json`;

/** A path that was never client-visible under any version of these rules. */
const outsidePath = 'internal/notes.txt';

/**
 * An object at the bucket ROOT. It is seeded like the others and not merely
 * named: a refusal asserted over a path with nothing behind it is a 404 wearing
 * a 403's clothes, and `assertFails` cannot tell them apart.
 */
const rootPath = 'root-object.txt';

const body = new TextEncoder().encode('{"version":1}');

let env: RulesTestEnvironment;

/**
 * Put both objects in the bucket, and give MEMBER a real (workspace) membership.
 *
 * The membership document is seeded so "a project member is refused" is a
 * measurement rather than a figure of speech. These rules never read Firestore
 * -- a Storage rule cannot -- so it changes no outcome here; it is what makes
 * the claim in the header comment literally true for the user being tested.
 */
async function seed(): Promise<void> {
  await env.withSecurityRulesDisabled(async (context) => {
    const storage = context.storage();
    await upload(storage, bundlePath, body);
    await upload(storage, outsidePath, new TextEncoder().encode('secret'));
    await upload(storage, rootPath, body);
    // Item 1: project access is the WORKSPACE membership, so that is what makes MEMBER a member.
    const db = context.firestore();
    await db.doc(`projects/${PROJECT}`).set({ name: 'Demo', workspaceId: 'ws-storage' });
    await db
      .doc(`workspaces/ws-storage/members/${MEMBER.uid}`)
      .set({ email: MEMBER.email, role: 'admin', locales: [] });
  });
}

beforeAll(async () => {
  env = await createTestEnvironment();
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearStorage();
  await seed();
});

describe('the instrument, before any refusal below is believed', () => {
  it('finds both objects really in the bucket, so a refusal is not a miss', async () => {
    // Without this, every `assertFails` in this file would pass against a
    // bucket that was never written to, and the suite would report a locked
    // door where there is no building.
    await env.withSecurityRulesDisabled(async (context) => {
      const storage = context.storage();
      expect((await storage.ref(bundlePath).getMetadata()).size).toBe(body.length);
      expect((await storage.ref(outsidePath).getMetadata()).size).toBe(6);
      expect((await storage.ref(rootPath).getMetadata()).size).toBe(body.length);
    });
  });

  it('can read them through a rules-disabled context, which a client context cannot', async () => {
    // The same call, one context apart: privileged succeeds, client is refused.
    // That pins the difference on `storage.rules` rather than on the path, the
    // bucket or the emulator being unreachable.
    await env.withSecurityRulesDisabled(async (context) => {
      await assertSucceeds(context.storage().ref(bundlePath).getDownloadURL());
    });
    await assertFails(storageAnonymous(env).ref(bundlePath).getDownloadURL());
  });
});

describe('bundles/ -- the subtree that used to be world-readable', () => {
  it('is not readable by an unauthenticated visitor', async () => {
    await assertFails(storageAnonymous(env).ref(bundlePath).getDownloadURL());
    await assertFails(storageAnonymous(env).ref(bundlePath).getMetadata());
  });

  it('is not readable by a verified, in-domain project member either', async () => {
    // The half that matters. Re-opening the bucket to signed-in users is the
    // regression an anonymous-only assertion sails straight past, and a member
    // is as authorised as a client of this system ever gets.
    await assertFails(storageAs(env, MEMBER).ref(bundlePath).getDownloadURL());
    await assertFails(storageAs(env, MEMBER).ref(bundlePath).getMetadata());
  });

  it('is not enumerable by anyone, signed in or not', async () => {
    // A listing leaks which projects exist and how often they publish, so the
    // deny has to cover `list` and not only `get`.
    await assertFails(storageAnonymous(env).ref(`bundles/${PROJECT}`).listAll());
    await assertFails(storageAs(env, MEMBER).ref(`bundles/${PROJECT}`).listAll());
  });

  it('is not writable or deletable by anyone, signed in or not', async () => {
    // Bundles are written by Cloud Functions through the Admin SDK, which
    // bypasses these rules entirely. No client needs write here, and the
    // published tree is immutable once written (DEPLOY.md).
    await assertFails(upload(storageAnonymous(env), bundlePath, body));
    await assertFails(upload(storageAs(env, MEMBER), bundlePath, body));
    await assertFails(upload(storageAs(env, MEMBER), `bundles/${PROJECT}/2.json`, body));
    await assertFails(storageAs(env, MEMBER).ref(bundlePath).delete());
  });
});

describe('every other path in the bucket', () => {
  it('is not readable by an unauthenticated visitor', async () => {
    await assertFails(storageAnonymous(env).ref(outsidePath).getDownloadURL());
  });

  it('is not readable by a verified, in-domain project member either', async () => {
    await assertFails(storageAs(env, MEMBER).ref(outsidePath).getDownloadURL());
  });

  it('is not writable by anyone, signed in or not', async () => {
    await assertFails(upload(storageAnonymous(env), outsidePath, body));
    await assertFails(upload(storageAs(env, MEMBER), outsidePath, body));
  });

  it('is denied at the bucket root too, where a `match` could be missed', async () => {
    // `allPaths=**` matches at every depth, including depth zero. A rule
    // written as `match /{folder}/{allPaths=**}` would not, and this is what
    // tells the two apart.
    await assertFails(storageAnonymous(env).ref(rootPath).getDownloadURL());
    await assertFails(storageAs(env, MEMBER).ref(rootPath).getMetadata());
    await assertFails(upload(storageAs(env, MEMBER), rootPath, body));
  });
});
