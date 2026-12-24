/// What THIS DEVICE has on disk -- which is not what the publisher published.
///
/// This file is NOT part of the wire format and must never drift into
/// `wire.dart`: nothing writes it but the SDK, nothing reads it but the SDK,
/// and it never appears in a bucket or in an app's bundled assets. It exists
/// because the locale file stopped carrying `v` (`bundle.ts` header,
/// 2026-09-11): the bytes on disk now say nothing about which version they
/// belong to, and something has to.
///
/// THE MANIFEST IS NOT THAT SOMETHING. A cached manifest is a copy of the
/// publisher's document: it names every locale of the project, while a cache
/// written before 0.3.1 holds only the few in one fallback chain. Asking it
/// "where is my Turkish file" gets an answer about the bucket, which is the
/// wrong question when the point of asking is to avoid a download.
library;

import 'dart:convert';
import 'dart:typed_data';

import 'package:meta/meta.dart';

import 'bundle_root.dart';

/// The index's object name, beside `manifest.json` in the cache root.
///
/// Named for the cache and not for the bundle, because the cache directory has
/// otherwise been byte-for-byte a bundle root -- the same shape as the bucket
/// and the app's assets -- and a reader that found `index.json` there could
/// reasonably think the publisher wrote it.
const String cacheIndexObjectName = 'cache-index.json';

/// The SDK's record of the locale files it has actually written, and the
/// version they were written for.
///
/// It deliberately does NOT record hashes. A remembered hash is exactly what
/// would let a file corrupted on disk be carried forward as unchanged, so the
/// index answers only *where to look*; whether the bytes are still good is
/// decided by hashing the bytes that are actually there. See
/// `LocapushBundleUpdater`.
@immutable
class LocapushCacheIndex {
  const LocapushCacheIndex({required this.version, required this.paths});

  /// The state of a device that has never completed an update.
  ///
  /// Version `0` rather than `-1` or null: it is the same "nothing yet" every
  /// other version comparison in this package uses, and it can never equal a
  /// published version, which start at 1.
  factory LocapushCacheIndex.empty() => const LocapushCacheIndex(version: 0, paths: <String, String>{});

  /// Read an index, or [LocapushCacheIndex.empty] when there isn't a readable one.
  ///
  /// TOTAL, NEVER THROWING, and that asymmetry is the point: an index that is
  /// absent, truncated or written by a future SDK costs at worst a download
  /// that was not strictly necessary, while an exception here would turn a
  /// scribbled-on cache file into a refused update. The failure direction is
  /// chosen, not accidental.
  factory LocapushCacheIndex.parse(List<int> bytes) {
    final Object? decoded;
    try {
      decoded = jsonDecode(utf8.decode(bytes));
    } on FormatException {
      return LocapushCacheIndex.empty();
    }
    if (decoded is! Map<String, Object?>) return LocapushCacheIndex.empty();
    final Object? version = decoded['version'];
    final Object? locales = decoded['locales'];
    if (version is! int || locales is! Map<String, Object?>) return LocapushCacheIndex.empty();
    final Map<String, String> paths = <String, String>{};
    locales.forEach((String locale, Object? path) {
      if (path is String && path.isNotEmpty) paths[locale] = path;
    });
    return LocapushCacheIndex(version: version, paths: Map<String, String>.unmodifiable(paths));
  }

  /// The bundle version [paths] belongs to.
  final int version;

  /// Locale code to the relative path of that locale's file in the cache.
  ///
  /// The path is STORED, not rebuilt from [version] and the locale code. The
  /// manifest gives every entry an explicit `path` and the rest of this package
  /// reads by that string rather than reconstructing one -- see
  /// `LocapushManifestLocaleEntry.path` -- and an index that reconstructed it would
  /// be the one place in the SDK that assumes a layout the publisher is free to
  /// change.
  final Map<String, String> paths;

  /// The bytes to write. Compact JSON, locales in sorted order.
  ///
  /// Sorted so that two runs that cached the same files produce the same bytes,
  /// which is what makes a diff of a device's cache directory readable in a bug
  /// report.
  Uint8List encode() {
    final List<String> locales = paths.keys.toList()..sort();
    return Uint8List.fromList(
      utf8.encode(
        jsonEncode(<String, Object?>{
          'version': version,
          'locales': <String, String>{for (final String locale in locales) locale: paths[locale]!},
        }),
      ),
    );
  }
}

/// The cache index of a bundle root, or an empty one when it has none.
Future<LocapushCacheIndex> readCacheIndexFrom(LocapushBundleRoot root) async {
  final Uint8List? bytes = await root.read(cacheIndexObjectName);
  if (bytes == null) return LocapushCacheIndex.empty();
  return LocapushCacheIndex.parse(bytes);
}
