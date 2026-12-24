/**
 * Item 5b: archiving a project does not touch what shipped apps download, and does not stop a
 * publish.
 *
 * Archive is a field on the project document. The bundle bucket is read over the IAM-governed GCS
 * surface (see `bundle-over-the-air.test.ts`), which never consults Firestore, so an archived
 * project's last release must keep coming back byte for byte. This suite publishes, archives with
 * the exact fields the rule admits, and reads the manifest and a locale file again through the
 * credential-free client the over-the-air suite uses. Then it publishes again while archived, to
 * pin that the publisher does not refuse an archived project (the decision: publishing and serving
 * are unaffected).
 */

import { Timestamp } from 'firebase-admin/firestore';
import { beforeAll, describe, expect, it } from 'vitest';
import { localeBundlePath, manifestPath, type BundleManifest } from '@locapush/shared';
import { publishProject, type PublishDeps } from '../functions/src/publish/publish';
import {
  adminBucket,
  adminDb,
  assertEmulated,
  seedKeys,
  seedProject,
  testProjectId,
  type SeededProject,
} from './publish-harness';
import { fetchAsClient, type ClientResponse } from './bundle-client';

const PUBLISHER = 'archive-publisher';
const AT = new Date('2026-11-05T09:00:00.000Z');

function deps(): PublishDeps {
  return { db: adminDb(), bucket: adminBucket(), now: () => AT };
}

function ok(response: ClientResponse): ClientResponse {
  if (response.status !== 200) {
    throw new Error(`Expected 200 from ${response.url}, got ${String(response.status)}`);
  }
  return response;
}

describe('an archived project keeps serving its last release', () => {
  let project: SeededProject;
  let manifestBefore: Buffer;
  let trBefore: Buffer;

  beforeAll(async () => {
    assertEmulated();
    project = await seedProject({
      projectId: testProjectId('archived'),
      sourceLocale: 'en',
      locales: ['tr'],
      memberUid: PUBLISHER,
    });
    await seedKeys(project, [
      {
        name: 'app.title',
        sourceText: 'Home',
        translations: { tr: 'Ana sayfa' },
        status: { tr: 'reviewed' },
      },
    ]);
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
    manifestBefore = ok(await fetchAsClient({ path: manifestPath(project.projectId) })).bytes;
    trBefore = ok(
      await fetchAsClient({ path: localeBundlePath(project.projectId, 1, 'tr') }),
    ).bytes;

    await adminDb()
      .doc(`projects/${project.projectId}`)
      .update({
        archived: true,
        archivedAt: Timestamp.fromDate(AT),
        archivedBy: PUBLISHER,
      });
  });

  it('the control: the manifest was really there before archiving', () => {
    const manifest = JSON.parse(manifestBefore.toString('utf8')) as BundleManifest;
    expect(manifest.version).toBe(1);
    expect(trBefore.toString('utf8')).toContain('Ana sayfa');
  });

  it('serves the same manifest bytes after archiving', async () => {
    const after = ok(await fetchAsClient({ path: manifestPath(project.projectId) })).bytes;
    expect(after.equals(manifestBefore)).toBe(true);
  });

  it('serves the same locale file bytes after archiving', async () => {
    const after = ok(
      await fetchAsClient({ path: localeBundlePath(project.projectId, 1, 'tr') }),
    ).bytes;
    expect(after.equals(trBefore)).toBe(true);
  });

  it('still publishes while archived, and leaves the archive flag alone', async () => {
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
    const manifest = JSON.parse(
      ok(await fetchAsClient({ path: manifestPath(project.projectId) })).text,
    ) as BundleManifest;
    expect(manifest.version).toBe(2);
    const stored = (await adminDb().doc(`projects/${project.projectId}`).get()).data() ?? {};
    expect(stored.archived).toBe(true);
    expect(stored.archivedBy).toBe(PUBLISHER);
  });
});
