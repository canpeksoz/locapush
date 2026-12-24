/// The published bundle format, read.
///
/// This is the mirror of `packages/shared/src/bundle.ts` and it is a READER
/// ONLY. The bytes it parses are already being written by
/// `functions/src/publish/`, and every field name here is a wire name that
/// exists in a bucket right now -- changing one silently stops an app reading
/// releases that shipped before the change. Nothing in this file invents a
/// field, defaults a missing one to something convenient, or re-orders
/// anything.
///
/// It deliberately imports no Flutter: `bin/fetch_bundled_assets.dart` runs on
/// the plain Dart VM at build time and reads the same manifest with the same
/// code, so the assets an app ships and the bytes it later downloads are parsed
/// and hash-checked by one implementation rather than two that can drift.
library;

import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:meta/meta.dart';

/// Manifest hashes are truncated to this many hex characters.
///
/// `BUNDLE_HASH_LENGTH` in `packages/shared/src/bundle.ts`. Comparing more
/// characters than the publisher wrote would reject every file.
const int bundleHashLength = 8;

/// The manifest's own object name inside a bundle root.
const String manifestObjectName = 'manifest.json';

/// Reading direction of a locale's script, as the manifest states it.
enum LocapushTextDirection {
  ltr,
  rtl;

  /// The wire spells these `ltr` and `rtl`; anything else is not a direction.
  ///
  /// An unknown value reads as [ltr] rather than throwing. Direction is a
  /// presentation detail and a manifest written by a newer publisher must not
  /// be able to stop an older app from showing text at all.
  static LocapushTextDirection parse(Object? value) =>
      value == 'rtl' ? LocapushTextDirection.rtl : LocapushTextDirection.ltr;
}

/// Thrown when bytes that claim to be part of a bundle cannot be read as one.
///
/// Callers inside this package always catch it: a malformed remote manifest is
/// a refused update, never a crashed app. It carries the object name because
/// the one question worth answering in a bug report is *which* file was bad.
class LocapushFormatException implements Exception {
  const LocapushFormatException(this.objectName, this.reason);

  final String objectName;
  final String reason;

  @override
  String toString() => 'LocapushFormatException($objectName): $reason';
}

/// One locale's entry in the manifest: where its file is and what it weighs.
@immutable
class LocapushManifestLocaleEntry {
  const LocapushManifestLocaleEntry({
    required this.path,
    required this.hash,
    required this.bytes,
    required this.dir,
  });

  /// Version-relative path, e.g. `12/tr.json`.
  ///
  /// Version-relative, not absolute, is the whole reason a bundle tree can be
  /// copied wholesale -- and it is why `LocapushBundleRoot` reads by this string
  /// rather than reconstructing a path from the version number.
  final String path;

  /// First 8 hex characters of the file's SHA-256, for change detection.
  final String hash;

  /// The file's BYTE length, not its character length.
  final int bytes;

  final LocapushTextDirection dir;
}

/// `bundles/{projectId}/manifest.json` -- the only mutable object in a bundle.
@immutable
class LocapushBundleManifest {
  const LocapushBundleManifest({
    required this.version,
    required this.publishedAt,
    required this.sourceLocale,
    required this.locales,
  });

  /// Parse a manifest from its raw bytes.
  ///
  /// `version`, `sourceLocale` and `locales` are required: a manifest missing
  /// any of them cannot drive an update, and guessing would mean guessing the
  /// number that decides whether an app upgrades. `publishedAt` is not, because
  /// nothing in the SDK reads it -- the version is the ordering, per the
  /// bundle contract -- so its absence must not cost a user their update.
  factory LocapushBundleManifest.parse(List<int> bytes, {String objectName = manifestObjectName}) {
    final Object? decoded = _decodeJson(bytes, objectName);
    if (decoded is! Map<String, Object?>) {
      throw LocapushFormatException(objectName, 'manifest is not a JSON object');
    }
    final Object? version = decoded['version'];
    if (version is! int) {
      throw LocapushFormatException(objectName, 'version is ${version.runtimeType}, expected int');
    }
    final Object? sourceLocale = decoded['sourceLocale'];
    if (sourceLocale is! String || sourceLocale.isEmpty) {
      throw LocapushFormatException(objectName, 'sourceLocale is missing or empty');
    }
    final Object? locales = decoded['locales'];
    if (locales is! Map<String, Object?>) {
      throw LocapushFormatException(objectName, 'locales is not a JSON object');
    }

    final Map<String, LocapushManifestLocaleEntry> entries = <String, LocapushManifestLocaleEntry>{};
    locales.forEach((String locale, Object? raw) {
      if (raw is! Map<String, Object?>) {
        throw LocapushFormatException(objectName, 'locales.$locale is not a JSON object');
      }
      final Object? path = raw['path'];
      final Object? hash = raw['hash'];
      if (path is! String || path.isEmpty) {
        throw LocapushFormatException(objectName, 'locales.$locale.path is missing or empty');
      }
      if (hash is! String || hash.isEmpty) {
        throw LocapushFormatException(objectName, 'locales.$locale.hash is missing or empty');
      }
      final Object? bytesValue = raw['bytes'];
      entries[locale] = LocapushManifestLocaleEntry(
        path: path,
        hash: hash,
        // `bytes` drives nothing but a progress indicator, so an absent or
        // malformed one reads as zero rather than failing the whole manifest.
        bytes: bytesValue is int ? bytesValue : 0,
        dir: LocapushTextDirection.parse(raw['dir']),
      );
    });

    final Object? publishedAt = decoded['publishedAt'];
    return LocapushBundleManifest(
      version: version,
      publishedAt: publishedAt is String ? publishedAt : '',
      sourceLocale: sourceLocale,
      locales: Map<String, LocapushManifestLocaleEntry>.unmodifiable(entries),
    );
  }

  final int version;

  /// ISO 8601 UTC instant, or `''` when the manifest omitted it.
  final String publishedAt;

  /// The locale the other locales were translated from. It has an entry in
  /// [locales] like any other locale -- see `bundle-build.ts` -- which is what
  /// makes falling back to it possible.
  final String sourceLocale;

  final Map<String, LocapushManifestLocaleEntry> locales;
}

/// `bundles/{projectId}/{version}/{locale}.json` -- immutable once written.
///
/// THREE FIELDS, AND NO VERSION. The file used to open with `"v":12`, and that
/// one number is what made the manifest's `hash` -- documented as being "for
/// change detection" -- unable to detect a change: the version was part of the
/// hashed body, so identical Turkish hashed differently at v12 and at v13 and
/// every publish cost every install a fresh download of every locale it had.
/// The version is already in the manifest and in the path, both of which a
/// client reads before it reads a byte of a body, so the copy in the file
/// bought nothing. With it gone the hash is a CONTENT HASH BY CONSTRUCTION,
/// which is what `LocapushBundleUpdater`'s carry-forward stands on (`bundle.ts`
/// header, 2026-09-11).
///
/// Nothing here reads a version out of this file any more, and nothing should:
/// `LocapushCacheIndex` records which version the cached bytes belong to instead.
@immutable
class LocapushLocaleBundle {
  const LocapushLocaleBundle({required this.locale, required this.dir, required this.strings});

  /// Parse one locale file.
  ///
  /// A value that is not a string is DROPPED rather than coerced. `toString()`
  /// on a decoded JSON number would put `1` on screen where a translator wrote
  /// nothing, and the format's own rule is that an absent key falls back --
  /// which is a correct string -- while a coerced one cannot be fallen back
  /// from.
  ///
  /// An unknown field -- including a `v` written by a publisher older than
  /// 2026-09-11 -- is ignored rather than rejected, so an app that installs
  /// this version of the SDK still reads the bundle already on its disk.
  factory LocapushLocaleBundle.parse(List<int> bytes, {required String objectName}) {
    final Object? decoded = _decodeJson(bytes, objectName);
    if (decoded is! Map<String, Object?>) {
      throw LocapushFormatException(objectName, 'locale bundle is not a JSON object');
    }
    final Object? strings = decoded['strings'];
    if (strings is! Map<String, Object?>) {
      throw LocapushFormatException(objectName, 'strings is not a JSON object');
    }
    final Map<String, String> parsed = <String, String>{};
    strings.forEach((String key, Object? value) {
      if (value is String) parsed[key] = value;
    });
    final Object? locale = decoded['locale'];
    return LocapushLocaleBundle(
      locale: locale is String ? locale : '',
      dir: LocapushTextDirection.parse(decoded['dir']),
      strings: Map<String, String>.unmodifiable(parsed),
    );
  }

  final String locale;
  final LocapushTextDirection dir;

  /// Key name to translated string; plural values are ICU strings.
  final Map<String, String> strings;
}

/// The manifest's change-detection hash: the first 8 hex characters of SHA-256.
///
/// Hashed over the RAW BYTES as downloaded, never over a decoded-and-
/// re-encoded string. `bundle-build.ts` hashes the exact body it writes, so a
/// round trip through Dart's JSON codec -- which would drop the publisher's key
/// order and could re-escape a character differently -- would produce a
/// different digest and reject every file that was in fact intact.
String bundleHash(List<int> bytes) =>
    sha256.convert(bytes).toString().substring(0, bundleHashLength);

/// Whether downloaded bytes are the file the manifest named.
///
/// Case-insensitive because hex is; length-checked because `substring` on a
/// short digest throws, and a manifest written by hand could carry one.
bool hashMatches(List<int> bytes, String expected) =>
    expected.length == bundleHashLength &&
    bundleHash(bytes).toLowerCase() == expected.toLowerCase();

/// Everything under one project's bundle tree, as a URL prefix WITHOUT a
/// trailing slash.
///
/// `manifestPath()` in `bundle.ts` is `bundles/{projectId}/manifest.json`, so
/// the project prefix is the part before that file. Any trailing slashes on the
/// caller's base URL are trimmed rather than rejected: `https://host/` and
/// `https://host` are the same bucket, and an SDK that 404s on one of them
/// teaches developers nothing.
String bundleRootUrl(String bundleBaseUrl, String projectId) {
  var base = bundleBaseUrl;
  while (base.endsWith('/')) {
    base = base.substring(0, base.length - 1);
  }
  return '$base/bundles/$projectId';
}

/// The manifest URL for a project.
Uri manifestUri(String bundleBaseUrl, String projectId) =>
    Uri.parse('${bundleRootUrl(bundleBaseUrl, projectId)}/$manifestObjectName');

/// The URL of one locale file, from the version-relative path in its manifest
/// entry.
Uri localeBundleUri(String bundleBaseUrl, String projectId, String entryPath) =>
    Uri.parse('${bundleRootUrl(bundleBaseUrl, projectId)}/$entryPath');

/// Decode UTF-8 JSON, turning both failure modes into one [LocapushFormatException].
///
/// `utf8.decode` throws on malformed bytes and `jsonDecode` throws on malformed
/// JSON; a caller of this file only ever wants to know that the object was not
/// readable, and both are equally "do not apply this".
Object? _decodeJson(List<int> bytes, String objectName) {
  try {
    return jsonDecode(utf8.decode(bytes));
  } on FormatException catch (error) {
    throw LocapushFormatException(objectName, error.message);
  }
}
