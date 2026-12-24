/**
 * Turning a project's keys into the bytes that go into Storage.
 *
 * Pure, like `@locapush/shared`'s status and coverage modules and for the same
 * reason: no Firestore, no bucket, no clock it did not receive. Everything that
 * decides WHAT SHIPS is here and is unit tested without an emulator, so the
 * emulator suite is left to prove only that the bytes landed where they were
 * supposed to.
 *
 * Three rules are load-bearing and none of them is re-decided anywhere else.
 *
 * 1. A KEY WHOSE TARGET STRING IS `empty` IS OMITTED FROM THAT LOCALE'S BUNDLE.
 *    The SDK falls back to the source locale for a key it cannot find, so
 *    omitting the key shows the source string; shipping `""` would show a blank
 *    box. This is the same rule `coverage.ts` measures against -- "only an
 *    `empty` cell falls back" -- so coverage and the bundle agree by
 *    construction rather than by coincidence.
 *
 *    The predicate itself is `shipsString` in `@locapush/shared`'s `bundle.ts`, not
 *    here. It was declared here, and the panel's Publish screen answered the
 *    same question by counting status buckets -- a second implementation that
 *    could not see `translations` at all. See that function for what was
 *    measured, and `bundle.ts`'s header for why a predicate two ends ask has to
 *    be one function.
 *
 * 2. THE OUTPUT IS BYTE-DETERMINISTIC, AND DEPENDS ON THE CONTENT ALONE. Keys
 *    are serialised in sorted order, so the same content always produces the
 *    same JSON and therefore the same hash. Firestore does not promise a stable
 *    document order across reads, and without the sort a republish of unchanged
 *    content would produce a different hash, and every installed app would
 *    re-download every locale for nothing.
 *
 *    The version is the other half of that, and it is enforced by ABSENCE:
 *    {@link BuildBundlesInput} does not carry one, so no code here can stamp
 *    one into a body even by accident. A locale file used to embed its own `v`,
 *    which is exactly the "different hash for identical content" failure rule 2
 *    exists to prevent -- identical Turkish hashed `5e61837c` at v12 and
 *    `6158c4c0` at v13. See `bundle.ts`'s header. The version reaches the
 *    client through the manifest and the path, both of which it reads first.
 *
 * 3. A LOCALE WITH NOTHING TO SHIP IS NOT PUBLISHED AT ALL, AND THE SOURCE LOCALE
 *    IS EXEMPT. A bundle names only the locales it can actually serve (product
 *    owner, 2026-09-15), so a target every one of whose cells was omitted by
 *    rule 1 gets no file and no manifest entry.
 *
 *    Measured on the first real release, project `<id>`: 53
 *    files, of which `nb` shipped as `{"locale":"nb","dir":"ltr","strings":{}}`
 *    -- 40 bytes, plus 114 bytes of manifest entry, per untranslated locale on
 *    every update check. The bytes are the small half. `Locapush.availableLocales` is
 *    built from the manifest, so an entry that serves nothing puts a locale in
 *    the app's own locale picker that renders the source language when chosen.
 *
 *    An absent locale is handled by the SDK by design, which is why this is safe
 *    rather than merely cheaper: `resolveChain` (`locale_codes.dart`) intersects
 *    the fallback chain with what the bundle holds, so a locale the manifest
 *    does not name falls back to the source. Driven end to end over a real `Locapush`
 *    in `packages/locapush_flutter/test/absent_locale_test.dart`.
 *
 *    THE SOURCE LOCALE SHIPS WHATEVER IT HOLDS, and {@link bundleShipsLocale}
 *    says so as its own branch rather than leaving it to the fact that a source
 *    locale usually has strings. It is the end of every fallback chain: a
 *    manifest that named a `sourceLocale` it carried no entry for would be
 *    refused by `checkBundleServing` and would leave an app with nothing to fall
 *    back TO. A project with no keys at all publishes exactly one file for
 *    exactly that reason.
 */

import { createHash } from 'node:crypto';
import {
  BUNDLE_HASH_LENGTH,
  isRtlLocale,
  localeBundleRelativePath,
  type BundleManifest,
  type LocaleBundle,
  type ManifestLocaleEntry,
  type TextDirection,
  type TranslationStatus,
  shipsString,
} from '@locapush/shared';

/**
 * The slice of a key document a bundle is built from.
 *
 * It is `KeyState` plus the name, which means a `KeyDoc` read straight out of
 * Firestore satisfies it and so does anything `@locapush/shared`'s status
 * transitions produced.
 */
export interface PublishableKey {
  name: string;
  translations: Record<string, string>;
  status: Record<string, TranslationStatus>;
}

/**
 * NO `version` FIELD, deliberately -- see rule 2 in this module's header. What a
 * bundle contains must be a function of the project's content and nothing else,
 * and the cheapest way to guarantee that is to not hand the builder the version
 * at all. `buildManifest` takes it separately, because the manifest is where it
 * belongs.
 */
export interface BuildBundlesInput {
  sourceLocale: string;
  /** The project's target locales, as `ProjectDoc.locales` holds them. */
  locales: readonly string[];
  /** `ProjectDoc.rtlLocales`: the project's own statement about its targets. */
  rtlLocales: readonly string[];
  keys: readonly PublishableKey[];
}

/**
 * Every locale the bundle could carry, source first, deduplicated.
 *
 * CANDIDATES, not the published set: rule 3 drops the ones that turn out to
 * carry nothing, and it can only be applied once the strings are rendered. This
 * function answers "which locales does this project have to say something
 * about", which is the project's own list plus the source.
 *
 * The source locale is published like any other locale -- the manifest names it
 * in `sourceLocale` AND carries an entry for it -- because the SDK needs the
 * source strings to fall back to when a target string was omitted by rule 1.
 * Source first so the manifest reads in the order a human would write it; the
 * rest keep the project document's order, which is the order the panel shows.
 */
export function bundleLocales(sourceLocale: string, locales: readonly string[]): string[] {
  const ordered = [sourceLocale];
  for (const locale of locales) {
    if (locale !== sourceLocale && !ordered.includes(locale)) ordered.push(locale);
  }
  return ordered;
}

/**
 * Which way a locale reads.
 *
 * `ProjectDoc.rtlLocales` wins, because it is the project's own statement and a
 * project is allowed to disagree with the catalogue. It CANNOT cover the source
 * locale, though: it is documented as a subset of `locales`, and `locales`
 * excludes the source. So the source locale -- and only the source locale --
 * falls back to `@locapush/shared`'s catalogue, which is what a project with an
 * Arabic source string needs.
 */
export function localeDirection(
  locale: string,
  sourceLocale: string,
  rtlLocales: readonly string[],
): TextDirection {
  if (rtlLocales.includes(locale)) return 'rtl';
  if (locale === sourceLocale && isRtlLocale(locale)) return 'rtl';
  return 'ltr';
}

/** One locale's file: every key that ships a string in it, in sorted key order (rule 2). */
export function buildLocaleBundle(input: BuildBundlesInput, locale: string): LocaleBundle {
  const strings: Record<string, string> = {};
  const names = input.keys
    .filter((key) => shipsString(key, locale, input.sourceLocale))
    .map((key) => key.name)
    .sort();
  const byName = new Map(input.keys.map((key) => [key.name, key]));
  for (const name of names) {
    const text = byName.get(name)?.translations[locale];
    if (text !== undefined) strings[name] = text;
  }
  return {
    locale,
    dir: localeDirection(locale, input.sourceLocale, input.rtlLocales),
    strings,
  };
}

/**
 * Whether a rendered locale belongs in the published bundle at all: rule 3.
 *
 * Asked of the RENDERED object rather than of the keys, because the rendered
 * object is what would be written. "This locale ships nothing" and "its
 * `strings` came out empty" are then the same statement rather than two
 * derivations that could drift -- the panel asks the forward-looking version of
 * the same question through `localesWithNothingToShip` in `@locapush/shared`, and
 * both stand on `shipsString`.
 *
 * THE SOURCE LOCALE IS EXEMPT, AS ITS OWN BRANCH. It ships even when it is empty
 * -- a project with no keys yet publishes `{"locale":"en","dir":"ltr",
 * "strings":{}}` and nothing else -- because every fallback chain ends there and
 * the manifest's `sourceLocale` must name an entry the manifest actually
 * carries. Leaving that to "the source locale always happens to have strings"
 * would be true of every real project and false of the one case that reaches
 * this line with an empty map.
 */
export function bundleShipsLocale(bundle: LocaleBundle, sourceLocale: string): boolean {
  if (bundle.locale === sourceLocale) return true;
  return Object.keys(bundle.strings).length > 0;
}

/** One file per locale that has something to serve, source first. */
export function buildLocaleBundles(input: BuildBundlesInput): LocaleBundle[] {
  return bundleLocales(input.sourceLocale, input.locales)
    .map((locale) => buildLocaleBundle(input, locale))
    .filter((bundle) => bundleShipsLocale(bundle, input.sourceLocale));
}

/**
 * The exact bytes of a locale file.
 *
 * No pretty-printing: this is downloaded by every installation of the app on
 * every version change, and the indentation of a 5,000-key file is real
 * bandwidth for no reader -- nobody opens a bundle to read it, and
 * `manifest.json` is the human-facing object. `JSON.stringify` preserves
 * insertion order for string keys, which is the sorted order
 * {@link buildLocaleBundle} inserted in, so rule 2 survives serialisation.
 *
 * The FIELD order -- `locale`, `dir`, `strings` -- comes from the object literal
 * in {@link buildLocaleBundle} for the same reason. It changes nothing for a
 * parser, but it is part of the bytes and therefore part of the hash, so
 * reordering the literal would re-download every locale on every install once.
 */
export function serializeBundle(bundle: LocaleBundle): string {
  return JSON.stringify(bundle);
}

/** The manifest's change-detection hash: the first 8 hex characters of SHA-256. */
export function hashBundleBody(body: string): string {
  return createHash('sha256').update(body, 'utf8').digest('hex').slice(0, BUNDLE_HASH_LENGTH);
}

/** One locale's file, ready to be written and to be named in the manifest. */
export interface RenderedBundle {
  locale: string;
  dir: TextDirection;
  body: string;
  hash: string;
  bytes: number;
}

/**
 * `bytes` is the BYTE length, not the string length.
 *
 * The manifest's `bytes` is what an SDK shows in a download progress indicator
 * and what a `Content-Length` has to agree with, and a Turkish or Arabic bundle
 * has far more bytes than characters. `String.length` here would understate
 * every non-ASCII locale, which is most of them.
 */
export function renderBundle(bundle: LocaleBundle): RenderedBundle {
  const body = serializeBundle(bundle);
  return {
    locale: bundle.locale,
    dir: bundle.dir,
    body,
    hash: hashBundleBody(body),
    bytes: Buffer.byteLength(body, 'utf8'),
  };
}

export interface BuildManifestInput {
  version: number;
  /** One instant, shared with the release document -- see `publish.ts`. */
  publishedAt: Date;
  sourceLocale: string;
  rendered: readonly RenderedBundle[];
}

/** The manifest that names a version's files. Paths are version-relative (see `bundle.ts`). */
export function buildManifest(input: BuildManifestInput): BundleManifest {
  const locales: Record<string, ManifestLocaleEntry> = {};
  for (const file of input.rendered) {
    locales[file.locale] = {
      path: localeBundleRelativePath(input.version, file.locale),
      hash: file.hash,
      bytes: file.bytes,
      dir: file.dir,
    };
  }
  return {
    version: input.version,
    publishedAt: input.publishedAt.toISOString(),
    sourceLocale: input.sourceLocale,
    locales,
  };
}

/** The manifest is the one object a human reads, so it is the one object that is indented. */
export function serializeManifest(manifest: BundleManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}
