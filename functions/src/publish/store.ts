/**
 * The bucket side of a release: reading what is published, and writing what is
 * being published.
 *
 * THE ONE THING TO READ FIRST -- THE EMULATOR CANNOT PROVE IMMUTABILITY.
 * `ifGenerationMatch: 0` is Cloud Storage's create-if-absent precondition, and
 * it is the only thing that closes the race between two publishes racing for
 * the same version directory. The Storage EMULATOR ignores it. Measured
 * 2026-09-10, against `firebase emulators:exec --only storage`:
 *
 *     save(path, body)                                  -> generation 1789031062744
 *     save(path, other, {ifGenerationMatch: 0})         -> ACCEPTED
 *     download(path)                                    -> the OTHER body
 *
 * In production that second call is a 412. Locally it silently overwrites. This
 * is the same class of hazard the repo already records twice -- the Firestore
 * emulator serves composite-index queries with no index, and it accepts a
 * 501-write batch -- and it has the same consequence: the emulator can falsify
 * a claim about immutability, never confirm one.
 *
 * So the guard is TWO things, not one, and only one of them is testable here:
 *
 *   - {@link listVersionDirectories} + {@link nextVersion} pick a version
 *     directory that does not exist yet. This is an ordinary read the emulator
 *     implements faithfully, so the emulator suite can and does prove it.
 *   - `ifGenerationMatch: 0` on every locale-file write closes the window
 *     between that read and the write. The emulator will never produce the
 *     failure, so NO TEST IN THIS REPO ASSERTS IT. A test that did would pass
 *     for the wrong reason: it would be asserting a refusal the emulator cannot
 *     issue.
 *
 * Do not "simplify" by dropping either half. The check without the precondition
 * is a race; the precondition without the check is untestable and, after a
 * crashed publish left an orphan directory behind, would wedge every subsequent
 * publish on a version number nothing can advance past.
 */

import type { Storage } from 'firebase-admin/storage';
import {
  BUNDLE_CACHE_CONTROL,
  MANIFEST_CACHE_CONTROL,
  localeBundlePath,
  manifestPath,
  type BundleManifest,
} from '@locapush/shared';
import { PublishError } from './errors';
import type { LocaleStrings } from './diff';
import type { RenderedBundle } from './bundle-build';

/**
 * The bucket handle, derived from `firebase-admin`'s own return type rather
 * than imported from `@google-cloud/storage`.
 *
 * `@google-cloud/storage` is a transitive dependency of `firebase-admin`, not a
 * declared one of this package. Importing it directly would resolve on this
 * machine's pnpm layout and fail on another -- and `functions/build.mjs` marks
 * only `firebase-admin` and `firebase-functions` external, so esbuild would try
 * to bundle the whole GCS client into `lib/index.js`.
 */
export type BundleBucket = ReturnType<Storage['bucket']>;

/**
 * The bucket published bundles are written to, or a refusal.
 *
 * FAILS LOUD ON A BLANK VALUE, and the alternative is what makes that worth
 * stating: falling back to `getStorage().bucket()` -- the DEFAULT bucket --
 * would publish successfully into a bucket that is deliberately private
 * (`DEPLOY.md`, step 4). Every app would then 403 on every bundle, while the
 * panel showed a green release and the logs showed nothing wrong. A misconfigured
 * deploy that refuses is a ten-second fix; one that succeeds into the wrong
 * bucket is a support ticket about an app that stopped updating.
 *
 * THE BLANK CASE IS THE EMPTY STRING, NOT `undefined`, and that is a measured
 * API detail rather than defensiveness: `defineString`'s `default` is a
 * PROMPTING default, and in firebase-functions 7.3.2 `StringParam.runtimeValue()`
 * is `process.env[name] || ''`. An unset parameter therefore arrives as `''` and
 * never as `undefined`, so a guard written only against `undefined` would let
 * every blank through.
 *
 * Whitespace counts as blank too. A `BUNDLES_BUCKET=` line with a stray space is
 * the shape of a `.env` typo, and `bucket(' ')` would be a 404 on every publish
 * rather than an obvious misconfiguration.
 */
export function bundleBucketName(configured: string | undefined): string {
  const trimmed = (configured ?? '').trim();
  if (trimmed === '') {
    throw new PublishError(
      'failed-precondition',
      'BUNDLES_BUCKET is not set, so there is nowhere to publish to. It must name the ' +
        'public bundles bucket — see docs/SELF-HOSTING.md, step 1. Publishing ' +
        'into the default bucket instead would look like it worked and serve 403 to every app.',
    );
  }
  return trimmed;
}

/** Everything under one project's bundle tree. */
function projectPrefix(projectId: string): string {
  return `bundles/${projectId}/`;
}

/** Read the manifest, or `undefined` when the project has never published. */
export async function readManifest(
  bucket: BundleBucket,
  projectId: string,
): Promise<BundleManifest | undefined> {
  const file = bucket.file(manifestPath(projectId));
  const [exists] = await file.exists();
  if (!exists) return undefined;
  const [body] = await file.download();
  return JSON.parse(body.toString('utf8')) as BundleManifest;
}

/** The locale a version-directory object belongs to, or `undefined` if it is not one. */
function localeOfObject(name: string, versionPrefix: string): string | undefined {
  if (!name.startsWith(versionPrefix)) return undefined;
  const tail = name.slice(versionPrefix.length);
  if (!tail.endsWith('.json') || tail.includes('/')) return undefined;
  return tail.slice(0, -'.json'.length);
}

/**
 * Every locale file in one version directory, by locale.
 *
 * It ENUMERATES the directory rather than trusting a list of locales, because
 * that list is the thing most likely to be stale: a rollback to v11 has to copy
 * what v11 actually holds, and the manifest that named v11 was overwritten by
 * v12. `ReleaseDoc.locales` records what was published, but a directory listing
 * is a measurement rather than a recollection, and this is the one place the
 * difference could silently drop a locale.
 */
export async function readVersionBundles(
  bucket: BundleBucket,
  projectId: string,
  version: number,
): Promise<Map<string, string>> {
  const prefix = `${projectPrefix(projectId)}${String(version)}/`;
  const [files] = await bucket.getFiles({ prefix });
  const bodies = new Map<string, string>();
  await Promise.all(
    files.map(async (file) => {
      const locale = localeOfObject(file.name, prefix);
      if (locale === undefined) return;
      const [body] = await file.download();
      bodies.set(locale, body.toString('utf8'));
    }),
  );
  return bodies;
}

/**
 * The `strings` map of every locale in a version, which is what the diff reads.
 *
 * A file that does not parse, or that carries no `strings` object, contributes
 * an empty map rather than throwing. That is deliberate and narrow: this is
 * only ever the PREVIOUS side of a diff, and a release must not be blocked
 * because a file somebody hand-edited in the console will not parse. The
 * consequence is stated rather than hidden -- such a locale reads as having had
 * nothing, so its keys count as `added`.
 */
export function stringsOf(bodies: ReadonlyMap<string, string>): LocaleStrings {
  const strings = new Map<string, Record<string, string>>();
  for (const [locale, body] of bodies) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      strings.set(locale, {});
      continue;
    }
    const carried = (parsed as { strings?: unknown } | null)?.strings;
    strings.set(
      locale,
      typeof carried === 'object' && carried !== null ? (carried as Record<string, string>) : {},
    );
  }
  return strings;
}

/** The `prefixes` array of a list response, read defensively: its type is `unknown`. */
function prefixesOf(apiResponse: unknown): string[] {
  if (typeof apiResponse !== 'object' || apiResponse === null) return [];
  const value = (apiResponse as { prefixes?: unknown }).prefixes;
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

/** A `pageToken` from a list response's continuation query, if there is another page. */
function pageTokenOf(nextQuery: unknown): string | undefined {
  if (typeof nextQuery !== 'object' || nextQuery === null) return undefined;
  const value = (nextQuery as { pageToken?: unknown }).pageToken;
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * Every version directory that EXISTS in the bucket, named or not.
 *
 * This is the half of the immutability guard the emulator can prove, and it is
 * why it reads directories rather than the manifest: a publish that died
 * between its locale files and its manifest leaves a directory no manifest ever
 * named, and allocating that number again would try to write into it. Listing
 * with a delimiter returns one prefix per directory rather than one entry per
 * file, so a project with 100 releases costs 100 strings and not 5,500.
 *
 * A prefix that is not a plain integer is ignored rather than treated as
 * version zero: nothing this code writes produces one, so a non-numeric
 * directory is somebody else's object and must not be able to hold a version
 * number down.
 */
export async function listVersionDirectories(
  bucket: BundleBucket,
  projectId: string,
): Promise<number[]> {
  const prefix = projectPrefix(projectId);
  const versions: number[] = [];
  let pageToken: string | undefined;
  // Bounded so a mis-paginating server cannot spin here forever. 100 pages is
  // 100,000 directories at the default page size, far past anything real.
  for (let page = 0; page < 100; page += 1) {
    const [, nextQuery, apiResponse] = await bucket.getFiles({
      prefix,
      delimiter: '/',
      autoPaginate: false,
      ...(pageToken === undefined ? {} : { pageToken }),
    });
    for (const entry of prefixesOf(apiResponse)) {
      const name = entry.slice(prefix.length).replace(/\/$/, '');
      if (/^\d+$/.test(name)) versions.push(Number.parseInt(name, 10));
    }
    pageToken = pageTokenOf(nextQuery);
    if (pageToken === undefined) break;
  }
  return versions;
}

/**
 * Write one locale file, immutably.
 *
 * `resumable: false` because these are single-digit-megabyte JSON documents at
 * most: a resumable session is two extra round trips per locale, which is 110
 * of them on a 55-locale project. `BUNDLE_CACHE_CONTROL` is `immutable` and a
 * year long, which is only safe BECAUSE the path carries the version -- see
 * `bundle.ts`, where the two cache lifetimes are set and the difference is
 * explained.
 *
 * See this module's header for what `ifGenerationMatch` does and does not
 * guarantee locally.
 */
export async function writeLocaleBundle(
  bucket: BundleBucket,
  projectId: string,
  version: number,
  file: RenderedBundle,
): Promise<void> {
  await bucket.file(localeBundlePath(projectId, version, file.locale)).save(file.body, {
    resumable: false,
    contentType: 'application/json; charset=utf-8',
    metadata: { cacheControl: BUNDLE_CACHE_CONTROL },
    preconditionOpts: { ifGenerationMatch: 0 },
  });
}

/**
 * Write the manifest.
 *
 * NO PRECONDITION HERE, and that is the difference between the two objects: the
 * manifest is the only mutable thing in a bundle tree (`bundle.ts` says so in
 * its first line) and every publish is supposed to replace it. Its cache
 * lifetime is 60 seconds rather than a year for the same reason -- clients poll
 * it, and a version they cannot see for a year is a version that never shipped.
 */
export async function writeManifest(
  bucket: BundleBucket,
  projectId: string,
  body: string,
): Promise<void> {
  await bucket.file(manifestPath(projectId)).save(body, {
    resumable: false,
    contentType: 'application/json; charset=utf-8',
    metadata: { cacheControl: MANIFEST_CACHE_CONTROL },
  });
}
