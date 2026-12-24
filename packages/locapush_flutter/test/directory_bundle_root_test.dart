/// The production persistence path, against a real filesystem.
///
/// Everything else in this package's tests runs over an in-memory root, which
/// proves the rules but not that the bytes survive a process. This file writes
/// to a real temporary directory and reads back through the same code an app
/// runs on its next launch.
library;

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:locapush_flutter/locapush_flutter.dart';

import 'support/fakes.dart';

const String baseUrl = 'https://ota.example.com';
const String projectId = 'prj_8f2k1';

void main() {
  late Directory directory;
  late LocapushDirectoryBundleRoot root;

  setUp(() {
    directory = Directory.systemTemp.createTempSync('locapush_flutter_test');
    root = LocapushDirectoryBundleRoot(directory);
  });
  tearDown(() {
    if (directory.existsSync()) directory.deleteSync(recursive: true);
  });

  test('a directory that does not exist yet reads as an empty bundle root', () async {
    final LocapushDirectoryBundleRoot missing = LocapushDirectoryBundleRoot(
      Directory('${directory.path}/never-created'),
    );
    expect(await missing.read(manifestObjectName), isNull);
    expect(await missing.read('12/tr.json'), isNull);
    // And pruning it is not an error either.
    await missing.pruneVersionsExcept(12);
  });

  test('a locale file round-trips through a version directory', () async {
    final Uint8List body = localeBundleBytes(
      locale: 'tr',
      strings: <String, String>{'app.title': 'Locapush Türkçe'},
    );
    await root.writeLocaleFile('12/tr.json', body);

    expect(File('${directory.path}/12/tr.json').existsSync(), isTrue);
    expect(await root.read('12/tr.json'), body);
    // Bytes, unchanged: the hash the manifest promised still holds after a
    // write and a read.
    expect(bundleHash((await root.read('12/tr.json'))!), bundleHash(body));
  });

  test('the manifest is committed by rename, leaving no temporary behind', () async {
    await root.commitManifest(utf8.encode('{"version":1,"sourceLocale":"en","locales":{}}'));

    expect((await readManifestFrom(root))!.version, 1);
    expect(File('${directory.path}/$manifestObjectName.tmp').existsSync(), isFalse);

    // A second commit replaces the first rather than appending to it.
    await root.commitManifest(utf8.encode('{"version":2,"sourceLocale":"en","locales":{}}'));
    expect((await readManifestFrom(root))!.version, 2);
  });

  test('the cache index is replaced by rename too, and survives a prune', () async {
    await root.writeCacheIndex(
      const LocapushCacheIndex(version: 11, paths: <String, String>{'tr': '11/tr.json'}).encode(),
    );
    await root.writeCacheIndex(
      const LocapushCacheIndex(version: 12, paths: <String, String>{'tr': '12/tr.json'}).encode(),
    );

    expect(File('${directory.path}/$cacheIndexObjectName.tmp').existsSync(), isFalse);
    // Replaced, not appended to: a second write that left the first one's tail
    // behind would parse as nothing and silently disable rule 4 forever.
    expect((await readCacheIndexFrom(root)).version, 12);

    // Pruning takes version directories. The index is a root-level object like
    // the manifest and must outlive it, or the carry-forward loses its locator
    // on the very update that would have used it.
    await root.pruneVersionsExcept(12);
    expect((await readCacheIndexFrom(root)).paths, <String, String>{'tr': '12/tr.json'});
  });

  test('pruning removes other versions and nothing else', () async {
    await root.writeLocaleFile('11/tr.json', utf8.encode('old'));
    await root.writeLocaleFile('12/tr.json', utf8.encode('new'));
    await root.commitManifest(utf8.encode('{"version":12,"sourceLocale":"en","locales":{}}'));
    // Something that is not ours. `store.ts` applies the same rule to version
    // prefixes in the bucket: a non-numeric directory is somebody else's.
    Directory('${directory.path}/scratch').createSync();

    await root.pruneVersionsExcept(12);

    expect(Directory('${directory.path}/11').existsSync(), isFalse);
    expect(Directory('${directory.path}/12').existsSync(), isTrue);
    expect(Directory('${directory.path}/scratch').existsSync(), isTrue);
    expect(File('${directory.path}/$manifestObjectName').existsSync(), isTrue);
  });

  test('an update survives to the next launch with the network gone', () async {
    // The end-to-end claim this package exists to make: fetch once, then work
    // offline forever.
    final Map<String, Uint8List> published = bundleRootObjects(
      version: 12,
      sourceLocale: 'en',
      localeStrings: <String, Map<String, String>>{
        'en': <String, String>{'app.title': 'Locapush', 'cart.empty': 'Empty'},
        'tr': <String, String>{'app.title': 'Locapush Türkçe'},
      },
    );

    final LocapushRefreshResult result = await LocapushBundleUpdater(
      projectId: projectId,
      bundleBaseUrl: baseUrl,
      httpClient: FakeHttpClient(
        routesFor(baseUrl: baseUrl, projectId: projectId, objects: published),
      ),
      cache: root,
    ).refresh(activeVersion: 0);
    expect(result.outcome, LocapushRefreshOutcome.updated);

    // A fresh root over the same directory: a different process, same disk.
    final LocapushDirectoryBundleRoot relaunched = LocapushDirectoryBundleRoot(directory);
    // The index reached the disk too, which is what lets the NEXT launch carry
    // these files forward instead of fetching them again.
    expect((await readCacheIndexFrom(relaunched)).paths, <String, String>{
      'en': '12/en.json',
      'tr': '12/tr.json',
    });
    final LocapushCatalog catalog = (await loadCatalog(relaunched, 'tr'))!;
    expect(catalog.version, 12);
    expect(catalog.chain, <String>['tr', 'en']);
    expect(catalog.lookup('app.title'), 'Locapush Türkçe');
    // Omitted from Turkish, so it falls back -- which only works because the
    // source locale was cached alongside the locale that was asked for.
    expect(catalog.lookup('cart.empty'), 'Empty');
  });
}
