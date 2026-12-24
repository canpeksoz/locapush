/// The update rules. One group per rule, and each one is driven through the
/// real fetch-verify-commit code with fake bytes.
library;

import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:locapush_flutter/locapush_flutter.dart';

import 'support/fakes.dart';

const String baseUrl = 'https://ota.example.com';
const String projectId = 'prj_8f2k1';

Map<String, Uint8List> release({required int version, String title = 'Locapush'}) => bundleRootObjects(
  version: version,
  sourceLocale: 'en',
  localeStrings: <String, Map<String, String>>{
    'en': <String, String>{'app.title': title},
    'tr': <String, String>{'app.title': '$title TR'},
  },
);

LocapushBundleUpdater updaterFor(FakeHttpClient client, MemoryBundleRoot cache) => LocapushBundleUpdater(
  projectId: projectId,
  bundleBaseUrl: baseUrl,
  httpClient: client,
  cache: cache,
);

void main() {
  group('rule 1: only a strictly newer manifest is applied', () {
    test('a newer version is downloaded and committed', () async {
      final MemoryBundleRoot cache = MemoryBundleRoot();
      final FakeHttpClient client = FakeHttpClient(
        routesFor(baseUrl: baseUrl, projectId: projectId, objects: release(version: 13)),
      );

      final LocapushRefreshResult result = await updaterFor(
        client,
        cache,
      ).refresh(activeVersion: 12);

      expect(result.outcome, LocapushRefreshOutcome.updated);
      expect(result.version, 13);
      expect(
        cache.objects.keys,
        containsAll(<String>['manifest.json', '13/tr.json', '13/en.json']),
      );
    });

    test('an EQUAL version is ignored', () async {
      final MemoryBundleRoot cache = MemoryBundleRoot();
      final FakeHttpClient client = FakeHttpClient(
        routesFor(baseUrl: baseUrl, projectId: projectId, objects: release(version: 12)),
      );

      final LocapushRefreshResult result = await updaterFor(
        client,
        cache,
      ).refresh(activeVersion: 12);

      expect(result.outcome, LocapushRefreshOutcome.upToDate);
      expect(cache.objects, isEmpty);
      // The manifest was fetched; nothing else was. A client that downloaded
      // locale files it was never going to apply would burn a data plan on
      // every poll.
      expect(client.requested, <String>['$baseUrl/bundles/$projectId/manifest.json']);
    });

    test(
      'an OLDER version is ignored, which is what makes rollback-by-copy-forward safe',
      () async {
        // A rollback in this system republishes the old strings at a HIGHER
        // version (README). If a client ever accepted a lower number, a publisher
        // who mistakenly pushed one would strand every installed app on it with
        // no way to push them forward.
        final MemoryBundleRoot cache = MemoryBundleRoot(release(version: 20));
        final FakeHttpClient client = FakeHttpClient(
          routesFor(baseUrl: baseUrl, projectId: projectId, objects: release(version: 11)),
        );

        final LocapushRefreshResult result = await updaterFor(
          client,
          cache,
        ).refresh(activeVersion: 20);

        expect(result.outcome, LocapushRefreshOutcome.upToDate);
        expect(result.version, 11);
        expect(cache.writeLog, isEmpty);
        // Still v20 on disk, untouched.
        expect((await readManifestFrom(cache))!.version, 20);
      },
    );
  });

  group('rule 2: a file that fails its hash fails the whole update', () {
    /// A published v13 whose `tr.json` is served with one character changed, so
    /// its bytes no longer hash to what the manifest promised.
    Map<String, FakeResponse> corruptedRoutes() {
      final Map<String, Uint8List> objects = release(version: 13, title: 'NEW');
      final Map<String, FakeResponse> routes = routesFor(
        baseUrl: baseUrl,
        projectId: projectId,
        objects: objects,
      );
      routes['$baseUrl/bundles/$projectId/13/tr.json'] = FakeResponse.ok(
        localeBundleBytes(locale: 'tr', strings: <String, String>{'app.title': 'TAMPERED'}),
      );
      return routes;
    }

    test('the update is rejected', () async {
      final MemoryBundleRoot cache = MemoryBundleRoot();
      final LocapushRefreshResult result = await updaterFor(
        FakeHttpClient(corruptedRoutes()),
        cache,
      ).refresh(activeVersion: 12);

      expect(result.outcome, LocapushRefreshOutcome.rejected);
      expect(result.version, 13);
      expect(result.reason, contains('13/tr.json'));
    });

    test('and the previously working bundle is left exactly as it was', () async {
      final Map<String, Uint8List> installed = release(version: 12, title: 'OLD');
      final MemoryBundleRoot cache = MemoryBundleRoot(installed);

      final LocapushRefreshResult result = await updaterFor(
        FakeHttpClient(corruptedRoutes()),
        cache,
      ).refresh(activeVersion: 12);

      expect(result.outcome, LocapushRefreshOutcome.rejected);
      // NOTHING was written. Not the good English file that verified fine, not
      // a partial version directory, not the manifest.
      expect(cache.writeLog, isEmpty);
      expect(cache.objects.keys, unorderedEquals(installed.keys));
      // And the bundle still loads, at the old version, with the old strings.
      final LocapushCatalog catalog = (await loadCatalog(cache, 'tr'))!;
      expect(catalog.version, 12);
      expect(catalog.lookup('app.title'), 'OLD TR');
    });

    test('a manifest that is not a manifest is rejected, not applied', () async {
      final MemoryBundleRoot cache = MemoryBundleRoot(release(version: 12));
      final FakeHttpClient client = FakeHttpClient(<String, FakeResponse>{
        '$baseUrl/bundles/$projectId/manifest.json': FakeResponse.ok(
          utf8.encode('<html>oops</html>'),
        ),
      });

      final LocapushRefreshResult result = await updaterFor(
        client,
        cache,
      ).refresh(activeVersion: 12);

      expect(result.outcome, LocapushRefreshOutcome.rejected);
      expect(cache.writeLog, isEmpty);
    });
  });

  group('the manifest is written last, and it is the commit', () {
    test('every locale file lands before the manifest', () async {
      final MemoryBundleRoot cache = MemoryBundleRoot();
      await updaterFor(
        FakeHttpClient(
          routesFor(baseUrl: baseUrl, projectId: projectId, objects: release(version: 13)),
        ),
        cache,
      ).refresh(activeVersion: 0);

      expect(cache.writeLog.last, manifestObjectName);
      expect(cache.writeLog.where((String p) => p.startsWith('13/')).length, 2);
    });

    test('old version directories are pruned only after the commit', () async {
      final MemoryBundleRoot cache = MemoryBundleRoot(release(version: 12));
      await updaterFor(
        FakeHttpClient(
          routesFor(baseUrl: baseUrl, projectId: projectId, objects: release(version: 13)),
        ),
        cache,
      ).refresh(activeVersion: 12);

      expect(cache.objects.keys.where((String p) => p.startsWith('12/')), isEmpty);
      expect((await readManifestFrom(cache))!.version, 13);
    });
  });

  group('rule 3: every published locale is fetched', () {
    test('each locale file is downloaded, once', () async {
      final MemoryBundleRoot cache = MemoryBundleRoot();
      final FakeHttpClient client = FakeHttpClient(
        routesFor(baseUrl: baseUrl, projectId: projectId, objects: release(version: 13)),
      );

      await updaterFor(client, cache).refresh(activeVersion: 12);

      expect(client.requested, <String>[
        '$baseUrl/bundles/$projectId/manifest.json',
        '$baseUrl/bundles/$projectId/13/en.json',
        '$baseUrl/bundles/$projectId/13/tr.json',
      ]);
    });
  });

  group('rule 4: an unchanged locale is carried forward, not downloaded', () {
    /// A cache that reached v12 through the real update path, so it holds the
    /// index that path writes rather than one built by hand here.
    Future<MemoryBundleRoot> cacheAtV12({String title = 'Locapush'}) async {
      final MemoryBundleRoot cache = MemoryBundleRoot();
      final LocapushRefreshResult seeded = await updaterFor(
        FakeHttpClient(
          routesFor(
            baseUrl: baseUrl,
            projectId: projectId,
            objects: release(version: 12, title: title),
          ),
        ),
        cache,
      ).refresh(activeVersion: 0);
      expect(seeded.outcome, LocapushRefreshOutcome.updated);
      return cache;
    }

    /// v13, in which only Turkish changed. English is byte-identical to v12 --
    /// which, now that the body carries no version, means it hashes identically
    /// too.
    Map<String, Uint8List> onlyTurkishChanged() => bundleRootObjects(
      version: 13,
      sourceLocale: 'en',
      localeStrings: <String, Map<String, String>>{
        'en': <String, String>{'app.title': 'Locapush'},
        'tr': <String, String>{'app.title': 'Locapush Türkçe, düzeltildi'},
      },
    );

    test('the unchanged locale is never requested, and the changed one is', () async {
      final MemoryBundleRoot cache = await cacheAtV12();
      final FakeHttpClient client = FakeHttpClient(
        routesFor(baseUrl: baseUrl, projectId: projectId, objects: onlyTurkishChanged()),
      );

      final LocapushRefreshResult result = await updaterFor(
        client,
        cache,
      ).refresh(activeVersion: 12);

      expect(result.outcome, LocapushRefreshOutcome.updated);
      // The binding assertion, and it is about the network rather than the
      // result: a carry-forward that reported success while fetching everything
      // anyway would pass every check on `result` and buy nothing at all.
      expect(client.requested, isNot(contains('$baseUrl/bundles/$projectId/13/en.json')));
      // And the other half, which matters more: a carry-forward that fired when
      // it should not would pin stale copy on every device forever.
      expect(client.requested, contains('$baseUrl/bundles/$projectId/13/tr.json'));
      expect(result.carriedForward, <String>['en']);
    });

    test('the carried bytes land at the NEW version\'s path and read back', () async {
      final MemoryBundleRoot cache = await cacheAtV12();
      await updaterFor(
        FakeHttpClient(
          routesFor(baseUrl: baseUrl, projectId: projectId, objects: onlyTurkishChanged()),
        ),
        cache,
      ).refresh(activeVersion: 12);

      // The cache is still a plain bundle root: v13's manifest, v13's directory,
      // nothing left of v12. Carrying forward is a change of where the bytes
      // come from, not of what the cache looks like afterwards.
      expect(cache.objects.keys.where((String p) => p.startsWith('12/')), isEmpty);
      final LocapushCatalog catalog = (await loadCatalog(cache, 'tr'))!;
      expect(catalog.version, 13);
      expect(catalog.lookup('app.title'), 'Locapush Türkçe, düzeltildi');
      // English came from the cache and is still the English the manifest
      // hashes, which is what `loadCatalog`'s own verification just proved by
      // keeping it in the chain.
      expect(catalog.chain, <String>['tr', 'en']);
    });

    test('carries forward across a gap of versions, not just the previous one', () async {
      // A phone that was offline for four publishes. The index locates bytes by
      // CONTENT, so how many versions the device skipped does not enter into
      // it -- which is the difference between a hash and a "did the version
      // number go up by one" check.
      final MemoryBundleRoot cache = await cacheAtV12();
      final Map<String, Uint8List> v17 = bundleRootObjects(
        version: 17,
        sourceLocale: 'en',
        localeStrings: <String, Map<String, String>>{
          'en': <String, String>{'app.title': 'Locapush'},
          'tr': <String, String>{'app.title': 'Bes surum sonra'},
        },
      );
      final FakeHttpClient client = FakeHttpClient(
        routesFor(baseUrl: baseUrl, projectId: projectId, objects: v17),
      );

      final LocapushRefreshResult result = await updaterFor(
        client,
        cache,
      ).refresh(activeVersion: 12);

      expect(result.carriedForward, <String>['en']);
      expect(client.requested, isNot(contains('$baseUrl/bundles/$projectId/17/en.json')));
      final LocapushCatalog catalog = (await loadCatalog(cache, 'tr'))!;
      expect(catalog.version, 17);
      expect(catalog.chain, <String>['tr', 'en']);
      expect(catalog.strings['en'], <String, String>{'app.title': 'Locapush'});
    });

    test('a cached file corrupted on disk is downloaded, not carried', () async {
      final MemoryBundleRoot cache = await cacheAtV12();
      // The index still says `12/en.json` is English at v12. The bytes there are
      // no longer that. A carry-forward that trusted a remembered hash would
      // promote this into v13 and the app would fall back to key names for as
      // long as the manifest kept naming the same content.
      cache.objects['12/en.json'] = Uint8List.fromList(utf8.encode('{"strings":{}}'));
      final FakeHttpClient client = FakeHttpClient(
        routesFor(baseUrl: baseUrl, projectId: projectId, objects: onlyTurkishChanged()),
      );

      final LocapushRefreshResult result = await updaterFor(
        client,
        cache,
      ).refresh(activeVersion: 12);

      expect(result.outcome, LocapushRefreshOutcome.updated);
      expect(result.carriedForward, isEmpty);
      expect(client.requested, contains('$baseUrl/bundles/$projectId/13/en.json'));
      expect((await loadCatalog(cache, 'tr'))!.strings['en'], <String, String>{'app.title': 'Locapush'});
    });

    test('a cache with files but no index carries nothing', () async {
      // The state of every device that updates to this SDK from one that wrote
      // no index. It costs exactly one full download, after which the index
      // exists -- which is why the index is the locator and a bare `read` of a
      // guessed path is not.
      final MemoryBundleRoot cache = MemoryBundleRoot(release(version: 12));
      expect(cache.objects.containsKey(cacheIndexObjectName), isFalse);
      final FakeHttpClient client = FakeHttpClient(
        routesFor(baseUrl: baseUrl, projectId: projectId, objects: onlyTurkishChanged()),
      );

      final LocapushRefreshResult result = await updaterFor(
        client,
        cache,
      ).refresh(activeVersion: 12);

      expect(result.carriedForward, isEmpty);
      expect(client.requested, contains('$baseUrl/bundles/$projectId/13/en.json'));
      expect(cache.objects.containsKey(cacheIndexObjectName), isTrue);
    });

    test('an unreadable index carries nothing rather than failing the update', () async {
      final MemoryBundleRoot cache = await cacheAtV12();
      cache.objects[cacheIndexObjectName] = Uint8List.fromList(utf8.encode('{"version":'));
      final FakeHttpClient client = FakeHttpClient(
        routesFor(baseUrl: baseUrl, projectId: projectId, objects: onlyTurkishChanged()),
      );

      final LocapushRefreshResult result = await updaterFor(
        client,
        cache,
      ).refresh(activeVersion: 12);

      expect(result.outcome, LocapushRefreshOutcome.updated);
      expect(result.carriedForward, isEmpty);
    });

    test('the index is written after every file and before the commit', () async {
      // The ordering is the whole of the index's crash-safety: after the files
      // so it can never name bytes that were not written, before the commit so
      // the prune that follows cannot delete what it points at. See
      // `LocapushMutableBundleRoot.writeCacheIndex`.
      //
      final MemoryBundleRoot cache = MemoryBundleRoot();
      final Map<String, Uint8List> published = bundleRootObjects(
        version: 13,
        sourceLocale: 'en',
        localeStrings: <String, Map<String, String>>{
          'en': <String, String>{'app.title': 'Locapush'},
          'tr': <String, String>{'app.title': 'Locapush TR'},
        },
      );
      await updaterFor(
        FakeHttpClient(routesFor(baseUrl: baseUrl, projectId: projectId, objects: published)),
        cache,
      ).refresh(activeVersion: 0);

      expect(cache.writeLog, <String>[
        '13/en.json',
        '13/tr.json',
        cacheIndexObjectName,
        manifestObjectName,
      ]);
      final LocapushCacheIndex index = await readCacheIndexFrom(cache);
      expect(index.version, 13);
      expect(index.paths, <String, String>{'en': '13/en.json', 'tr': '13/tr.json'});
    });

    test('a rejected update leaves the old index in place', () async {
      final MemoryBundleRoot cache = await cacheAtV12();
      final Map<String, FakeResponse> routes = routesFor(
        baseUrl: baseUrl,
        projectId: projectId,
        objects: onlyTurkishChanged(),
      );
      routes['$baseUrl/bundles/$projectId/13/tr.json'] = FakeResponse.ok(
        localeBundleBytes(locale: 'tr', strings: <String, String>{'app.title': 'TAMPERED'}),
      );

      final LocapushRefreshResult result = await updaterFor(
        FakeHttpClient(routes),
        cache,
      ).refresh(activeVersion: 12);

      expect(result.outcome, LocapushRefreshOutcome.rejected);
      // Rule 2 covers the index too: an index at v13 beside a manifest at v12
      // would have the next refresh carry v13 paths forward that were never
      // written.
      expect((await readCacheIndexFrom(cache)).version, 12);
    });

    test('identical strings hash identically at every version', () {
      // THIS TEST USED TO PIN THE OPPOSITE, and the flip is the change.
      //
      // Until 2026-09-11 a locale file opened with its own version -- `{"v":12,
      // ...}` -- and the manifest's hash covered that, so the same Turkish
      // published at v12 and v13 hashed `bf58c615` and `b0744fae`. The
      // assertion here was `isNot`, and it existed to prove that the
      // carry-forward above could not be built: the hash could only say "a
      // different version", which the version number already said.
      //
      // `v` is gone from the body (`bundle.ts`, `LocaleBundle` is now `locale,
      // dir, strings`), so the hash is a content hash by construction. This now
      // pins the property rule 4 stands on, and it goes red the moment any
      // version-dependent field comes back -- which is the only way that
      // regression would ever be noticed, because bundles would still parse and
      // apps would still work.
      final Map<String, Uint8List> atV12 = bundleRootObjects(
        version: 12,
        sourceLocale: 'en',
        localeStrings: <String, Map<String, String>>{
          'en': <String, String>{'app.title': 'Locapush'},
          'tr': <String, String>{'app.title': 'Sabit'},
        },
      );
      final Map<String, Uint8List> atV13 = bundleRootObjects(
        version: 13,
        sourceLocale: 'en',
        localeStrings: <String, Map<String, String>>{
          'en': <String, String>{'app.title': 'Locapush, changed'},
          'tr': <String, String>{'app.title': 'Sabit'},
        },
      );

      expect(
        utf8.decode(atV12['12/tr.json']!),
        '{"locale":"tr","dir":"ltr","strings":{"app.title":"Sabit"}}',
      );
      // Produced by Node's `crypto` on 2026-09-11, not by this package.
      expect(bundleHash(atV12['12/tr.json']!), 'df845254');
      expect(bundleHash(atV13['13/tr.json']!), 'df845254');

      // What the updater actually compares: the manifest's own entry, at two
      // versions, for a locale nobody touched -- equal -- against one that was
      // touched, which must not be.
      final LocapushBundleManifest before = LocapushBundleManifest.parse(atV12[manifestObjectName]!);
      final LocapushBundleManifest after = LocapushBundleManifest.parse(atV13[manifestObjectName]!);
      expect(after.locales['tr']!.hash, before.locales['tr']!.hash);
      expect(after.locales['en']!.hash, isNot(before.locales['en']!.hash));
      // Same content, different home: the version moved, the bytes did not.
      expect(before.locales['tr']!.path, '12/tr.json');
      expect(after.locales['tr']!.path, '13/tr.json');
    });
  });

  group('the saving, measured', () {
    // A six-locale project and a publish that fixes ONE Turkish string. Both
    // numbers below are taken from what the HTTP client was actually handed,
    // through the real update path, not added up from the fixture: the "before"
    // run is a cache that holds v12's files but no index, which is exactly how
    // this code behaved before rule 4 existed.
    Map<String, Uint8List> screen({required int version, required String trTitle}) =>
        bundleRootObjects(
          version: version,
          sourceLocale: 'en',
          localeStrings: <String, Map<String, String>>{
            'en': <String, String>{
              'app.title': 'Field Reports',
              'nav.home': 'Home',
              'nav.reports': 'Reports',
              'nav.settings': 'Settings',
              'report.new': 'New report',
              'report.draft': 'Draft saved',
              'report.submit': 'Submit for review',
              'report.empty': 'No reports yet. Start one from the button above.',
              'error.offline': 'You are offline. Reports will send when you reconnect.',
              'error.retry': 'Try again',
              'cart.items': '{count, plural, one {# item} other {# items}}',
              'settings.language': 'Language',
            },
            'tr': <String, String>{
              'app.title': trTitle,
              'nav.home': 'Ana sayfa',
              'nav.reports': 'Raporlar',
              'nav.settings': 'Ayarlar',
              'report.new': 'Yeni rapor',
              'report.draft': 'Taslak kaydedildi',
              'report.submit': 'İncelemeye gönder',
              'report.empty': 'Henüz rapor yok. Yukarıdaki düğmeden başlayın.',
              'error.offline': 'Çevrimdışısınız. Raporlar bağlandığınızda gönderilecek.',
              'error.retry': 'Yeniden dene',
              'cart.items': '{count, plural, one {# öğe} other {# öğe}}',
              'settings.language': 'Dil',
            },
            'de': <String, String>{'app.title': 'Feldberichte', 'nav.home': 'Start'},
            'fr': <String, String>{'app.title': 'Rapports', 'nav.home': 'Accueil'},
            'es': <String, String>{'app.title': 'Informes', 'nav.home': 'Inicio'},
            'ar': <String, String>{'app.title': 'التقارير', 'nav.home': 'الرئيسية'},
          },
        );

    int localeBytes(FakeHttpClient client) => client.bytesByUrl.entries
        .where((MapEntry<String, int> e) => !e.key.endsWith(manifestObjectName))
        .fold(0, (int sum, MapEntry<String, int> e) => sum + e.value);

    test('one changed string costs one locale, not the whole release', () async {
      final Map<String, Uint8List> v12 = screen(version: 12, trTitle: 'Saha Raporlari');
      final Map<String, Uint8List> v13 = screen(version: 13, trTitle: 'Saha Raporları');

      // BEFORE: a v12 cache with no index, which cannot carry anything forward.
      final MemoryBundleRoot without = MemoryBundleRoot(v12);
      final FakeHttpClient beforeClient = FakeHttpClient(
        routesFor(baseUrl: baseUrl, projectId: projectId, objects: v13),
      );
      final LocapushRefreshResult beforeResult = await updaterFor(
        beforeClient,
        without,
      ).refresh(activeVersion: 12);

      // AFTER: the same v12 cache, reached through the real update path so it
      // carries the index, and the same publish.
      final MemoryBundleRoot with_ = MemoryBundleRoot();
      await updaterFor(
        FakeHttpClient(routesFor(baseUrl: baseUrl, projectId: projectId, objects: v12)),
        with_,
      ).refresh(activeVersion: 0);
      final FakeHttpClient afterClient = FakeHttpClient(
        routesFor(baseUrl: baseUrl, projectId: projectId, objects: v13),
      );
      final LocapushRefreshResult afterResult = await updaterFor(
        afterClient,
        with_,
      ).refresh(activeVersion: 12);

      expect(beforeResult.outcome, LocapushRefreshOutcome.updated);
      expect(afterResult.outcome, LocapushRefreshOutcome.updated);
      expect(beforeResult.carriedForward, isEmpty);
      expect(afterResult.carriedForward, <String>['ar', 'de', 'en', 'es', 'fr']);

      // THE NUMBERS, pinned: the whole release before, the Turkish file after.
      expect(localeBytes(beforeClient), 1347);
      expect(localeBytes(afterClient), 514);
      expect(afterClient.requested, isNot(contains('$baseUrl/bundles/$projectId/13/en.json')));
      expect(afterClient.bytesByUrl['$baseUrl/bundles/$projectId/13/tr.json'], 514);

      // Both runs end with the same strings on disk. A saving that changed the
      // answer would not be a saving.
      final LocapushCatalog a = (await loadCatalog(without, 'tr'))!;
      final LocapushCatalog b = (await loadCatalog(with_, 'tr'))!;
      expect(b.version, a.version);
      expect(b.strings, a.strings);
      expect(b.lookup('app.title'), 'Saha Raporları');
      expect(b.lookup('settings.language'), 'Dil');
    });
  });

  group('the network failing is never fatal', () {
    test('a throwing client reports unreachable and writes nothing', () async {
      final MemoryBundleRoot cache = MemoryBundleRoot(release(version: 12));
      final FakeHttpClient client = FakeHttpClient()..throws = const FormatException('offline');

      final LocapushRefreshResult result = await updaterFor(
        client,
        cache,
      ).refresh(activeVersion: 12);

      expect(result.outcome, LocapushRefreshOutcome.unreachable);
      expect(cache.writeLog, isEmpty);
      expect((await readManifestFrom(cache))!.version, 12);
    });

    test('a project that has never published is unreachable, not an error', () async {
      final LocapushRefreshResult result = await updaterFor(
        FakeHttpClient(),
        MemoryBundleRoot(),
      ).refresh(activeVersion: 0);

      expect(result.outcome, LocapushRefreshOutcome.unreachable);
      expect(result.reason, contains('404'));
    });

    test('a locale file that 404s mid-update leaves the old bundle in place', () async {
      final Map<String, FakeResponse> routes = routesFor(
        baseUrl: baseUrl,
        projectId: projectId,
        objects: release(version: 13),
      )..remove('$baseUrl/bundles/$projectId/13/tr.json');
      final MemoryBundleRoot cache = MemoryBundleRoot(release(version: 12, title: 'OLD'));

      final LocapushRefreshResult result = await updaterFor(
        FakeHttpClient(routes),
        cache,
      ).refresh(activeVersion: 12);

      expect(result.outcome, LocapushRefreshOutcome.unreachable);
      expect(cache.writeLog, isEmpty);
      expect((await loadCatalog(cache, 'tr'))!.lookup('app.title'), 'OLD TR');
    });
  });
}
