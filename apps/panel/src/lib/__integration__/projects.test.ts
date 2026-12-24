/**
 * `lib/projects.ts` against the real rules.
 *
 * ITEM 1: access is the workspace membership. `createProject` needs an owner/admin/developer role
 * in the workspace it files the project under, and `fetchProjects` lists the projects of the
 * caller's workspaces; the legacy pair below is still written but grants nothing.
 *
 * Project bootstrap is the one write in the panel that rules CANNOT make safe on
 * their own: `members/{uid}` and the project's `memberUids` are the same fact
 * stored twice, and a rule never sees a sibling write in the same batch. So the
 * only thing standing between the app and a project nobody can list is that this
 * batch is shaped correctly — which is what these tests measure, by committing
 * it and reading it back.
 */

import { collection, doc, getDoc, getDocs, query, setDoc, where } from 'firebase/firestore';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULT_MT_MODEL, NEVER_PUBLISHED_VERSION } from '@locapush/shared';
import { createProject, fetchProject, fetchProjects } from '@/lib/projects';
import {
  addWorkspaceMember,
  adminPatch,
  disposeExtraApps,
  emulatorGate,
  expectPermissionDenied,
  expectRefused,
  integrationProjectId,
  memberIdentity,
  nonMemberIdentity,
  outOfDomainIdentity,
  primaryAuth,
  primaryDb,
  readCollection,
  readDoc,
  seedProject,
  signIn,
  signInAsExtra,
  tokenClaims,
} from './setup';

emulatorGate();

afterAll(async () => {
  await disposeExtraApps();
});

describe('a real Auth token', () => {
  /**
   * Everything below rests on this: `firestore.rules` reads `email` and
   * `email_verified` off the token, and the emulator has to have put them there.
   * If this test fails, every other refusal in the suite is meaningless — the
   * requests would be denied for want of an identity, not for the reason the
   * test claims.
   */
  it('carries the email and email_verified claims the rules read', async () => {
    const identity = memberIdentity('claims');
    const member = await signIn(primaryAuth, primaryDb, identity);
    const claims = await tokenClaims(member);

    expect(claims.email).toBe(identity.email);
    expect(claims.email_verified).toBe(true);
    // The uid the rules will see is the emulator's local id, not the Google
    // `sub` — which is exactly why `memberUids` is built from `user.uid`.
    expect(member.uid).not.toBe(identity.sub);
    expect(member.uid.length).toBeGreaterThan(0);
  });
});

describe('createProject', () => {
  it('commits the project and the creator membership together, and both read back', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('create-project'));
    const ws = `ws-${integrationProjectId('create')}`;
    await addWorkspaceMember(ws, member, 'developer');

    const projectId = await createProject(primaryDb, {
      name: 'Integration createProject',
      platform: 'flutter',
      sourceLocale: 'en',
      locales: ['tr', 'ar'],
      creatorUid: member.uid,
      creatorEmail: member.email,
      workspaceId: ws,
    });

    // Read back through the panel's own reader, so the `get` rule is exercised
    // by the code the app actually uses.
    const project = await fetchProject(primaryDb, projectId);
    expect(project.name).toBe('Integration createProject');
    expect(project.workspaceId).toBe(ws);
    expect(project.memberUids).toContain(member.uid);
    expect(project.keyCount).toBe(0);
    expect(project.draftDirty).toBe(false);
    expect(project.publishedVersion).toBe(NEVER_PUBLISHED_VERSION);
    expect(project.mtModel).toBe(DEFAULT_MT_MODEL);
    // Derived, not asked for: `ar` is RTL.
    expect(project.rtlLocales).toEqual(['ar']);

    // The legacy half of the pair is still written (and grants nothing).
    const membership = await readDoc(primaryDb, ['projects', projectId, 'members', member.uid]);
    expect(membership).toEqual({ role: 'admin', email: member.email });

    // The list the projects screen runs: through the creator's workspaces.
    const listed = await fetchProjects(primaryDb, member.uid);
    expect(listed.map((entry) => entry.id)).toContain(projectId);
  });

  it('is refused to a workspace translator, and to somebody in no workspace at all', async () => {
    const translator = await signIn(primaryAuth, primaryDb, memberIdentity('create-refused'));
    const ws = `ws-${integrationProjectId('create-refused')}`;
    await addWorkspaceMember(ws, translator, 'translator', ['tr']);
    const input = {
      name: 'Should not exist',
      platform: 'flutter' as const,
      sourceLocale: 'en',
      locales: ['tr'],
      creatorUid: translator.uid,
      creatorEmail: translator.email,
      workspaceId: ws,
    };
    expectPermissionDenied(await expectRefused(() => createProject(primaryDb, input)));

    const nobody = await signInAsExtra(nonMemberIdentity('create-nobody'), 'create-nobody');
    expectPermissionDenied(
      await expectRefused(() =>
        createProject(nobody.db, { ...input, creatorUid: nobody.uid, creatorEmail: nobody.email }),
      ),
    );

    // Control: the identity is otherwise good — the same create, one role up, commits.
    await addWorkspaceMember(ws, translator, 'developer');
    const created = await createProject(primaryDb, input);
    expect((await fetchProject(primaryDb, created)).memberUids).toEqual([translator.uid]);
  });
});

describe('fetchProjects (Item 1: through the workspace)', () => {
  it('lists the projects of my workspaces, and not a project I only hold a legacy document in', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('list'));
    const mine = await seedProject(member, 'list-mine');

    // A production-shaped project: the member holds the legacy document and sits in memberUids,
    // but nobody filed it under a workspace. Written with rules off, as production has it.
    const legacyOnly = integrationProjectId('list-legacy');
    await adminPatch(`projects/${legacyOnly}`, {
      name: 'Legacy only',
      memberUids: [member.uid],
    });
    await adminPatch(`projects/${legacyOnly}/members/${member.uid}`, {
      role: 'admin',
      email: member.email,
    });

    const listed = (await fetchProjects(primaryDb, member.uid)).map((entry) => entry.id);
    expect(listed).toContain(mine.projectId);
    expect(listed).not.toContain(legacyOnly);
    expectPermissionDenied(await expectRefused(() => fetchProject(primaryDb, legacyOnly)));
    // The old list query is refused outright now.
    expectPermissionDenied(
      await expectRefused(() =>
        getDocs(
          query(
            collection(primaryDb, 'projects'),
            where('memberUids', 'array-contains', member.uid),
          ),
        ),
      ),
    );
  });
});

describe('somebody else', () => {
  it('refuses a domain non-member on another project’s keys, and an out-of-domain identity everywhere', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('outsiders'));
    const project = await seedProject(member, 'outsiders');
    await setDoc(doc(primaryDb, 'projects', project.projectId, 'keys', 'app.title'), {
      name: 'app.title',
      namespace: 'app',
      translations: { en: 'Hello' },
      status: { en: 'source', tr: 'empty' },
      dirty: false,
      updatedBy: member.uid,
    });

    // (1) In the domain, verified, but holding no workspace membership.
    const nonMember = await signInAsExtra(nonMemberIdentity('keys'), 'nonmember');
    expectPermissionDenied(
      await expectRefused(() =>
        getDoc(doc(nonMember.db, 'projects', project.projectId, 'keys', 'app.title')),
      ),
    );
    expectPermissionDenied(
      await expectRefused(() =>
        getDocs(collection(nonMember.db, 'projects', project.projectId, 'keys')),
      ),
    );
    expectPermissionDenied(
      await expectRefused(() =>
        setDoc(doc(nonMember.db, 'projects', project.projectId, 'keys', 'app.title'), {
          translations: { en: 'Owned' },
        }),
      ),
    );
    expectPermissionDenied(
      await expectRefused(() => getDoc(doc(nonMember.db, 'projects', project.projectId))),
    );

    // (2) Outside the domain: `isDomainUser()` is false, so nothing is open —
    // not even the create that any domain user may perform.
    const outsider = await signInAsExtra(outOfDomainIdentity('keys'), 'gmail');
    expectPermissionDenied(
      await expectRefused(() =>
        setDoc(doc(outsider.db, 'projects', integrationProjectId('gmail')), {
          name: 'Should not exist',
          memberUids: [outsider.uid],
        }),
      ),
    );
    expectPermissionDenied(
      await expectRefused(() => getDoc(doc(outsider.db, 'projects', project.projectId))),
    );
    expectPermissionDenied(
      await expectRefused(() =>
        setDoc(doc(outsider.db, 'projects', project.projectId, 'members', outsider.uid), {
          role: 'admin',
          email: outsider.email,
        }),
      ),
    );

    // The member's own key survived every one of those attempts unchanged.
    const key = await readDoc(primaryDb, ['projects', project.projectId, 'keys', 'app.title']);
    expect(key?.translations).toEqual({ en: 'Hello' });
    expect(
      (await readCollection(primaryDb, ['projects', project.projectId, 'members'])).length,
    ).toBe(1);
  });
});
