/// PROOF 3: a cold start with the network unreachable serves the CACHE, not the
/// bundled assets.
///
/// THIS IS THE EASIEST OF THE THREE TO FAKE, AND THE FAKE LOOKS IDENTICAL. An
/// app that launches offline and renders the right sentence has proved nothing,
/// because the bundled assets in the binary might have said the same sentence.
/// A test written that way stays green with the cache directory deleted, with
/// the cache reader broken, with the cache never consulted at all.
///
/// So the two roots here SAY DIFFERENT THINGS, and the difference is
/// manufactured at run time:
///
///   - the bundled assets are the ones committed in `assets/locapush`, written by a
///     real publish through `functions/src/publish/` and hash-verified by
///     `dart run locapush_flutter:fetch_bundled_assets`
///   - the cache is written by this test at the NEXT version, with a
///     `home.title` carrying a microsecond timestamp taken after the binary was
///     compiled
///
/// The assertion is that the screen shows the timestamped string. It cannot
/// pass off the assets -- they cannot contain a string that did not exist when
/// they were written -- and it cannot pass off a fallback to key names, because
/// the key name is neither string. `expect(fromCache, isNot(fromAssets))` is
/// stated as well, so an edit that accidentally made the two roots agree fails
/// here rather than quietly turning this into a tautology.
///
/// AND THE NETWORK IS REALLY UNREACHABLE, NOT MERELY UN-CALLED. `flutter_test`
/// installs an `HttpOverrides` that answers every request with a 400, so a suite
/// that left it in place would be proving the SDK ignores a 400. This one clears
/// it and points the SDK at a loopback port that was bound and then closed --
/// and the first test below measures that the port refuses, before any claim
/// rests on it. The refresh awaited is the one `Locapush.init` started, and its
/// outcome is asserted to be `unreachable` for a `SocketException` reason.
///
/// WHY `runAsync` IS EVERYWHERE. A `testWidgets` body runs under `FakeAsync`,
/// which never services the event loop a real `dart:io` future completes on;
/// the first draft awaited `Locapush.init` directly and hung until it timed out.
/// Real disk and real sockets go inside `runAsync`; `pumpWidget` stays outside
/// it, because the widget clock has to stay fake.
library;

import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:locapush_flutter/locapush_flutter.dart';
import 'package:locapush_flutter_example/config.dart';
import 'package:locapush_flutter_example/example_app.dart';

import 'support/bundle_fixture.dart';

/// A loopback port with nothing listening on it.
///
/// Bound and immediately released, so the number is one the OS just confirmed
/// was free rather than a constant that might be somebody's dev server. A
/// hardcoded port is how an "offline" test ends up talking to a running
/// emulator and passing for the wrong reason.
Future<int> closedLoopbackPort() async {
  final ServerSocket server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
  final int port = server.port;
  await server.close();
  return port;
}

void main() {
  HttpOverrides? savedOverrides;
  late Directory cache;
  late int deadPort;

  setUp(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    savedOverrides = HttpOverrides.current;
    HttpOverrides.global = null;
    cache = Directory.systemTemp.createTempSync('locapush-cold-cache-');
    deadPort = await closedLoopbackPort();
  });

  tearDown(() {
    HttpOverrides.global = savedOverrides;
    if (cache.existsSync()) cache.deleteSync(recursive: true);
  });

  /// The manifest this binary actually ships, read through the real asset root.
  Future<LocapushBundleManifest> assetsManifest() async {
    final LocapushBundleManifest? manifest = await readManifestFrom(
      LocapushAssetBundleRoot(bundledAssetsPath),
    );
    expect(
      manifest,
      isNotNull,
      reason:
          '$bundledAssetsPath carries no manifest in this binary. Generate it with '
          '`dart run locapush_flutter:fetch_bundled_assets` -- see this app README.',
    );
    return manifest!;
  }

  /// `home.title` as the binary's own assets spell it.
  Future<String> assetsTitle() async {
    final LocapushBundleManifest manifest = await assetsManifest();
    final Uint8List? bytes = await LocapushAssetBundleRoot(
      bundledAssetsPath,
    ).read(manifest.locales['en']!.path);
    return LocapushLocaleBundle.parse(bytes!, objectName: 'en').strings['home.title']!;
  }

  /// A cold start: a brand-new [Locapush] over the binary's assets, the cache
  /// directory as it stands, and a base URL pointing at nothing.
  ///
  /// `bundledAssets` is NOT passed, so the real [LocapushAssetBundleRoot] over
  /// `rootBundle` answers -- the same object a shipped app gets. The only seams
  /// used are the cache directory, because a test has no device's application
  /// support directory to write into, and the base URL.
  Future<Locapush> coldStart() => Locapush.init(
    projectId: exampleProjectId,
    bundleBaseUrl: 'http://127.0.0.1:$deadPort/demo-locapush',
    bundledAssetsPath: bundledAssetsPath,
    fallbackLocale: exampleFallbackLocale,
    locale: const Locale('en'),
    cache: LocapushDirectoryBundleRoot(cache),
  );

  test('the control: the port this suite calls unreachable really refuses', () async {
    // Every assertion below rests on this. A port that quietly accepted would
    // turn "unreachable" into "whatever answered", and the suite would keep
    // passing while measuring something else entirely.
    await expectLater(
      Socket.connect(InternetAddress.loopbackIPv4, deadPort, timeout: const Duration(seconds: 2)),
      throwsA(isA<SocketException>()),
    );
  });

  testWidgets('offline, the screen shows the CACHED string and not the bundled one', (
    WidgetTester tester,
  ) async {
    late final LocapushBundleManifest assets;
    late final String fromAssets;
    late final String fromCache;
    late final int cachedVersion;
    late final Locapush locapush;
    late final LocapushRefreshResult refresh;

    await tester.runAsync(() async {
      assets = await assetsManifest();
      fromAssets = await assetsTitle();

      // Generated now. It is in no binary, no asset and no checked-in fixture,
      // so an app that shows it can only have read the directory written next.
      fromCache = 'cached at ${DateTime.now().microsecondsSinceEpoch}';
      cachedVersion = assets.version + 1;
      await writeBundleRoot(
        cache,
        bundleObjects(
          version: cachedVersion,
          sourceLocale: 'en',
          locales: <String, LocaleFixture>{
            'en': LocaleFixture(
              strings: <String, String>{'home.title': fromCache, 'home.subtitle': 'from the cache'},
            ),
          },
        ),
        version: cachedVersion,
      );

      locapush = await coldStart();
      // The refresh `Locapush.init` started, not a second one: concurrent calls
      // share one cycle, so this returns the production launch's own result
      // rather than issuing another request.
      refresh = await locapush.refresh();
    });

    expect(refresh.outcome, LocapushRefreshOutcome.unreachable);
    expect(
      refresh.reason,
      contains('SocketException'),
      reason: 'the failure has to be the socket, not a 400 from a test override',
    );
    expect(fromCache, isNot(fromAssets), reason: 'if these ever agree this test proves nothing');

    await tester.pumpWidget(LocapushExampleApp(locapush: locapush));

    expect(locapush.version, cachedVersion, reason: 'the cache is the newer root and must win');
    expect(find.text(fromCache), findsOneWidget);
    expect(find.text(fromAssets), findsNothing);

    // And the SDK SAYS so, rather than the screen working it out from version
    // numbers. This is the same claim the two assertions above make, read off
    // the getter the screen now prints -- so an edit that broke `source` while
    // leaving the string resolution intact fails here.
    expect(locapush.source, LocapushBundleSource.cache);
    expect(find.text('showing v$cachedVersion from the on-device cache'), findsOneWidget);

    // The locale list follows the same root, and the two roots publish
    // DIFFERENT sets: this cache was written with English only, while the
    // committed assets in the binary publish three languages. An
    // `availableLocales` that read the bundled manifest would list all three.
    expect(
      locapush.availableLocales.map((LocapushLocaleOption option) => option.code),
      <String>['en'],
    );
    expect(
      assets.locales.keys,
      containsAll(<String>['en', 'tr', 'ar']),
      reason: 'if the binary ever ships one locale this test stops discriminating',
    );
    expect(find.byKey(const Key('locale:tr')), findsNothing);
  });

  testWidgets('the mutation: with the cache gone, the same launch shows the BUNDLED string', (
    WidgetTester tester,
  ) async {
    // The control for the test above, and what makes its pass informative.
    // Identical setup, identical dead port, one difference: nothing on disk. If
    // this failed -- assets unreadable, undeclared, or empty -- the test above
    // would be passing because the assets said nothing, not because the cache
    // said something.
    late final LocapushBundleManifest assets;
    late final String fromAssets;
    late final Locapush locapush;
    late final LocapushRefreshResult refresh;

    await tester.runAsync(() async {
      assets = await assetsManifest();
      fromAssets = await assetsTitle();
      locapush = await coldStart();
      refresh = await locapush.refresh();
    });

    expect(fromAssets, isNotEmpty);
    expect(refresh.outcome, LocapushRefreshOutcome.unreachable);
    // The same reason assertion the test above makes, because this one claims
    // to be identical apart from the empty cache. Measured 2026-09-11: with the
    // reason left out, a mutation that restored flutter_test's HttpOverrides
    // kept this test green on `manifest HTTP 400` while the real proof went red
    // -- so a "control" that is not the same experiment is not a control.
    expect(refresh.reason, contains('SocketException'));

    await tester.pumpWidget(LocapushExampleApp(locapush: locapush));

    expect(locapush.version, assets.version);
    expect(find.text(fromAssets), findsOneWidget);
    expect(locapush.source, LocapushBundleSource.bundledAssets);
    expect(find.text('showing v${assets.version} from the bundled assets'), findsOneWidget);

    // The other half of the locale-list control above: with nothing on disk the
    // binary's three locales are what is offered, and `ar` carries the `rtl`
    // the publisher wrote. The two tests together cannot both pass on an
    // implementation that always reads one root.
    expect(
      locapush.availableLocales.map((LocapushLocaleOption option) => option.code),
      assets.locales.keys.toList(),
    );
    expect(
      locapush.availableLocales
          .firstWhere((LocapushLocaleOption option) => option.code == 'ar')
          .textDirection,
      TextDirection.rtl,
    );
  });

  testWidgets('a cache OLDER than the binary loses to it', (WidgetTester tester) async {
    // The third leg, and the one an app updated through the store lands on: the
    // NEWER root wins, and it is not always the cache. Without this, "serve the
    // cache offline" could be implemented as "always prefer the cache" and both
    // tests above would still pass.
    //
    // Both roots are written here rather than using the committed assets,
    // because those are v1 and nothing can be published older than v1 -- the
    // comparison would be a tie and would say nothing. The bytes are real
    // publisher bytes in real directories; only the pair of version numbers is
    // arranged.
    final Directory assets = Directory.systemTemp.createTempSync('locapush-cold-assets-');
    addTearDown(() => assets.deleteSync(recursive: true));

    const String inTheBinary = 'shipped in the binary at v5';
    const String onDisk = 'left in the cache at v2';
    late final Locapush locapush;

    await tester.runAsync(() async {
      await writeBundleRoot(
        assets,
        bundleObjects(
          version: 5,
          sourceLocale: 'en',
          locales: <String, LocaleFixture>{
            'en': LocaleFixture(strings: <String, String>{'home.title': inTheBinary}),
          },
        ),
        version: 5,
      );
      await writeBundleRoot(
        cache,
        bundleObjects(
          version: 2,
          sourceLocale: 'en',
          locales: <String, LocaleFixture>{
            'en': LocaleFixture(strings: <String, String>{'home.title': onDisk}),
          },
        ),
        version: 2,
      );

      locapush = await Locapush.init(
        projectId: exampleProjectId,
        bundleBaseUrl: 'http://127.0.0.1:$deadPort/demo-locapush',
        bundledAssetsPath: bundledAssetsPath,
        fallbackLocale: exampleFallbackLocale,
        locale: const Locale('en'),
        bundledAssets: LocapushDirectoryBundleRoot(assets),
        cache: LocapushDirectoryBundleRoot(cache),
      );
      expect((await locapush.refresh()).outcome, LocapushRefreshOutcome.unreachable);
    });

    await tester.pumpWidget(LocapushExampleApp(locapush: locapush));

    expect(locapush.version, 5);
    expect(find.text(inTheBinary), findsOneWidget);
    expect(find.text(onDisk), findsNothing);
    expect(locapush.source, LocapushBundleSource.bundledAssets, reason: 'the newer root is the binary');
    expect(find.text('showing v5 from the bundled assets'), findsOneWidget);
  });
}
