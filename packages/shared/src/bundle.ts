/**
 * The published bundle format.
 *
 * A publish writes one immutable directory per version plus a manifest that names it. Clients read
 * the manifest often and a versioned locale file exactly once, which is why the two carry very
 * different cache lifetimes.
 *
 * THE VERSION IS NOT IN THE BODY, AND THAT IS THE WHOLE POINT OF THE HASH. A locale file used to
 * carry its own `v`, which made {@link ManifestLocaleEntry.hash} -- documented right below as
 * "for change detection" -- unusable for change detection: the version is part of the serialised
 * body, so identical Turkish hashed `5e61837c` at v12 and `6158c4c0` at v13 (measured against the
 * publisher's own serialisation). Every publish therefore cost every install a fresh download of
 * every locale, including the 55 nobody had touched.
 *
 * The version is already in two places that a client reads before it reads a byte of the body --
 * {@link BundleManifest.version} and the path {@link localeBundlePath} builds -- so a third copy
 * inside the file bought nothing and cost the hash. With it gone the hash is a CONTENT HASH BY
 * CONSTRUCTION: the same strings hash the same at every version, so a client can carry an unchanged
 * locale forward instead of re-fetching it, and a rollback copies bytes rather than rewriting them.
 *
 * That property is the trap. Adding any version-dependent field back to {@link LocaleBundle} --
 * `v`, a published-at, a release id -- silently un-does it, and nothing would fail loudly: the
 * bundles would still parse, the apps would still work, and the only symptom would be a bandwidth
 * bill that scales with locale count. `bundle-build.test.ts` pins it as bytes, and
 * `rules-tests/publish.test.ts` pins it across two real publishes.
 */

import type { KeyState, TranslationStatus } from './status';
import { PRODUCTION_BUNDLES_BUCKET } from './deployment';

/** Reading direction of a locale's script. */
export type TextDirection = 'ltr' | 'rtl';

/** One locale's entry in the manifest: where its file is and what it weighs. */
export interface ManifestLocaleEntry {
  /** Version-relative path, e.g. `12/tr.json`. */
  path: string;
  /** First 8 hex characters of the file's SHA-256, for change detection. */
  hash: string;
  bytes: number;
  dir: TextDirection;
}

/** `bundles/{projectId}/manifest.json` — the only mutable object in a bundle. */
export interface BundleManifest {
  version: number;
  /** ISO 8601 UTC instant, e.g. `2026-09-09T10:00:00Z`. */
  publishedAt: string;
  sourceLocale: string;
  /**
   * Locale code to entry; the source locale is published like any other locale.
   *
   * ONLY THE LOCALES THE BUNDLE CAN SERVE, which since 2026-09-15 is not the project's target list:
   * a target no key ships a string in gets no file and no entry here (the publisher's rule 3), and
   * the source locale is always present because every fallback chain ends there. An SDK reading
   * this is reading exactly what it can resolve to — `Locapush.availableLocales` is built from these
   * keys, so an entry that served nothing offered a locale that rendered the source language.
   */
  locales: Record<string, ManifestLocaleEntry>;
}

/**
 * `bundles/{projectId}/{version}/{locale}.json` — immutable once written.
 *
 * Three fields, serialised in this order, and no version: see this module's header for why a
 * fourth one naming the version is what made the manifest's hash useless.
 */
export interface LocaleBundle {
  locale: string;
  dir: TextDirection;
  /** Key name to translated string; plural values are ICU strings. */
  strings: Record<string, string>;
}

/**
 * Whether one target cell reaches a published bundle at all.
 *
 * THE ONE DEFINITION OF "SHIPS", and it has to be one because two things ask it
 * from opposite ends: the publisher, deciding what to write into a locale file,
 * and the panel, deciding whether an edit is something to publish. They were
 * asking it differently, and the difference was a bug -- `writeMarkReviewed`
 * compared the TEXT and concluded that reviewing an `empty` cell changed
 * nothing, while the publisher would have started shipping that string. Caught
 * by the integration suite on 2026-09-11; see `KeyDoc.dirty`.
 *
 * `empty` is the rule a bundle is built on: an omitted key makes the app fall
 * back to the source locale, while a present-but-blank one paints nothing. A
 * blank string under a non-empty status is a malformed document and is read the
 * same way, because the RENDERED result is what the rule is about -- an app
 * given `""` draws a blank whatever the status field claims.
 *
 * The source-locale rule is NOT here: a stored `source` status on a locale that
 * is not the source locale is also absent, and that question needs the project's
 * source locale, which a caller comparing two states of the same cell does not
 * need to know. {@link shipsString}, right below, adds it.
 */
export function shipsTranslation(status: string | undefined, text: string | undefined): boolean {
  if (status === undefined || status === 'empty') return false;
  return (text ?? '') !== '';
}

/**
 * Whether one key ships a string in one locale: the WHOLE rule, source locale included.
 *
 * {@link shipsTranslation} plus the source-locale half. A stored `source` status on a locale that
 * is not the project's source locale is malformed in the same direction as a blank string under a
 * non-empty status, and reads as absent here -- exactly as `rollup.ts` and `coverage.ts` read it.
 *
 * IT LIVES HERE FOR THE REASON STATED ABOVE {@link shipsTranslation}, and this is the second time
 * that reason has had to be acted on. It was declared in `functions/src/publish/bundle-build.ts`,
 * where the publisher builds locale files with it, while the Publish screen's "N of M locales" row
 * counted status buckets instead and never looked at `translations` at all. Measured 2026-09-15
 * over all 428 key documents of the live project: the two rules AGREE on every key today -- 417
 * count 1 and ship 1, nine count 0 and ship 0, two count 51 and ship 51 -- because no live document
 * carries the shapes they disagree about. That is a property of today's data, not of the code: one
 * blank string under a `reviewed` status, or one `source` status on a target, and the screen would
 * have promised a locale the publisher omits. Two ends asking the same question of one function is
 * the only thing that closes that, which is what the header above already argued.
 */
export function shipsString(state: KeyState, locale: string, sourceLocale: string): boolean {
  const status: TranslationStatus | undefined = state.status[locale];
  if (status === 'source' && locale !== sourceLocale) return false;
  return shipsTranslation(status, state.translations[locale]);
}

/**
 * The target locales a publish would leave OUT of the bundle: the ones no key ships a string in.
 *
 * The rule the publisher applies is "a locale whose rendered `strings` object is empty is not
 * written and is not named in the manifest" (`functions/src/publish/bundle-build.ts`, rule 3). This
 * is that same rule asked forwards, over the keys the panel already holds, so the Publish screen
 * can say which targets will be missing BEFORE the button is pressed rather than leaving somebody
 * to discover it in a manifest.
 *
 * IT IS BUILT ON {@link shipsString} AND NOTHING ELSE, which is the whole reason it lives here
 * instead of in the panel. A locale is omitted exactly when no key ships a string in it, and
 * "ships" has one definition in this codebase for the reason stated above {@link shipsTranslation}
 * — the Publish screen already answered a neighbouring question by counting status buckets, and
 * the two rules disagree on a blank string under a `reviewed` status and on a stray `source`
 * status. Counting `empty` buckets here would rebuild that same disagreement in a new place.
 *
 * THE SOURCE LOCALE IS NEVER RETURNED, even when it is listed among the targets: it is the end of
 * every fallback chain and always ships. The order is the project's own, deduplicated — the order
 * the panel lists locales in.
 */
export function localesWithNothingToShip(
  keys: readonly KeyState[],
  input: { sourceLocale: string; locales: readonly string[] },
): string[] {
  const omitted: string[] = [];
  for (const locale of input.locales) {
    if (locale === input.sourceLocale || omitted.includes(locale)) continue;
    if (!keys.some((key) => shipsString(key, locale, input.sourceLocale))) omitted.push(locale);
  }
  return omitted;
}

/** The manifest is polled, so it is cached only briefly. */
export const MANIFEST_CACHE_CONTROL = 'public, max-age=60';

/** A versioned locale file never changes, so it is cached forever. */
export const BUNDLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

/** Manifest hashes are truncated to this many hex characters. */
export const BUNDLE_HASH_LENGTH = 8;

/**
 * The Cloud Storage bucket published bundles are written to and served from.
 *
 * IT IS NOT THE FIREBASE DEFAULT BUCKET, and the difference is the whole reason this constant
 * exists. `__FIREBASE_PROJECT_ID__.firebasestorage.app` is deliberately PRIVATE — it is where anything else
 * this project ever stores will land — and bundles are read by shipped apps over plain HTTP with
 * no credentials, which is IAM-governed and therefore bucket-wide. A separate bucket is what makes
 * "public" mean exactly the bundles. `docs/SELF-HOSTING.md`, step 1, creates it.
 *
 * Measured 2026-09-14, unauthenticated, on the two URLs a panel could print:
 *
 *   .../__FIREBASE_PROJECT_ID__-bundles/bundles/{id}/manifest.json          -> 404 NoSuchKey   (nothing published yet)
 *   .../__FIREBASE_PROJECT_ID__.firebasestorage.app/bundles/{id}/manifest.json -> 404 NoSuchBucket (serves nobody)
 *
 * The panel printed the second one for a week. It is one value, in one place, from now on.
 *
 * THE AUTHORITATIVE COPY IS `functions/.env.__FIREBASE_PROJECT_ID__`, because that is what the publisher
 * actually writes to at runtime through the `BUNDLES_BUCKET` param — a constant in the tree cannot
 * make a deployed function write somewhere else. This declaration is the value the panel and the
 * docs print, and `packages/shared/test/bundles-bucket.test.ts` reads that env file off disk and
 * fails if the two ever disagree. Same instrument as `allowed-domain.test.ts`, same reason: two
 * ends, no compiler between them.
 */
export const BUNDLES_BUCKET: string = PRODUCTION_BUNDLES_BUCKET;

/**
 * The bundle base URL every client is configured with: the bucket ROOT, nothing more.
 *
 * `manifestPath` below is `bundles/{projectId}/manifest.json` and the SDK appends it itself
 * (`wire.dart`: `bundleRootUrl`), so a base URL that already carries `bundles/{id}` asks for
 * `.../bundles/{id}/bundles/{id}/manifest.json` and gets a 404. That mistake is cheap to make and
 * expensive to diagnose, which is why the two halves are separate values here.
 *
 * It stays a DEFAULT rather than a law: a CDN or a custom domain can front this bucket later with
 * no SDK change and no re-release of any app (`DEPLOY.md`, "bundleBaseUrl stays configurable on
 * purpose"). What the constant guarantees is that what the panel prints is what the deploy serves.
 */
export const DEFAULT_BUNDLE_BASE_URL = `https://storage.googleapis.com/${BUNDLES_BUCKET}`;

/** Every project has exactly one manifest, at a path a client can construct without a lookup. */
export function manifestPath(projectId: string): string {
  return `bundles/${projectId}/manifest.json`;
}

/** A locale file lives under its version, which is what makes it safe to cache immutably. */
export function localeBundlePath(projectId: string, version: number, locale: string): string {
  return `bundles/${projectId}/${version}/${locale}.json`;
}

/** Manifest entries store the path relative to the bundle root so a manifest can be moved wholesale. */
export function localeBundleRelativePath(version: number, locale: string): string {
  return `${version}/${locale}.json`;
}
