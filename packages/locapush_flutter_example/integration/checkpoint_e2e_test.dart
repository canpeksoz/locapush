/// PROOF 1, AND THE CHECKPOINT: publish a copy change, restart the app, the
/// string changes.
///
/// "The checkpoint is one end to end proof: publish a copy change from the
/// panel, restart the example app, the string changes." -- the product owner.
/// This file is that sentence, driven: the REAL publisher writes into the
/// Firestore and Storage emulators, the REAL SDK fetches over a real socket,
/// and the string on the real widget tree changes.
///
/// IT IS NOT IN `test/`, AND THAT IS THE POINT. It needs an emulator pair, so
/// `flutter test` must not collect it -- but neither may it skip itself when the
/// emulators are absent. A suite that skips itself into green is the failure
/// this repo has recorded seven times, and `rules-tests/publish-harness.ts` says
/// so in the same words. The shape copied from there is a SEPARATE RUN COMMAND
/// with no probe inside it:
///
///     packages/locapush_flutter_example/tool/checkpoint.sh
///
/// Run without the emulators, the first test below goes red and says what to
/// start. Nothing here is `skip`ped, ever.
///
/// WHAT IS REAL, AND WHAT IS SIMULATED. Real: the publisher (`publishProject`
/// from `functions/src/publish/publish.ts`, the same function the
/// `publishRelease` callable wraps), the bucket, the bytes, the manifest, the
/// HTTP fetch, the hash verification, the on-disk cache directory, and the
/// widget tree the string is read off. SIMULATED: the process restart. There is
/// no second process here -- a "restart" is a fresh `Locapush.init` over the same
/// cache directory, which is exactly what a relaunched app does with its
/// application-support directory and nothing more. What that CANNOT prove is
/// that a real app on a real device finds the same directory after a relaunch;
/// only a human launching the app twice on a simulator can, and the README says
/// so and gives the commands.
///
/// THE NEW STRING IS GENERATED AT RUN TIME. It carries a microsecond timestamp,
/// so it exists in no fixture, no asset and no binary. An assertion that finds
/// it on screen cannot be satisfied by anything that was already there, which
/// is the difference between this and a test that publishes "Hello" and then
/// looks for "Hello".
library;

import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:locapush_flutter/locapush_flutter.dart';
import 'package:locapush_flutter_example/example_app.dart';

/// The two variables `firebase emulators:exec` exports, and this suite's whole
/// connection to the outside world.
const String _firestoreHostVariable = 'FIRESTORE_EMULATOR_HOST';
const String _storageHostVariable = 'FIREBASE_STORAGE_EMULATOR_HOST';

const String _startEmulators =
    'Start them with packages/locapush_flutter_example/tool/checkpoint.sh, which runs this suite '
    'under `firebase emulators:exec --only firestore,storage --project demo-locapush`.';

String _env(String name) => Platform.environment[name] ?? '';

/// The bucket the emulator serves, which is the bare project id -- the same
/// name `rules-tests/publish-harness.ts` uses and the one the driver writes to.
String get _bucket => _env('GCLOUD_PROJECT').isEmpty ? 'demo-locapush' : _env('GCLOUD_PROJECT');

/// What `Locapush.init` is given, and what the SDK appends `/bundles/{id}/...` to.
///
/// The GCS-style shape, `{host}/{bucket}/{object path}`, because that is what
/// the SDK builds and what `https://storage.googleapis.com/{bucket}` serves in
/// production. Measured 2026-09-11 against the Storage emulator: this shape
/// answers 200 with the object and 404 for a path that is not there.
String get _bundleBaseUrl => 'http://${_env(_storageHostVariable)}/$_bucket';

/// A loopback port with nothing listening, so a launch can be given a network
/// that provably is not there. Bound and released, never a constant.
Future<int> closedLoopbackPort() async {
  final ServerSocket server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
  final int port = server.port;
  await server.close();
  return port;
}

/// One command of `tool/locapush_emulator.mjs`, which is where the real publisher is.
///
/// It is a separate process on purpose: `publishProject` is TypeScript running
/// on node, and the alternative -- a Dart reimplementation of what a publish
/// writes -- would make this suite a test of two things that agree because one
/// author wrote both.
Future<Map<String, Object?>> driver(List<String> arguments) async {
  final ProcessResult result = await Process.run('node', <String>[
    'tool/locapush_emulator.mjs',
    ...arguments,
  ], workingDirectory: Directory.current.path);
  if (result.exitCode != 0) {
    fail('locapush_emulator.mjs ${arguments.join(' ')} exited ${result.exitCode}\n${result.stderr}');
  }
  final Object? decoded = jsonDecode((result.stdout as String).trim());
  return decoded! as Map<String, Object?>;
}

void main() {
  HttpOverrides? savedOverrides;

  setUp(() {
    TestWidgetsFlutterBinding.ensureInitialized();
    savedOverrides = HttpOverrides.current;
    // flutter_test answers every request with a 400 through its own
    // HttpOverrides. Left in place, "the SDK fetched the bundle" would be a
    // story about a mock.
    HttpOverrides.global = null;
  });

  tearDown(() => HttpOverrides.global = savedOverrides);

  test('the control: this suite is pointed at a running emulator pair', () async {
    // First, and not a probe that decides whether to run: if this fails,
    // everything below fails too, and that is the correct outcome. A suite that
    // needs an emulator and passes without one is measuring nothing.
    expect(
      _env(_firestoreHostVariable),
      isNotEmpty,
      reason: '$_firestoreHostVariable is not set. $_startEmulators',
    );
    expect(
      _env(_storageHostVariable),
      isNotEmpty,
      reason: '$_storageHostVariable is not set. $_startEmulators',
    );
    expect(
      File('tool/locapush_emulator.mjs').existsSync(),
      isTrue,
      reason: 'run this from packages/locapush_flutter_example; `flutter test` sets the cwd there',
    );

    // And the emulator really answers, rather than the variable merely being
    // set to something. A 404 is a served answer; a connection refused is not.
    final HttpClient client = HttpClient();
    final HttpClientRequest request = await client.getUrl(
      Uri.parse('$_bundleBaseUrl/bundles/no-such-project/manifest.json'),
    );
    final HttpClientResponse response = await request.close();
    await response.drain<void>();
    client.close();
    expect(response.statusCode, 404, reason: 'the Storage emulator should serve a miss as 404');
  });

  testWidgets('the checkpoint: publish a copy change, restart, the screen changes', (
    WidgetTester tester,
  ) async {
    // A project of this run's own. Two runs must not share a bundle tree: the
    // publisher steps over existing version directories, so a reused id would
    // publish at v3 and v4 and the version assertions below would be describing
    // the previous run.
    final String projectId = 'e2e-${DateTime.now().millisecondsSinceEpoch}';

    final Directory cache = Directory.systemTemp.createTempSync('locapush-e2e-cache-');
    // A fresh install that shipped NO bundled assets, so everything that ends
    // up on screen arrived over the air and nothing can be attributed to the
    // binary. The assets path is exercised separately, by the committed
    // `assets/locapush` in `test/cold_start_offline_test.dart`.
    final Directory noAssets = Directory.systemTemp.createTempSync('locapush-e2e-assets-');
    addTearDown(() {
      cache.deleteSync(recursive: true);
      noAssets.deleteSync(recursive: true);
    });

    late final String firstTitle;
    late final String secondTitle;
    late final int deadPort;
    late final Locapush launchOne;
    late final Locapush launchTwo;
    late final Locapush launchThree;
    late final LocapushRefreshResult firstFetch;
    late final LocapushRefreshResult secondFetch;
    late final LocapushRefreshResult offlineFetch;
    late final Map<String, Object?> firstRelease;
    late final Map<String, Object?> secondRelease;

    Future<Locapush> launch({required String baseUrl}) => Locapush.init(
      projectId: projectId,
      bundleBaseUrl: baseUrl,
      bundledAssetsPath: 'assets/locapush',
      fallbackLocale: 'en',
      locale: const Locale('en'),
      bundledAssets: LocapushDirectoryBundleRoot(noAssets),
      cache: LocapushDirectoryBundleRoot(cache),
    );

    await tester.runAsync(() async {
      deadPort = await closedLoopbackPort();

      // ---- the panel: a project, and a first release -------------------------
      await driver(<String>['seed', '--project', projectId]);
      firstRelease = await driver(<String>['publish', '--project', projectId]);

      // ---- launch 1: a first run on a fresh install --------------------------
      launchOne = await launch(baseUrl: _bundleBaseUrl);
      // The refresh `Locapush.init` started; concurrent calls share one cycle, so
      // this is that launch's own result and not a second request.
      firstFetch = await launchOne.refresh();

      // ---- launch 2: the restart that picks it up ----------------------------
      launchTwo = await launch(baseUrl: _bundleBaseUrl);
      firstTitle = launchTwo.tr('home.title');

      // ---- the panel again: one string changed, and published ----------------
      secondTitle = 'Published at ${DateTime.now().microsecondsSinceEpoch}';
      await driver(<String>[
        'source',
        '--project',
        projectId,
        '--key',
        'home.title',
        '--text',
        secondTitle,
      ]);
      secondRelease = await driver(<String>['publish', '--project', projectId]);

      // The app is still running. It checks, and it downloads.
      secondFetch = await launchTwo.refresh();

      // ---- launch 3: the restart the checkpoint is about ---------------------
      // Pointed at a port that provably refuses, so the new string cannot have
      // come from the network on this launch. It can only have come off the
      // disk that launch 2 wrote.
      launchThree = await launch(baseUrl: 'http://127.0.0.1:$deadPort/$_bucket');
      offlineFetch = await launchThree.refresh();
    });

    // ---- what the publisher did ---------------------------------------------
    expect(firstRelease['version'], 1);
    expect(secondRelease['version'], 2);

    // ---- launch 1: nothing on screen yet, and a version waiting --------------
    expect(firstFetch.outcome, LocapushRefreshOutcome.updated);
    expect(firstFetch.version, 1);
    expect(
      launchOne.tr('home.title'),
      'home.title',
      reason: 'a first launch shows nothing it downloaded during that same launch',
    );
    expect(launchOne.pendingVersion, 1);

    // ---- launch 2: the download from launch 1 is now the copy ----------------
    expect(launchTwo.version, 1);
    expect(firstTitle, 'Over-the-air copy', reason: 'the seeded English, published as v1');

    // ---- the mid-session rule, which is the product's promise ----------------
    expect(secondFetch.outcome, LocapushRefreshOutcome.updated);
    expect(secondFetch.version, 2);
    expect(launchTwo.pendingVersion, 2);
    expect(
      launchTwo.tr('home.title'),
      firstTitle,
      reason: 'downloaded strings appear on the NEXT launch, never mid-session',
    );

    // ---- launch 3: THE CHECKPOINT -------------------------------------------
    expect(
      offlineFetch.outcome,
      LocapushRefreshOutcome.unreachable,
      reason: 'this launch had no network, so the new string came off the disk',
    );
    expect(launchThree.version, 2);
    expect(launchThree.tr('home.title'), secondTitle);
    expect(secondTitle, isNot(firstTitle));

    // ---- and on the screen a person would be looking at ----------------------
    await tester.pumpWidget(LocapushExampleApp(locapush: launchThree));
    expect(find.text(secondTitle), findsOneWidget);
    expect(find.text(firstTitle), findsNothing);
  });

  testWidgets('the publisher rtlLocales reach the device as a right-to-left screen', (
    WidgetTester tester,
  ) async {
    // The other half of proof 2, against bytes a hand-written fixture cannot
    // vouch for: the demo project declares `rtlLocales: ['ar']`,
    // `bundle-build.ts` turns that into `dir: 'rtl'` in the manifest, and the
    // SDK has to lay the screen out from it. `test/direction_from_bundle_test.dart`
    // proves the app reads whatever the manifest says; this proves the publisher
    // writes what the project meant.
    final String projectId = 'e2e-rtl-${DateTime.now().millisecondsSinceEpoch}';
    final Directory cache = Directory.systemTemp.createTempSync('locapush-e2e-rtl-cache-');
    final Directory noAssets = Directory.systemTemp.createTempSync('locapush-e2e-rtl-assets-');
    addTearDown(() {
      cache.deleteSync(recursive: true);
      noAssets.deleteSync(recursive: true);
    });

    late final Locapush arabic;
    late final LocapushBundleManifest manifest;

    await tester.runAsync(() async {
      await driver(<String>['seed', '--project', projectId]);
      await driver(<String>['publish', '--project', projectId]);

      final Locapush first = await Locapush.init(
        projectId: projectId,
        bundleBaseUrl: _bundleBaseUrl,
        bundledAssetsPath: 'assets/locapush',
        fallbackLocale: 'en',
        locale: const Locale('ar'),
        bundledAssets: LocapushDirectoryBundleRoot(noAssets),
        cache: LocapushDirectoryBundleRoot(cache),
      );
      await first.refresh();

      arabic = await Locapush.init(
        projectId: projectId,
        bundleBaseUrl: _bundleBaseUrl,
        bundledAssetsPath: 'assets/locapush',
        fallbackLocale: 'en',
        locale: const Locale('ar'),
        refreshInBackground: false,
        bundledAssets: LocapushDirectoryBundleRoot(noAssets),
        cache: LocapushDirectoryBundleRoot(cache),
      );
      manifest = (await readManifestFrom(LocapushDirectoryBundleRoot(cache)))!;
    });

    expect(manifest.locales['ar']?.dir, LocapushTextDirection.rtl, reason: 'written by the publisher');
    expect(manifest.locales['en']?.dir, LocapushTextDirection.ltr);
    expect(arabic.resolvedChain, <String>['ar', 'en']);
    expect(arabic.textDirection, TextDirection.rtl);

    await tester.pumpWidget(LocapushExampleApp(locapush: arabic));
    expect(
      Directionality.of(tester.element(find.byKey(const Key('tr:home.subtitle')))),
      TextDirection.rtl,
    );
    expect(arabic.tr('home.title'), 'نص يصل عبر الشبكة');
  });
}
