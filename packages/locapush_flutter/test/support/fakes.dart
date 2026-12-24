/// Test doubles for the two seams: the bundle root and the HTTP client.
///
/// They are doubles for the EDGES only. Every test that uses them still runs
/// the real manifest parser, the real hash check, the real version comparison
/// and the real commit ordering -- the fakes supply bytes and a filesystem, not
/// answers.
library;

import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:locapush_flutter/locapush_flutter.dart';

/// A bundle root in a map. Records what was written and in what order.
class MemoryBundleRoot extends LocapushMutableBundleRoot {
  MemoryBundleRoot([Map<String, List<int>>? initial]) {
    if (initial != null) {
      initial.forEach((String path, List<int> bytes) {
        objects[path] = Uint8List.fromList(bytes);
      });
    }
  }

  final Map<String, Uint8List> objects = <String, Uint8List>{};

  /// Every write, newest last, so a test can assert that the manifest was the
  /// LAST thing written.
  final List<String> writeLog = <String>[];

  @override
  Future<Uint8List?> read(String relativePath) async => objects[relativePath];

  @override
  Future<void> writeLocaleFile(String relativePath, List<int> bytes) async {
    objects[relativePath] = Uint8List.fromList(bytes);
    writeLog.add(relativePath);
  }

  @override
  Future<void> writeCacheIndex(List<int> bytes) async {
    objects[cacheIndexObjectName] = Uint8List.fromList(bytes);
    writeLog.add(cacheIndexObjectName);
  }

  @override
  Future<void> commitManifest(List<int> bytes) async {
    objects[manifestObjectName] = Uint8List.fromList(bytes);
    writeLog.add(manifestObjectName);
  }

  @override
  Future<void> pruneVersionsExcept(int keepVersion) async {
    final RegExp versionDirectory = RegExp(r'^(\d+)/');
    objects.removeWhere((String path, Uint8List _) {
      final Match? match = versionDirectory.firstMatch(path);
      return match != null && match.group(1) != keepVersion.toString();
    });
  }
}

/// One canned HTTP answer.
class FakeResponse {
  const FakeResponse(this.statusCode, this.bodyBytes);

  factory FakeResponse.ok(List<int> bytes) => FakeResponse(200, Uint8List.fromList(bytes));

  final int statusCode;
  final Uint8List bodyBytes;
}

/// An HTTP client that answers from a table and records what was asked for.
class FakeHttpClient implements LocapushHttpClient {
  FakeHttpClient([Map<String, FakeResponse>? routes]) : routes = routes ?? <String, FakeResponse>{};

  /// URL string to answer. A URL with no entry is a 404, which is what an
  /// unpublished project's manifest really is.
  final Map<String, FakeResponse> routes;

  /// Every URL requested, in order. A URL's ABSENCE from this list is how a
  /// test proves that an unchanged locale was carried forward rather than
  /// downloaded -- the only proof that cannot be faked by a correct-looking
  /// result.
  final List<String> requested = <String>[];

  /// Response body length per URL, so a test can measure what was actually
  /// pulled down rather than adding up what the fixture contains.
  final Map<String, int> bytesByUrl = <String, int>{};

  /// When set, every request throws this instead of answering: offline.
  Exception? throws;

  /// When true, every request hangs forever. A test that awaits something which
  /// awaits this will time out, which is the point.
  bool hang = false;

  bool closed = false;

  @override
  Future<LocapushHttpResponse> get(Uri url) async {
    requested.add(url.toString());
    if (hang) return Completer<LocapushHttpResponse>().future;
    final Exception? error = throws;
    if (error != null) throw error;
    final FakeResponse response =
        routes[url.toString()] ?? FakeResponse(404, Uint8List.fromList(const <int>[]));
    bytesByUrl[url.toString()] = response.bodyBytes.length;
    return LocapushHttpResponse(statusCode: response.statusCode, bodyBytes: response.bodyBytes);
  }

  @override
  void close() => closed = true;
}

/// The bytes of one locale file, exactly as `bundle-build.ts` serialises them:
/// compact JSON, `locale, dir, strings` in that order, keys sorted.
///
/// NO VERSION, AND NO `version:` PARAMETER TO PASS ONE. The field left the body
/// on 2026-09-11 and this fixture must not be able to put it back: a helper
/// that still took a version would let a test build bytes no publisher writes,
/// and rule 4 -- which stands entirely on the body being version-free -- would
/// then be proved against a format that does not exist. The version lives in
/// the path these bytes are stored at, which `bundleRootObjects` builds.
Uint8List localeBundleBytes({
  required String locale,
  required Map<String, String> strings,
  String dir = 'ltr',
}) {
  final List<String> names = strings.keys.toList()..sort();
  return Uint8List.fromList(
    utf8.encode(
      jsonEncode(<String, Object?>{
        'locale': locale,
        'dir': dir,
        'strings': <String, String>{for (final String name in names) name: strings[name]!},
      }),
    ),
  );
}

/// The bytes of a manifest naming the given locale files, with their real
/// hashes.
///
/// The hashes are computed rather than written by hand, because a fixture whose
/// hash was typed would be testing the typist. The hash function itself is
/// pinned separately against digests produced by Node in `wire_test.dart`, so
/// this convenience cannot hide a broken `bundleHash`.
Uint8List manifestBytes({
  required int version,
  required String sourceLocale,
  required Map<String, Uint8List> files,
  String publishedAt = '2026-09-10T10:00:00Z',
  Set<String> rtlLocales = const <String>{},
}) {
  final Map<String, Object?> locales = <String, Object?>{};
  files.forEach((String locale, Uint8List bytes) {
    locales[locale] = <String, Object?>{
      'path': '$version/$locale.json',
      'hash': bundleHash(bytes),
      'bytes': bytes.length,
      'dir': rtlLocales.contains(locale) ? 'rtl' : 'ltr',
    };
  });
  return Uint8List.fromList(
    utf8.encode(
      '${jsonEncode(<String, Object?>{'version': version, 'publishedAt': publishedAt, 'sourceLocale': sourceLocale, 'locales': locales})}\n',
    ),
  );
}

/// A whole bundle root: a manifest plus its locale files, ready to be a set of
/// bundled assets, a cache, or a table of HTTP routes.
/// [rtlLocales] reaches BOTH the manifest entry and the locale file's own
/// `dir`, because `localeDirection` in `bundle-build.ts` decides it once and
/// writes it to both. A fixture that let the two disagree could pass a test on
/// the field the SDK does not read.
Map<String, Uint8List> bundleRootObjects({
  required int version,
  required String sourceLocale,
  required Map<String, Map<String, String>> localeStrings,
  Set<String> rtlLocales = const <String>{},
}) {
  final Map<String, Uint8List> files = <String, Uint8List>{
    for (final MapEntry<String, Map<String, String>> entry in localeStrings.entries)
      entry.key: localeBundleBytes(
        locale: entry.key,
        strings: entry.value,
        dir: rtlLocales.contains(entry.key) ? 'rtl' : 'ltr',
      ),
  };
  return <String, Uint8List>{
    manifestObjectName: manifestBytes(
      version: version,
      sourceLocale: sourceLocale,
      files: files,
      rtlLocales: rtlLocales,
    ),
    for (final MapEntry<String, Uint8List> entry in files.entries)
      '$version/${entry.key}.json': entry.value,
  };
}

/// The same objects, keyed by the URL they would be served from.
Map<String, FakeResponse> routesFor({
  required String baseUrl,
  required String projectId,
  required Map<String, Uint8List> objects,
}) => <String, FakeResponse>{
  for (final MapEntry<String, Uint8List> entry in objects.entries)
    localeBundleUri(baseUrl, projectId, entry.key).toString(): FakeResponse.ok(entry.value),
};
