/**
 * The bundle contract (brief section 7.4), through a REAL publish.
 *
 * The Cobalt fixture is written into the Firestore emulator as it stands at v1, v2 and v3, each
 * stage published by `publishProject` into the Storage emulator, and the live bundle is then read
 * back over plain HTTP the way an app reads it (`bundle-client.ts`: no firebase package, no
 * credentials). What comes back must equal, byte for byte after key sorting, the two files the
 * pure-builder suite pins (`functions/test/publish/bundle-contract-snapshot.ts`). So the snapshot is
 * not only "what the builder returns" but "what a phone downloads after three releases".
 */
import { Timestamp } from 'firebase-admin/firestore';
import { beforeAll, describe, expect, it } from 'vitest';
import type { BundleManifest, LocaleBundle } from '@locapush/shared';
import { publishProject, type PublishDeps } from '../functions/src/publish/publish';
import {
  CONTENT_SNAPSHOT,
  CONTRACT_PUBLISHED_AT,
  SHAPE_SNAPSHOT,
  bundleContent,
  bundleShape,
  type PublishedBundle,
} from '../functions/test/publish/bundle-contract-snapshot';
import { COBALT_PROJECT, cobaltKeys } from '../scripts/fixtures/cobalt.mjs';
import { fetchAsClient } from './bundle-client';
import { adminBucket, adminDb, assertEmulated, testProjectId } from './publish-harness';

const PUBLISHER = 'contract-publisher';
const SNAPSHOTS = '../functions/test/publish/';

function deps(): PublishDeps {
  return { db: adminDb(), bucket: adminBucket(), now: () => CONTRACT_PUBLISHED_AT };
}

/**
 * Write one stage of the fixture: every key whose content changed is marked dirty. `deprecated`
 * names a key stored with `deprecated: true`, the field as the panel writes it (item 3).
 */
async function writeStage(projectId: string, stage: 1 | 2 | 3, deprecated?: string): Promise<void> {
  const db = adminDb();
  const now = Timestamp.fromDate(CONTRACT_PUBLISHED_AT);
  const batch = db.batch();
  for (const key of cobaltKeys(stage)) {
    batch.set(db.doc(`projects/${projectId}/keys/${key.name}`), {
      ...key,
      ...(key.name === deprecated ? { deprecated: true } : {}),
      dirty: true,
      updatedBy: PUBLISHER,
      sourceUpdatedAt: now,
      updatedAt: now,
    });
  }
  batch.update(db.doc(`projects/${projectId}`), { draftDirty: true });
  await batch.commit();
}

/** What an app downloads: the manifest, then each file it names. */
async function download(projectId: string): Promise<PublishedBundle> {
  const manifestResponse = await fetchAsClient({ path: `bundles/${projectId}/manifest.json` });
  expect(manifestResponse.status).toBe(200);
  const manifest = JSON.parse(manifestResponse.text) as BundleManifest;
  const locales: Record<string, LocaleBundle> = {};
  for (const [locale, entry] of Object.entries(manifest.locales)) {
    const response = await fetchAsClient({ path: `bundles/${projectId}/${entry.path}` });
    expect(response.status).toBe(200);
    locales[locale] = JSON.parse(response.text) as LocaleBundle;
  }
  return { manifest, locales };
}

/** A Cobalt project published at v1, v2 and v3, then downloaded as an app downloads it. */
async function publishCobalt(name: string, deprecated?: string): Promise<PublishedBundle> {
  const projectId = testProjectId(name);
  const now = Timestamp.fromDate(CONTRACT_PUBLISHED_AT);
  await adminDb()
    .doc(`projects/${projectId}`)
    .set({
      ...COBALT_PROJECT,
      memberUids: [PUBLISHER],
      keyCount: 0,
      publishedVersion: 0,
      draftDirty: false,
      createdAt: now,
      updatedAt: now,
    });
  for (const stage of [1, 2, 3] as const) {
    await writeStage(projectId, stage, deprecated);
    const outcome = await publishProject(deps(), { projectId, uid: PUBLISHER });
    expect(outcome.version).toBe(stage);
  }
  return download(projectId);
}

describe('the bundle contract (published through the emulators)', () => {
  let bundle: PublishedBundle;

  beforeAll(async () => {
    assertEmulated();
    bundle = await publishCobalt('contract');
  });

  it('downloaded the fixture it claims to: v3, 6 locales, 50 source strings', () => {
    // Liveness control: an empty download would match an empty snapshot and prove nothing.
    expect(bundle.manifest.version).toBe(3);
    expect(Object.keys(bundle.manifest.locales)).toEqual(['en', 'tr', 'es', 'de', 'fr', 'ar']);
    expect(Object.keys(bundle.locales.en?.strings ?? {})).toHaveLength(50);
  });

  it('has exactly the committed shape: no field added, removed or renamed at any depth', async () => {
    await expect(bundleShape(bundle)).toMatchFileSnapshot(`${SNAPSHOTS}${SHAPE_SNAPSHOT}`);
  });

  it('is byte-for-byte the content the pure builder pins, hashes included', async () => {
    await expect(bundleContent(bundle)).toMatchFileSnapshot(`${SNAPSHOTS}${CONTENT_SNAPSHOT}`);
  });
});

/*
 * Item 3 (ruling): deprecated keys stay in the published bundle. The same three releases,
 * with one key stored `deprecated: true` throughout, must download as exactly the committed file:
 * the key is in every locale with its values, and nothing else about the bundle moves.
 */
describe('a deprecated key in a real publish', () => {
  const targets = ['en', ...COBALT_PROJECT.locales];
  // A key with text in every locale at v3, so "it ships" is checked in all six files.
  const retired = cobaltKeys(3).find((key) =>
    targets.every((locale) => (key.translations[locale] ?? '') !== ''),
  );
  let bundle: PublishedBundle;

  beforeAll(async () => {
    assertEmulated();
    if (retired === undefined) throw new Error('the fixture has no key with text in every locale');
    bundle = await publishCobalt('contract-deprecated', retired.name);
  });

  it('still ships, with its value in every locale', () => {
    expect(retired).toBeDefined();
    expect(bundle.manifest.version).toBe(3);
    for (const locale of targets) {
      expect(bundle.locales[locale]?.strings[retired?.name ?? '']).toBe(
        retired?.translations[locale],
      );
    }
  });

  it('is byte-for-byte the committed content: deprecating a key changes nothing an app sees', async () => {
    await expect(bundleContent(bundle)).toMatchFileSnapshot(`${SNAPSHOTS}${CONTENT_SNAPSHOT}`);
  });
});
