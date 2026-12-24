/// `Locapush.stringCount` and `Locapush.describe()`: the app-side half of "is this device
/// actually on an over-the-air bundle?".
///
/// WHY THE APP HAS TO ANSWER IT AT ALL. Nothing in this package reports to the
/// server and nothing may: the panel's connection test says in as many words
/// that it measures the SERVING side and cannot see any app. So the only
/// instrument that can answer the question runs on the device, and every
/// integration question this package gets asked is some form of it.
///
/// THE FIXTURES GIVE EACH LOCALE A DIFFERENT NUMBER OF STRINGS on purpose. A
/// `stringCount` that returned one file's length passes any fixture whose
/// locales are the same size, and that is exactly the wrong answer: a target
/// locale carries only what has been translated, so `tr` resolves more keys than
/// the target file holds by falling through to the source.
library;

import 'dart:typed_data';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:locapush_flutter/locapush_flutter.dart';

import 'support/fakes.dart';

const String baseUrl = 'https://ota.example.com';
const String projectId = 'prj_8f2k1';

/// Turkish has two of the four keys; English has all four. A chain of `tr -> en`
/// therefore resolves four, and neither file's length is four.
Map<String, Uint8List> partlyTranslated({int version = 12}) => bundleRootObjects(
  version: version,
  sourceLocale: 'en',
  localeStrings: <String, Map<String, String>>{
    'en': <String, String>{
      'app.title': 'Today',
      'app.subtitle': 'Subtitle',
      'app.cta': 'Start',
      'app.footer': 'Footer',
    },
    'tr': <String, String>{'app.title': 'Bugün', 'app.cta': 'Başla'},
  },
);

Future<Locapush> initWith({
  required Map<String, Uint8List> assets,
  Map<String, Uint8List>? cache,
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
  httpClient: FakeHttpClient(routes ?? const <String, FakeResponse>{}),
  bundledAssets: MemoryBundleRoot(assets),
  cache: MemoryBundleRoot(cache),
);

void main() {
  tearDown(Locapush.debugReset);

  group('stringCount', () {
    test('counts what tr can resolve, not what one locale file holds', () async {
      final Locapush locapush = await initWith(assets: partlyTranslated());

      // Four distinct keys are resolvable; Turkish holds two and English four.
      // A count of 2 would be the target file, a count of 4 could be either the
      // union or the source file -- so the resolution is asserted directly too.
      expect(locapush.stringCount, 4);
      expect(locapush.tr('app.title'), 'Bugün');
      expect(locapush.tr('app.footer'), 'Footer');
    });

    test('is zero, with no bundle, rather than a number that looks like a bundle', () async {
      final Locapush locapush = await initWith(assets: const <String, Uint8List>{});
      expect(locapush.stringCount, 0);
    });

    test('follows setLocale, because the chain it counts changed', () async {
      final Locapush locapush = await initWith(assets: partlyTranslated());
      expect(locapush.stringCount, 4);

      // English alone: the chain collapses to one locale, and the union with it.
      await locapush.setLocale(const Locale('en'));
      expect(locapush.resolvedChain, <String>['en']);
      expect(locapush.stringCount, 4);
    });
  });

  group('describe', () {
    test('names the project, the chain, the root, the version and the counts', () async {
      final Locapush locapush = await initWith(assets: partlyTranslated());
      final String line = locapush.describe();

      expect(line, contains('project $projectId'));
      expect(line, contains('locale tr'));
      expect(line, contains('chain tr → en'));
      // The root that actually served, which is the question being asked.
      expect(line, contains('source bundledAssets'));
      expect(line, contains('v12'));
      // The union AND the per-locale breakdown: one number cannot say how far a
      // translation has got, and two can.
      expect(line, contains('4 strings'));
      expect(line, contains('tr 2'));
      expect(line, contains('en 4'));
      // Nothing is waiting, so nothing claims to be.
      expect(line, isNot(contains('pending')));
    });

    test('says a cached bundle is the cache, which is the whole question', () async {
      // The cache is NEWER and its strings are distinguishable, so a describe()
      // that always said `bundledAssets` would fail here rather than pass by
      // luck on a fixture whose roots agree.
      final Locapush locapush = await initWith(
        assets: partlyTranslated(),
        cache: bundleRootObjects(
          version: 13,
          sourceLocale: 'en',
          localeStrings: <String, Map<String, String>>{
            'en': <String, String>{'app.title': 'From the cache'},
            'tr': <String, String>{'app.title': 'Önbellekten'},
          },
        ),
      );

      expect(locapush.tr('app.title'), 'Önbellekten');
      expect(locapush.describe(), contains('source cache'));
      expect(locapush.describe(), contains('v13'));
    });

    test('reports a downloaded version as waiting for the next launch', () async {
      final Map<String, Uint8List> assets = partlyTranslated();
      final Map<String, Uint8List> next = bundleRootObjects(
        version: 20,
        sourceLocale: 'en',
        localeStrings: <String, Map<String, String>>{
          'en': <String, String>{'app.title': 'Newer'},
          'tr': <String, String>{'app.title': 'Daha yeni'},
        },
      );

      final Locapush locapush = await initWith(assets: assets);
      await locapush.refresh().timeout(const Duration(seconds: 5));
      // Nothing downloaded yet: no routes were served.
      expect(locapush.describe(), isNot(contains('pending')));

      final Locapush staged = await initWith(
        assets: assets,
        routes: routesFor(baseUrl: baseUrl, projectId: projectId, objects: next),
      );
      final LocapushRefreshResult result = await staged.refresh();
      expect(result.outcome, LocapushRefreshOutcome.updated);

      final String line = staged.describe();
      expect(line, contains('pending v20'));
      expect(line, contains('applies on the next launch'));
      // And the strings on screen have NOT changed, which is what makes the
      // word "pending" true rather than decorative.
      expect(staged.tr('app.title'), 'Bugün');
      expect(line, contains('v12'));
    });

    test('says outright when no bundle loaded, instead of printing v0', () async {
      // THE STATE WORTH SAYING OUTRIGHT. `v0 · 0 strings` reads like an empty
      // bundle; the truth is that every key is rendering as its own name, and
      // the fix is a build step the developer has not run.
      final Locapush locapush = await initWith(assets: const <String, Uint8List>{});
      final String line = locapush.describe();

      expect(line, contains('NO BUNDLE LOADED'));
      expect(line, contains('fetch_bundled_assets'));
      expect(line, isNot(contains('v0')));
      expect(locapush.tr('app.title'), 'app.title');
    });
  });
}
