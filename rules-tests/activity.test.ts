/**
 * Lane G: a publish and a rollback write the workspace activity feed, against the real Firestore
 * and Storage emulators, through the same `publishProject` / `rollbackProject` the callables run.
 *
 * Only a project with a `workspaceId` gets an entry (control: the same publish of a project
 * without one writes none). The bundle bytes are untouched by this: `bundle-contract.test.ts` and
 * `bundle-over-the-air.test.ts` pin them byte for byte and run in the same suite.
 */

import { FieldValue } from 'firebase-admin/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publishProject, type PublishDeps } from '../functions/src/publish/publish';
import { rollbackProject } from '../functions/src/publish/rollback';
import {
  adminBucket,
  adminDb,
  assertEmulated,
  seedKeys,
  seedProject,
  testProjectId,
  updateKeys,
  type SeededProject,
} from './publish-harness';

const PUBLISHER = 'activity-publisher';
const AT = new Date('2026-11-05T09:00:00.000Z');

function deps(): PublishDeps {
  return { db: adminDb(), bucket: adminBucket(), now: () => AT };
}

beforeAll(() => {
  assertEmulated();
});

afterAll(() => {
  // Nothing to dispose: the admin app is shared with the other suites.
});

async function workspaceProject(slug: string, ws: string | null): Promise<SeededProject> {
  const project = await seedProject({ projectId: testProjectId(slug), memberUid: PUBLISHER });
  await seedKeys(project, [
    {
      name: 'greeting',
      sourceText: 'Hello',
      translations: { tr: 'Merhaba' },
      status: { tr: 'reviewed' },
    },
  ]);
  if (ws === null) {
    // The harness files every project under a workspace of its own (Item 1); this control needs
    // one that has none.
    await adminDb()
      .doc(`projects/${project.projectId}`)
      .update({ workspaceId: FieldValue.delete() });
  } else {
    await adminDb()
      .doc(`projects/${project.projectId}`)
      .update({ workspaceId: ws, name: 'Cobalt' });
    await adminDb()
      .doc(`workspaces/${ws}/members/${PUBLISHER}`)
      .set({ role: 'developer', locales: [], email: 'cem.p@locapush.com' });
  }
  return project;
}

async function activityOf(projectId: string) {
  const snapshot = await adminDb().collection('activity').where('projectId', '==', projectId).get();
  return snapshot.docs.map((doc) => doc.data());
}

describe('the activity feed', () => {
  it('a publish of a workspace project writes one entry Home can print', async () => {
    const ws = `ws-${testProjectId('a')}`;
    const project = await workspaceProject('activity-publish', ws);
    const outcome = await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });

    const entries = await activityOf(project.projectId);
    expect(entries).toHaveLength(1);
    const entry = entries[0]!;
    expect(entry).toMatchObject({
      workspaceId: ws,
      projectId: project.projectId,
      actor: PUBLISHER,
      type: 'release.published',
      payload: {
        version: outcome.version,
        keyCount: 1,
        actorName: 'Cem',
        summary: `published Cobalt v${String(outcome.version)}`,
      },
    });
    expect(entry.at).toBeDefined();
  });

  it('a rollback writes its own entry, naming the version it went back to', async () => {
    const ws = `ws-${testProjectId('b')}`;
    const project = await workspaceProject('activity-rollback', ws);
    const first = await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
    await updateKeys(project.projectId, ['greeting'], { 'translations.tr': 'Selam', dirty: true });
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
    const rolled = await rollbackProject(deps(), {
      projectId: project.projectId,
      toVersion: first.version,
      uid: PUBLISHER,
    });

    const entries = await activityOf(project.projectId);
    expect(entries.map((e): unknown => e.type).sort()).toEqual([
      'release.published',
      'release.published',
      'release.rolled_back',
    ]);
    const rollback = entries.find((e) => e.type === 'release.rolled_back')!;
    expect(rollback.payload).toMatchObject({
      version: rolled.version,
      rolledBackTo: first.version,
      summary: `rolled Cobalt back to v${String(first.version)}`,
    });
  });

  it('control: a project with no workspace writes nothing', async () => {
    const project = await workspaceProject('activity-none', null);
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
    expect(await activityOf(project.projectId)).toEqual([]);
  });
});
