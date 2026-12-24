/**
 * Rollback: republish an old release's content as a NEW version.
 *
 * WHAT A ROLLBACK IS NOT. It is not repointing the manifest at an old
 * directory. The SDK applies a manifest only when its version is greater than
 * the one it has cached, so a manifest that said `v11` would be ignored by
 * every app already carrying `v15` -- which is precisely the population the
 * rollback exists for. They would stay on the bad copy forever, and the panel
 * would show the problem as fixed. So the old locale files are COPIED FORWARD
 * into a new version directory, the new release records `rolledBackTo`, and the
 * panel renders it `v16 · rollback to v11` so the jump in the number explains
 * itself (design-conflict report A4).
 *
 * WHAT IT WRITES: a new immutable version directory holding a BYTE-FOR-BYTE copy
 * of the old locale files, a new manifest naming it, and a new release document
 * carrying `rolledBackTo`, plus `publishedVersion` on the project. The copy is
 * literal because `LocaleBundle` carries nothing that depends on the version it
 * is stored under -- see {@link copyForward}, and `bundle.ts` for why -- so the
 * new manifest entries carry the OLD version's hashes, and a client still
 * holding the restored locale can tell that it already has those bytes.
 *
 * WHAT IT LEAVES UNTOUCHED: every existing version directory, including the one
 * being rolled back to -- nothing is mutated and nothing is deleted -- and the
 * release documents of every earlier version.
 *
 * AND WHAT IT RE-MARKS, which was the open product question and is now decided
 * (product owner, 2026-09-10, verbatim): "after a rollback to v11 the live
 * content is v11 while the keys in Firestore are at v12 state, so everything
 * that changed between them is unpublished again. Rollback must re-mark dirty
 * every key whose current content differs from the release it rolled back to,
 * and set draftDirty accordingly. Leaving the count at zero would tell the user
 * everything is published while the app is serving older copy."
 *
 * So a rollback DOES write `KeyDoc.dirty` -- it sets flags, where a publish
 * clears them -- and the comparison is against the locale files this function
 * is copying forward, i.e. the bytes that are about to be live, rather than
 * against the restored release document (which cannot say what any single key
 * shipped) or a snapshot (which does not exist). `dirty.ts` holds that
 * comparison and the cases that make it right; read its header before changing
 * anything here. `ProjectDoc.draftDirty` still follows from the live
 * `count()` in `recordRelease` rather than being assumed, which is what makes it
 * agree with the panel's "23 unpublished changes" in both directions.
 *
 * THE COST: a rollback now reads every key of the project, which a rollback did
 * not do before. There is no cheaper way to answer the question -- the flags are
 * per key, and the only record of what v11 shipped is v11's bytes -- and it is
 * the read a publish of the same project already performs.
 */

import type { Firestore } from 'firebase-admin/firestore';
import {
  localeBundleRelativePath,
  releaseDocId,
  type BundleManifest,
  type ManifestLocaleEntry,
  type ReleaseDoc,
  type TextDirection,
} from '@locapush/shared';
import { hashBundleBody, serializeManifest, type RenderedBundle } from './bundle-build';
import { computeReleaseDiff, type LocaleStrings } from './diff';
import { recomputeDirtyFlags } from './dirty';
import { PublishError } from './errors';
import { loadKeys, loadProject, previousStrings, recordRelease, type PublishDeps } from './publish';
import {
  listVersionDirectories,
  readManifest,
  readVersionBundles,
  writeLocaleBundle,
  writeManifest,
} from './store';
import { nextVersion } from './versions';
import { recordActivity } from '../workspaces/activity';
import type { ReleaseOutcome } from './publish';
import { withPublishLease } from './lease';

export interface RollbackInput {
  projectId: string;
  /** The version whose content is to become live again. */
  toVersion: number;
  /** The caller, already authorised by `assertProjectMember`. */
  uid: string;
  note?: string;
}

/** A locale file copied forward: the original bytes, plus what the caller has to read out of them. */
interface CopiedBundle extends RenderedBundle {
  /** Parsed out of {@link RenderedBundle.body} for the diff and the dirty flags -- see below. */
  strings: Record<string, string>;
}

/**
 * One locale file copied forward, BYTE FOR BYTE.
 *
 * This used to re-serialise the file to rewrite a `v` field, which is the only
 * reason the old version of this function existed. `LocaleBundle` no longer
 * carries one (see `bundle.ts`: a second copy of the version inside the body is
 * what made the manifest's hash useless), so there is nothing about a v11 file
 * that is wrong at v16 -- not `locale`, not `dir`, not `strings`, not the key
 * order -- and the correct copy is no copy at all: `body` goes back out exactly
 * as it came in.
 *
 * TWO THINGS THAT FALL OUT OF THAT, and they are why a byte copy is better and
 * not merely shorter. The hash is the hash of the SAME BYTES, so v16's manifest
 * entry for an untouched locale carries v11's hash -- a client still holding
 * that locale can recognise it and skip the download, which is precisely what
 * the hash is documented for. And a re-serialisation could never be exactly
 * faithful: it would silently normalise anything this publisher's serialiser no
 * longer produces, so a rollback would ship bytes that were not the bytes being
 * rolled back to.
 *
 * It still PARSES, for two things it cannot get any other way. `strings` is the
 * "after" side of the release diff and the thing every key's dirty flag is
 * compared against, and `dir` is what the new manifest entry must declare --
 * carried over from the file rather than recomputed from today's project
 * settings, because recomputing it would make a rollback quietly ship a change
 * nobody asked for. A file that will not parse, or that carries no `strings`,
 * is refused rather than copied: unlike `stringsOf`, which reads the PREVIOUS
 * side of a diff and tolerates a corrupt file, this is the content about to go
 * live.
 */
function copyForward(body: string, locale: string, fromVersion: number): CopiedBundle {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new PublishError(
      'failed-precondition',
      `The stored bundle for ${locale} in v${String(fromVersion)} is not valid JSON, so it cannot be rolled back to.`,
    );
  }
  const bundle = parsed as { strings?: unknown; dir?: unknown } | null;
  const strings = bundle?.strings;
  if (typeof strings !== 'object' || strings === null) {
    throw new PublishError(
      'failed-precondition',
      `The stored bundle for ${locale} carries no strings, so it cannot be rolled back to.`,
    );
  }
  const dir: TextDirection = bundle?.dir === 'rtl' ? 'rtl' : 'ltr';
  return {
    locale,
    dir,
    body,
    hash: hashBundleBody(body),
    bytes: Buffer.byteLength(body, 'utf8'),
    strings: strings as Record<string, string>,
  };
}

/** The release being rolled back to, and the refusals that stop a rollback that cannot work. */
async function loadTargetRelease(
  db: Firestore,
  projectId: string,
  toVersion: number,
  publishedVersion: number,
): Promise<ReleaseDoc> {
  if (!Number.isInteger(toVersion) || toVersion < 1) {
    throw new PublishError('invalid-argument', 'A version to roll back to must be a whole number.');
  }
  if (toVersion >= publishedVersion) {
    // Rolling back to the live version would copy it onto itself, and "rolling
    // back" to a version that has not shipped is not a rollback at all. Both
    // are refused rather than turned into a no-op release, because a release
    // that changes nothing still bumps the version for every installed app.
    throw new PublishError(
      'failed-precondition',
      `v${String(toVersion)} is not older than the published version, v${String(publishedVersion)}.`,
    );
  }
  const snapshot = await db.doc(`projects/${projectId}/releases/${releaseDocId(toVersion)}`).get();
  const data = snapshot.data();
  if (!snapshot.exists || data === undefined) {
    throw new PublishError('not-found', `There is no release document for v${String(toVersion)}.`);
  }
  return data as ReleaseDoc;
}

export async function rollbackProject(
  deps: PublishDeps,
  input: RollbackInput,
): Promise<ReleaseOutcome> {
  // Every caller (panel callables, the MCP connector, tests) gets the lease here, never at its own
  // call site: one forgotten wrapper is all it takes to put an older manifest back live.
  return withPublishLease(deps.db, input.projectId, () => rollbackProjectHeld(deps, input));
}

async function rollbackProjectHeld(
  deps: PublishDeps,
  input: RollbackInput,
): Promise<ReleaseOutcome> {
  const { db, bucket } = deps;
  const { projectId, toVersion } = input;

  const project = await loadProject(db, projectId);
  const target = await loadTargetRelease(db, projectId, toVersion, project.publishedVersion);

  // Read with the rest of the old world, before anything is written. A key
  // edited after this read is left alone, exactly as a publish leaves it: its
  // own write path has already marked it dirty, so the run cannot lose it, and
  // re-marking it here would only restate what is already true.
  const keys = await loadKeys(db, projectId, project);

  const bodies = await readVersionBundles(bucket, projectId, toVersion);
  if (bodies.size === 0) {
    throw new PublishError(
      'failed-precondition',
      `v${String(toVersion)} has no locale files in Storage, so there is nothing to roll back to.`,
    );
  }
  if (!bodies.has(project.sourceLocale)) {
    // The manifest must name a source locale that the bundle actually carries,
    // and manifests are overwritten, so the only record of v11's source locale
    // is which files it holds. A project that changed its source locale since
    // then cannot be rolled back to v11 without inventing one.
    throw new PublishError(
      'failed-precondition',
      `v${String(toVersion)} carries no ${project.sourceLocale} bundle; the project's source locale has changed since it was published.`,
    );
  }

  const manifest = await readManifest(bucket, projectId);
  const directories = await listVersionDirectories(bucket, projectId);
  const version = nextVersion([project.publishedVersion, manifest?.version ?? 0, ...directories]);

  // Source locale first, then the rest by code, so the manifest reads the same
  // way a published one does. The order the listing came back in is arbitrary.
  const locales = [...bodies.keys()].sort((a, b) => {
    if (a === project.sourceLocale) return -1;
    if (b === project.sourceLocale) return 1;
    return a.localeCompare(b);
  });

  // `toVersion`, not `version`: the bundles being read are the OLD ones, and a
  // refusal that named the version about to be written would point a reader at
  // a directory that does not exist yet.
  const rendered = locales.map((locale) =>
    copyForward(bodies.get(locale) ?? '', locale, toVersion),
  );

  const previous = await previousStrings(bucket, projectId, manifest?.version);
  // The content that is about to be live, and therefore both the "after" side
  // of the release diff and the thing every key is compared against below. One
  // artefact, read twice, so the release's `changed` count and the number of
  // keys re-marked dirty are describing the same bytes.
  const restored: LocaleStrings = new Map(
    rendered.map((bundle) => [bundle.locale, bundle.strings] as const),
  );
  const diff = computeReleaseDiff(previous, restored);
  // BOTH directions, in one pass: set where the draft has moved past the content
  // this release restores, clear where it matches. `dirty` means exactly
  // "content differs from the published bundle", so a rollback recomputes it
  // rather than adding to it -- leaving a stale `true` would make the panel
  // demand a publish that would ship no new bytes.
  const dirtyWrites = recomputeDirtyFlags(restored, keys, project.sourceLocale);

  const at = deps.now();

  // The same three steps, in the same order, for the same reason -- see the
  // header of `publish.ts`.
  for (const file of rendered) {
    await writeLocaleBundle(bucket, projectId, version, file);
  }

  const manifestLocales: Record<string, ManifestLocaleEntry> = {};
  for (const file of rendered) {
    manifestLocales[file.locale] = {
      path: localeBundleRelativePath(version, file.locale),
      hash: file.hash,
      bytes: file.bytes,
      dir: file.dir,
    };
  }
  const nextManifest: BundleManifest = {
    version,
    publishedAt: at.toISOString(),
    sourceLocale: project.sourceLocale,
    locales: manifestLocales,
  };
  await writeManifest(bucket, projectId, serializeManifest(nextManifest));

  await recordRelease({
    db,
    projectId,
    version,
    at,
    uid: input.uid,
    note: input.note,
    // `keyCount` and `coverage` are COPIED from the release being restored, not
    // measured from today's draft. The content of this release is v11's
    // content, so its key count and its coverage are v11's -- and coverage's
    // reviewed/machine/outdated split is not recoverable from a bundle at all,
    // because a bundle records what ships and not how it got there. Copying the
    // snapshot is the only way this release's numbers describe this release's
    // bytes.
    keyCount: target.keyCount,
    locales,
    diff,
    coverage: target.coverage,
    rolledBackTo: toVersion,
    // Every key whose flag is WRONG for the content this release restores, each
    // with the value it should hold. A key already carrying the right value is
    // not in this list at all. See `dirty.ts` for what "differ" means and what
    // it deliberately cannot see.
    dirtyWrites,
  });

  // The workspace feed (lane G), after the release is recorded; never fails the rollback.
  await recordActivity(db, {
    projectId,
    actor: input.uid,
    type: 'release.rolled_back',
    details: { version, rolledBackTo: toVersion },
  });

  return {
    version,
    publishedAt: at.toISOString(),
    locales,
    keyCount: target.keyCount,
    diff,
    // A rollback writes in both directions, so both numbers are real and are
    // counted separately: a run that only cleared flags and a run that only set
    // them are different events, and a single total would read the same for
    // both.
    clearedDirtyKeys: dirtyWrites.filter((write) => !write.dirty).length,
    markedDirtyKeys: dirtyWrites.filter((write) => write.dirty).length,
    rolledBackTo: toVersion,
  };
}
