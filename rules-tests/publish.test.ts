/**
 * Publish and rollback, end to end, against the Firestore and Storage
 * emulators.
 *
 * WHAT THIS SUITE PROVES: that the bytes land where `bundle.ts` says they do
 * with the cache headers it specifies, that the manifest names them, that the
 * release document and the draft flags follow, that a rollback copies an old
 * release forward without touching the directory it copied from, that a rollback
 * re-marks exactly the keys the restored bundle no longer agrees with -- and
 * nothing else -- that a publish which dies mid-run leaves the manifest naming
 * the PREVIOUS version, and that a shipped app -- signed in to nothing -- can
 * read what was published while nobody can overwrite it.
 *
 * WHAT IT CANNOT PROVE, and this matters as much:
 *
 *   - IMMUTABILITY OF A VERSION DIRECTORY. `store.ts` writes every locale file
 *     with `ifGenerationMatch: 0`, and the Storage EMULATOR IGNORES IT --
 *     measured 2026-09-10: a second `save` to an existing path with that
 *     precondition was accepted and the body changed. So there is no test below
 *     asserting that a second write to an existing version directory is
 *     refused. Such a test would pass for the wrong reason, or fail for the
 *     wrong reason, and either way it would be measuring the emulator rather
 *     than the design. What IS tested is the half the emulator implements
 *     faithfully: that a publish never CHOOSES an occupied version directory.
 *   - THE 500-WRITE BATCH LIMIT. The emulator accepts 501. The chunking is
 *     measured as arithmetic in `functions/test/publish/versions.test.ts`. What
 *     the emulator CAN show is that a run which crosses the boundary applies
 *     every one of its writes rather than losing the tail of a chunk, and the
 *     501-key rollback below asserts exactly that and nothing stronger.
 *   - A COMPOSITE INDEX. The emulator serves index-free. The one aggregate this
 *     lane runs is a single `where` with no `orderBy`, which needs no index.
 */

import { createHash } from 'node:crypto';
import { assertFails, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BUNDLE_CACHE_CONTROL,
  MANIFEST_CACHE_CONTROL,
  MANIFEST_CACHE_CONTROL as MANIFEST_CACHE,
  NEVER_PUBLISHED_VERSION,
  releaseDocId,
  type BundleManifest,
  type LocaleBundle,
  type ReleaseDoc,
} from '@locapush/shared';
import { publishProject } from '../functions/src/publish/publish';
import { rollbackProject } from '../functions/src/publish/rollback';
import { assertProjectMember } from '../functions/src/publish/membership';
import { isPublishError } from '../functions/src/publish/errors';
import type { PublishDeps } from '../functions/src/publish/publish';
import {
  adminBucket,
  adminDb,
  assertEmulated,
  bucketFailingAfter,
  listObjects,
  objectMetadata,
  readObject,
  seedKeys,
  seedProject,
  testProjectId,
  updateKeys,
  type SeededProject,
} from './publish-harness';
import { createTestEnvironment, MEMBER, storageAnonymous, storageAs, upload } from './test-env';

const PUBLISHER = 'publisher-uid';
const AT = new Date('2026-09-10T09:00:00.000Z');

function deps(overrides: Partial<PublishDeps> = {}): PublishDeps {
  return { db: adminDb(), bucket: adminBucket(), now: () => AT, ...overrides };
}

async function manifestOf(projectId: string): Promise<BundleManifest> {
  return JSON.parse(await readObject(`bundles/${projectId}/manifest.json`)) as BundleManifest;
}

async function bundleOf(projectId: string, version: number, locale: string): Promise<LocaleBundle> {
  return JSON.parse(
    await readObject(`bundles/${projectId}/${String(version)}/${locale}.json`),
  ) as LocaleBundle;
}

async function releaseOf(projectId: string, version: number): Promise<ReleaseDoc | undefined> {
  const snapshot = await adminDb()
    .doc(`projects/${projectId}/releases/${releaseDocId(version)}`)
    .get();
  return snapshot.data() as ReleaseDoc | undefined;
}

async function projectOf(projectId: string): Promise<Record<string, unknown>> {
  const snapshot = await adminDb().doc(`projects/${projectId}`).get();
  return snapshot.data() ?? {};
}

async function dirtyKeyNames(projectId: string): Promise<string[]> {
  const snapshot = await adminDb()
    .collection(`projects/${projectId}/keys`)
    .where('dirty', '==', true)
    .get();
  return snapshot.docs.map((doc) => doc.id).sort();
}

/**
 * The panel's "23 unpublished changes", run as the panel runs it.
 *
 * The same single-`where` `count()` aggregate `recordRelease` restates
 * `draftDirty` from, so a test that reads a different number than the boolean
 * describes would be reading a real disagreement rather than a test artefact.
 */
async function dirtyKeyCount(projectId: string): Promise<number> {
  const aggregate = await adminDb()
    .collection(`projects/${projectId}/keys`)
    .where('dirty', '==', true)
    .count()
    .get();
  return aggregate.data().count;
}

/** Every object under a version directory, with its bytes, so "untouched" is measurable. */
async function directorySnapshot(
  projectId: string,
  version: number,
): Promise<Record<string, string>> {
  const prefix = `bundles/${projectId}/${String(version)}/`;
  const names = await listObjects(prefix);
  const entries = await Promise.all(names.map(async (name) => [name, await readObject(name)]));
  return Object.fromEntries(entries) as Record<string, string>;
}

async function refusal(action: () => Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await action();
  } catch (error) {
    if (!isPublishError(error)) throw error;
    return { code: error.code, message: error.message };
  }
  throw new Error('Expected a refusal, but the call succeeded.');
}

beforeAll(() => {
  assertEmulated();
});

/* -------------------------------------------------------------------------- */
/* Publishing                                                                 */
/* -------------------------------------------------------------------------- */

describe('publish', () => {
  let project: SeededProject;

  beforeAll(async () => {
    project = await seedProject({
      projectId: testProjectId('first'),
      sourceLocale: 'en',
      locales: ['tr', 'ar'],
      rtlLocales: ['ar'],
      memberUid: PUBLISHER,
    });
    await seedKeys(project, [
      {
        name: 'app.home.title',
        sourceText: 'Home',
        translations: { tr: 'Ana sayfa', ar: 'الرئيسية' },
        status: { tr: 'reviewed', ar: 'machine' },
      },
      {
        // `tr` is left as the hole `createKeyState` made it, so this is the key
        // that must be ABSENT from tr.json.
        name: 'app.home.subtitle',
        sourceText: 'Welcome back',
        translations: { ar: 'مرحبا' },
        status: { ar: 'reviewed' },
      },
    ]);
  });

  it('writes one file per locale under the version directory, plus a manifest', async () => {
    const outcome = await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });

    expect(outcome.version).toBe(1);
    expect(await listObjects(`bundles/${project.projectId}/`)).toEqual([
      `bundles/${project.projectId}/1/ar.json`,
      `bundles/${project.projectId}/1/en.json`,
      `bundles/${project.projectId}/1/tr.json`,
      `bundles/${project.projectId}/manifest.json`,
    ]);
  });

  it('omits a key whose target string is empty, so the app falls back instead of showing a blank', async () => {
    const turkish = await bundleOf(project.projectId, 1, 'tr');
    expect(Object.keys(turkish.strings)).toEqual(['app.home.title']);
    // The same key IS present in the locales that have it, which is what makes
    // the absence above a rule and not an empty bundle.
    const english = await bundleOf(project.projectId, 1, 'en');
    expect(Object.keys(english.strings).sort()).toEqual(['app.home.subtitle', 'app.home.title']);
    expect((await bundleOf(project.projectId, 1, 'ar')).strings['app.home.subtitle']).toBe('مرحبا');
  });

  it('stamps each file with its direction, and with NO version', async () => {
    const arabic = await bundleOf(project.projectId, 1, 'ar');
    expect(arabic.dir).toBe('rtl');
    expect((await bundleOf(project.projectId, 1, 'tr')).dir).toBe('ltr');

    // The version is in the path and in the manifest, and a third copy inside
    // the body is what made the manifest's hash useless for change detection
    // (`bundle.ts`). Asserted on the OBJECT AS STORED, not on the builder's
    // output: this is the thing a shipped app parses.
    const stored = JSON.parse(await readObject(`bundles/${project.projectId}/1/ar.json`)) as Record<
      string,
      unknown
    >;
    expect(Object.keys(stored)).toEqual(['locale', 'dir', 'strings']);
    expect('v' in stored).toBe(false);
  });

  it('writes a manifest whose hash and bytes describe the files that are actually there', async () => {
    const manifest = await manifestOf(project.projectId);
    expect(manifest.version).toBe(1);
    expect(manifest.sourceLocale).toBe('en');
    expect(manifest.publishedAt).toBe(AT.toISOString());
    expect(Object.keys(manifest.locales).sort()).toEqual(['ar', 'en', 'tr']);

    for (const [locale, entry] of Object.entries(manifest.locales)) {
      const body = await readObject(`bundles/${project.projectId}/${entry.path}`);
      expect(entry.path, locale).toBe(`1/${locale}.json`);
      expect(entry.hash, locale).toBe(
        createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 8),
      );
      expect(entry.bytes, locale).toBe(Buffer.byteLength(body, 'utf8'));
    }
  });

  it('gives the manifest and the locale files DIFFERENT cache lifetimes', async () => {
    // The reason `bundle.ts` declares two constants: the manifest is polled and
    // must go stale in a minute, a versioned locale file never changes and is
    // cached for a year. Publishing them with the same header would either make
    // every release invisible for a year or make every launch re-download 55
    // files.
    expect((await objectMetadata(`bundles/${project.projectId}/1/tr.json`)).cacheControl).toBe(
      BUNDLE_CACHE_CONTROL,
    );
    expect((await objectMetadata(`bundles/${project.projectId}/manifest.json`)).cacheControl).toBe(
      MANIFEST_CACHE_CONTROL,
    );
    expect(MANIFEST_CACHE).not.toBe(BUNDLE_CACHE_CONTROL);
  });

  it('records the release, with the coverage snapshot the projects list reads', async () => {
    const release = await releaseOf(project.projectId, 1);
    expect(release?.version).toBe(1);
    expect(release?.publishedBy).toBe(PUBLISHER);
    expect(release?.keyCount).toBe(2);
    expect(release?.locales).toEqual(['en', 'tr', 'ar']);
    expect(release?.diff).toEqual({ added: 2, changed: 0, removed: 0 });
    expect(release?.rolledBackTo).toBeUndefined();
    // Two keys; `tr` carries one reviewed and one hole, `ar` carries one machine
    // and one reviewed. The source locale is never one of the things measured.
    expect(release?.coverage).toEqual({
      tr: { reviewed: 1, machine: 0, outdated: 0, empty: 1, total: 2 },
      ar: { reviewed: 1, machine: 1, outdated: 0, empty: 0, total: 2 },
    });
  });

  it('clears the draft flags for exactly what it published', async () => {
    expect(await dirtyKeyNames(project.projectId)).toEqual([]);
    const document = await projectOf(project.projectId);
    expect(document.publishedVersion).toBe(1);
    expect(document.draftDirty).toBe(false);
  });

  it('publishes the next edit as a NEW version and leaves the old directory alone', async () => {
    const before = await directorySnapshot(project.projectId, 1);

    await adminDb()
      .doc(`projects/${project.projectId}/keys/app.home.title`)
      .update({ 'translations.tr': 'Ana ekran', dirty: true });
    await adminDb().doc(`projects/${project.projectId}`).update({ draftDirty: true });

    const outcome = await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });

    expect(outcome.version).toBe(2);
    expect(outcome.diff).toEqual({ added: 0, changed: 1, removed: 0 });
    expect((await bundleOf(project.projectId, 2, 'tr')).strings['app.home.title']).toBe(
      'Ana ekran',
    );
    expect((await manifestOf(project.projectId)).version).toBe(2);
    expect(await dirtyKeyNames(project.projectId)).toEqual([]);

    // v1 is still exactly what it was: not repointed, not rewritten, not deleted.
    expect(await directorySnapshot(project.projectId, 1)).toEqual(before);
    expect((await bundleOf(project.projectId, 1, 'tr')).strings['app.home.title']).toBe(
      'Ana sayfa',
    );
  });
});

/* -------------------------------------------------------------------------- */
/* The manifest hash is a CONTENT hash                                        */
/* -------------------------------------------------------------------------- */

describe('two publishes of a project where one locale changed', () => {
  /**
   * THE PROPERTY THE WHOLE FORMAT CHANGE EXISTS FOR, measured end to end.
   *
   * `bundle.ts` documents `hash` as "for change detection", and until the
   * version left the body it could not be used for it: the version is part of
   * the serialised bytes, so identical Turkish hashed `5e61837c` at v12 and
   * `6158c4c0` at v13 and every publish invalidated every locale a client held.
   * With `v` gone the hash depends on the content alone, so an UNTOUCHED locale
   * keeps its hash across a publish and a client can carry it forward.
   *
   * This is deliberately not asserted against the builder's output. It is read
   * out of the two manifests the emulator actually holds, after two real
   * publishes -- which is the artefact the SDK reads and the only place the
   * claim is worth anything. The reader lane's carry-forward optimisation rests
   * on exactly this test.
   *
   * WHAT IT WOULD ALSO PASS UNDER: nothing about hashing is emulator-dependent
   * -- `hashBundleBody` is `node:crypto` over bytes this process produced, and
   * the Storage emulator's four known permissions (`DEPLOY.md`) are all about
   * writes being accepted, not about what the bytes are. The thing that makes
   * this measurable rather than tautological is the CONTROL below: the locale
   * that DID change must move, or an implementation that hashed a constant
   * would pass.
   */
  let project: SeededProject;
  let first: BundleManifest;
  let second: BundleManifest;

  beforeAll(async () => {
    project = await seedProject({
      projectId: testProjectId('content-hash'),
      sourceLocale: 'en',
      locales: ['tr', 'ar'],
      rtlLocales: ['ar'],
      memberUid: PUBLISHER,
    });
    await seedKeys(project, [
      {
        name: 'app.greeting',
        sourceText: 'Hello',
        translations: { tr: 'Merhaba', ar: 'مرحبا' },
        status: { tr: 'reviewed', ar: 'reviewed' },
      },
    ]);

    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
    first = await manifestOf(project.projectId);

    // ONE string, in ONE locale. `en` and `ar` are not touched at all.
    await adminDb()
      .doc(`projects/${project.projectId}/keys/app.greeting`)
      .update({ 'translations.tr': 'Selam', dirty: true });
    await adminDb().doc(`projects/${project.projectId}`).update({ draftDirty: true });

    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
    second = await manifestOf(project.projectId);
  });

  it('gives an untouched locale the SAME hash at the new version', async () => {
    expect(first.version).toBe(1);
    expect(second.version).toBe(2);

    for (const locale of ['en', 'ar']) {
      expect(second.locales[locale]?.hash, locale).toBe(first.locales[locale]?.hash);
      // The bytes agree too, which is what makes the hash equality a real
      // statement about content rather than a hash collision or a copied field.
      expect(await readObject(`bundles/${project.projectId}/2/${locale}.json`), locale).toBe(
        await readObject(`bundles/${project.projectId}/1/${locale}.json`),
      );
      // Same hash, DIFFERENT path: the version still moved, it just no longer
      // leaks into the body. This is the pair of assertions that fails if `v`
      // ever comes back.
      expect(second.locales[locale]?.path, locale).toBe(`2/${locale}.json`);
      expect(first.locales[locale]?.path, locale).toBe(`1/${locale}.json`);
    }
  });

  it('gives the locale that CHANGED a different hash — the control', async () => {
    // Without this the test above would pass for an implementation that hashed
    // a constant, or that hashed only the locale code.
    expect(second.locales.tr?.hash).not.toBe(first.locales.tr?.hash);
    expect((await bundleOf(project.projectId, 2, 'tr')).strings['app.greeting']).toBe('Selam');
    expect((await bundleOf(project.projectId, 1, 'tr')).strings['app.greeting']).toBe('Merhaba');
    // And the three locales do not simply share one hash, which would satisfy
    // the equality above for the wrong reason.
    expect(new Set(Object.values(second.locales).map((entry) => entry.hash)).size).toBe(3);
  });

  it('still describes the files it named: the hash matches the bytes at BOTH versions', async () => {
    for (const [version, manifest] of [
      [1, first],
      [2, second],
    ] as const) {
      for (const [locale, entry] of Object.entries(manifest.locales)) {
        const body = await readObject(`bundles/${project.projectId}/${entry.path}`);
        expect(entry.hash, `v${String(version)} ${locale}`).toBe(
          createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 8),
        );
      }
    }
  });
});

/* -------------------------------------------------------------------------- */
/* The ordering invariant                                                     */
/* -------------------------------------------------------------------------- */

describe('a publish that dies between the locale files and the manifest', () => {
  let project: SeededProject;
  const locales = ['tr', 'de', 'fr', 'es', 'it'];

  beforeAll(async () => {
    project = await seedProject({
      projectId: testProjectId('crash'),
      sourceLocale: 'en',
      locales,
      memberUid: PUBLISHER,
    });
    // EVERY TARGET CARRIES A STRING, and that is load-bearing for this test rather than fixture
    // decoration: since rule 3 a locale nothing is translated into is not written at all, so keys
    // with a source string alone would make this project publish ONE file and there would be no
    // mid-run to die in. With these translations the run writes six.
    const translated = Object.fromEntries(locales.map((locale) => [locale, `text-${locale}`]));
    const reviewed = Object.fromEntries(locales.map((locale) => [locale, 'reviewed' as const]));
    await seedKeys(project, [
      { name: 'app.a', sourceText: 'A', translations: translated, status: reviewed },
      { name: 'app.b', sourceText: 'B', translations: translated, status: reviewed },
    ]);
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
  });

  it('leaves the manifest naming the PREVIOUS version, byte for byte', async () => {
    const manifestBefore = await readObject(`bundles/${project.projectId}/manifest.json`);
    const versionOneBefore = await directorySnapshot(project.projectId, 1);

    await adminDb()
      .doc(`projects/${project.projectId}/keys/app.a`)
      .update({ 'translations.tr': 'A-tr', 'status.tr': 'reviewed', dirty: true });
    await adminDb().doc(`projects/${project.projectId}`).update({ draftDirty: true });

    // Two locale files land for real; the third upload dies. Six locales are in
    // play (source plus five targets), so this is genuinely mid-run.
    await expect(
      publishProject(deps({ bucket: bucketFailingAfter(2) }), {
        projectId: project.projectId,
        uid: PUBLISHER,
      }),
    ).rejects.toThrow(/ECONNRESET/);

    // The claim: the manifest is untouched.
    expect(await readObject(`bundles/${project.projectId}/manifest.json`)).toBe(manifestBefore);
    expect((await manifestOf(project.projectId)).version).toBe(1);

    // And the run really did die in the middle -- some files landed, not all --
    // so the assertion above is about ORDER and not about a publish that never
    // started.
    const orphan = await listObjects(`bundles/${project.projectId}/2/`);
    expect(orphan.length).toBeGreaterThan(0);
    expect(orphan.length).toBeLessThan(locales.length + 1);

    // Nothing downstream of the manifest happened either.
    expect(await releaseOf(project.projectId, 2)).toBeUndefined();
    const document = await projectOf(project.projectId);
    expect(document.publishedVersion).toBe(1);
    expect(document.draftDirty).toBe(true);
    expect(await dirtyKeyNames(project.projectId)).toEqual(['app.a']);

    // v1 is what every installed app still reads, and it is intact.
    expect(await directorySnapshot(project.projectId, 1)).toEqual(versionOneBefore);
  });

  it('re-runs cleanly at the NEXT version, stepping over the orphan directory', async () => {
    const orphanBefore = await directorySnapshot(project.projectId, 2);
    expect(Object.keys(orphanBefore).length).toBeGreaterThan(0);

    const outcome = await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });

    // v2 is occupied by the dead run, so the live release is v3. A gap in the
    // sequence is the price of never writing into a directory twice.
    expect(outcome.version).toBe(3);
    expect(await listObjects(`bundles/${project.projectId}/3/`)).toHaveLength(locales.length + 1);
    expect((await manifestOf(project.projectId)).version).toBe(3);
    expect((await releaseOf(project.projectId, 3))?.version).toBe(3);
    expect((await projectOf(project.projectId)).publishedVersion).toBe(3);
    expect(await dirtyKeyNames(project.projectId)).toEqual([]);
    expect((await bundleOf(project.projectId, 3, 'tr')).strings['app.a']).toBe('A-tr');

    // The orphan is left exactly as the dead run left it. Nothing reads it and
    // nothing deletes it.
    expect(await directorySnapshot(project.projectId, 2)).toEqual(orphanBefore);
    expect(await releaseOf(project.projectId, 2)).toBeUndefined();
  });
});

/* -------------------------------------------------------------------------- */
/* Rollback                                                                   */
/* -------------------------------------------------------------------------- */

describe('rollback', () => {
  let project: SeededProject;
  let versionOne: Record<string, string>;
  let versionTwo: Record<string, string>;

  beforeAll(async () => {
    project = await seedProject({
      projectId: testProjectId('rollback'),
      sourceLocale: 'en',
      locales: ['tr'],
      memberUid: PUBLISHER,
    });
    await seedKeys(project, [
      {
        name: 'app.greeting',
        sourceText: 'Hello',
        translations: { tr: 'Merhaba' },
        status: { tr: 'reviewed' },
      },
    ]);
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });

    await adminDb()
      .doc(`projects/${project.projectId}/keys/app.greeting`)
      .update({ 'translations.tr': 'BOZUK ÇEVİRİ', dirty: true });
    await adminDb().doc(`projects/${project.projectId}`).update({ draftDirty: true });
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });

    versionOne = await directorySnapshot(project.projectId, 1);
    versionTwo = await directorySnapshot(project.projectId, 2);
  });

  it('copies the old content FORWARD into a new version rather than repointing at the old one', async () => {
    const outcome = await rollbackProject(deps(), {
      projectId: project.projectId,
      toVersion: 1,
      uid: PUBLISHER,
      note: 'bad Turkish copy',
    });

    expect(outcome.version).toBe(3);
    expect(outcome.rolledBackTo).toBe(1);

    // The manifest moves FORWARD. An SDK only applies a manifest whose version
    // is newer than the one it holds, so a manifest saying v1 would be ignored
    // by exactly the apps carrying the bad release.
    const manifest = await manifestOf(project.projectId);
    expect(manifest.version).toBe(3);
    expect(manifest.locales.tr?.path).toBe('3/tr.json');

    // The content is v1's -- and now that a locale file carries nothing that
    // depends on the version it is stored under, "v1's content" is the whole
    // file: `3/tr.json` is BYTE-FOR-BYTE `1/tr.json`. Asserted whole, on the
    // stored bytes, rather than by comparing everything after a version prefix.
    expect(await readObject(`bundles/${project.projectId}/3/tr.json`)).toBe(
      versionOne[`bundles/${project.projectId}/1/tr.json`],
    );
    expect((await bundleOf(project.projectId, 3, 'tr')).strings['app.greeting']).toBe('Merhaba');
    // The whole directory, not just Turkish: every locale v1 held came forward
    // unchanged. `directorySnapshot` is keyed by object name, so the two are
    // compared after re-keying v3's entries onto v1's paths.
    expect(await directorySnapshot(project.projectId, 3)).toEqual(
      Object.fromEntries(
        Object.entries(versionOne).map(([name, body]) => [name.replace(`/1/`, `/3/`), body]),
      ),
    );
    // A control, so the comparison above is not two empty objects agreeing:
    // v2's Turkish really is different, and a rollback to v2 would not pass it.
    expect(versionOne[`bundles/${project.projectId}/1/tr.json`]).not.toBe(
      versionTwo[`bundles/${project.projectId}/2/tr.json`],
    );
  });

  it('records the new release with rolledBackTo and the restored release’s own numbers', async () => {
    const release = await releaseOf(project.projectId, 3);
    const restored = await releaseOf(project.projectId, 1);

    expect(release?.rolledBackTo).toBe(1);
    expect(release?.note).toBe('bad Turkish copy');
    expect(release?.publishedBy).toBe(PUBLISHER);
    // Copied from v1, not measured from today's draft: this release's bytes are
    // v1's bytes, and a bundle cannot say how much of it a human reviewed.
    expect(release?.keyCount).toBe(restored?.keyCount);
    expect(release?.coverage).toEqual(restored?.coverage);
    // The diff still describes what the apps experience: v2 -> v3.
    expect(release?.diff).toEqual({ added: 0, changed: 1, removed: 0 });
    expect((await projectOf(project.projectId)).publishedVersion).toBe(3);
  });

  it('leaves every earlier version directory exactly as it was', async () => {
    expect(await directorySnapshot(project.projectId, 1)).toEqual(versionOne);
    expect(await directorySnapshot(project.projectId, 2)).toEqual(versionTwo);
    expect((await releaseOf(project.projectId, 1))?.version).toBe(1);
    expect((await releaseOf(project.projectId, 2))?.version).toBe(2);
  });

  it('CLEARS a stale flag on a key that matches the release it restored', async () => {
    // The reversal, against real Firestore. The key holds exactly what v2
    // shipped, so after a rollback to v2 the app serves that key's current
    // copy -- there is nothing about it left to publish, and the flag is wrong.
    //
    // It used to stand, on the grounds that `tags`, `type` and `placeholders`
    // also set `dirty` and are invisible to a bundle comparison. That premise
    // came from a stale line in `docs/backlog.md`; measured 2026-09-10, no
    // metadata path dirties anything. `dirty` means exactly "content differs
    // from the published bundle", so a rollback recomputes it and a stale
    // `true` would make the panel demand a publish that ships no new bytes.
    await adminDb().doc(`projects/${project.projectId}/keys/app.greeting`).update({ dirty: true });
    const outcome = await rollbackProject(deps(), {
      projectId: project.projectId,
      toVersion: 2,
      uid: PUBLISHER,
    });
    expect(outcome.markedDirtyKeys).toBe(0);
    expect(outcome.clearedDirtyKeys).toBe(1);
    expect(await dirtyKeyNames(project.projectId)).toEqual([]);
    // `draftDirty` follows, restated from the live count rather than assumed --
    // which is what makes the panel say "everything is published" truthfully.
    expect((await projectOf(project.projectId)).draftDirty).toBe(false);
  });

  it('refuses a version that is not older than the one that is live', async () => {
    const published = (await projectOf(project.projectId)).publishedVersion as number;
    const error = await refusal(() =>
      rollbackProject(deps(), {
        projectId: project.projectId,
        toVersion: published,
        uid: PUBLISHER,
      }),
    );
    expect(error.code).toBe('failed-precondition');
  });

  it('refuses a version that was never released', async () => {
    const error = await refusal(() =>
      rollbackProject(deps(), { projectId: project.projectId, toVersion: 999, uid: PUBLISHER }),
    );
    // 999 is not older than what is live, so the ordering check speaks first --
    // which is the point: neither refusal ever writes anything.
    expect(error.code).toBe('failed-precondition');
  });

  it('refuses a rollback to a version whose release document is missing', async () => {
    const orphaned = await seedProject({
      projectId: testProjectId('no-release'),
      locales: ['tr'],
      memberUid: PUBLISHER,
    });
    await seedKeys(orphaned, [{ name: 'app.a', sourceText: 'A' }]);
    await publishProject(deps(), { projectId: orphaned.projectId, uid: PUBLISHER });
    await publishProject(deps(), { projectId: orphaned.projectId, uid: PUBLISHER });
    await adminDb()
      .doc(`projects/${orphaned.projectId}/releases/${releaseDocId(1)}`)
      .delete();

    const error = await refusal(() =>
      rollbackProject(deps(), { projectId: orphaned.projectId, toVersion: 1, uid: PUBLISHER }),
    );
    expect(error.code).toBe('not-found');
    expect((await manifestOf(orphaned.projectId)).version).toBe(2);
  });
});

/* -------------------------------------------------------------------------- */
/* What a rollback leaves unpublished                                          */
/* -------------------------------------------------------------------------- */

/**
 * The product owner, 2026-09-10, verbatim: "after a rollback to v11 the live
 * content is v11 while the keys in Firestore are at v12 state, so everything
 * that changed between them is unpublished again. Rollback must re-mark dirty
 * every key whose current content differs from the release it rolled back to,
 * and set draftDirty accordingly. Leaving the count at zero would tell the user
 * everything is published while the app is serving older copy."
 *
 * Every test here is against real Firestore documents and the real bundle bytes
 * a rollback just wrote, because the claim is about the relationship between the
 * two. The second test is the one that stops this from being "mark everything":
 * a green suite without it would pass for an implementation that flagged every
 * key of every project on every rollback.
 */
describe('what a rollback leaves unpublished', () => {
  /** A project published once, edited, published again -- the shape a rollback is for. */
  async function publishedTwice(
    slug: string,
    keys: Parameters<typeof seedKeys>[1],
    edit: (projectId: string) => Promise<void>,
  ): Promise<SeededProject> {
    const project = await seedProject({
      projectId: testProjectId(slug),
      sourceLocale: 'en',
      locales: ['tr'],
      memberUid: PUBLISHER,
    });
    await seedKeys(project, keys);
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
    await edit(project.projectId);
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
    // The precondition for every assertion below: v2 published the draft, so
    // there is nothing outstanding at the moment the rollback runs. Anything
    // dirty afterwards was put there by the rollback and by nothing else.
    expect(await dirtyKeyNames(project.projectId)).toEqual([]);
    expect((await projectOf(project.projectId)).draftDirty).toBe(false);
    return project;
  }

  it('re-marks the key whose copy the app has just been taken back past', async () => {
    const project = await publishedTwice(
      'redirty',
      [
        {
          name: 'app.greeting',
          sourceText: 'Hello',
          translations: { tr: 'Merhaba' },
          status: { tr: 'reviewed' },
        },
        {
          name: 'app.untouched',
          sourceText: 'Settings',
          translations: { tr: 'Ayarlar' },
          status: { tr: 'reviewed' },
        },
      ],
      async (projectId) => {
        await adminDb()
          .doc(`projects/${projectId}/keys/app.greeting`)
          .update({ 'translations.tr': 'Merhaba dünya', dirty: true });
        await adminDb().doc(`projects/${projectId}`).update({ draftDirty: true });
      },
    );

    const outcome = await rollbackProject(deps(), {
      projectId: project.projectId,
      toVersion: 1,
      uid: PUBLISHER,
    });

    // The app is now served `Merhaba` while Firestore holds `Merhaba dünya`.
    expect((await bundleOf(project.projectId, 3, 'tr')).strings['app.greeting']).toBe('Merhaba');
    expect(outcome.markedDirtyKeys).toBe(1);
    expect(outcome.clearedDirtyKeys).toBe(0);
    // Exactly the key that differs. `app.untouched` shipped the same string in
    // v1 and v2, so a rollback to v1 changes nothing about it.
    expect(await dirtyKeyNames(project.projectId)).toEqual(['app.greeting']);
    expect(await dirtyKeyCount(project.projectId)).toBe(1);
    expect((await projectOf(project.projectId)).draftDirty).toBe(true);
  });

  it('marks NOTHING when nothing was edited between the two releases', async () => {
    // The case that stops "mark everything" from passing this suite. v2 is a
    // byte-for-byte republish of v1, so rolling back to v1 changes what no app
    // renders and leaves the panel saying, correctly, that there is nothing to
    // publish.
    const project = await publishedTwice(
      'unchanged',
      [
        {
          name: 'app.greeting',
          sourceText: 'Hello',
          translations: { tr: 'Merhaba' },
          status: { tr: 'reviewed' },
        },
      ],
      async () => {
        await Promise.resolve();
      },
    );

    const outcome = await rollbackProject(deps(), {
      projectId: project.projectId,
      toVersion: 1,
      uid: PUBLISHER,
    });

    expect(outcome.markedDirtyKeys).toBe(0);
    expect(await dirtyKeyNames(project.projectId)).toEqual([]);
    expect(await dirtyKeyCount(project.projectId)).toBe(0);
    expect((await projectOf(project.projectId)).draftDirty).toBe(false);
  });

  it('clears the flag a MARK REVIEWED set, because the bundle bytes are identical', async () => {
    // A case neither branch of the product owner's ruling covered, pinned here
    // so the behaviour is recorded rather than incidental.
    //
    // A bundle carries strings, and `shipsString` only asks whether a status is
    // `empty` or a misplaced `source`. So `machine` -> `reviewed` ships
    // byte-identical files, and a recomputation that means "content differs
    // from the published bundle" clears the flag.
    //
    // WHETHER MARKING REVIEWED SHOULD DIRTY A KEY AT ALL IS NO LONGER OPEN.
    // Decided by the product owner 2026-09-11: it dirties a key only when the
    // string actually moved, which is the same question `writeKeyDetails`
    // already asked through `changesPublishedBundle`, and `writeMarkReviewed`
    // now asks it as `!sameTranslations(...)`. "Never dirty" was rejected for a
    // measured reason: `markReviewed` BLANKS a whitespace-only string and
    // re-types it `empty`, and an `empty` cell is dropped from its locale
    // bundle (`bundle-build.ts` rule 1) -- so that key starts falling back to
    // the source locale, which is a real change to what ships.
    //
    // THIS TEST IS UNCHANGED BY THAT, deliberately. Its subject is the
    // RECOMPUTATION, not who set the flag: a `dirty` that is wrong for the
    // content being restored can also have been set by an ordinary edit before
    // the rollback, or written by a build older than the ruling, and the
    // rollback has to clear it either way. `functions/test/publish/dirty.test.ts`
    // says the same thing about the same case at the unit level.
    //
    // What that costs is a `ReleaseDoc.coverage` snapshot a publish would have
    // recorded: coverage splits reviewed from machine, and that split is not
    // recoverable from a bundle. The statuses themselves are untouched in
    // Firestore and every in-project screen computes coverage live, so nothing
    // is lost except the historical snapshot.
    const project = await publishedTwice(
      'reviewed',
      [
        {
          name: 'app.greeting',
          sourceText: 'Hello',
          translations: { tr: 'Merhaba' },
          status: { tr: 'machine' },
        },
      ],
      async () => {
        await Promise.resolve();
      },
    );

    // Exactly what "mark reviewed" writes: the status moves, the string does not.
    await adminDb()
      .doc(`projects/${project.projectId}/keys/app.greeting`)
      .update({ 'status.tr': 'reviewed', dirty: true });
    await adminDb().doc(`projects/${project.projectId}`).update({ draftDirty: true });

    const outcome = await rollbackProject(deps(), {
      projectId: project.projectId,
      toVersion: 1,
      uid: PUBLISHER,
    });

    // The proof that no byte moved: the rolled-back bundle carries the same
    // string the draft holds, so there is genuinely nothing to publish.
    expect((await bundleOf(project.projectId, 3, 'tr')).strings['app.greeting']).toBe('Merhaba');
    expect(outcome.clearedDirtyKeys).toBe(1);
    expect(outcome.markedDirtyKeys).toBe(0);
    expect(await dirtyKeyNames(project.projectId)).toEqual([]);
    expect((await projectOf(project.projectId)).draftDirty).toBe(false);
    // The status itself is untouched -- only the publish flag was recomputed.
    const key = await adminDb().doc(`projects/${project.projectId}/keys/app.greeting`).get();
    expect((key.data() as { status: Record<string, string> }).status.tr).toBe('reviewed');
  });

  it('copies bytes it could not have re-serialised, which is what makes it a COPY', async () => {
    // WHY THIS TEST EXISTS, and it is worth stating plainly because the obvious
    // version of it cannot fail. "The rolled-forward file is byte-identical to
    // the file it came from" is true of a byte copy AND of a faithful
    // re-serialisation, because the file being copied was produced by this very
    // serialiser: parsing `{locale, dir, strings}` and stringifying it again
    // reproduces the original bytes exactly. Measured -- replacing the copy in
    // `copyForward` with `JSON.stringify({ locale, dir, strings })` leaves every
    // other assertion in this repo GREEN, including the over-the-air suite's
    // byte-for-byte one.
    //
    // So the subject here is a stored file that today's serialiser would NOT
    // reproduce: same content, different bytes. That is not a hypothetical --
    // it is any bundle written by a different build of the publisher, or edited
    // in the Cloud Console. A rollback must ship what is stored, not what this
    // build would have written, because the second one silently changes what an
    // app receives while every hash in the manifest still agrees with itself.
    const project = await publishedTwice(
      'verbatim',
      [
        {
          name: 'app.greeting',
          sourceText: 'Hello',
          translations: { tr: 'Merhaba' },
          status: { tr: 'reviewed' },
        },
      ],
      async (projectId) => {
        await adminDb()
          .doc(`projects/${projectId}/keys/app.greeting`)
          .update({ 'translations.tr': 'BOZUK ÇEVİRİ', dirty: true });
        await adminDb().doc(`projects/${projectId}`).update({ draftDirty: true });
      },
    );

    // Indented, fields in a different order, and carrying a field this build
    // does not write. All three survive a byte copy and none survives a
    // re-serialisation, and all three are shapes a real stored file can have.
    const stored = `${JSON.stringify(
      { dir: 'ltr', locale: 'tr', strings: { 'app.greeting': 'Merhaba' }, writtenBy: 'v0.9' },
      null,
      2,
    )}\n`;
    await adminBucket()
      .file(`bundles/${project.projectId}/1/tr.json`)
      .save(stored, { resumable: false, contentType: 'application/json; charset=utf-8' });
    // The control that makes the assertion below measurable: these bytes really
    // are NOT what this build produces for this content, so a rollback that
    // re-serialised would be caught.
    expect(stored).not.toBe(
      JSON.stringify({ locale: 'tr', dir: 'ltr', strings: { 'app.greeting': 'Merhaba' } }),
    );

    await rollbackProject(deps(), {
      projectId: project.projectId,
      toVersion: 1,
      uid: PUBLISHER,
    });

    // Verbatim, including the indentation, the field order, the trailing
    // newline and the field this build has never heard of.
    expect(await readObject(`bundles/${project.projectId}/3/tr.json`)).toBe(stored);
    // And the manifest describes what was actually written, so a client that
    // verifies its download still agrees. The hash is v1's hash for v1's bytes
    // -- the carry-forward the content hash exists for.
    const manifest = await manifestOf(project.projectId);
    expect(manifest.locales.tr?.hash).toBe(
      createHash('sha256').update(stored, 'utf8').digest('hex').slice(0, 8),
    );
    expect(manifest.locales.tr?.bytes).toBe(Buffer.byteLength(stored, 'utf8'));
    // `dir` was read OUT of those bytes rather than recomputed from the project.
    expect(manifest.locales.tr?.dir).toBe('ltr');
  });

  it('marks a key that did not exist at the release being restored', async () => {
    const project = await seedProject({
      projectId: testProjectId('newkey'),
      sourceLocale: 'en',
      locales: ['tr'],
      memberUid: PUBLISHER,
    });
    await seedKeys(project, [
      {
        name: 'app.old',
        sourceText: 'Old',
        translations: { tr: 'Eski' },
        status: { tr: 'reviewed' },
      },
    ]);
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
    await seedKeys(project, [
      {
        name: 'app.old',
        sourceText: 'Old',
        translations: { tr: 'Eski' },
        status: { tr: 'reviewed' },
        dirty: false,
      },
      {
        name: 'app.fresh',
        sourceText: 'Fresh',
        translations: { tr: 'Yeni' },
        status: { tr: 'reviewed' },
      },
    ]);
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
    expect(await dirtyKeyNames(project.projectId)).toEqual([]);

    const outcome = await rollbackProject(deps(), {
      projectId: project.projectId,
      toVersion: 1,
      uid: PUBLISHER,
    });

    // v1's bundle has no `app.fresh` at all, so the key is unpublished content
    // again -- the app renders nothing for it until somebody publishes.
    expect((await bundleOf(project.projectId, 3, 'tr')).strings['app.fresh']).toBeUndefined();
    expect(outcome.markedDirtyKeys).toBe(1);
    expect(await dirtyKeyNames(project.projectId)).toEqual(['app.fresh']);
  });

  it('treats an empty cell and an omitted string as the same shipped state', async () => {
    // `bundle-build.ts` rule 1: an `empty` cell is left out of the locale file.
    // So a key that was empty at v1 and is empty now differs from nothing, even
    // though tr.json has never carried a line for it -- and a cell that has
    // GAINED text since v1 differs from something, because after the rollback
    // the app goes back to falling back.
    const project = await publishedTwice(
      'empties',
      [
        // `tr` left as the hole `createKeyState` made it, in v1 and still today.
        { name: 'app.blank', sourceText: 'Blank' },
        { name: 'app.filled', sourceText: 'Filled' },
      ],
      async (projectId) => {
        await adminDb()
          .doc(`projects/${projectId}/keys/app.filled`)
          .update({ 'translations.tr': 'Dolu', 'status.tr': 'reviewed', dirty: true });
        await adminDb().doc(`projects/${projectId}`).update({ draftDirty: true });
      },
    );

    // Neither key ships Turkish at v1, so under rule 3 v1 carries no `tr.json` AT ALL -- which is
    // the same shipped state an empty `strings` was, and the state the rollback compares against.
    expect(await listObjects(`bundles/${project.projectId}/1/`)).toEqual([
      `bundles/${project.projectId}/1/en.json`,
    ]);

    const outcome = await rollbackProject(deps(), {
      projectId: project.projectId,
      toVersion: 1,
      uid: PUBLISHER,
    });

    expect(outcome.markedDirtyKeys).toBe(1);
    expect(await dirtyKeyNames(project.projectId)).toEqual(['app.filled']);
    // The restored bundle carries neither key's Turkish -- it carries no Turkish file -- and only
    // one of them is a difference.
    expect(await listObjects(`bundles/${project.projectId}/3/`)).toEqual([
      `bundles/${project.projectId}/3/en.json`,
    ]);
  });

  it('does not mark a key whose DESCRIPTION or tags changed, because no bundle carries them', async () => {
    // `KeyDoc.dirty` in one sentence: dirty means something the published bundle
    // carries changed, and the bundle carries `locale`, `dir` and `strings`.
    // Widening the rule here would put keys into a count that only a
    // publish takes them out of, for a change no publish carries.
    const project = await publishedTwice(
      'metadata',
      [
        {
          name: 'app.edited',
          sourceText: 'Edited',
          translations: { tr: 'Düzenlendi' },
          status: { tr: 'reviewed' },
        },
        {
          name: 'app.described',
          sourceText: 'Described',
          translations: { tr: 'Açıklandı' },
          status: { tr: 'reviewed' },
        },
      ],
      async (projectId) => {
        await adminDb()
          .doc(`projects/${projectId}/keys/app.edited`)
          .update({ 'translations.tr': 'Değişti', dirty: true });
        // A description and a tag edit, exactly as A8 says they land: they move
        // `updatedAt` and they do NOT set `dirty`.
        await adminDb()
          .doc(`projects/${projectId}/keys/app.described`)
          .update({ description: 'Rewritten between v1 and v2', tags: ['ui'] });
        await adminDb().doc(`projects/${projectId}`).update({ draftDirty: true });
      },
    );

    const outcome = await rollbackProject(deps(), {
      projectId: project.projectId,
      toVersion: 1,
      uid: PUBLISHER,
    });

    expect(outcome.markedDirtyKeys).toBe(1);
    expect(await dirtyKeyNames(project.projectId)).toEqual(['app.edited']);
  });

  it('has no flag to write for a key deleted since the restored release, and can still reach zero', async () => {
    // The one case the count cannot represent. v1's bundle carries `app.gone`
    // and no document does, so after the rollback the live bundle really does
    // hold a string the draft has no key for -- and there is nowhere to put a
    // flag saying so. It is stated rather than hidden: the count is over keys
    // that EXIST, every one of them can be brought back into agreement, and the
    // next ordinary publish removes the orphaned string from the bundle.
    const project = await publishedTwice(
      'deleted',
      [
        {
          name: 'app.kept',
          sourceText: 'Kept',
          translations: { tr: 'Kaldı' },
          status: { tr: 'reviewed' },
        },
        {
          name: 'app.gone',
          sourceText: 'Gone',
          translations: { tr: 'Gitti' },
          status: { tr: 'reviewed' },
        },
      ],
      async (projectId) => {
        await adminDb().doc(`projects/${projectId}/keys/app.gone`).delete();
        await adminDb()
          .doc(`projects/${projectId}/keys/app.kept`)
          .update({ 'translations.tr': 'Hâlâ burada', dirty: true });
        await adminDb().doc(`projects/${projectId}`).update({ keyCount: 1, draftDirty: true });
      },
    );

    const outcome = await rollbackProject(deps(), {
      projectId: project.projectId,
      toVersion: 1,
      uid: PUBLISHER,
    });

    // The restored bundle carries the deleted key's string...
    expect((await bundleOf(project.projectId, 3, 'tr')).strings['app.gone']).toBe('Gitti');
    // ...and the count is 1, not 2, because there is no `app.gone` document.
    expect(outcome.markedDirtyKeys).toBe(1);
    expect(await dirtyKeyNames(project.projectId)).toEqual(['app.kept']);

    // Zero is still reachable: one ordinary publish clears the flag that exists
    // and drops the orphaned string from the bundle in the same release.
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
    expect(await dirtyKeyCount(project.projectId)).toBe(0);
    expect((await projectOf(project.projectId)).draftDirty).toBe(false);
    expect((await bundleOf(project.projectId, 4, 'tr')).strings['app.gone']).toBeUndefined();
  });

  it('applies every flag when the run crosses the 500-write batch boundary', async () => {
    // 501 keys, all of them differing from the release being restored, so the
    // chunking runs for real: 500 writes then 1. This does NOT prove the limit
    // -- the emulator would take all 501 in one batch and say nothing (see this
    // file's header) -- it proves that splitting the run does not lose the tail,
    // which is the failure a wrong chunk size would actually produce here.
    const names = Array.from({ length: 501 }, (_, index) => `bulk.k${String(index)}`);
    const project = await publishedTwice(
      'chunked',
      names.map((name) => ({
        name,
        sourceText: `Source ${name}`,
        translations: { tr: `v1 ${name}` },
        status: { tr: 'reviewed' as const },
      })),
      async (projectId) => {
        await updateKeys(projectId, names, { 'translations.tr': 'v2 metni', dirty: true });
        await adminDb().doc(`projects/${projectId}`).update({ draftDirty: true });
      },
    );

    const outcome = await rollbackProject(deps(), {
      projectId: project.projectId,
      toVersion: 1,
      uid: PUBLISHER,
    });

    expect(outcome.markedDirtyKeys).toBe(names.length);
    // Read back with the aggregate rather than the returned number: the claim is
    // that the writes LANDED, and the outcome is what the code believes it did.
    expect(await dirtyKeyCount(project.projectId)).toBe(names.length);
    expect((await projectOf(project.projectId)).draftDirty).toBe(true);
    // The very last id in the run, which is the one a chunk-boundary bug drops.
    const last = await adminDb()
      .doc(`projects/${project.projectId}/keys/${names[names.length - 1] ?? ''}`)
      .get();
    expect(last.get('dirty')).toBe(true);
  }, 120_000);
});

/* -------------------------------------------------------------------------- */
/* The callable's own access check                                            */
/* -------------------------------------------------------------------------- */

describe('membership, against real documents', () => {
  let project: SeededProject;

  beforeAll(async () => {
    project = await seedProject({
      projectId: testProjectId('members'),
      locales: ['tr'],
      memberUid: PUBLISHER,
      memberEmail: 'publisher@locapush.com',
    });
  });

  it("admits a member of the project's workspace", async () => {
    await expect(
      assertProjectMember(adminDb(), project.projectId, {
        uid: PUBLISHER,
        email: 'publisher@locapush.com',
        emailVerified: true,
      }),
    ).resolves.toBeDefined();
  });

  it('refuses an in-domain user who is not a member of THIS project', async () => {
    // This is the check `firestore.rules` cannot make for a callable: the Admin
    // SDK bypasses rules entirely, so without it any signed-in domain user could
    // publish any project.
    const error = await refusal(() =>
      assertProjectMember(adminDb(), project.projectId, {
        uid: 'stranger-uid',
        email: 'stranger@locapush.com',
        emailVerified: true,
      }),
    );
    expect(error.code).toBe('permission-denied');
  });

  it('refuses a member of ANOTHER project', async () => {
    const other = await seedProject({
      projectId: testProjectId('other'),
      locales: ['tr'],
      memberUid: 'other-uid',
    });
    expect(other.projectId).not.toBe(project.projectId);
    const error = await refusal(() =>
      assertProjectMember(adminDb(), project.projectId, {
        uid: 'other-uid',
        email: 'other@locapush.com',
        emailVerified: true,
      }),
    );
    expect(error.code).toBe('permission-denied');
  });

  it('Item 1: refuses a caller whose only membership is the legacy project document', async () => {
    await adminDb()
      .doc(`projects/${project.projectId}/members/legacy-only-uid`)
      .set({ role: 'admin', email: 'legacy@locapush.com' });
    const error = await refusal(() =>
      assertProjectMember(adminDb(), project.projectId, {
        uid: 'legacy-only-uid',
        email: 'legacy@locapush.com',
        emailVerified: true,
      }),
    );
    expect(error.code).toBe('permission-denied');
  });

  it('publishes nothing for a project that does not exist', async () => {
    const missing = testProjectId('missing');
    const error = await refusal(() =>
      publishProject(deps(), { projectId: missing, uid: PUBLISHER }),
    );
    expect(error.code).toBe('not-found');
    expect(await listObjects(`bundles/${missing}/`)).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* storage.rules, over a bundle this code actually published                   */
/* -------------------------------------------------------------------------- */

/**
 * These rules are asserted over a tree `publishProject` really wrote, which is
 * a stronger claim than `storage.test.ts` can make over a hand-written file.
 *
 * Since the 2026-09-11 bucket move the claim is a deny: nothing published into
 * the DEFAULT bucket is client-readable. That costs the product nothing,
 * because an app does not read this bucket at all -- it reads
 * `__FIREBASE_PROJECT_ID__-bundles` over `storage.googleapis.com`, where permission is an
 * IAM binding and these rules are never consulted. That path is exercised end
 * to end in `bundle-over-the-air.test.ts`; nothing below should be read as
 * saying over-the-air delivery went dark.
 */
describe('storage.rules over a real published bundle', () => {
  let env: RulesTestEnvironment;
  let project: SeededProject;

  beforeAll(async () => {
    env = await createTestEnvironment();
    project = await seedProject({
      projectId: testProjectId('rules'),
      locales: ['tr'],
      memberUid: PUBLISHER,
    });
    await seedKeys(project, [
      {
        name: 'app.a',
        sourceText: 'A',
        translations: { tr: 'A-tr' },
        status: { tr: 'reviewed' },
      },
    ]);
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
  });

  afterAll(async () => {
    await env.cleanup();
  });

  it('lets NOBODY read what was just published out of this bucket, app or member', async () => {
    // FLIPPED 2026-09-11, and the flip is the point rather than a regression.
    // This used to assert the opposite -- a shipped app, signed in to nothing,
    // could read the manifest and a locale file -- because the default bucket
    // served the bundle tree under `bundles/** allow read: if true`. Bundles now
    // live in `__FIREBASE_PROJECT_ID__-bundles`, which is governed by IAM and never consults
    // `storage.rules`, so the default bucket's rules are deny-all and this is
    // what they mean over a tree `publishProject` really wrote.
    //
    // Both halves are asserted: an anonymous caller AND a signed-in member. The
    // anonymous half alone would still pass if somebody re-opened the bucket to
    // signed-in users.
    const anonymous = storageAnonymous(env);
    await assertFails(anonymous.ref(`bundles/${project.projectId}/manifest.json`).getMetadata());
    await assertFails(anonymous.ref(`bundles/${project.projectId}/1/tr.json`).getMetadata());
    await assertFails(
      storageAs(env, MEMBER).ref(`bundles/${project.projectId}/manifest.json`).getMetadata(),
    );
    await assertFails(
      storageAs(env, MEMBER).ref(`bundles/${project.projectId}/1/tr.json`).getMetadata(),
    );
    // The control, without which four refusals over an empty bucket would read
    // as a pass: the objects really are there, and really are what was
    // published. `bundleOf` goes through the Admin SDK, which bypasses rules.
    expect((await bundleOf(project.projectId, 1, 'tr')).strings['app.a']).toBe('A-tr');
  });

  it('lets nobody overwrite what was published, not even a signed-in member', async () => {
    const body = new TextEncoder().encode('{"tampered":true}');
    await assertFails(
      upload(storageAs(env, MEMBER), `bundles/${project.projectId}/1/tr.json`, body),
    );
    await assertFails(
      upload(storageAs(env, MEMBER), `bundles/${project.projectId}/manifest.json`, body),
    );
    await assertFails(
      storageAs(env, MEMBER).ref(`bundles/${project.projectId}/1/tr.json`).delete(),
    );
    // ...and the file is still the one that was published.
    expect((await bundleOf(project.projectId, 1, 'tr')).strings['app.a']).toBe('A-tr');
  });
});

/* -------------------------------------------------------------------------- */
/* A project that has never published                                          */
/* -------------------------------------------------------------------------- */

describe('the first release', () => {
  it('starts at v1 from NEVER_PUBLISHED_VERSION and counts everything as added', async () => {
    const project = await seedProject({
      projectId: testProjectId('virgin'),
      locales: ['tr'],
      memberUid: PUBLISHER,
    });
    expect((await projectOf(project.projectId)).publishedVersion).toBe(NEVER_PUBLISHED_VERSION);
    await seedKeys(project, [
      { name: 'app.a', sourceText: 'A' },
      { name: 'app.b', sourceText: 'B' },
    ]);

    const outcome = await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
    expect(outcome.version).toBe(1);
    expect(outcome.diff).toEqual({ added: 2, changed: 0, removed: 0 });
  });

  it('publishes an empty project as the SOURCE LOCALE ALONE, inventing nothing', async () => {
    // Rule 3's exemption, at the one place it decides anything: `tr` has nothing to serve and is
    // not written, `en` has nothing either and is written anyway, because every fallback chain
    // ends there and the manifest's `sourceLocale` must name an entry the manifest carries.
    const project = await seedProject({
      projectId: testProjectId('empty'),
      locales: ['tr'],
      memberUid: PUBLISHER,
    });
    const outcome = await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
    expect(outcome.keyCount).toBe(0);
    expect(outcome.diff).toEqual({ added: 0, changed: 0, removed: 0 });
    expect(outcome.locales).toEqual(['en']);
    expect(await listObjects(`bundles/${project.projectId}/`)).toEqual([
      `bundles/${project.projectId}/1/en.json`,
      `bundles/${project.projectId}/manifest.json`,
    ]);
    expect((await bundleOf(project.projectId, 1, 'en')).strings).toEqual({});
    expect(Object.keys((await manifestOf(project.projectId)).locales)).toEqual(['en']);
    expect((await projectOf(project.projectId)).draftDirty).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* A target locale nothing is translated into                                  */
/* -------------------------------------------------------------------------- */

/**
 * `bundle-build.ts` rule 3, end to end against the emulators: a published bundle names only the
 * locales it can actually serve.
 *
 * The product owner's decision of 2026-09-15, taken on a measurement of the first real release:
 * 53 files, of which `nb` was `{"locale":"nb","dir":"ltr","strings":{}}` — 40 bytes plus 114 bytes
 * of manifest entry, and, because `Locapush.availableLocales` is built from the manifest, a locale
 * picker entry that renders the source language when chosen.
 *
 * The unit rules are pinned in `functions/test/publish/bundle-build.test.ts`. What only this suite
 * can show is the part that is about Storage: that the object is not written, that the manifest
 * naming it is not written either, and that publishing again after one translation lands both.
 */
describe('a target locale with nothing translated', () => {
  let project: SeededProject;

  beforeAll(async () => {
    project = await seedProject({
      projectId: testProjectId('untranslated'),
      sourceLocale: 'en',
      locales: ['tr', 'nb'],
      memberUid: PUBLISHER,
    });
    // `nb` is a real target: `createKeyState` gives the key an `nb` cell, empty. It is the cell
    // being empty, not the locale being absent from the key, that decides this.
    await seedKeys(project, [
      {
        name: 'app.greeting',
        sourceText: 'Hello',
        translations: { tr: 'Merhaba' },
        status: { tr: 'reviewed' },
      },
    ]);
    await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });
  });

  it('gets no locale file and no manifest entry', async () => {
    expect(await listObjects(`bundles/${project.projectId}/`)).toEqual([
      `bundles/${project.projectId}/1/en.json`,
      `bundles/${project.projectId}/1/tr.json`,
      `bundles/${project.projectId}/manifest.json`,
    ]);
    const manifest = await manifestOf(project.projectId);
    expect(Object.keys(manifest.locales).sort()).toEqual(['en', 'tr']);
    expect(manifest.locales.nb).toBeUndefined();
    // The source locale is in there whatever else is: it is what `nb` now falls back to.
    expect(manifest.locales[manifest.sourceLocale]).toBeDefined();
  });

  it('is absent from the release’s locales and still present in its coverage', async () => {
    const release = await releaseOf(project.projectId, 1);
    // Two lists about two different things, deliberately: `locales` is what the bundle carries,
    // `coverage` is how the PROJECT stands, and a target with a hole belongs in the second.
    expect(release?.locales).toEqual(['en', 'tr']);
    expect(release?.coverage.nb).toEqual({
      reviewed: 0,
      machine: 0,
      outdated: 0,
      empty: 1,
      total: 1,
    });
  });

  it('joins the bundle on its first translated string, with no setting to change', async () => {
    await adminDb()
      .doc(`projects/${project.projectId}/keys/app.greeting`)
      .update({ 'translations.nb': 'Hei', 'status.nb': 'machine', dirty: true });
    await adminDb().doc(`projects/${project.projectId}`).update({ draftDirty: true });

    const outcome = await publishProject(deps(), { projectId: project.projectId, uid: PUBLISHER });

    expect(outcome.version).toBe(2);
    expect(outcome.locales).toEqual(['en', 'tr', 'nb']);
    expect((await bundleOf(project.projectId, 2, 'nb')).strings).toEqual({
      'app.greeting': 'Hei',
    });
    expect((await manifestOf(project.projectId)).locales.nb?.path).toBe('2/nb.json');
    // And v1 is untouched: it never had an `nb` file and nothing goes back to give it one.
    expect(await listObjects(`bundles/${project.projectId}/1/`)).toEqual([
      `bundles/${project.projectId}/1/en.json`,
      `bundles/${project.projectId}/1/tr.json`,
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* M4: a note on the release, and not one byte of it in the bundle             */
/* -------------------------------------------------------------------------- */

describe('publish with a note (M4)', () => {
  /** Every object a publish wrote for a project, keyed by path relative to its bundle root. */
  async function publishedBytes(projectId: string): Promise<Record<string, string>> {
    const prefix = `bundles/${projectId}/`;
    const names = await listObjects(prefix);
    const entries = await Promise.all(
      names.map(async (name) => [name.slice(prefix.length), await readObject(name)] as const),
    );
    return Object.fromEntries(entries);
  }

  async function twin(slug: string): Promise<SeededProject> {
    const seeded = await seedProject({
      projectId: testProjectId(slug),
      locales: ['tr', 'de'],
      memberUid: PUBLISHER,
    });
    await seedKeys(seeded, [
      {
        name: 'golden.path',
        sourceText: 'Hello {name}',
        translations: { tr: 'Merhaba {name}', de: 'Hallo {name}' },
        status: { tr: 'reviewed', de: 'machine' },
      },
    ]);
    return seeded;
  }

  it('stores the note, author and counts on the release, and the bundle bytes are identical', async () => {
    const plain = await twin('note-plain');
    const noted = await twin('note-noted');
    await publishProject(deps(), { projectId: plain.projectId, uid: PUBLISHER });
    await publishProject(deps(), {
      projectId: noted.projectId,
      uid: PUBLISHER,
      note: 'Ship the M4 note',
    });

    const release = await releaseOf(noted.projectId, 1);
    expect(release?.note).toBe('Ship the M4 note');
    expect(release?.publishedBy).toBe(PUBLISHER);
    expect(release?.diff).toEqual({ added: 1, changed: 0, removed: 0 });
    // The control: the twin published without a note carries none.
    expect((await releaseOf(plain.projectId, 1))?.note).toBeUndefined();

    const withoutNote = await publishedBytes(plain.projectId);
    const withNote = await publishedBytes(noted.projectId);
    // Liveness: the comparison is over real files, not two empty listings.
    expect(Object.keys(withNote).sort()).toEqual([
      '1/de.json',
      '1/en.json',
      '1/tr.json',
      'manifest.json',
    ]);
    expect(withNote).toEqual(withoutNote);
    expect(JSON.stringify(withNote)).not.toContain('Ship the M4 note');
  });
});
