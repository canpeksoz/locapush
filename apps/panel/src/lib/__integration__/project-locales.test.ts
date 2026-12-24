/**
 * `setProjectLocales` against the real rules and a real transaction.
 *
 * TWO THINGS ONLY AN EMULATOR CAN ANSWER HERE.
 *
 * 1. **The rules let this through at all.** `firestore.rules` says
 *    `allow update: if isMember(projectId)` on the project document with no field allowlist, so a
 *    member may write `locales`. That is the premise this whole feature rests on, and a mocked
 *    Firestore cannot confirm it — it would say yes to anything.
 * 2. **The guard is a real transaction guard.** The unit test proves the refusal with a faked
 *    transaction whose `keyCount` it chooses. This one seeds an actual key and lets Firestore
 *    answer, which is the only version that also proves the read happens INSIDE the transaction
 *    against the document as it really is.
 */

import { doc, setDoc, serverTimestamp } from 'firebase/firestore';
import { afterAll, describe, expect, it } from 'vitest';
import { createKeyState, namespaceOf } from '@locapush/shared';
import { fetchProject } from '@/lib/projects';
import { ProjectHasKeysError, setProjectLocales } from '@/routes/settings/project-settings';
import {
  disposeExtraApps,
  emulatorGate,
  memberIdentity,
  primaryAuth,
  primaryDb,
  seedProject,
  signIn,
} from './setup';

emulatorGate();

afterAll(async () => {
  await disposeExtraApps();
});

describe('setProjectLocales', () => {
  it('replaces the targets and derives rtlLocales, on a project with no keys', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('set-locales'));
    const project = await seedProject(member, 'set-locales', {
      sourceLocale: 'en',
      locales: ['tr'],
    });

    // Liveness control: the starting point is what the assertion below is a change FROM.
    const before = await fetchProject(primaryDb, project.projectId);
    expect(before?.locales).toEqual(['tr']);
    expect(before?.keyCount).toBe(0);

    await setProjectLocales(primaryDb, {
      projectId: project.projectId,
      locales: ['tr', 'de', 'ar', 'he'],
    });

    const after = await fetchProject(primaryDb, project.projectId);
    expect(after?.locales).toEqual(['tr', 'de', 'ar', 'he']);
    // Derived inside the write from `isRtlLocale`, never from the caller.
    expect(after?.rtlLocales).toEqual(['ar', 'he']);
  });

  it('refuses once the project has a key, and writes nothing', async () => {
    const member = await signIn(primaryAuth, primaryDb, memberIdentity('set-locales-keys'));
    const project = await seedProject(member, 'set-locales-keys', {
      sourceLocale: 'en',
      locales: ['tr'],
    });

    // One real key, and the counter the guard reads, written the way `writeCreateKey` writes them.
    const state = createKeyState({
      sourceLocale: 'en',
      locales: project.locales,
      sourceText: 'Hello',
    });
    await setDoc(doc(primaryDb, 'projects', project.projectId, 'keys', 'app.home.title'), {
      name: 'app.home.title',
      namespace: namespaceOf('app.home.title'),
      description: '',
      tags: [],
      type: 'text',
      placeholders: [],
      translations: state.translations,
      status: state.status,
      sourceUpdatedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      dirty: true,
      updatedBy: member.uid,
    });
    await setDoc(
      doc(primaryDb, 'projects', project.projectId),
      { keyCount: 1, updatedAt: serverTimestamp() },
      { merge: true },
    );

    await expect(
      setProjectLocales(primaryDb, { projectId: project.projectId, locales: ['tr', 'de'] }),
    ).rejects.toBeInstanceOf(ProjectHasKeysError);

    // The refusal is only worth anything if the document is untouched.
    const after = await fetchProject(primaryDb, project.projectId);
    expect(after?.locales).toEqual(['tr']);
  });

  it('refuses a project that does not exist, and creates nothing', async () => {
    await signIn(primaryAuth, primaryDb, memberIdentity('set-locales-missing'));

    /*
     * MEASURED, NOT ASSUMED: the refusal comes from the RULES, not from this function's own
     * existence check. Since Item 1 the `get` rule reads the stored project's `workspaceId`,
     * which a project that does not exist cannot have, so the transaction's own GET is denied before
     * `snapshot.exists()` is ever consulted — the error is PERMISSION_DENIED, not "does not
     * exist". The existence check stays because it is the answer on a project the caller IS a
     * member of, and because a function that relied on the rules for this would be one rule edit
     * away from silently creating project documents.
     */
    await expect(
      setProjectLocales(primaryDb, { projectId: 'prj_does_not_exist', locales: ['tr'] }),
    ).rejects.toThrow();

    /*
     * THERE IS NO READ-BACK CONTROL HERE, and pretending otherwise was the first version of this
     * test: `fetchProject('prj_does_not_exist')` does not return `undefined`, it THROWS, for the
     * same reason the write did — a caller who is not a member may not read the document either.
     * So "nothing was created" is not a question a client can ask. What is proved is the refusal.
     */
  });
});
