/**
 * Publish: turn the draft into an immutable release the apps will download.
 *
 * THE ORDER OF THE THREE WRITES IS THE DESIGN, and nothing else in this file
 * matters as much:
 *
 *     1. every locale file, into a version directory that does not exist yet
 *     2. the manifest
 *     3. the release document, the project document, and the dirty flags
 *
 * The invariant it buys: A RUN THAT DIES HALFWAY LEAVES THE MANIFEST NAMING THE
 * PREVIOUS VERSION, NEVER A PARTIAL ONE. It falls straight out of the bundle
 * contract -- a version directory is immutable and a client only ever acts on
 * the manifest -- so half-written locale files that no manifest names are inert
 * bytes, while a manifest naming a directory that is missing files is a broken
 * release for every app that polls. Proved by killing a publish between step 1
 * and step 2 in `rules-tests/publish.test.ts`, which then shows a re-run landing
 * a complete release at the NEXT version.
 *
 * What each failure leaves behind, stated rather than implied:
 *
 *   - DIED DURING STEP 1: an orphan version directory holding some of its
 *     locale files. Nothing names it, no app can reach it, and the next publish
 *     steps over it because {@link nextVersion} counts directories, not just
 *     the manifest. It is NOT a published version -- no manifest ever named it
 *     and no release document describes it -- so `DEPLOY.md`'s "never delete a
 *     published bundle version directory" does not cover it. That rule exists
 *     because an app may still be holding a manifest that names an old version,
 *     and deleting it would 404 that app's next fetch; nothing can be holding a
 *     manifest that names a directory no manifest ever contained. Deleting one
 *     would be safe. This code still does not delete it: a reaper that can
 *     delete a version directory is one bug away from deleting a real one, and
 *     the cost of leaving it is a few hundred kilobytes that never grow again.
 *
 *   - DIED AFTER STEP 2, DURING STEP 3: the apps have the new release and the
 *     panel does not know about it. `publishedVersion` still names the previous
 *     version, the release document is missing, and the dirty flags are still
 *     set -- so the panel offers to publish again, and the next publish is a
 *     NEW version (the manifest's number is one of the three
 *     {@link nextVersion} takes the maximum of) whose diff is measured against
 *     the release that actually shipped. That is a real hole in the release
 *     history and it is the accepted cost of this order: the alternative --
 *     recording the release before the apps can see it -- means the panel shows
 *     a release that does not exist, which is worse, because it is the state a
 *     human would act on.
 */

import {
  FieldValue,
  Timestamp,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import {
  coverageByLocale,
  isMcpSpace,
  releaseDocId,
  type LocaleCoverage,
  type ProjectDoc,
  type ReleaseDiff,
  type ReleaseDoc,
  type ReleaseOutcome,
} from '@locapush/shared';
import {
  buildLocaleBundles,
  buildManifest,
  renderBundle,
  serializeManifest,
  type PublishableKey,
} from './bundle-build';
import { computeReleaseDiff, type LocaleStrings } from './diff';
import type { DirtyWrite } from './dirty';
import { PublishError } from './errors';
import {
  listVersionDirectories,
  readManifest,
  readVersionBundles,
  stringsOf,
  writeLocaleBundle,
  writeManifest,
  type BundleBucket,
} from './store';
import { nextVersion } from './versions';
import { recordActivity } from '../workspaces/activity';
import { withPublishLease } from './lease';

/**
 * Firestore's documented per-batch limit.
 *
 * Declared here rather than inferred, because THE EMULATOR DOES NOT ENFORCE IT
 * -- it accepts a 501-write batch that production refuses. So the chunking below
 * can never be validated by running it locally; it has to be right by
 * construction and measured as arithmetic, which is what
 * {@link chunkKeyIds} exists for.
 */
export const MAX_BATCH_WRITES = 500;

/** Everything the publish path needs from the outside world. */
export interface PublishDeps {
  db: Firestore;
  bucket: BundleBucket;
  /**
   * The publish instant.
   *
   * Injected, and used for BOTH the manifest's `publishedAt` and the release
   * document's, so the two name the same moment. A `serverTimestamp()` could
   * not: the manifest is written before the release document and its value
   * cannot be read back before the write, so the two records would differ by
   * however long step 3 took.
   */
  now: () => Date;
}

export interface PublishInput {
  projectId: string;
  /** The caller, already authorised by `assertProjectMember`. */
  uid: string;
  /** The optional "What changed?" note from the publish confirm step (A2). */
  note?: string;
}

/**
 * What the panel is told about a release it just created.
 *
 * MOVED to `@locapush/shared` on 2026-09-11 and re-exported from here, so every
 * existing importer of `./publish` keeps working: the panel consumes this shape
 * and cannot import from `functions/`, so a second declaration over there was
 * drifting by construction. The declaration now sits beside `ReleaseDoc`, which
 * is the other half of the same contract.
 */
export type { ReleaseOutcome };

/** Flag writes in fixed-size groups, so a batch can never exceed {@link MAX_BATCH_WRITES}. */
export function chunkDirtyWrites(
  writes: readonly DirtyWrite[],
  size = MAX_BATCH_WRITES,
): DirtyWrite[][] {
  const chunks: DirtyWrite[][] = [];
  for (let index = 0; index < writes.length; index += size) {
    chunks.push(writes.slice(index, index + size));
  }
  return chunks;
}

/** The project document, or a refusal the panel can render. */
export async function loadProject(db: Firestore, projectId: string): Promise<ProjectDoc> {
  const snapshot = await db.doc(`projects/${projectId}`).get();
  const data = snapshot.data();
  if (!snapshot.exists || data === undefined) {
    throw new PublishError('not-found', `Project ${projectId} does not exist.`);
  }
  return data as ProjectDoc;
}

/**
 * The most text one app in a connector space may hold, all languages together. Anyone can open such
 * a space, and a publish or rollback holds every key in memory. An app at the connector's own limits
 * (5,000 keys in 31 languages) gets here at about 130 characters a string.
 */
const CONNECTOR_APP_CHARS = 20_000_000;

/** One key, in the shape the bundle builder takes, plus whether it is waiting to be published. */
interface LoadedKey extends PublishableKey {
  id: string;
  dirty: boolean;
}

/**
 * Every key of a project.
 *
 * The key NAME comes from the document id, not from the `name` field. The id is
 * the identity -- "a key's document id is its name", which is what makes
 * uniqueness a create-if-absent rather than a query race -- and `name` is the
 * denormalised copy of it. If the two ever disagree, the id is the one the rest
 * of the system indexes by, so it is the one the bundle must use.
 */
async function loadKeys(
  db: Firestore,
  projectId: string,
  project: ProjectDoc,
): Promise<LoadedKey[]> {
  const maxChars = isMcpSpace(project.workspaceId ?? '') ? CONNECTOR_APP_CHARS : Infinity;
  const keys: LoadedKey[] = [];
  let chars = 0;
  // Streamed, so an app past the limit is refused before all of it is in memory.
  for await (const chunk of db.collection(`projects/${projectId}/keys`).stream()) {
    const doc = chunk as unknown as QueryDocumentSnapshot;
    const data = doc.data() as Partial<Pick<LoadedKey, 'translations' | 'status' | 'dirty'>>;
    const translations = data.translations ?? {};
    for (const text of Object.values(translations)) chars += text.length;
    if (chars > maxChars) {
      throw new PublishError(
        'failed-precondition',
        `limit: this app holds more than ${String(maxChars)} characters over all its languages, which is more than one release can carry. Nothing was published.`,
      );
    }
    keys.push({
      id: doc.id,
      name: doc.id,
      translations,
      status: data.status ?? {},
      dirty: data.dirty === true,
    });
  }
  return keys;
}

/** The previous release's strings, from the files the CURRENT manifest names. See `diff.ts`. */
async function previousStrings(
  bucket: BundleBucket,
  projectId: string,
  manifestVersion: number | undefined,
): Promise<LocaleStrings> {
  if (manifestVersion === undefined) return new Map();
  return stringsOf(await readVersionBundles(bucket, projectId, manifestVersion));
}

interface RecordReleaseInput {
  db: Firestore;
  projectId: string;
  version: number;
  at: Date;
  uid: string;
  note: string | undefined;
  keyCount: number;
  locales: string[];
  diff: ReleaseDiff;
  coverage: Record<string, LocaleCoverage>;
  rolledBackTo: number | undefined;
  /**
   * The `dirty` flags this release writes, each with its own value.
   *
   * A publish writes `false` to every key it just shipped. A rollback writes
   * BOTH values -- `true` where the draft has moved past the content now live,
   * `false` where it matches it -- because `dirty` means exactly "content
   * differs from the published bundle" and a rollback recomputes it rather than
   * guessing (product owner, 2026-09-10). One shared value per call could not
   * express that, so the value travels per id and the same chunking serves both
   * callers.
   *
   * WHICH keys, and which value, is `dirty.ts`'s question; writing them at
   * scale is this function's.
   */
  dirtyWrites: readonly DirtyWrite[];
}

/**
 * Step 3: the release document, the project document, and the dirty flags.
 *
 * The release document is written with `create`, not `set`. Firestore refuses a
 * `create` on a document that exists (measured against the emulator:
 * `ALREADY_EXISTS`), which turns "two publishes picked the same version" from a
 * silent overwrite of somebody's release history into a loud failure. Unlike
 * the Storage precondition in `store.ts`, this guard IS enforced by the
 * emulator, so it is tested.
 */
async function recordRelease(input: RecordReleaseInput): Promise<number> {
  const { db, projectId, version } = input;
  const at = Timestamp.fromDate(input.at);

  const release: ReleaseDoc = {
    version,
    publishedAt: at,
    publishedBy: input.uid,
    keyCount: input.keyCount,
    locales: input.locales,
    diff: input.diff,
    coverage: input.coverage,
    ...(input.note === undefined || input.note === '' ? {} : { note: input.note }),
    ...(input.rolledBackTo === undefined ? {} : { rolledBackTo: input.rolledBackTo }),
  };

  const head = db.batch();
  head.create(db.doc(`projects/${projectId}/releases/${releaseDocId(version)}`), release);
  head.update(db.doc(`projects/${projectId}`), {
    publishedVersion: version,
    updatedAt: FieldValue.serverTimestamp(),
  });
  await head.commit();

  // Chunked because the batch limit is real in production even though the
  // emulator will take 501 writes without complaint. `MAX_BATCH_WRITES` writes
  // per chunk exactly: nothing else rides along, because the project document
  // was already updated above.
  for (const chunk of chunkDirtyWrites(input.dirtyWrites)) {
    const batch = db.batch();
    for (const write of chunk) {
      batch.update(db.doc(`projects/${projectId}/keys/${write.id}`), { dirty: write.dirty });
    }
    await batch.commit();
  }

  // `draftDirty` is READ BACK rather than assumed, and this is the only way it
  // can be right. The keys written above are the ones that were read at the
  // start of the run; a key edited while the bundles were uploading is still
  // dirty and must not be published, so it must also not be forgotten. It is
  // also what makes `draftDirty` follow a ROLLBACK for free: the flags have
  // just been set, so the same aggregate that says "nothing to publish" after a
  // publish says "there is" after a rollback that re-marked anything.
  // The aggregate is the same single-`where` `count()` the panel's "23
  // unpublished changes" uses -- one `where`, no `orderBy`, no composite index
  // -- so the boolean and the count can never disagree about whether there is
  // anything to publish.
  const remaining = await db
    .collection(`projects/${projectId}/keys`)
    .where('dirty', '==', true)
    .count()
    .get();
  const stillDirty = remaining.data().count;
  await db.doc(`projects/${projectId}`).update({ draftDirty: stillDirty > 0 });

  return input.dirtyWrites.length;
}

/**
 * Publish a project's draft.
 *
 * The caller must already have gone through `assertProjectMember`: this
 * function takes a uid, not a token, and it does not re-check membership.
 */
export async function publishProject(
  deps: PublishDeps,
  input: PublishInput,
): Promise<ReleaseOutcome> {
  // Every caller (panel callables, the MCP connector, tests) gets the lease here, never at its own
  // call site: one forgotten wrapper is all it takes to put an older manifest back live.
  return withPublishLease(deps.db, input.projectId, () => publishProjectHeld(deps, input));
}

async function publishProjectHeld(deps: PublishDeps, input: PublishInput): Promise<ReleaseOutcome> {
  const { db, bucket } = deps;
  const { projectId } = input;

  const project = await loadProject(db, projectId);
  const keys = await loadKeys(db, projectId, project);

  // Read the whole of the OLD world before writing any of the new one: the
  // manifest names the version the diff is measured against, and the directory
  // listing is what stops the new version landing on top of anything.
  const manifest = await readManifest(bucket, projectId);
  const directories = await listVersionDirectories(bucket, projectId);
  const version = nextVersion([project.publishedVersion, manifest?.version ?? 0, ...directories]);

  // No `version` goes in: a bundle's bytes are a function of its content alone,
  // which is what makes the manifest's hash usable for change detection. See
  // `bundle-build.ts` rule 2 and `bundle.ts`'s header.
  // No version goes in, and that is the format decision rather than an
  // omission: a bundle's bytes are a function of its content alone, which is
  // what makes the manifest's hash usable for change detection. `bundle.ts`
  // has the measurement, and `BuildBundlesInput` has no field to pass one
  // through even by accident.
  const bundles = buildLocaleBundles({
    sourceLocale: project.sourceLocale,
    locales: project.locales,
    rtlLocales: project.rtlLocales,
    keys,
  });
  const rendered = bundles.map(renderBundle);
  const previous = await previousStrings(bucket, projectId, manifest?.version);
  const next: LocaleStrings = new Map(
    bundles.map((bundle) => [bundle.locale, bundle.strings] as const),
  );
  const diff = computeReleaseDiff(previous, next);

  const at = deps.now();

  // STEP 1. Sequentially, not in parallel. No client can observe the order --
  // nothing names these files until step 2 -- but a sequential write makes the
  // state after a mid-run death describable ("the first N locales in bundle
  // order landed"), which is what the crash test asserts. Uploading 55 small
  // files one at a time costs under a second, and publish is not a hot path.
  for (const file of rendered) {
    await writeLocaleBundle(bucket, projectId, version, file);
  }

  // STEP 2. From this instant the release is live for every app that polls.
  await writeManifest(
    bucket,
    projectId,
    serializeManifest(
      buildManifest({ version, publishedAt: at, sourceLocale: project.sourceLocale, rendered }),
    ),
  );

  // STEP 3.
  const clearedDirtyKeys = await recordRelease({
    db,
    projectId,
    version,
    at,
    uid: input.uid,
    note: input.note,
    keyCount: keys.length,
    locales: bundles.map((bundle) => bundle.locale),
    diff,
    // The snapshot for the two screens that never load keys: the projects list
    // and the release history (A6). Computed from the SAME shared function every
    // in-project screen calls, over the keys this release was built from, so the
    // snapshot is what coverage was at publish time and not a second definition
    // of coverage.
    coverage: coverageByLocale(keys, {
      sourceLocale: project.sourceLocale,
      locales: project.locales,
    }),
    rolledBackTo: undefined,
    // A publish clears exactly what it shipped. Keys already clean are skipped
    // rather than rewritten with the value they hold: at 5,000 keys that is the
    // difference between one batch and ten.
    dirtyWrites: keys.filter((key) => key.dirty).map((key) => ({ id: key.id, dirty: false })),
  });

  // STEP 4 (lane G). The workspace feed, after the release is recorded: it describes a fact, it
  // never decides one. A project with no workspace, or a failed write, records nothing and the
  // publish still succeeds. Nothing here reads or writes the bucket.
  await recordActivity(db, {
    projectId,
    actor: input.uid,
    type: 'release.published',
    details: { version, keyCount: keys.length },
  });

  return {
    version,
    publishedAt: at.toISOString(),
    locales: bundles.map((bundle) => bundle.locale),
    keyCount: keys.length,
    diff,
    clearedDirtyKeys,
  };
}

/** Shared with `rollback.ts`, which performs the same three steps over copied content. */
export { recordRelease, loadKeys, previousStrings };
export type { LoadedKey, RecordReleaseInput };
