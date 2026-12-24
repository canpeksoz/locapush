/// Bundle roots for the tests, built out of the SDK's PUBLIC API only.
///
/// WHY THIS IS NOT AN IMPORT OF THE SDK'S OWN `test/support/fakes.dart`. That
/// file is inside `locapush_flutter`'s test directory and is not reachable from
/// another package; more to the point, it should not be. An integrator has
/// `package:locapush_flutter/locapush_flutter.dart` and nothing else, so a fixture built
/// on anything more than that would prove things about an API nobody can use.
/// Everything here comes through the public export: [bundleHash],
/// [LocapushDirectoryBundleRoot], [LocapushCacheIndex].
///
/// THE BYTES ARE THE PUBLISHER'S BYTES. `bundle-build.ts` serialises a locale
/// file as compact JSON with the fields in the order `locale, dir, strings` and
/// the keys sorted, and the manifest's hash is taken over exactly those bytes.
/// A fixture that pretty-printed, reordered the fields or wrote its hashes by
/// hand would be a format no publisher produces -- and every hash check in the
/// SDK would then be measuring the fixture rather than the bundle. The hashes
/// below are COMPUTED with the SDK's own [bundleHash] for the same reason: a
/// typed hash tests the typist.
///
/// There is deliberately no `version:` on a locale file. The field left the
/// body on 2026-09-11 (`packages/shared/src/bundle.ts`), which is what makes
/// the manifest's hash a content hash, and a helper that could put one back
/// would let a test prove carry-forward against a format that does not exist.
library;

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:locapush_flutter/locapush_flutter.dart';

/// One locale's content, as a publisher would have built it.
class LocaleFixture {
  const LocaleFixture({required this.strings, this.rtl = false});

  final Map<String, String> strings;

  /// What the PUBLISHER says about this locale's direction.
  ///
  /// It reaches both the locale file and the manifest entry, because
  /// `localeDirection` in `bundle-build.ts` decides it once and writes it to
  /// both. A fixture that let the two disagree could make a test pass on the
  /// field the SDK does not read.
  final bool rtl;

  String get dir => rtl ? 'rtl' : 'ltr';
}

/// The bytes of one locale file, byte-identical to `serializeBundle`.
Uint8List localeFileBytes(String locale, LocaleFixture fixture) {
  final List<String> names = fixture.strings.keys.toList()..sort();
  return Uint8List.fromList(
    utf8.encode(
      jsonEncode(<String, Object?>{
        'locale': locale,
        'dir': fixture.dir,
        'strings': <String, String>{for (final String name in names) name: fixture.strings[name]!},
      }),
    ),
  );
}

/// A whole bundle root -- `manifest.json` beside `{version}/{locale}.json` --
/// keyed by the relative path every [LocapushBundleRoot] reads by.
Map<String, Uint8List> bundleObjects({
  required int version,
  required String sourceLocale,
  required Map<String, LocaleFixture> locales,
  String publishedAt = '2026-09-11T10:00:00Z',
}) {
  final Map<String, Uint8List> files = <String, Uint8List>{
    for (final MapEntry<String, LocaleFixture> entry in locales.entries)
      entry.key: localeFileBytes(entry.key, entry.value),
  };
  final Map<String, Object?> manifestLocales = <String, Object?>{
    for (final MapEntry<String, LocaleFixture> entry in locales.entries)
      entry.key: <String, Object?>{
        'path': '$version/${entry.key}.json',
        'hash': bundleHash(files[entry.key]!),
        'bytes': files[entry.key]!.length,
        'dir': entry.value.dir,
      },
  };
  return <String, Uint8List>{
    manifestObjectName: Uint8List.fromList(
      utf8.encode(
        jsonEncode(<String, Object?>{
          'version': version,
          'publishedAt': publishedAt,
          'sourceLocale': sourceLocale,
          'locales': manifestLocales,
        }),
      ),
    ),
    for (final MapEntry<String, Uint8List> entry in files.entries)
      '$version/${entry.key}.json': entry.value,
  };
}

/// Write a bundle root to a real directory, through the SDK's real writer.
///
/// [LocapushDirectoryBundleRoot] rather than a map in memory, and in the SDK's own
/// write order -- locale files, then the cache index, then the manifest -- so a
/// cache built here is a cache the updater could have left behind. The offline
/// proof turns on the app reading a directory on disk; a fixture that faked the
/// directory would be proving something about the fixture.
Future<LocapushDirectoryBundleRoot> writeBundleRoot(
  Directory directory,
  Map<String, Uint8List> objects, {
  required int version,
  bool withCacheIndex = true,
}) async {
  final LocapushDirectoryBundleRoot root = LocapushDirectoryBundleRoot(directory);
  final Map<String, String> paths = <String, String>{};
  for (final MapEntry<String, Uint8List> object in objects.entries) {
    if (object.key == manifestObjectName) continue;
    await root.writeLocaleFile(object.key, object.value);
    paths[object.key.split('/').last.replaceAll('.json', '')] = object.key;
  }
  if (withCacheIndex) {
    await root.writeCacheIndex(LocapushCacheIndex(version: version, paths: paths).encode());
  }
  await root.commitManifest(objects[manifestObjectName]!);
  return root;
}

/// A bundle root held in memory, for the tests whose subject is the WIDGET.
///
/// MEASURED 2026-09-11, AND THE REASON THIS EXISTS AT ALL: a `testWidgets` body
/// runs inside `FakeAsync`, and a real `dart:io` future created in there never
/// completes -- the fake clock advances but the event loop the OS would answer
/// on is not serviced, so `await File.readAsBytes()` hangs until the test times
/// out. The first draft of these suites did exactly that and sat there for five
/// minutes with no output.
///
/// The two ways out are `tester.runAsync`, which is what the proofs that MUST
/// touch a real directory use, and a root whose futures complete on the
/// microtask queue, which FakeAsync does drain. This is the second. It is used
/// only where the claim is about the screen -- that tapping a chip switches
/// language, that a version appears -- and never where the claim is about disk.
class MemoryBundleRoot extends LocapushMutableBundleRoot {
  MemoryBundleRoot(Map<String, Uint8List> objects) : _objects = Map<String, Uint8List>.of(objects);

  final Map<String, Uint8List> _objects;

  @override
  Future<Uint8List?> read(String relativePath) async => _objects[relativePath];

  @override
  Future<void> writeLocaleFile(String relativePath, List<int> bytes) async =>
      _objects[relativePath] = Uint8List.fromList(bytes);

  @override
  Future<void> writeCacheIndex(List<int> bytes) async =>
      _objects[cacheIndexObjectName] = Uint8List.fromList(bytes);

  @override
  Future<void> commitManifest(List<int> bytes) async =>
      _objects[manifestObjectName] = Uint8List.fromList(bytes);

  @override
  Future<void> pruneVersionsExcept(int keepVersion) async {
    final RegExp directory = RegExp(r'^(\d+)/');
    _objects.removeWhere((String path, Uint8List _) {
      final Match? match = directory.firstMatch(path);
      return match != null && match.group(1) != keepVersion.toString();
    });
  }
}

/// An HTTP client that answers from a table of URLs and records every request.
///
/// A URL with no entry is a 404, which is what an unpublished project's
/// manifest really is. It opens no socket, so its futures complete on the
/// microtask queue and a `testWidgets` body can drive a whole refresh cycle --
/// see [MemoryBundleRoot] for why that matters.
///
/// This is a double for the EDGE only: every test using it still runs the real
/// manifest parser, the real hash check, the real version comparison and the
/// real commit ordering. It supplies bytes, not answers.
class MapHttpClient implements LocapushHttpClient {
  MapHttpClient(this.routes);

  /// URL string to the bytes served for it.
  final Map<String, Uint8List> routes;

  /// Every URL requested, in order. A URL's ABSENCE from this list is the only
  /// proof that cannot be faked by a correct-looking result.
  final List<String> requests = <String>[];

  bool closed = false;

  @override
  Future<LocapushHttpResponse> get(Uri url) async {
    requests.add(url.toString());
    final Uint8List? body = routes[url.toString()];
    return LocapushHttpResponse(
      statusCode: body == null ? 404 : 200,
      bodyBytes: body ?? Uint8List(0),
    );
  }

  @override
  void close() => closed = true;
}

/// A bundle root's objects keyed by the URL they would be served from.
Map<String, Uint8List> routesFor({
  required String baseUrl,
  required String projectId,
  required Map<String, Uint8List> objects,
}) => <String, Uint8List>{
  for (final MapEntry<String, Uint8List> entry in objects.entries)
    localeBundleUri(baseUrl, projectId, entry.key).toString(): entry.value,
};

/// An HTTP client that opens no socket and RECORDS what it was asked for.
///
/// It throws as well, so a stray request surfaces where it was made -- but the
/// throw is not the instrument and must not be mistaken for one: the updater
/// treats every exception from a client as "unreachable" and swallows it by
/// design, so a test that only threw would go green on a launch that did reach
/// for the network. The assertion that means something is [requests] being
/// empty, and every test using this client makes it.
class ForbiddenHttpClient implements LocapushHttpClient {
  /// Every URL asked for, in order.
  final List<String> requests = <String>[];

  bool closed = false;

  @override
  Future<LocapushHttpResponse> get(Uri url) async {
    requests.add(url.toString());
    throw StateError('This test asked for $url, and it was supposed to touch no network.');
  }

  @override
  void close() => closed = true;
}
