/// `Locapush.source` and `Locapush.availableLocales`: which root is serving, and what it
/// publishes.
///
/// BOTH GETTERS HAVE A CONSTANT IMPLEMENTATION THAT PASSES A CARELESS SUITE.
/// `source => LocapushBundleSource.cache` is right about every warm cache; a
/// `availableLocales` that always reads the bundled assets is right about every
/// fixture whose two roots publish the same locales. So no test here builds one
/// bundle and installs it in both places: EVERY fixture below gives the assets
/// and the cache a different locale set and a different `app.title` marker, and
/// the assertions name the marker. A pass therefore says which root answered,
/// not merely that something did.
///
/// The two directions are both covered on purpose. A cache newer than the
/// binary is the ordinary OTA case and kills "always read the assets"; a binary
/// newer than the cache is what a store update looks like and kills "always
/// read the cache". Neither test is redundant with the other.
library;

import 'dart:typed_data';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:locapush_flutter/locapush_flutter.dart';

import 'support/fakes.dart';

const String baseUrl = 'https://ota.example.com';
const String projectId = 'prj_8f2k1';

/// A bundle root whose every string names the root it came from.
///
/// `app.title` reads `MARKER locale`, so an assertion on it is an independent
/// measurement of which root served -- independent of `source`, which is the
/// thing under test. A test that only checked `source` against itself would be
/// checking that a getter returns what it returns.
Map<String, Uint8List> rootWith({
  required int version,
  required String marker,
  required List<String> locales,
  String sourceLocale = 'en',
  Set<String> rtl = const <String>{},
}) => bundleRootObjects(
  version: version,
  sourceLocale: sourceLocale,
  rtlLocales: rtl,
  localeStrings: <String, Map<String, String>>{
    for (final String locale in locales) locale: <String, String>{'app.title': '$marker $locale'},
  },
);

Future<Locapush> initWith({
  required Map<String, Uint8List> assets,
  Map<String, Uint8List>? cache,
  MemoryBundleRoot? cacheRoot,
  Map<String, FakeResponse>? routes,
  String locale = 'tr',
  bool refreshInBackground = false,
}) => Locapush.init(
  projectId: projectId,
  bundleBaseUrl: baseUrl,
  bundledAssetsPath: 'assets/locapush',
  fallbackLocale: 'en',
  locale: Locale(locale),
  refreshInBackground: refreshInBackground,
  httpClient: FakeHttpClient(routes),
  bundledAssets: MemoryBundleRoot(assets),
  cache: cacheRoot ?? MemoryBundleRoot(cache),
);

List<String> codesOf(Locapush locapush) =>
    locapush.availableLocales.map((LocapushLocaleOption option) => option.code).toList();

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  tearDown(Locapush.debugReset);

  group('source says which root is serving', () {
    test('a cold install with no cache is serving the bundled assets', () async {
      // The very first launch of a fresh install: the cache directory does not
      // exist yet, and the only bytes on the device are the ones in the binary.
      final Locapush locapush = await initWith(
        assets: rootWith(version: 9, marker: 'ASSETS', locales: <String>['en', 'tr']),
      );

      expect(locapush.source, LocapushBundleSource.bundledAssets);
      expect(locapush.tr('app.title'), 'ASSETS tr');
      expect(locapush.version, 9);
    });

    test('a cache newer than the binary is serving the cache', () async {
      final Locapush locapush = await initWith(
        assets: rootWith(version: 9, marker: 'ASSETS', locales: <String>['en', 'tr']),
        cache: rootWith(version: 14, marker: 'CACHE', locales: <String>['en', 'tr']),
      );

      expect(locapush.source, LocapushBundleSource.cache);
      expect(locapush.tr('app.title'), 'CACHE tr', reason: 'the marker says which root actually served');
    });

    test('a binary newer than the cache is serving the assets, which is a store update', () async {
      // The direction a "the cache always wins" implementation gets wrong, and
      // the reason `init` compares versions at all.
      final Locapush locapush = await initWith(
        assets: rootWith(version: 20, marker: 'SHIPPED', locales: <String>['en', 'tr']),
        cache: rootWith(version: 14, marker: 'STALE', locales: <String>['en', 'tr']),
      );

      expect(locapush.source, LocapushBundleSource.bundledAssets);
      expect(locapush.tr('app.title'), 'SHIPPED tr');
    });

    test('a tie reports the assets, and the marker proves that is what was read', () async {
      // TWO ROOTS AT THE SAME VERSION SAYING DIFFERENT THINGS IS A FIXTURE NO
      // PUBLISHER PRODUCES -- a version directory is immutable in the bucket,
      // so a real tie is the same bytes twice. It is built that way here for
      // the same reason `direction_from_bundle_test.dart` declares `ar` as
      // `ltr`: it is the only arrangement in which "which root answered" is a
      // question with a measurable answer, and the hedge this getter replaces
      // ("the bundled assets or a cache at the same version") is exactly the
      // admission that a version comparison cannot measure it.
      final Locapush locapush = await initWith(
        assets: rootWith(version: 5, marker: 'TIE-ASSETS', locales: <String>['en', 'tr']),
        cache: rootWith(version: 5, marker: 'TIE-CACHE', locales: <String>['en', 'tr']),
      );

      expect(locapush.source, LocapushBundleSource.bundledAssets);
      expect(
        locapush.tr('app.title'),
        'TIE-ASSETS tr',
        reason: 'init orders the roots with a strict >, so a tie leaves the assets first',
      );
    });

    test(
      'a newer cache whose files will not load reports the assets, where the strings are',
      () async {
        // THE CASE A VERSION COMPARISON GETS WRONG, and the reason `_activeRoot`
        // exists at all. The cache's manifest parses and says v14, so
        // `version > bundledVersion`-style inference would report the cache with
        // total confidence -- while every string on screen came out of the
        // binary at v9.
        final Map<String, Uint8List> damaged =
            rootWith(version: 14, marker: 'CACHE', locales: <String>['en', 'tr'])
              ..remove('14/tr.json')
              ..remove('14/en.json');

        final Locapush locapush = await initWith(
          assets: rootWith(version: 9, marker: 'ASSETS', locales: <String>['en', 'tr']),
          cache: damaged,
        );

        expect(locapush.source, LocapushBundleSource.bundledAssets);
        expect(locapush.version, 9);
        expect(locapush.tr('app.title'), 'ASSETS tr');
      },
    );

    test('neither root readable reports none, not the assets', () async {
      // `none` is not decoration. `init` leaves `_activeRoot` pointing at the
      // first root it tried even when nothing loaded, so a two-valued `source`
      // would name the bundled assets as the origin of strings the bundled
      // assets did not supply -- every key here renders as itself.
      final Locapush locapush = await initWith(assets: const <String, Uint8List>{});

      expect(locapush.source, LocapushBundleSource.none);
      expect(locapush.version, 0);
      expect(locapush.tr('app.title'), 'app.title');
      expect(locapush.availableLocales, isEmpty);
    });

    test('refresh does not move the source mid-session; the next launch does', () async {
      // The product's promise, read off this getter: downloaded strings appear
      // on the NEXT launch, so the root they came from becomes the source at
      // that same moment and not before. A `source` wired to "whatever the
      // cache last wrote" would flip here while the screen still showed the
      // binary's strings, which is precisely the lie the example app was told
      // to stop telling.
      final MemoryBundleRoot cache = MemoryBundleRoot();
      final Locapush locapush = await initWith(
        assets: rootWith(version: 9, marker: 'SHIPPED', locales: <String>['en', 'tr']),
        cacheRoot: cache,
        routes: routesFor(
          baseUrl: baseUrl,
          projectId: projectId,
          objects: rootWith(version: 15, marker: 'FRESH', locales: <String>['en', 'tr']),
        ),
      );
      expect(locapush.source, LocapushBundleSource.bundledAssets);

      final LocapushRefreshResult result = await locapush.refresh();

      expect(result.outcome, LocapushRefreshOutcome.updated);
      expect(locapush.pendingVersion, 15);
      expect(locapush.source, LocapushBundleSource.bundledAssets, reason: 'still showing the binary');
      expect(locapush.tr('app.title'), 'SHIPPED tr');

      // The next launch, over the cache directory the refresh just wrote.
      Locapush.debugReset();
      final Locapush relaunched = await initWith(
        assets: rootWith(version: 9, marker: 'SHIPPED', locales: <String>['en', 'tr']),
        cacheRoot: cache,
      );

      expect(relaunched.source, LocapushBundleSource.cache);
      expect(relaunched.tr('app.title'), 'FRESH tr');
    });

    test('setLocale moves the source when the active root cannot serve the new locale', () async {
      // Not only at init. The binary ships `en` and `tr` but its English file
      // is unreadable, so a switch to a locale the binary never shipped finds
      // nothing in the assets -- not even the source-locale fallback -- and
      // lands on the cache. `setLocaleCode` already re-points `_activeRoot`;
      // this is the proof that `source` follows it rather than remembering
      // what `init` decided.
      final Map<String, Uint8List> assets = rootWith(
        version: 9,
        marker: 'ASSETS',
        locales: <String>['en', 'tr'],
      )..remove('9/en.json');

      final Locapush locapush = await initWith(
        assets: assets,
        cache: rootWith(version: 3, marker: 'CACHE', locales: <String>['en', 'de']),
      );
      expect(locapush.source, LocapushBundleSource.bundledAssets);
      expect(locapush.tr('app.title'), 'ASSETS tr');
      expect(codesOf(locapush), <String>['en', 'tr']);

      await locapush.setLocaleCode('de');

      expect(locapush.source, LocapushBundleSource.cache);
      expect(locapush.tr('app.title'), 'CACHE de');
      // And the locale list moved with it, because both read the same root.
      expect(codesOf(locapush), <String>['en', 'de']);
    });
  });

  group('availableLocales comes from the root that is serving', () {
    test('a cold install offers what the binary shipped, in the manifest order', () async {
      // The source locale is deliberately NOT first in this manifest. A picker
      // that sorted, or that moved the source locale anywhere, would be
      // reordering what the panel shows; a picker that skipped it would be
      // unable to select the one language guaranteed to be complete.
      final Locapush locapush = await initWith(
        assets: rootWith(
          version: 9,
          marker: 'ASSETS',
          locales: <String>['tr', 'en', 'ar'],
          rtl: const <String>{'ar'},
        ),
      );

      expect(codesOf(locapush), <String>['tr', 'en', 'ar']);
      expect(locapush.availableLocales.map((LocapushLocaleOption o) => o.textDirection), <TextDirection>[
        TextDirection.ltr,
        TextDirection.ltr,
        TextDirection.rtl,
      ]);
      expect(
        locapush.availableLocales.where((LocapushLocaleOption o) => o.isSource).map((o) => o.code),
        <String>['en'],
      );
    });

    test('a locale added over the air appears without a new binary', () async {
      // THE GAP THIS GETTER CLOSES. The binary knows two locales; the cache the
      // device has already downloaded publishes three. Reading the bundled
      // manifest -- which is what the example app did -- kept `de` invisible
      // until the next release.
      final Map<String, Uint8List> assets = rootWith(
        version: 9,
        marker: 'ASSETS',
        locales: <String>['en', 'tr'],
      );
      final Map<String, Uint8List> cache = rootWith(
        version: 14,
        marker: 'CACHE',
        locales: <String>['en', 'tr', 'de'],
      );
      final Locapush locapush = await initWith(assets: assets, cache: cache);

      expect(codesOf(locapush), <String>['en', 'tr', 'de']);
      expect(locapush.source, LocapushBundleSource.cache);
    });

    test(
      'an app updated through the store offers its assets locales, not the cache stale set',
      () async {
        // The other direction, and the one an "always read the cache"
        // implementation gets wrong: the binary dropped `ar` and added `de`, and
        // the device's older cache still names `ar`. Offering `ar` would be
        // offering a switch to a language this build no longer publishes.
        final Locapush locapush = await initWith(
          assets: rootWith(version: 20, marker: 'SHIPPED', locales: <String>['en', 'tr', 'de']),
          cache: rootWith(version: 14, marker: 'STALE', locales: <String>['en', 'tr', 'ar']),
        );

        expect(codesOf(locapush), <String>['en', 'tr', 'de']);
        expect(codesOf(locapush), isNot(contains('ar')));
        expect(locapush.source, LocapushBundleSource.bundledAssets);
      },
    );

    test('a tie offers the assets locales, which is the root that answered', () async {
      final Locapush locapush = await initWith(
        assets: rootWith(version: 5, marker: 'TIE-ASSETS', locales: <String>['en', 'tr']),
        cache: rootWith(version: 5, marker: 'TIE-CACHE', locales: <String>['en', 'ja']),
      );

      expect(codesOf(locapush), <String>['en', 'tr']);
      expect(locapush.source, LocapushBundleSource.bundledAssets);
    });

    test('a cache that cannot serve its files does not get to name the locales', () async {
      // Same fixture as the damaged-cache `source` test. The cache's manifest
      // names `de`; not one of its locale files loads, so offering `de` would
      // be offering a switch that falls straight back to English.
      final Map<String, Uint8List> damaged =
          rootWith(version: 14, marker: 'CACHE', locales: <String>['en', 'tr', 'de'])
            ..remove('14/en.json')
            ..remove('14/tr.json')
            ..remove('14/de.json');

      final Locapush locapush = await initWith(
        assets: rootWith(version: 9, marker: 'ASSETS', locales: <String>['en', 'tr']),
        cache: damaged,
      );

      expect(codesOf(locapush), <String>['en', 'tr']);
      expect(locapush.source, LocapushBundleSource.bundledAssets);
    });

    test('direction comes from the entry, even where it contradicts the language', () async {
      // The mutation that kills a hardcoded RTL language list -- Flutter's own
      // included. A bundle that declares `en` right-to-left and `ar`
      // left-to-right is a fixture no publisher writes; it exists so that an
      // implementation which looked direction up by language name instead of
      // reading the manifest entry beside the code fails here and only here.
      final Locapush locapush = await initWith(
        assets: rootWith(
          version: 9,
          marker: 'ASSETS',
          locales: <String>['en', 'ar'],
          rtl: const <String>{'en'},
        ),
        locale: 'en',
      );

      final Map<String, TextDirection> byCode = <String, TextDirection>{
        for (final LocapushLocaleOption option in locapush.availableLocales)
          option.code: option.textDirection,
      };
      expect(byCode['en'], TextDirection.rtl);
      expect(byCode['ar'], TextDirection.ltr);
      // And the SDK's own `textDirection`, for the locale being shown, agrees.
      expect(locapush.textDirection, TextDirection.rtl);
    });

    test('every locale it offers is one setLocaleCode can actually serve', () async {
      // What listing the SERVING root's manifest buys: `setLocaleCode` tries
      // that root first, so no entry in this list is a switch that silently
      // falls back to the source locale. The assertion is the resolved chain's
      // FIRST entry, because a fallback to English would still leave a
      // non-empty chain and a screen full of strings.
      final Locapush locapush = await initWith(
        assets: rootWith(version: 9, marker: 'ASSETS', locales: <String>['en', 'tr']),
        cache: rootWith(version: 14, marker: 'CACHE', locales: <String>['en', 'tr', 'de', 'ar']),
      );

      for (final LocapushLocaleOption option in locapush.availableLocales) {
        await locapush.setLocaleCode(option.code);
        expect(
          locapush.resolvedChain.first,
          option.code,
          reason: '${option.code} was offered but did not load',
        );
        expect(locapush.tr('app.title'), 'CACHE ${option.code}');
        expect(locapush.source, LocapushBundleSource.cache);
      }
    });
  });

  group('LocapushLocaleOption is a value', () {
    test(
      'two options for the same locale are equal, so a rebuilt list keeps a selection',
      () async {
        // `DropdownButton` finds its selected item by `==` against its items'
        // values. `availableLocales` is rebuilt on every call by design, so
        // identity equality would deselect the dropdown on every frame.
        final Locapush locapush = await initWith(
          assets: rootWith(version: 9, marker: 'ASSETS', locales: <String>['en', 'tr']),
        );

        expect(locapush.availableLocales, equals(locapush.availableLocales));
        expect(identical(locapush.availableLocales, locapush.availableLocales), isFalse);
        expect(
          const LocapushLocaleOption(code: 'en', textDirection: TextDirection.ltr, isSource: true),
          isNot(
            const LocapushLocaleOption(code: 'en', textDirection: TextDirection.rtl, isSource: true),
          ),
        );
      },
    );
  });
}
