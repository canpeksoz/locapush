/**
 * A workspace Translator's writes from the v2 Keys page, against the real rules (lane G).
 *
 * The page now lets a translator edit the cells of their own locales and mark them reviewed. Both
 * go through the old write paths (`writeCellEdit`, `writeMarkReviewed`), so what this proves is
 * that those exact batches fit the translator branch of `firestore.rules`: key fields limited to
 * `translations`, `status`, `dirty`, `updatedAt`, `updatedBy` (self), only their locales, never the
 * source; a history entry for their locale as themselves; the project's `draftDirty`/`updatedAt`.
 *
 * Workspace memberships are server-only in the rules, so the translator's membership is seeded
 * through the emulator's REST API with the `Bearer owner` token (`adminPatch` in `setup.ts`), which
 * bypasses rules — the same thing the bootstrap and `acceptInvites` do with the Admin SDK. Since
 * Item 1 the seeding admin is a member of the same workspace (`seedProject` files the project
 * there), which is the only reason they can read the results back.
 */

import { afterAll, describe, expect, it } from 'vitest';
import { fetchKeys, writeCellEdit, writeMarkReviewed } from '@/lib/keys';
import {
  addWorkspaceMember,
  adminPatch,
  disposeExtraApps,
  emulatorGate,
  expectPermissionDenied,
  expectRefused,
  memberIdentity,
  primaryAuth,
  primaryDb,
  readCollection,
  readDoc,
  seedKeys,
  seedProject,
  signIn,
  signInAsExtra,
  type SeededProject,
  type SignedIn,
} from './setup';

emulatorGate();

afterAll(async () => {
  await disposeExtraApps();
});

interface Scene {
  admin: SignedIn;
  translator: SignedIn;
  project: SeededProject;
}

/** A workspace project (en → tr, de) with one key, and a translator scoped to tr. */
async function scene(slug: string): Promise<Scene> {
  const admin = await signIn(primaryAuth, primaryDb, memberIdentity(`${slug}-admin`));
  const project = await seedProject(admin, slug, { sourceLocale: 'en', locales: ['tr', 'de'] });
  await seedKeys(admin, project, [
    {
      name: 'greeting',
      translations: { en: 'Hello', tr: 'Merhaba', de: 'Hallo' },
      status: { en: 'source', tr: 'machine', de: 'machine' },
    },
  ]);
  const translator = await signInAsExtra(memberIdentity(`${slug}-tr`), slug);
  await addWorkspaceMember(project.workspaceId, translator, 'translator', ['tr'], [admin.uid]);
  // A published, clean project: `draftDirty` false is the state a review most often meets.
  await adminPatch(`projects/${project.projectId}`, { draftDirty: false });
  return { admin, translator, project };
}

async function greeting(s: Scene) {
  const keys = await fetchKeys(s.translator.db, s.project.projectId);
  const key = keys.find((k) => k.id === 'greeting');
  if (key === undefined) throw new Error('seeded key missing');
  return key;
}

describe('a workspace Translator through the panel write paths', () => {
  it('edits a cell of their own locale with writeCellEdit', async () => {
    const s = await scene('tr-edit');
    const state = await greeting(s);
    const plan = await writeCellEdit(s.translator.db, {
      projectId: s.project.projectId,
      keyId: 'greeting',
      state,
      locale: 'tr',
      sourceLocale: 'en',
      text: 'Selam',
      uid: s.translator.uid,
    });
    expect(plan.changed).toBe(true);

    const stored = await readDoc(s.admin.db, ['projects', s.project.projectId, 'keys', 'greeting']);
    expect(stored?.translations).toEqual({ en: 'Hello', tr: 'Selam', de: 'Hallo' });
    expect(stored?.status).toEqual({ en: 'source', tr: 'reviewed', de: 'machine' });
    expect(stored?.updatedBy).toBe(s.translator.uid);
    const history = await readCollection(s.admin.db, [
      'projects',
      s.project.projectId,
      'keys',
      'greeting',
      'history',
    ]);
    expect(history.map((h): unknown[] => [h.data.locale, h.data.by])).toEqual([
      ['tr', s.translator.uid],
    ]);
    const projectDoc = await readDoc(s.admin.db, ['projects', s.project.projectId]);
    expect(projectDoc?.draftDirty).toBe(true);
  });

  it('is refused another locale and the source (control: the rules are really in the way)', async () => {
    const s = await scene('tr-refused');
    const state = await greeting(s);
    for (const locale of ['de', 'en']) {
      const error = await expectRefused(() =>
        writeCellEdit(s.translator.db, {
          projectId: s.project.projectId,
          keyId: 'greeting',
          state,
          locale,
          sourceLocale: 'en',
          text: 'x',
          uid: s.translator.uid,
        }),
      );
      expectPermissionDenied(error);
    }
  });

  it('marks their own locale reviewed with writeMarkReviewed on a clean project', async () => {
    const s = await scene('tr-review');
    const state = await greeting(s);
    const changed = await writeMarkReviewed(s.translator.db, {
      projectId: s.project.projectId,
      uid: s.translator.uid,
      keys: [state],
      locales: ['tr'],
    });
    expect(changed).toBe(1);
    const stored = await readDoc(s.admin.db, ['projects', s.project.projectId, 'keys', 'greeting']);
    expect(stored?.status).toEqual({ en: 'source', tr: 'reviewed', de: 'machine' });
    // A status-only review ships no bytes, so it leaves the project clean.
    const projectDoc = await readDoc(s.admin.db, ['projects', s.project.projectId]);
    expect(projectDoc?.draftDirty).toBe(false);
  });
});
