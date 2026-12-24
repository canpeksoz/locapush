/// The update path: read the manifest, decide, carry forward or download,
/// verify, commit.
///
/// FOUR RULES DECIDE EVERYTHING HERE, and each one is in this file exactly
/// once.
///
/// 1. ONLY A STRICTLY NEWER MANIFEST IS APPLIED. Equal or older is ignored.
///    This is not caution, it is what makes rollback correct: a rollback in
///    this system does NOT repoint the manifest at an old version directory,
///    it copies the old locale files forward into a NEW version. The publisher
///    can only do that because every client refuses to move backwards -- a
///    client that applied an older manifest would be stranded on the bad copy
///    the moment a rollback was published as a lower number, with no way for
///    anyone to push it forward.
///
/// 2. A FILE THAT DOES NOT HASH TO WHAT THE MANIFEST SAYS FAILS THE WHOLE
///    UPDATE. Not that file, the whole update. Bytes are gathered in memory and
///    nothing touches the cache until every required file has been verified, so
///    a rejection leaves the previous bundle exactly as it was -- complete,
///    readable, still the version the manifest names.
///
/// 3. EVERY PUBLISHED LOCALE IS DOWNLOADED, not only the ones on screen. A
///    person can switch language at any moment, offline included, and once the
///    cache is the newer root it is the only one asked. Until 0.3.1 only the
///    current fallback chain was fetched: a switch after an update then showed
///    the source language, although the app's own bundled copy had the text, and
///    nothing repaired it before the next publish. Rule 4 is what keeps this
///    cheap: after the first update only changed locales cost a request.
///
/// 4. A LOCALE WHOSE CONTENT DID NOT CHANGE IS CARRIED FORWARD, NOT
///    DOWNLOADED. If the manifest's `hash` for a locale equals the hash of the
///    bytes already in the cache, those bytes ARE the new file: they are
///    written to the new version's path and the version pointer moves, with no
///    request made.
///
/// RULE 4 WAS DELIBERATELY ABSENT UNTIL 2026-09-11, AND WHY IT IS NOW HERE IS
/// WORTH THE PARAGRAPH. The manifest's `hash` is documented as being "for
/// change detection" (`bundle.ts`), but every locale file used to embed its own
/// version as `v` and the hash was taken over the body including that field, so
/// the same Turkish strings published at v12 and v13 were different bytes and
/// therefore different hashes. The hash could only ever say "this is a
/// different version", which the version number had already said, and a
/// carry-forward branch would have been code no production publish could reach
/// and no honest test could cover. It was reported to the shared contract's
/// owner rather than worked around; `v` left the body, and `LocaleBundle` is
/// now `locale, dir, strings`, which makes the hash a CONTENT hash by
/// construction. That is the single property this rule stands on -- if a
/// version-dependent field ever returns to the body, this branch silently stops
/// firing and the only symptom is the bandwidth bill it was built to remove.
///
/// MEASURED in `test/updater_test.dart` ("the saving, measured"): a six-locale
/// project and one publish that fixes one Turkish string. The device downloads
/// the Turkish file and nothing else. The numbers come out of the HTTP client
/// this code actually drove, against a run whose cache has no index and so can
/// carry nothing forward.
library;

import 'dart:typed_data';

import 'package:meta/meta.dart';

import 'bundle_root.dart';
import 'cache_index.dart';
import 'http_client.dart';
import 'wire.dart';

/// What one refresh did.
enum LocapushRefreshOutcome {
  /// A newer manifest was fetched, verified and committed to the cache.
  updated,

  /// The published manifest is not newer than what the app already has.
  upToDate,

  /// A newer manifest existed but its bytes did not check out. The previous
  /// bundle is untouched.
  rejected,

  /// The manifest could not be fetched at all: offline, 404, 5xx, timeout.
  unreachable,
}

/// The result of one refresh, including why it ended that way.
@immutable
class LocapushRefreshResult {
  const LocapushRefreshResult(
    this.outcome, {
    this.version,
    this.reason,
    this.carriedForward = const <String>[],
  });

  final LocapushRefreshOutcome outcome;

  /// The remote manifest's version when one was read, otherwise `null`.
  final int? version;

  /// Human-readable detail, for a log line or a bug report. Never shown to a
  /// user.
  final String? reason;

  /// The locales rule 4 took from the cache instead of the network, sorted.
  ///
  /// Reported rather than merely done, because the saving is invisible
  /// otherwise: a host looking at a working update has no way to tell a
  /// carry-forward from a download, and "why is my egress bill flat" is the
  /// question this answers. It is NOT what the tests check rule 4 with -- they
  /// assert on the requests the HTTP client did and did not receive, because a
  /// field can say a file was carried while the code fetched it anyway.
  final List<String> carriedForward;

  bool get didUpdate => outcome == LocapushRefreshOutcome.updated;

  @override
  String toString() =>
      'LocapushRefreshResult(${outcome.name}, version: $version, reason: $reason, '
      'carriedForward: $carriedForward)';
}

/// Fetches and commits bundle updates. Holds no strings and no locale state.
class LocapushBundleUpdater {
  LocapushBundleUpdater({
    required this.projectId,
    required this.bundleBaseUrl,
    required this.httpClient,
    required this.cache,
  });

  final String projectId;
  final String bundleBaseUrl;
  final LocapushHttpClient httpClient;
  final LocapushMutableBundleRoot cache;

  /// One update cycle.
  ///
  /// [activeVersion] is the version the app is CURRENTLY SHOWING, which is the
  /// newer of its cache and its bundled assets -- not the cache alone. An app
  /// updated through the store ships assets from a later publish than whatever
  /// its old cache holds, and comparing against the cache would re-download a
  /// version the binary already contains.
  Future<LocapushRefreshResult> refresh({required int activeVersion}) async {
    final LocapushHttpResponse response;
    try {
      response = await httpClient.get(manifestUri(bundleBaseUrl, projectId));
    } on Object catch (error) {
      // Every transport failure is one outcome. Offline is the expected state
      // of a phone, not an exception worth distinguishing from a 502.
      return LocapushRefreshResult(LocapushRefreshOutcome.unreachable, reason: '$error');
    }
    if (!response.isOk) {
      return LocapushRefreshResult(
        LocapushRefreshOutcome.unreachable,
        reason: 'manifest HTTP ${response.statusCode}',
      );
    }

    final LocapushBundleManifest manifest;
    try {
      manifest = LocapushBundleManifest.parse(response.bodyBytes);
    } on LocapushFormatException catch (error) {
      // Rejected, not unreachable: the server answered, and what it said was
      // not a manifest. Applying it is what rule 2 forbids.
      return LocapushRefreshResult(LocapushRefreshOutcome.rejected, reason: error.reason);
    }

    // Rule 1, and the only place it is decided.
    if (manifest.version <= activeVersion) {
      return LocapushRefreshResult(
        LocapushRefreshOutcome.upToDate,
        version: manifest.version,
        reason: 'published v${manifest.version} is not newer than active v$activeVersion',
      );
    }

    // shortcut: an update cut off partway starts over at the next check; keep
    // verified files by hash when releases grow past a few megabytes.
    final Map<String, Uint8List> pending = <String, Uint8List>{};
    final List<String> carried = <String>[];

    // What this device actually holds, as the SDK recorded it -- not what the
    // cached manifest claims the project publishes. Read once, before the loop,
    // because it is one object and the loop asks it a question per locale.
    final LocapushCacheIndex index = await readCacheIndexFrom(cache);

    // Rule 3.
    for (final MapEntry<String, LocapushManifestLocaleEntry>(key: locale, value: entry)
        in manifest.locales.entries) {
      // Rule 4, and the only place it is decided.
      final Uint8List? unchanged = await _cachedBytesMatching(index, locale, entry.hash);
      if (unchanged != null) {
        pending[entry.path] = unchanged;
        carried.add(locale);
        continue;
      }

      final LocapushHttpResponse file;
      try {
        file = await httpClient.get(localeBundleUri(bundleBaseUrl, projectId, entry.path));
      } on Object catch (error) {
        return LocapushRefreshResult(
          LocapushRefreshOutcome.unreachable,
          version: manifest.version,
          reason: 'GET ${entry.path}: $error',
        );
      }
      if (!file.isOk) {
        return LocapushRefreshResult(
          LocapushRefreshOutcome.unreachable,
          version: manifest.version,
          reason: '${entry.path} HTTP ${file.statusCode}',
        );
      }
      // Rule 2. Nothing has been written yet and nothing will be.
      if (!hashMatches(file.bodyBytes, entry.hash)) {
        return LocapushRefreshResult(
          LocapushRefreshOutcome.rejected,
          version: manifest.version,
          reason: '${entry.path} hash ${bundleHash(file.bodyBytes)} != manifest ${entry.hash}',
        );
      }
      pending[entry.path] = file.bodyBytes;
    }

    // Every byte is verified before the first write, which is what makes a
    // rejection leave the previous bundle in place rather than half of two.
    // Carried bytes go through this same loop and land at the NEW version's
    // path, so the cache stays a plain bundle root -- one manifest, one version
    // directory, every file where the manifest says it is -- and `loadCatalog`,
    // `pruneVersionsExcept` and the bundled-assets reader need to know nothing
    // about rule 4. The copy is local; the saving being bought is network.
    for (final MapEntry<String, Uint8List> file in pending.entries) {
      await cache.writeLocaleFile(file.key, file.value);
    }
    // After the files and before the commit: see `writeCacheIndex`, where the
    // ordering is argued.
    await cache.writeCacheIndex(
      LocapushCacheIndex(
        version: manifest.version,
        paths: <String, String>{
          for (final MapEntry<String, LocapushManifestLocaleEntry>(key: locale, value: entry)
              in manifest.locales.entries)
            locale: entry.path,
        },
      ).encode(),
    );
    await cache.commitManifest(response.bodyBytes);
    await cache.pruneVersionsExcept(manifest.version);

    return LocapushRefreshResult(
      LocapushRefreshOutcome.updated,
      version: manifest.version,
      carriedForward: List<String>.unmodifiable(carried..sort()),
    );
  }

  /// The cached bytes for [locale] when they already are what [hash] names,
  /// otherwise `null`.
  ///
  /// THE HASH IS TAKEN OVER WHAT IS ON DISK, never over what the index
  /// remembered. That is the difference between "the manifest says this locale
  /// did not change" and "this device still has the bytes" -- a file the
  /// filesystem damaged between two launches would otherwise be carried forward
  /// on the strength of a remembered digest and then be skipped at load time by
  /// `loadCatalog`'s own check, leaving the user reading the fallback locale
  /// with no update able to repair it. It is also why the index stores no
  /// hashes at all: there is nothing there to be tempted by.
  ///
  /// Returning `null` is always safe -- it costs one download -- which is the
  /// direction every failure here takes: no index entry, no file, unreadable
  /// file, different bytes.
  Future<Uint8List?> _cachedBytesMatching(LocapushCacheIndex index, String locale, String hash) async {
    final String? path = index.paths[locale];
    if (path == null) return null;
    final Uint8List? bytes = await cache.read(path);
    if (bytes == null) return null;
    return hashMatches(bytes, hash) ? bytes : null;
  }
}
