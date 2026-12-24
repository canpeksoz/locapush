/// The screen itself: what it renders, and what it does when it is touched.
///
/// These are the app's own claims rather than the SDK's, so the roots are in
/// memory -- see [MemoryBundleRoot], which records why a `testWidgets` body
/// cannot await real disk. The two proofs whose subject IS the disk and the
/// socket live in `cold_start_offline_test.dart` and `direction_from_bundle_test.dart`.
library;

import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:locapush_flutter/locapush_flutter.dart';
import 'package:locapush_flutter_example/example_app.dart';

import 'support/bundle_fixture.dart';

const String _baseUrl = 'https://bundles.example.test';
const String _projectId = 'screen-fixture';

Map<String, String> _en = <String, String>{
  'home.title': 'Over-the-air copy',
  'home.subtitle': 'Downloaded, not compiled in.',
  'home.greeting': 'Hello, {name}.',
  'home.direction': 'This screen reads left to right.',
  'cart.items': '{count, plural, one {# item} other {# items}}',
  'actions.refresh': 'Check for new copy',
};

Map<String, String> _ar = <String, String>{
  'home.title': 'نص يصل عبر الشبكة',
  'home.subtitle': 'جرى تنزيله ولم يُدمج.',
  'home.direction': 'تُقرأ هذه الشاشة من اليمين إلى اليسار.',
  'actions.refresh': 'ابحث عن نص جديد',
};

void main() {
  /// The rendered value of one key, found by the key the row carries.
  ///
  /// Not `find.text`: the screen prints the KEY NAME above every string as a
  /// label, so a key that falls back to its own name appears twice and
  /// `findsOneWidget` fails for a reason that has nothing to do with the claim.
  String rendered(WidgetTester tester, String name) =>
      tester.widget<Text>(find.byKey(Key('tr:$name'))).data!;

  /// Boot the screen over a bundle in memory.
  ///
  /// [cache] is the SECOND root, and it is empty by default -- a fresh install.
  /// The one test that passes it makes the two roots publish different locales
  /// on purpose; see it for why that is the only arrangement in which this
  /// screen's locale chips can be attributed to one root rather than the other.
  Future<Locapush> pumpApp(
    WidgetTester tester, {
    Map<String, Uint8List>? routes,
    String localeCode = 'en',
    Map<String, LocaleFixture>? locales,
    Map<String, Uint8List>? cache,
  }) async {
    final Map<String, Uint8List> objects = bundleObjects(
      version: 1,
      sourceLocale: 'en',
      locales:
          locales ??
          <String, LocaleFixture>{
            'en': LocaleFixture(strings: _en),
            'ar': LocaleFixture(strings: _ar, rtl: true),
          },
    );
    final Locapush locapush = await Locapush.init(
      projectId: _projectId,
      bundleBaseUrl: _baseUrl,
      bundledAssetsPath: 'assets/locapush',
      fallbackLocale: 'en',
      locale: Locale(localeCode),
      refreshInBackground: false,
      httpClient: MapHttpClient(routes ?? <String, Uint8List>{}),
      bundledAssets: MemoryBundleRoot(objects),
      cache: MemoryBundleRoot(cache ?? <String, Uint8List>{}),
    );
    await tester.pumpWidget(LocapushExampleApp(locapush: locapush));
    return locapush;
  }

  testWidgets('every string on the screen comes through tr', (WidgetTester tester) async {
    await pumpApp(tester);

    expect(rendered(tester, 'home.title'), 'Over-the-air copy');
    expect(rendered(tester, 'home.subtitle'), 'Downloaded, not compiled in.');
    expect(rendered(tester, 'home.greeting'), 'Hello, Cem.');
    // The SDK renders ICU plurals, so what reaches the screen is the sentence.
    expect(rendered(tester, 'cart.items'), '3 items');
    // A key no bundle carries renders as the key itself: visible and greppable,
    // which a blank box is not.
    expect(rendered(tester, 'example.absent'), 'example.absent');
  });

  testWidgets('tapping the Arabic chip switches the copy and flips the layout', (
    WidgetTester tester,
  ) async {
    await pumpApp(tester);
    expect(
      Directionality.of(tester.element(find.byKey(const Key('tr:home.subtitle')))),
      TextDirection.ltr,
    );

    await tester.tap(find.byKey(const Key('locale:ar')));
    await tester.pumpAndSettle();

    expect(rendered(tester, 'home.subtitle'), 'جرى تنزيله ولم يُدمج.');
    expect(find.text('Downloaded, not compiled in.'), findsNothing);
    expect(
      Directionality.of(tester.element(find.byKey(const Key('tr:home.subtitle')))),
      TextDirection.rtl,
    );
  });

  testWidgets('a key Arabic does not carry falls back to the source string', (
    WidgetTester tester,
  ) async {
    // `home.greeting` is in `_en` and not in `_ar`. An omitted key is the
    // format's normal case -- a target cell whose status is `empty` is left out
    // on purpose -- so the chain has to reach English rather than paint a blank.
    await pumpApp(tester, localeCode: 'ar');

    expect(rendered(tester, 'home.greeting'), 'Hello, Cem.');
    expect(rendered(tester, 'home.title'), 'نص يصل عبر الشبكة');
  });

  testWidgets('the locale chips come from Locapush.availableLocales, not a list in the app', (
    WidgetTester tester,
  ) async {
    // The discriminating case: a locale nobody would have hardcoded. If the
    // chips were a constant in `example_app.dart`, publishing German would need
    // an app release -- which is the opposite of what this product sells.
    await pumpApp(
      tester,
      locales: <String, LocaleFixture>{
        'en': LocaleFixture(strings: _en),
        'ar': LocaleFixture(strings: _ar, rtl: true),
        'de': LocaleFixture(strings: <String, String>{'home.title': 'Text aus der Luft'}),
      },
    );

    expect(find.byKey(const Key('locale:de')), findsOneWidget);
    expect(find.byKey(const Key('locale:en')), findsOneWidget);
    expect(find.byKey(const Key('locale:ar')), findsOneWidget);
    // The source locale is offered like any other locale -- it is the one
    // language guaranteed to be complete -- and labelled, from the `isSource`
    // the SDK set off the manifest rather than from a guess in this file.
    expect(find.text('en (source)'), findsOneWidget);
    expect(find.text('de'), findsOneWidget);
  });

  testWidgets('a locale only the CACHE publishes gets a chip, with no new binary', (
    WidgetTester tester,
  ) async {
    // BOTH HALVES, MEETING. This is the gap `Locapush.availableLocales` was added
    // for, measured on the screen: the binary knows `en` and `ar`, the device
    // has already downloaded a v2 bundle that also publishes German, and the
    // chip has to appear without anyone shipping an app. The previous version
    // of this screen read the BUNDLED manifest and could not do it.
    //
    // The two roots deliberately publish different locale sets; if they ever
    // agree this test stops discriminating, so the assertion states it.
    final Map<String, Uint8List> cache = bundleObjects(
      version: 2,
      sourceLocale: 'en',
      locales: <String, LocaleFixture>{
        'en': LocaleFixture(strings: <String, String>{..._en, 'home.title': 'From the cache'}),
        'ar': LocaleFixture(strings: _ar, rtl: true),
        'de': LocaleFixture(strings: <String, String>{'home.title': 'Text aus der Luft'}),
      },
    );
    await pumpApp(tester, cache: cache);

    expect(find.byKey(const Key('locale:de')), findsOneWidget);
    expect(rendered(tester, 'home.title'), 'From the cache', reason: 'the cache is serving');

    await tester.ensureVisible(find.byKey(const Key('bundle:version')));
    await tester.pumpAndSettle();
    expect(find.text('showing v2 from the on-device cache'), findsOneWidget);

    // Tapping it works, which is the point of offering it: the serving root is
    // the one `setLocaleCode` tries first, so the chip is not a dead end. The
    // card assertion above scrolled the chips off the 800x600 test surface, so
    // scroll back rather than tapping an offset the hit test would miss.
    await tester.ensureVisible(find.byKey(const Key('locale:de')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('locale:de')));
    await tester.pumpAndSettle();
    expect(rendered(tester, 'home.title'), 'Text aus der Luft');
  });

  testWidgets('a downloaded version is announced as waiting for the next launch', (
    WidgetTester tester,
  ) async {
    // The product's promise, on screen: new strings appear on the NEXT launch,
    // not mid-session. The assertion is BOTH halves -- the banner appeared, and
    // the old string is still the one being rendered.
    final Map<String, Uint8List> next = bundleObjects(
      version: 2,
      sourceLocale: 'en',
      locales: <String, LocaleFixture>{
        'en': LocaleFixture(
          strings: <String, String>{..._en, 'home.title': 'Copy published while you watched'},
        ),
      },
    );
    await pumpApp(
      tester,
      routes: routesFor(baseUrl: _baseUrl, projectId: _projectId, objects: next),
    );

    expect(find.byKey(const Key('bundle:pending')), findsNothing);

    // The card sits below the fold at the 800x600 test surface, so scroll it in
    // rather than tapping an offset the hit test would miss.
    await tester.ensureVisible(find.byKey(const Key('bundle:refresh')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bundle:refresh')));
    await tester.pumpAndSettle();

    expect(find.text('v2 downloaded — restart the app to see it'), findsOneWidget);
    expect(rendered(tester, 'home.title'), 'Over-the-air copy', reason: 'v1 is still rendered');
    expect(find.text('Copy published while you watched'), findsNothing);
    expect(find.byKey(const Key('bundle:outcome')), findsOneWidget);
  });

  testWidgets('the bundle card says which version is on screen, and which root served it', (
    WidgetTester tester,
  ) async {
    // No hedge. This line used to read "the bundled assets or a cache at the
    // same version", because the screen was comparing version numbers and two
    // equal numbers cannot say which root answered. `Locapush.source` reports the
    // root the SDK loaded from, and here -- an empty cache -- there is exactly
    // one it could have been.
    await pumpApp(tester);
    await tester.ensureVisible(find.byKey(const Key('bundle:version')));
    await tester.pumpAndSettle();

    expect(find.text('showing v1 from the bundled assets'), findsOneWidget);
    expect(find.textContaining('or a cache at the same version'), findsNothing);
    expect(find.text('locale en · chain en · ltr'), findsOneWidget);
  });

  testWidgets('with neither root readable the card names no root at all', (
    WidgetTester tester,
  ) async {
    // `LocapushBundleSource.none` on screen. A fresh install with no network and no
    // generated assets shows key names for everything, and a card claiming "the
    // bundled assets" would be naming a root that served nothing -- which is
    // what a two-valued source would have forced it to say.
    final Locapush locapush = await Locapush.init(
      projectId: _projectId,
      bundleBaseUrl: _baseUrl,
      bundledAssetsPath: 'assets/locapush',
      fallbackLocale: 'en',
      locale: const Locale('en'),
      refreshInBackground: false,
      httpClient: MapHttpClient(<String, Uint8List>{}),
      bundledAssets: MemoryBundleRoot(<String, Uint8List>{}),
      cache: MemoryBundleRoot(<String, Uint8List>{}),
    );
    await tester.pumpWidget(LocapushExampleApp(locapush: locapush));
    await tester.ensureVisible(find.byKey(const Key('bundle:version')));
    await tester.pumpAndSettle();

    expect(locapush.source, LocapushBundleSource.none);
    expect(find.text('no bundle loaded — every string above is its own key'), findsOneWidget);
    expect(rendered(tester, 'home.title'), 'home.title');
    // And no chips, because there is no manifest naming a locale to offer.
    expect(find.byKey(const Key('locale:en')), findsNothing);
  });
}
