/// `Locapush.init`, `tr`, and the launch rules: no network on the first frame, and a
/// first launch with no network at all still shows strings.
library;

import 'dart:typed_data';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:locapush_flutter/locapush_flutter.dart';

import 'support/fakes.dart';

const String baseUrl = 'https://ota.example.com';
const String projectId = 'prj_8f2k1';

Map<String, Uint8List> bundleAt({required int version, required String title}) => bundleRootObjects(
  version: version,
  sourceLocale: 'en',
  localeStrings: <String, Map<String, String>>{
    'en': <String, String>{
      'app.title': title,
      'cart.empty': 'Your cart is empty',
      'greeting': 'Hello {name}',
      'cart.items': '{count, plural, one {# item} other {# items}}',
    },
    // No `cart.empty`: an `empty` cell is omitted from its locale bundle, which
    // is the format's way of saying "fall back".
    'tr': <String, String>{'app.title': '$title TR', 'greeting': 'Merhaba {name}'},
    'zh-Hans': <String, String>{'app.title': '$title 简体'},
  },
);

Future<Locapush> initWith({
  required Map<String, Uint8List> assets,
  Map<String, Uint8List>? cache,
  Map<String, FakeResponse>? routes,
  FakeHttpClient? client,
  String locale = 'tr',
  bool refreshInBackground = false,
  MemoryBundleRoot? cacheRoot,
}) => Locapush.init(
  projectId: projectId,
  bundleBaseUrl: baseUrl,
  bundledAssetsPath: 'assets/locapush',
  fallbackLocale: 'en',
  locale: Locale.fromSubtags(languageCode: locale),
  refreshInBackground: refreshInBackground,
  httpClient: client ?? FakeHttpClient(routes),
  bundledAssets: MemoryBundleRoot(assets),
  cache: cacheRoot ?? MemoryBundleRoot(cache),
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  tearDown(Locapush.debugReset);

  group('the first launch, with no network at all', () {
    test('shows strings from the bundled assets', () async {
      // The whole reason `bundledAssetsPath` is a REQUIRED parameter (A7).
      // Nothing has ever been fetched and there is no cache.
      final Locapush locapush = await initWith(
        assets: bundleAt(version: 9, title: 'Locapush'),
        client: FakeHttpClient()..throws = const FormatException('no network'),
      );

      expect(locapush.version, 9);
      expect(locapush.tr('app.title'), 'Locapush TR');
      expect(locapush.resolvedChain, <String>['tr', 'en']);
    });

    test('an app with neither assets nor cache still starts', () async {
      final Locapush locapush = await initWith(assets: const <String, Uint8List>{});

      expect(locapush.version, 0);
      expect(locapush.resolvedChain, isEmpty);
      // Key names, not a crash and not a blank.
      expect(locapush.tr('app.title'), 'app.title');
      expect(locapush.textDirection, TextDirection.ltr);
    });
  });

  group('nothing blocks the first frame on a network call', () {
    test('init returns while the manifest request is still hanging', () async {
      // The client never answers, which is what a captive portal does. If init
      // awaited the refresh this would time out rather than fail, which is
      // still a failure -- and it is exactly the failure a user would see.
      final FakeHttpClient client = FakeHttpClient()..hang = true;

      final Locapush locapush = await initWith(
        assets: bundleAt(version: 9, title: 'Locapush'),
        client: client,
        refreshInBackground: true,
      ).timeout(const Duration(seconds: 5));

      expect(locapush.tr('app.title'), 'Locapush TR');
      // The request really was started; init simply did not wait for it.
      expect(client.requested, <String>['$baseUrl/bundles/$projectId/manifest.json']);
    });
  });

  group('tr', () {
    late Locapush locapush;
    setUp(() async {
      locapush = await initWith(assets: bundleAt(version: 9, title: 'Locapush'));
    });

    test('resolves the current locale first', () {
      expect(locapush.tr('app.title'), 'Locapush TR');
    });

    test('falls back to the source locale for a key the locale omits', () {
      expect(locapush.tr('cart.empty'), 'Your cart is empty');
      expect(locapush.hasKey('cart.empty'), isTrue);
    });

    test('returns the key itself when no locale has it', () {
      // Never blank, never a throw. The key is ugly on purpose: it is visible,
      // and it is greppable.
      expect(locapush.tr('nowhere.at.all'), 'nowhere.at.all');
      expect(locapush.hasKey('nowhere.at.all'), isFalse);
      expect(locapush.tr(''), '');
    });

    test('substitutes {name} placeholders', () {
      expect(locapush.tr('greeting', args: <String, Object?>{'name': 'Cem'}), 'Merhaba Cem');
    });

    test('leaves an unsupplied placeholder standing rather than dropping it', () {
      expect(locapush.tr('greeting', args: <String, Object?>{'other': 1}), 'Merhaba {name}');
    });

    test('renders an ICU plural instead of handing it to the screen', () {
      // Selection is package:intl's job -- this package wraps it and decides
      // what happens when it fails, it does not reimplement CLDR.
      expect(locapush.tr('cart.items', args: <String, Object?>{'count': 1}), '1 item');
      expect(locapush.tr('cart.items', args: <String, Object?>{'count': 3}), '3 items');
    });

    test('a BROKEN translation falls back to the next locale in the chain', () async {
      // The exact string Locapush validates and ships today: `l'{name}` -- a
      // French-style elision before a placeholder. The lone apostrophe opens an
      // ICU literal and destroys the plural, and MessageFormat throws. The user
      // must see the English sentence, not the exception and not the ICU.
      final Locapush broken = await initWith(
        assets: bundleRootObjects(
          version: 3,
          sourceLocale: 'en',
          localeStrings: <String, Map<String, String>>{
            'en': <String, String>{'cart.items': '{count, plural, one {# item} other {# items}}'},
            'tr': <String, String>{
              'cart.items': "{count, plural, one {l'{name} #} other {l'{name} #}}",
            },
          },
        ),
      );
      final String rendered = broken.tr('cart.items', args: <String, Object?>{'count': 2});
      expect(rendered, '2 items');
      expect(rendered, isNot(contains('plural')));
      expect(rendered, isNot(contains("l'")));
    });

    test('THE END OF THE CHAIN: a broken SOURCE string shows the key name', () async {
      // The product's last line of defence, measured and decided 2026-09-12.
      //
      // The target cell is `empty`, so it is omitted from its locale bundle and
      // the chain reaches the source — which is itself an ICU message that will
      // not render. There is nothing after the source, so `tr` has four
      // possible answers and only one of them is right:
      //
      //   raw ICU      — `{count, plural, one{l'{n}...` in front of a user. No.
      //   the error    — "Missing other key in plural statement". Worse.
      //   empty string — a blank box, which is invisible and therefore never
      //                  reported; the README already rejects blanks for the
      //                  absent-key case for exactly this reason.
      //   THE KEY NAME — ugly, visible, greppable, and identical to what an
      //                  absent key does, so one behaviour covers both and
      //                  there is no second rule to remember.
      //
      // It is the same answer as `lookup` returning null, which is the point: a
      // string that cannot render IS a missing string, and the SDK treats it as
      // one all the way down.
      final Locapush broken = await initWith(
        assets: bundleRootObjects(
          version: 3,
          sourceLocale: 'en',
          localeStrings: <String, Map<String, String>>{
            'en': <String, String>{'cart.items': "{count, plural, one{l'{n}} other{l'{n}}}"},
            'tr': <String, String>{},
          },
        ),
      );
      expect(broken.tr('cart.items', args: <String, Object?>{'count': 2}), 'cart.items');
      // The control: an absent key does the same thing, which is what makes the
      // rule one rule.
      expect(broken.tr('no.such.key'), 'no.such.key');
    });

    test('a label that merely LOOKS like ICU is shown, not swallowed', () async {
      // `{first, last}` used to route to MessageFormat, render
      // "Undefined parameter - first, last", fail soft, run out of chain and
      // show the key name. It is a label, so it must simply be displayed.
      final Locapush labels = await initWith(
        assets: bundleRootObjects(
          version: 3,
          sourceLocale: 'en',
          localeStrings: <String, Map<String, String>>{
            'en': <String, String>{
              'name.order': '{first, last}',
              'range.hint': 'Format: {first, last}',
            },
            'tr': <String, String>{},
          },
        ),
      );
      expect(labels.tr('name.order'), '{first, last}');
      expect(labels.tr('range.hint'), 'Format: {first, last}');
    });

    test('when EVERY locale is broken the key shows, never the ICU', () async {
      final Locapush broken = await initWith(
        assets: bundleRootObjects(
          version: 3,
          sourceLocale: 'en',
          localeStrings: <String, Map<String, String>>{
            'en': <String, String>{'cart.items': "{count, plural, one {l'{x}} other {l'{x}}}"},
            'tr': <String, String>{'cart.items': "{count, plural, one {l'{x}} other {l'{x}}}"},
          },
        ),
      );
      expect(broken.tr('cart.items', args: <String, Object?>{'count': 2}), 'cart.items');
    });

    test('an ICU plural with no count falls back rather than rendering an error', () {
      // MessageFormat does not throw for a missing argument; it renders the
      // words "Undefined parameter - count" into the output. The chain's next
      // locale is a correct sentence, so that is what shows.
      final String rendered = locapush.tr('cart.items');
      expect(rendered, isNot(contains('Undefined parameter')));
      expect(rendered, isNot(contains('plural')));
    });
  });

  group('which bundle wins', () {
    test('a cache newer than the binary wins', () async {
      final Locapush locapush = await initWith(
        assets: bundleAt(version: 9, title: 'OLD'),
        cache: bundleAt(version: 14, title: 'NEW'),
      );
      expect(locapush.version, 14);
      expect(locapush.tr('app.title'), 'NEW TR');
    });

    test('a binary newer than the cache wins, which is what a store update is', () async {
      // An app updated through the App Store ships assets from a later publish
      // than the cache it inherited from the previous binary. Preferring the
      // cache unconditionally would show strings older than the ones in the
      // download the user just took.
      final Locapush locapush = await initWith(
        assets: bundleAt(version: 20, title: 'SHIPPED'),
        cache: bundleAt(version: 14, title: 'STALE'),
      );
      expect(locapush.version, 20);
      expect(locapush.tr('app.title'), 'SHIPPED TR');
    });

    test('a cache whose files are damaged falls back to the assets', () async {
      final Map<String, Uint8List> damaged = bundleAt(version: 14, title: 'NEW')
        ..remove('14/tr.json')
        ..remove('14/en.json');
      final Locapush locapush = await initWith(
        assets: bundleAt(version: 9, title: 'Locapush'),
        cache: damaged,
      );
      expect(locapush.version, 9);
      expect(locapush.tr('app.title'), 'Locapush TR');
    });
  });

  group('setLocale', () {
    test('loads a locale that was not in the startup chain', () async {
      final Locapush locapush = await initWith(assets: bundleAt(version: 9, title: 'Locapush'));
      expect(locapush.tr('app.title'), 'Locapush TR');

      await locapush.setLocale(const Locale.fromSubtags(languageCode: 'zh', countryCode: 'CN'));

      expect(locapush.localeCode, 'zh-CN');
      expect(locapush.resolvedChain, <String>['zh-Hans', 'en']);
      expect(locapush.tr('app.title'), 'Locapush 简体');
      expect(locapush.tr('cart.empty'), 'Your cart is empty');
    });

    test('reads the cache, so a locale the binary never shipped still works', () async {
      // The shape a real app takes: the binary ships the two locales it can
      // plausibly launch in, and the other 54 arrive over the air. A `setLocale`
      // that only ever read the bundled assets would show English for every one
      // of them, and the app would look like the OTA path had never run.
      final Map<String, Uint8List> thinAssets = bundleRootObjects(
        version: 9,
        sourceLocale: 'en',
        localeStrings: <String, Map<String, String>>{
          'en': <String, String>{'app.title': 'Locapush'},
          'tr': <String, String>{'app.title': 'Locapush TR'},
        },
      );
      final Locapush locapush = await initWith(
        assets: thinAssets,
        cache: bundleAt(version: 15, title: 'FRESH'),
      );
      expect(locapush.version, 15);

      await locapush.setLocaleCode('zh-CN');

      expect(locapush.resolvedChain, <String>['zh-Hans', 'en']);
      expect(locapush.tr('app.title'), 'FRESH 简体');
    });

    test('a locale the bundle does not publish falls all the way to the source', () async {
      final Locapush locapush = await initWith(assets: bundleAt(version: 9, title: 'Locapush'));
      await locapush.setLocaleCode('is');
      expect(locapush.resolvedChain, <String>['en']);
      expect(locapush.tr('app.title'), 'Locapush');
    });
  });

  group('refresh', () {
    test('a newer publish is cached but not shown until the next launch', () async {
      // "Mobile apps pick up new copy on their next launch" (README). Swapping
      // strings mid-session would reflow text under the user's finger.
      final MemoryBundleRoot cache = MemoryBundleRoot();
      final Locapush locapush = await initWith(
        assets: bundleAt(version: 9, title: 'SHIPPED'),
        cacheRoot: cache,
        routes: routesFor(
          baseUrl: baseUrl,
          projectId: projectId,
          objects: bundleAt(version: 15, title: 'FRESH'),
        ),
      );

      final LocapushRefreshResult result = await locapush.refresh();

      expect(result.outcome, LocapushRefreshOutcome.updated);
      expect(locapush.pendingVersion, 15);
      // Still showing what the frame was drawn with.
      expect(locapush.version, 9);
      expect(locapush.tr('app.title'), 'SHIPPED TR');

      // The next launch, over the same cache directory.
      Locapush.debugReset();
      final Locapush relaunched = await initWith(
        assets: bundleAt(version: 9, title: 'SHIPPED'),
        cacheRoot: cache,
      );
      expect(relaunched.version, 15);
      expect(relaunched.tr('app.title'), 'FRESH TR');
      expect(relaunched.pendingVersion, isNull);
    });

    test('after an update, a language switch works offline', () async {
      // An English phone takes the update; the person picks Turkish later, on a
      // plane. Every language of the release has to be on the device by then.
      final MemoryBundleRoot cache = MemoryBundleRoot();
      final Locapush first = await initWith(
        assets: bundleAt(version: 9, title: 'SHIPPED'),
        cacheRoot: cache,
        locale: 'en',
        routes: routesFor(
          baseUrl: baseUrl,
          projectId: projectId,
          objects: bundleAt(version: 15, title: 'FRESH'),
        ),
      );
      await first.refresh();

      Locapush.debugReset();
      final Locapush relaunched = await initWith(
        assets: bundleAt(version: 9, title: 'SHIPPED'),
        cacheRoot: cache,
        locale: 'en',
        client: FakeHttpClient()..throws = const FormatException('no network'),
      );
      expect(relaunched.tr('app.title'), 'FRESH');

      await relaunched.setLocaleCode('tr');
      expect(relaunched.tr('app.title'), 'FRESH TR');
      await relaunched.setLocaleCode('zh-CN');
      expect(relaunched.tr('app.title'), 'FRESH 简体');
    });

    test('an app whose own assets will not load can still update past them', () async {
      // The case that decided how the update baseline is measured. The binary's
      // manifest says v20 but its locale files are not there, so the app is
      // showing v14 out of its cache. A publish at v15 is newer than what is on
      // screen and it MUST be taken -- comparing against the binary's manifest
      // instead would refuse every future update to an app broken this way.
      final Map<String, Uint8List> brokenAssets = bundleAt(version: 20, title: 'SHIPPED')
        ..remove('20/tr.json')
        ..remove('20/en.json')
        ..remove('20/zh-Hans.json');
      final MemoryBundleRoot cache = MemoryBundleRoot(bundleAt(version: 14, title: 'CACHED'));
      final Locapush locapush = await initWith(
        assets: brokenAssets,
        cacheRoot: cache,
        routes: routesFor(
          baseUrl: baseUrl,
          projectId: projectId,
          objects: bundleAt(version: 15, title: 'FRESH'),
        ),
      );
      expect(locapush.version, 14);

      final LocapushRefreshResult result = await locapush.refresh();

      expect(result.outcome, LocapushRefreshOutcome.updated);
      expect(result.version, 15);
    });

    test('compares against what is on screen, so a shipped version is not re-fetched', () async {
      // Assets at v20, empty cache. A publish at v15 is OLDER than what the
      // binary already ships, so it must not be downloaded at all.
      final FakeHttpClient client = FakeHttpClient(
        routesFor(
          baseUrl: baseUrl,
          projectId: projectId,
          objects: bundleAt(version: 15, title: 'OLDER'),
        ),
      );
      final Locapush locapush = await initWith(
        assets: bundleAt(version: 20, title: 'SHIPPED'),
        client: client,
      );

      final LocapushRefreshResult result = await locapush.refresh();

      expect(result.outcome, LocapushRefreshOutcome.upToDate);
      expect(client.requested, <String>['$baseUrl/bundles/$projectId/manifest.json']);
      expect(locapush.pendingVersion, isNull);
    });

    test('concurrent calls share one cycle', () async {
      // A resume racing the refresh init started would otherwise put two
      // writers in one cache directory.
      final FakeHttpClient client = FakeHttpClient(
        routesFor(
          baseUrl: baseUrl,
          projectId: projectId,
          objects: bundleAt(version: 15, title: 'FRESH'),
        ),
      );
      final Locapush locapush = await initWith(
        assets: bundleAt(version: 9, title: 'X'),
        client: client,
      );

      final List<LocapushRefreshResult> results = await Future.wait<LocapushRefreshResult>(
        <Future<LocapushRefreshResult>>[locapush.refresh(), locapush.refresh(), locapush.refresh()],
      );

      expect(results.every((LocapushRefreshResult r) => r.outcome == LocapushRefreshOutcome.updated), isTrue);
      expect(client.requested.where((String url) => url.endsWith('manifest.json')).length, 1);
    });

    test('a rejected update leaves the shown strings and the cache alone', () async {
      final Map<String, FakeResponse> routes = routesFor(
        baseUrl: baseUrl,
        projectId: projectId,
        objects: bundleAt(version: 15, title: 'FRESH'),
      );
      routes['$baseUrl/bundles/$projectId/15/tr.json'] = FakeResponse.ok(
        localeBundleBytes(locale: 'tr', strings: <String, String>{'app.title': 'TAMPERED'}),
      );
      final MemoryBundleRoot cache = MemoryBundleRoot(bundleAt(version: 12, title: 'CACHED'));
      final Locapush locapush = await initWith(
        assets: bundleAt(version: 9, title: 'SHIPPED'),
        cacheRoot: cache,
        routes: routes,
      );

      final LocapushRefreshResult result = await locapush.refresh();

      expect(result.outcome, LocapushRefreshOutcome.rejected);
      expect(locapush.pendingVersion, isNull);
      expect(locapush.tr('app.title'), 'CACHED TR');
      expect(cache.writeLog, isEmpty);

      Locapush.debugReset();
      final Locapush relaunched = await initWith(
        assets: bundleAt(version: 9, title: 'SHIPPED'),
        cacheRoot: cache,
      );
      expect(relaunched.version, 12);
      expect(relaunched.tr('app.title'), 'CACHED TR');
    });
  });

  group('the singleton', () {
    test('reading it before init is a wiring bug, and says so', () {
      expect(() => Locapush.instance, throwsA(isA<StateError>()));
      expect(Locapush.isInitialized, isFalse);
    });

    test('init publishes the instance', () async {
      final Locapush locapush = await initWith(assets: bundleAt(version: 9, title: 'Locapush'));
      expect(Locapush.isInitialized, isTrue);
      expect(identical(Locapush.instance, locapush), isTrue);
      expect(Locapush.instance.tr('app.title'), 'Locapush TR');
    });
  });

  group('locale codes', () {
    test('the device locale is normalised to the registry spelling', () async {
      final Locapush locapush = await Locapush.init(
        projectId: projectId,
        bundleBaseUrl: baseUrl,
        bundledAssetsPath: 'assets/locapush',
        locale: const Locale.fromSubtags(languageCode: 'zh', scriptCode: 'Hans', countryCode: 'CN'),
        refreshInBackground: false,
        httpClient: FakeHttpClient(),
        bundledAssets: MemoryBundleRoot(bundleAt(version: 9, title: 'Locapush')),
        cache: MemoryBundleRoot(),
      );

      expect(locapush.localeCode, 'zh-Hans-CN');
      expect(locapush.resolvedChain, <String>['zh-Hans', 'en']);
    });
  });
}
