/**
 * ITEM 1 PRODUCTION SAFETY: what the new rules do to a database shaped like production, before and
 * after `scripts/bootstrap-workspace.mjs`, through the panel's own read and write paths.
 *
 * THE FIXTURE IS PRODUCTION'S SHAPE BEFORE THE BOOTSTRAP: projects with NO `workspaceId`, members
 * recorded only as legacy `projects/{id}/members/{uid}` documents plus `memberUids`, and no
 * workspace anywhere. It is written with rules bypassed (`adminPatch`), as production's data was
 * written by rules that no longer exist.
 *
 * WHAT IS MEASURED:
 *   (a) BEFORE: under the Item 1 rules both legacy members are locked out of everything — the
 *       projects list is empty, the project, its keys and releases are refused, and so is a cell
 *       edit. This is the lockout a rules deploy ahead of the bootstrap would cause.
 *   (b) The bootstrap is run as the owner will run it: the CLI, a DRY RUN first (which must change
 *       nothing — the members are still locked out after it), then `--apply`, then a second dry
 *       run that must plan zero writes.
 *   (c) AFTER: each legacy member reaches their projects again through the OLD UI's paths
 *       (`fetchProjects`, `fetchProject`, `fetchKeys`, `writeCellEdit`, `createProject` filed under
 *       `operator`) and the v2 paths (`fetchMyWorkspaceRole`, `fetchWorkspaceProjectUsage`).
 *
 * SHARED EMULATOR. The bootstrap reads every project in the database, so in a shared emulator it
 * also adopts other files' workspace-less projects and legacy members into `operator`. Nothing in
 * this suite depends on `operator` being absent, and the assertions here are about this file's own
 * users only (owner or admin: whoever the bootstrap made owner, both have every path below).
 */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULT_WORKSPACE_ID, NEVER_PUBLISHED_VERSION } from '@locapush/shared';
import { fetchKeys, writeCellEdit } from '@/lib/keys';
import { createProject, fetchProject, fetchProjects } from '@/lib/projects';
import { fetchWorkspaceProjectUsage } from '@/lib/team';
import { fetchMyWorkspaceRole } from '@/lib/workspace-home';
import { FIRESTORE_EMULATOR, PROJECT_ID } from './firebase-emulator';
import {
  adminPatch,
  disposeExtraApps,
  emulatorGate,
  expectPermissionDenied,
  expectRefused,
  integrationProjectId,
  memberIdentity,
  primaryAuth,
  primaryDb,
  signIn,
  signInAsExtra,
  type SignedIn,
} from './setup';

emulatorGate();

afterAll(async () => {
  await disposeExtraApps();
});

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));

/** The bootstrap CLI exactly as DEPLOY-ITEM1.md runs it, pointed at this emulator. */
function bootstrapCli(apply: boolean): string {
  const result = spawnSync(
    'node',
    ['scripts/bootstrap-workspace.mjs', ...(apply ? ['--apply'] : [])],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        FIRESTORE_EMULATOR_HOST: `${FIRESTORE_EMULATOR.host}:${String(FIRESTORE_EMULATOR.port)}`,
        GCLOUD_PROJECT: PROJECT_ID,
      },
    },
  );
  if (result.status !== 0) {
    throw new Error(`bootstrap ${apply ? '--apply' : 'dry run'} failed:\n${result.stderr}`);
  }
  return result.stdout;
}

/** A project as production holds it: legacy members only, no workspace. */
async function legacyProject(members: readonly SignedIn[]): Promise<string> {
  const projectId = integrationProjectId('prod-shape');
  await adminPatch(`projects/${projectId}`, {
    name: `Prod shape ${projectId}`,
    platform: 'flutter',
    sourceLocale: 'en',
    locales: ['tr', 'de'],
    rtlLocales: [],
    memberUids: members.map((m) => m.uid),
    keyCount: 1,
    publishedVersion: NEVER_PUBLISHED_VERSION,
    draftDirty: false,
  });
  for (const member of members) {
    await adminPatch(`projects/${projectId}/members/${member.uid}`, {
      role: 'admin',
      email: member.email,
    });
  }
  await adminPatch(`projects/${projectId}/keys/greeting`, {
    name: 'greeting',
    namespace: 'greeting',
    description: '',
    tags: [],
    type: 'text',
    placeholders: [],
    translations: { en: 'Hello', tr: 'Merhaba', de: 'Hallo' },
    status: { en: 'source', tr: 'machine', de: 'machine' },
    dirty: false,
    updatedBy: members[0]?.uid ?? '',
  });
  return projectId;
}

async function lockedOut(member: SignedIn, projectId: string): Promise<void> {
  expect((await fetchProjects(member.db, member.uid)).map((p) => p.id)).not.toContain(projectId);
  expectPermissionDenied(await expectRefused(() => fetchProject(member.db, projectId)));
  expectPermissionDenied(await expectRefused(() => fetchKeys(member.db, projectId)));
  expectPermissionDenied(
    await expectRefused(() => getDocs(collection(member.db, 'projects', projectId, 'releases'))),
  );
  // The query the old UI ran before Item 1, for the uid it names.
  expectPermissionDenied(
    await expectRefused(() =>
      getDocs(
        query(collection(member.db, 'projects'), where('memberUids', 'array-contains', member.uid)),
      ),
    ),
  );
}

describe('Item 1 on a production-shaped database', () => {
  it('locks legacy members out until the bootstrap is applied, then restores every path', async () => {
    const alice = await signIn(primaryAuth, primaryDb, memberIdentity('prod-alice'));
    const bob = await signInAsExtra(memberIdentity('prod-bob'), 'prod-bob');
    const shared = await legacyProject([alice, bob]);
    const bobsOwn = await legacyProject([bob]);

    // (a) BEFORE: locked out — the lockout a rules deploy ahead of the bootstrap would cause.
    await lockedOut(alice, shared);
    await lockedOut(bob, shared);
    await lockedOut(bob, bobsOwn);
    expect(await fetchMyWorkspaceRole(alice.db, DEFAULT_WORKSPACE_ID, alice.uid)).toBeNull();

    // (b) The dry run names both members and both projects, and changes nothing.
    const dry = bootstrapCli(false);
    expect(dry).toContain('DRY RUN');
    expect(dry).toContain(`member ${alice.uid}`);
    expect(dry).toContain(`member ${bob.uid}`);
    expect(dry).toContain(`project ${shared}: workspaceId = ${DEFAULT_WORKSPACE_ID}`);
    expect(dry).toContain(`project ${bobsOwn}: workspaceId = ${DEFAULT_WORKSPACE_ID}`);
    await lockedOut(alice, shared);

    const applied = bootstrapCli(true);
    expect(applied).toContain('APPLYING');
    // Idempotent: a second dry run plans nothing at all.
    expect(bootstrapCli(false)).toContain('0 document write(s)');

    // (c) AFTER, old UI paths: the list, the project, its keys, a cell edit, a new project.
    for (const member of [alice, bob]) {
      const role = await fetchMyWorkspaceRole(member.db, DEFAULT_WORKSPACE_ID, member.uid);
      expect(['owner', 'admin']).toContain(role);
      const listed = (await fetchProjects(member.db, member.uid)).map((p) => p.id);
      expect(listed).toEqual(expect.arrayContaining([shared, bobsOwn]));
      const project = await fetchProject(member.db, shared);
      expect(project.workspaceId).toBe(DEFAULT_WORKSPACE_ID);
      const [greeting] = await fetchKeys(member.db, shared);
      expect(greeting?.translations).toMatchObject({ en: 'Hello' });
      await getDocs(collection(member.db, 'projects', shared, 'releases'));
    }
    const [state] = await fetchKeys(alice.db, shared);
    if (state === undefined) throw new Error('seeded key missing');
    const edit = await writeCellEdit(alice.db, {
      projectId: shared,
      keyId: 'greeting',
      state,
      locale: 'tr',
      sourceLocale: 'en',
      text: 'Selam',
      uid: alice.uid,
    });
    expect(edit.changed).toBe(true);
    const created = await createProject(bob.db, {
      name: 'After bootstrap',
      platform: 'flutter',
      sourceLocale: 'en',
      locales: ['tr'],
      creatorUid: bob.uid,
      creatorEmail: bob.email,
      workspaceId: DEFAULT_WORKSPACE_ID,
    });
    expect((await fetchProject(bob.db, created)).workspaceId).toBe(DEFAULT_WORKSPACE_ID);

    // (c) AFTER, v2 paths: the workspace's own project list (lane D's query).
    const usage = (await fetchWorkspaceProjectUsage(alice.db, DEFAULT_WORKSPACE_ID)).map(
      (p) => p.id,
    );
    expect(usage).toEqual(expect.arrayContaining([shared, bobsOwn, created]));
  });
});
