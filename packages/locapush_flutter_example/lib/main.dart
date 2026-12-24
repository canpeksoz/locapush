/// The example app's entry point: four lines of SDK, and nothing else.
///
/// Awaiting [Locapush.init] NEVER waits on the network -- everything it awaits is
/// the app's own assets and, if there is one, the cache -- so this is a launch
/// that cannot hang on a captive-portal wifi. The update check it starts is
/// deliberately not awaited, and the strings it downloads are for the NEXT
/// launch. That is the behaviour the checkpoint watches: publish, restart, new
/// string.
library;

import 'package:flutter/widgets.dart';
import 'package:locapush_flutter/locapush_flutter.dart';

import 'config.dart';
import 'example_app.dart';

Future<void> main() async {
  final Locapush locapush = await Locapush.init(
    projectId: exampleProjectId,
    bundleBaseUrl: exampleBundleBaseUrl,
    bundledAssetsPath: bundledAssetsPath,
    fallbackLocale: exampleFallbackLocale,
  );

  // AND NOTHING ELSE. This used to read the binary's own manifest a second time,
  // because the screen needed two facts the SDK did not expose: the locales the
  // build could offer, and whether the strings came from the binary or the
  // cache. `Locapush.availableLocales` and `Locapush.source` answer both off the root that
  // is actually serving, so the second read -- and the chance of the app and the
  // SDK disagreeing about which bundle is live -- is gone.
  runApp(LocapushExampleApp(locapush: locapush));
}
