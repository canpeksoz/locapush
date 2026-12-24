/// PROOF 2: switching to Arabic flips the screen, and the flip comes from the
/// BUNDLE.
///
/// THE OBVIOUS VERSION OF THIS TEST MEASURES NOTHING. "Select Arabic, assert
/// right-to-left" passes just as well against an app holding
/// `const rtl = {'ar', 'he', 'fa', 'ur'}` -- and against Flutter's own
/// `Localizations`, which carries exactly such a list. The result would be
/// identical and the subject would be gone, because the claim is not "Arabic is
/// an RTL language" (everyone knows that) but "this app lays out whichever way
/// the manifest the publisher wrote says to".
///
/// So the discriminating cases are the ones where the bundle and the general
/// knowledge DISAGREE:
///
///   - a bundle that declares `ar` as `ltr` must render left to right
///   - a bundle that declares `en` as `rtl` must render right to left
///
/// A hardcoded list cannot pass both of those, and neither can Flutter's. They
/// are fixtures no publisher would produce -- `bundle-build.ts` derives `dir`
/// from `ProjectDoc.rtlLocales` -- and that is the point: they exist to make
/// the honest case falsifiable, not to describe a release.
///
/// The last test pins the OTHER end: that the assets actually committed in this
/// repo, produced by a real publish through `functions/src/publish/`, declare
/// `ar` as `rtl`. Without it the three above would all be true of a bundle
/// format nobody ships.
library;

import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:locapush_flutter/locapush_flutter.dart';
import 'package:locapush_flutter_example/example_app.dart';

import 'support/bundle_fixture.dart';

/// Enough copy to see: the two keys the screen shows first.
Map<String, String> _copy(String marker) => <String, String>{
  'home.title': 'title $marker',
  'home.subtitle': 'subtitle $marker',
  'actions.refresh': 'refresh $marker',
};

void main() {
  late Directory assets;
  late Directory cache;
  late ForbiddenHttpClient http;

  setUp(() {
    assets = Directory.systemTemp.createTempSync('locapush-assets-');
    cache = Directory.systemTemp.createTempSync('locapush-cache-');
    http = ForbiddenHttpClient();
  });

  tearDown(() {
    assets.deleteSync(recursive: true);
    cache.deleteSync(recursive: true);
  });

  /// Boot the app over a bundle root written to disk and pump one frame.
  ///
  /// The bundled assets are a real directory rather than the app's own
  /// `assets/locapush`, because these fixtures have to contradict what a publisher
  /// would write; the cache is a real, empty directory, which is the state of a
  /// device that has never updated. `refreshInBackground: false` plus
  /// [ForbiddenHttpClient] means the only source of anything on screen is the
  /// bytes written just above.
  ///
  /// EVERY FILE TOUCH GOES INSIDE `runAsync`. A `testWidgets` body runs under
  /// `FakeAsync`, which advances a fake clock and never services the event loop
  /// a real `dart:io` future completes on: the first draft of this file awaited
  /// `Locapush.init` directly and hung until the suite timed out. `runAsync` is the
  /// documented way back to the real zone, and `pumpWidget` stays outside it
  /// because the widget clock has to stay fake.
  Future<Locapush> pumpWithBundle(
    WidgetTester tester, {
    required Map<String, LocaleFixture> locales,
    required String localeCode,
    String sourceLocale = 'en',
  }) async {
    late final Locapush locapush;
    await tester.runAsync(() async {
      final Map<String, Uint8List> objects = bundleObjects(
        version: 7,
        sourceLocale: sourceLocale,
        locales: locales,
      );
      await writeBundleRoot(assets, objects, version: 7);

      locapush = await Locapush.init(
        projectId: 'direction-fixture',
        bundleBaseUrl: 'http://127.0.0.1:1',
        bundledAssetsPath: 'unused-because-bundledAssets-is-passed',
        fallbackLocale: sourceLocale,
        locale: Locale(localeCode),
        refreshInBackground: false,
        httpClient: http,
        bundledAssets: LocapushDirectoryBundleRoot(assets),
        cache: LocapushDirectoryBundleRoot(cache),
      );
    });
    await tester.pumpWidget(LocapushExampleApp(locapush: locapush));
    return locapush;
  }

  /// The direction the screen is actually laid out in, read off the widget tree.
  ///
  /// `Directionality.of` at a widget the user can see, not `locapush.textDirection`:
  /// the second is what the SDK believes and the first is what the app did with
  /// it, and an app that read the SDK correctly and then ignored it would pass
  /// on the second alone.
  TextDirection renderedDirection(WidgetTester tester) =>
      Directionality.of(tester.element(find.byKey(const Key('tr:home.subtitle'))));

  /// The direction one locale CHIP's label is laid out in, off the widget tree.
  ///
  /// The label, not the chip: the chip sits inside the app-wide
  /// `Directionality`, and it is the label that the picker wraps in the
  /// locale's own direction.
  TextDirection chipDirection(WidgetTester tester, String code) =>
      Directionality.of(tester.element(find.byKey(Key('locale-label:$code'))));

  group('the reading direction comes from the manifest', () {
    testWidgets('a bundle that declares ar rtl renders right to left', (WidgetTester tester) async {
      final Locapush locapush = await pumpWithBundle(
        tester,
        localeCode: 'ar',
        locales: <String, LocaleFixture>{
          'en': LocaleFixture(strings: _copy('en')),
          'ar': LocaleFixture(strings: _copy('ar'), rtl: true),
        },
      );

      expect(locapush.resolvedChain, <String>['ar', 'en'], reason: 'Arabic must be what loaded');
      expect(find.text('subtitle ar'), findsOneWidget);
      expect(locapush.textDirection, TextDirection.rtl);
      expect(renderedDirection(tester), TextDirection.rtl);

      // THE PICKER, TOO. `Locapush.availableLocales` carries `dir` on the same entry
      // as the code, and the chip lays its label out with it -- so the entry for
      // a right-to-left language is right-to-left even while the app around it
      // is not. A switcher fed a bare list of codes would have to look this up
      // somewhere else, and the test below is where that goes wrong.
      expect(chipDirection(tester, 'ar'), TextDirection.rtl);
      expect(chipDirection(tester, 'en'), TextDirection.ltr);

      expect(http.requests, isEmpty, reason: 'nothing here may reach the network');
    });

    testWidgets('a bundle that declares ar LTR renders left to right', (WidgetTester tester) async {
      // The mutation. Same locale, same language, opposite manifest -- so an
      // app deciding direction from the language name fails here and only here.
      final Locapush locapush = await pumpWithBundle(
        tester,
        localeCode: 'ar',
        locales: <String, LocaleFixture>{
          'en': LocaleFixture(strings: _copy('en')),
          'ar': LocaleFixture(strings: _copy('ar')),
        },
      );

      expect(find.text('subtitle ar'), findsOneWidget, reason: 'still reading the Arabic file');
      expect(locapush.textDirection, TextDirection.ltr);
      expect(renderedDirection(tester), TextDirection.ltr);
      // And the picker's Arabic chip with it. This is the assertion a switcher
      // holding `const rtl = {'ar', 'he', 'fa'}` fails, and the reason
      // `availableLocales` returns the direction beside the code rather than
      // leaving the app to find it.
      expect(chipDirection(tester, 'ar'), TextDirection.ltr);
    });

    testWidgets('a bundle that declares en RTL renders right to left', (WidgetTester tester) async {
      // The mutation from the other side: a language nobody would list as RTL,
      // in a bundle that says it is.
      final Locapush locapush = await pumpWithBundle(
        tester,
        localeCode: 'en',
        locales: <String, LocaleFixture>{'en': LocaleFixture(strings: _copy('en'), rtl: true)},
      );

      expect(find.text('subtitle en'), findsOneWidget);
      expect(locapush.textDirection, TextDirection.rtl);
      expect(renderedDirection(tester), TextDirection.rtl);
    });

    testWidgets('direction follows the locale that LOADED, not the one asked for', (
      WidgetTester tester,
    ) async {
      // A device set to Arabic against a bundle with no Arabic in it is reading
      // English, and laying English out right to left would be wrong. The SDK
      // takes direction from the first entry of the resolved chain for exactly
      // this case; the screen has to inherit that and not the request.
      final Locapush locapush = await pumpWithBundle(
        tester,
        localeCode: 'ar',
        locales: <String, LocaleFixture>{'en': LocaleFixture(strings: _copy('en'))},
      );

      expect(locapush.localeCode, 'ar');
      expect(locapush.resolvedChain, <String>['en']);
      expect(renderedDirection(tester), TextDirection.ltr);
    });
  });

  group('the committed assets are what the publisher wrote', () {
    test('assets/locapush declares ar rtl and en ltr', () async {
      // The fixtures above are hand-built and could all be true of a format the
      // real publisher never produces. These bytes were written by
      // `functions/src/publish/publish.ts` into the Storage emulator and pulled
      // back out by `dart run locapush_flutter:fetch_bundled_assets`, which verified
      // every one of them against the manifest's hash before writing it.
      TestWidgetsFlutterBinding.ensureInitialized();
      final LocapushBundleManifest? manifest = await readManifestFrom(LocapushAssetBundleRoot('assets/locapush'));

      expect(manifest, isNotNull, reason: 'run tool/locapush_emulator.mjs and the generator; see README');
      expect(manifest!.locales['ar']?.dir, LocapushTextDirection.rtl);
      expect(manifest.locales['en']?.dir, LocapushTextDirection.ltr);
      expect(manifest.locales['tr']?.dir, LocapushTextDirection.ltr);
    });
  });
}
