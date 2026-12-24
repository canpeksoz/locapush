/**
 * `scripts/exportProjectReadOnly.ts` and `scripts/loadProjectExport.ts` against an EMULATOR copy
 * of a Cobalt-shaped project (Item 8): find by name, export through the read-only handle, prove a
 * real snapshot's `ref` cannot write, prove the export left the source database byte-identical,
 * then load the file into another project id and read back the same keys.
 *
 * Own Firestore namespace (`demo-locapush-export`), wiped before the suite.
 */
import { deleteApp, initializeApp, type App } from 'firebase-admin/app';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  exportProject,
  findProjectId,
  readOnly,
  ReadOnlyViolation,
  type ProjectExport,
} from '../../../scripts/exportProjectReadOnly.ts';
import { loadProjectExport } from '../../../scripts/loadProjectExport.ts';

const NAMESPACE = 'demo-locapush-export';
const SOURCE_ID = 'cobalt-source';
const COPY_ID = 'cobalt-copy';
// Microsecond-aligned: Firestore stores microseconds, so 500 ns would come back as 0.
const AT = new Timestamp(1_790_000_000, 500_000);

let app: App;
let db: Firestore;

async function snapshotOf(path: string): Promise<string> {
  const docs = await db.collection(path).get();
  return JSON.stringify(docs.docs.map((d) => [d.id, d.data()]));
}

beforeAll(async () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST!;
  const cleared = await fetch(
    `http://${host}/emulator/v1/projects/${NAMESPACE}/databases/(default)/documents`,
    { method: 'DELETE' },
  );
  expect(cleared.ok).toBe(true);
  process.env.GCLOUD_PROJECT ??= NAMESPACE;
  app = initializeApp({ projectId: NAMESPACE }, 'export-read-only-integration');
  db = getFirestore(app);

  await db.doc(`projects/${SOURCE_ID}`).set({
    name: 'Cobalt',
    sourceLocale: 'en',
    locales: ['tr', 'de'],
    rtlLocales: [],
    memberUids: ['can-real-uid'],
    keyCount: 3,
    publishedVersion: 2,
    createdAt: AT,
    updatedAt: AT,
  });
  await db.doc('projects/other').set({ name: 'Loop', memberUids: [] });
  await db.doc(`projects/${SOURCE_ID}/members/can-real-uid`).set({
    role: 'admin',
    email: 'cem@locapush.com',
  });
  for (const i of [1, 2, 3]) {
    await db.doc(`projects/${SOURCE_ID}/keys/home.k${String(i)}`).set({
      name: `home.k${String(i)}`,
      namespace: 'home',
      translations: { en: `Hello ${String(i)}`, tr: `Merhaba ${String(i)}` },
      status: { en: 'source', tr: 'reviewed', de: 'empty' },
      updatedBy: 'can-real-uid',
      updatedAt: AT,
    });
  }
  for (const v of [1, 2]) {
    await db.doc(`projects/${SOURCE_ID}/releases/00000${String(v)}`).set({
      version: v,
      publishedBy: 'can-real-uid',
      publishedAt: AT,
      keyCount: 3,
    });
  }
});

afterAll(async () => {
  await deleteApp(app);
});

describe('export and load against the emulator', () => {
  let exported: ProjectExport;

  it('finds the project by name and exports it without changing the source', async () => {
    const before = await Promise.all(
      ['projects', `projects/${SOURCE_ID}/keys`, `projects/${SOURCE_ID}/members`].map(snapshotOf),
    );
    const handle = readOnly(db);
    const id = await findProjectId(handle, 'cobalt');
    expect(id).toBe(SOURCE_ID);
    exported = await exportProject(handle, {
      projectId: id,
      gcpProject: NAMESPACE,
      now: new Date('2026-11-05T00:00:00Z'),
    });
    expect(exported.counts).toEqual({ keys: 3, locales: 3, releases: 2, members: 1 });
    expect(exported.members).toEqual([
      { id: 'user-001', data: { role: 'admin', email: 'member-001@example.invalid' } },
    ]);
    expect(exported.project.memberUids).toEqual(['user-001']);
    expect(exported.keys.every((k) => k.data.updatedBy === 'user-001')).toBe(true);
    expect(exported.releases.every((r) => r.data.publishedBy === 'user-001')).toBe(true);
    expect(JSON.stringify(exported)).not.toContain('can-real-uid');
    expect(JSON.stringify(exported)).not.toContain('cem@locapush.com');
    const after = await Promise.all(
      ['projects', `projects/${SOURCE_ID}/keys`, `projects/${SOURCE_ID}/members`].map(snapshotOf),
    );
    expect(after).toEqual(before);
  });

  it('a real snapshot read through the handle cannot write through its ref', async () => {
    const snapshot = await readOnly(db).doc(`projects/${SOURCE_ID}`).get();
    expect(snapshot.exists).toBe(true);
    expect(() => snapshot.ref.set({ name: 'changed' })).toThrow(ReadOnlyViolation);
    const list = await readOnly(db).collection(`projects/${SOURCE_ID}/keys`).get();
    expect(() => list.docs[0]!.ref.delete()).toThrow(ReadOnlyViolation);
    expect(() => list.forEach(() => undefined)).toThrow(ReadOnlyViolation);
    expect((await db.doc(`projects/${SOURCE_ID}`).get()).get('name')).toBe('Cobalt');
  });

  it('loads the export into another project id with the keys intact', async () => {
    const result = await loadProjectExport(
      db,
      JSON.parse(JSON.stringify(exported)) as ProjectExport,
      {
        asUid: 'golden-uid',
        asEmail: 'golden@locapush.com',
        projectId: COPY_ID,
      },
    );
    expect(result).toEqual({ projectId: COPY_ID, keys: 3, releases: 2 });
    const copy = await db.doc(`projects/${COPY_ID}`).get();
    expect(copy.get('memberUids')).toEqual(['user-001', 'golden-uid']);
    expect(copy.get('createdAt')).toEqual(AT);
    expect((await db.doc(`projects/${COPY_ID}/members/golden-uid`).get()).get('role')).toBe(
      'admin',
    );
    // Item 1: access is workspace membership only. An export without a workspace is filed under
    // `operator` (where the production bootstrap put Cobalt) with the account as a member there.
    expect(copy.get('workspaceId')).toBe('operator');
    expect((await db.doc('workspaces/operator/members/golden-uid').get()).get('role')).toBe(
      'admin',
    );
    expect((await db.doc('workspaces/operator').get()).get('memberUids')).toContain('golden-uid');
    const sourceKeys = (await db.collection(`projects/${SOURCE_ID}/keys`).get()).docs.map((d) => {
      const { updatedBy: _by, ...rest } = d.data();
      return [d.id, rest];
    });
    const copyKeys = (await db.collection(`projects/${COPY_ID}/keys`).get()).docs.map((d) => {
      const { updatedBy: _by, ...rest } = d.data();
      return [d.id, rest];
    });
    expect(copyKeys).toEqual(sourceKeys);
    expect((await db.collection(`projects/${COPY_ID}/releases`).get()).size).toBe(2);
  });
});
