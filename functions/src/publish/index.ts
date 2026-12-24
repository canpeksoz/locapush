/**
 * The publish and rollback core, without the callable boundary.
 *
 * `callables.ts` is deliberately NOT re-exported here. It is the one file in
 * this directory that imports `firebase-functions`, and that package is
 * installed only under `functions/`. The emulator suite in `rules-tests/`
 * resolves its packages from the repo root, so a barrel that pulled
 * `callables.ts` in would make the whole module unimportable there and the
 * end-to-end test would have to re-implement the thing it is testing.
 *
 * `functions/src/index.ts` imports `./publish/callables` directly for the two
 * deployed functions.
 */

export {
  bundleLocales,
  buildLocaleBundle,
  buildLocaleBundles,
  bundleShipsLocale,
  buildManifest,
  hashBundleBody,
  localeDirection,
  renderBundle,
  serializeBundle,
  serializeManifest,
  // `shipsString` is deliberately absent: it moved to `@locapush/shared` on
  // 2026-09-15 so the panel's Publish screen could count shipping locales with
  // the publisher's own rule. Re-exporting it here would be a second name for
  // one function, which is the same thing the `ALLOWED_EMAIL_PATTERN` note
  // below argues against.
} from './bundle-build';
export type {
  BuildBundlesInput,
  BuildManifestInput,
  PublishableKey,
  RenderedBundle,
} from './bundle-build';

export { computeReleaseDiff, sameAcrossLocales, stringsByKey } from './diff';
export type { LocaleStrings } from './diff';

export { recomputeDirtyFlags, shippedStrings } from './dirty';
export type { DirtyCandidateKey, DirtyWrite } from './dirty';

export { PublishError, isPublishError } from './errors';
export type { PublishErrorCode } from './errors';

// `ALLOWED_EMAIL_PATTERN` is deliberately NOT re-exported here or from
// `membership.ts`: it lives in `@locapush/shared`, and a second path to it existed
// only so a test could import it from the module under test. Production code
// that exists for a test is code nobody dares touch later.
export { assertProjectMember } from './membership';
export type { CallerIdentity } from './membership';

export { MAX_BATCH_WRITES, chunkDirtyWrites, loadProject, publishProject } from './publish';
export type { PublishDeps, PublishInput, ReleaseOutcome } from './publish';

export { rollbackProject } from './rollback';
export type { RollbackInput } from './rollback';

export {
  listVersionDirectories,
  readManifest,
  readVersionBundles,
  stringsOf,
  writeLocaleBundle,
  writeManifest,
} from './store';
export type { BundleBucket } from './store';

export { nextVersion } from './versions';
