/// What the SDK does when a locale is simply NOT IN THE MANIFEST.
///
/// WHY THIS EXISTS. On 2026-09-15 the first real release shipped 53 locale files, and one of them
/// — `nb` — carried no strings at all, because nothing has been translated into it yet. That was
/// written up as "the empty file is what makes a device fall back to the source rather than meet a
/// missing file", which is a claim about THIS code and was made without measuring it. If it were
/// true, the real defect would be here: the SDK would be mishandling an absent locale and the
/// publisher's empty files would be a workaround for it.
///
/// `locale_codes_test.dart` already pins the pure function (`an unpublished locale still resolves
/// to the source locale`). What it does not do is drive a real `Locapush` over a real manifest, which is
/// the level the claim was made at, so that is what these do.
///
/// Both directions are here on purpose: a bundle WITHOUT the locale and a bundle WITH it but empty.
/// If the two behave the same, the empty file buys nothing.
library;

import 'dart:typed_data';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:locapush_flutter/locapush_flutter.dart';

import 'support/fakes.dart';

Future<Locapush> initFor(String locale, Map<String, Uint8List> assets) => Locapush.init(
  projectId: 'prj_8f2k1',
  bundleBaseUrl: 'https://ota.example.com',
  bundledAssetsPath: 'assets/locapush',
  fallbackLocale: 'en',
  locale: Locale(locale),
  httpClient: FakeHttpClient(null),
  bundledAssets: MemoryBundleRoot(assets),
  cache: MemoryBundleRoot(null),
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  tearDown(Locapush.debugReset);

  /// A bundle holding `en` and `tr` only — `nb` is absent, as it would be if the publisher skipped
  /// locales it has nothing to say in.
  Map<String, Uint8List> withoutNb() => bundleRootObjects(
    version: 12,
    sourceLocale: 'en',
    localeStrings: <String, Map<String, String>>{
      'en': <String, String>{'app.title': 'Welcome', 'app.cart': 'Cart'},
      'tr': <String, String>{'app.title': 'Hoş geldin', 'app.cart': 'Sepet'},
    },
  );

  /// The same bundle plus `nb` as an empty file, which is what ships today.
  Map<String, Uint8List> withEmptyNb() => bundleRootObjects(
    version: 12,
    sourceLocale: 'en',
    localeStrings: <String, Map<String, String>>{
      'en': <String, String>{'app.title': 'Welcome', 'app.cart': 'Cart'},
      'tr': <String, String>{'app.title': 'Hoş geldin', 'app.cart': 'Sepet'},
      'nb': <String, String>{},
    },
  );

  group('a locale that is not in the manifest at all', () {
    test('serves the source locale, and does not fail', () async {
      final Locapush locapush = await initFor('nb', withoutNb());

      expect(locapush.tr('app.title'), 'Welcome', reason: 'the source string, not a key and not a throw');
      expect(locapush.resolvedChain, <String>['en']);
      expect(locapush.localeCode, 'nb', reason: 'it still knows what was asked for');
      expect(locapush.version, 12);
      expect(locapush.stringCount, 2);
    });

    test('a REGIONAL variant of an absent locale walks to the source too', () async {
      final Locapush locapush = await initFor('nb-NO', withoutNb());
      expect(locapush.tr('app.title'), 'Welcome');
      expect(locapush.resolvedChain, <String>['en']);
    });

    test('is not offered as an available locale, which is the one real difference', () async {
      final Locapush locapush = await initFor('tr', withoutNb());
      expect(
        locapush.availableLocales.map((LocapushLocaleOption option) => option.code).toList(),
        <String>['en', 'tr'],
      );
    });
  });

  group('the same locale present but empty', () {
    test('serves the source locale as well — the empty file changes nothing for `tr`', () async {
      final Locapush locapush = await initFor('nb', withEmptyNb());

      expect(locapush.tr('app.title'), 'Welcome');
      expect(locapush.localeCode, 'nb');
      expect(locapush.version, 12);
    });

    test('but it IS offered as an available locale, and it can serve nothing', () async {
      // The cost of shipping it, stated as behaviour rather than as bytes: a locale picker built
      // from `availableLocales` offers `nb`, and choosing it shows the app in English.
      final Locapush locapush = await initFor('tr', withEmptyNb());
      expect(
        locapush.availableLocales.map((LocapushLocaleOption option) => option.code).toList(),
        <String>['en', 'tr', 'nb'],
      );
    });

    test('its direction is still read from the manifest entry, not from the strings', () async {
      final Locapush locapush = await initFor('nb', withEmptyNb());
      expect(locapush.textDirection, TextDirection.ltr);
    });
  });

  group('the control', () {
    test('a locale that IS published with strings serves them, so the fixture can tell them apart', () async {
      final Locapush locapush = await initFor('tr', withoutNb());
      expect(locapush.tr('app.title'), 'Hoş geldin');
      expect(locapush.resolvedChain, <String>['tr', 'en']);
    });
  });
}
