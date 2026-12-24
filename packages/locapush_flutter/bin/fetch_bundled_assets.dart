/// Generate the bundled assets an app ships so its very first launch has
/// strings with no network.
///
/// Run it from the app that depends on this package:
///
///     dart run locapush_flutter:fetch_bundled_assets \
///       --project-id prj_8f2k1 \
///       --base-url https://storage.googleapis.com/my-locapush-bundles \
///       --out assets/locapush
///
/// It writes the SAME LAYOUT the bucket and the on-device cache use --
/// `manifest.json` beside `{version}/{locale}.json` -- because all three are
/// read through one `LocapushBundleRoot`. That is also why the output can be checked
/// into the app repo and diffed: it is exactly what was published.
///
/// It runs on the plain Dart VM and imports no Flutter, so it works in CI
/// without a device, and it verifies every file's hash against the manifest as
/// it downloads. A build that ships corrupt assets is a build that ships an app
/// whose offline first launch is broken, and that is not something a developer
/// finds out until a review.
library;

import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:locapush_flutter/src/wire.dart';

const String _usage = '''
Usage: dart run locapush_flutter:fetch_bundled_assets --project-id <id> --base-url <url> --out <dir>

  --project-id  The Locapush project id, the same one passed to Locapush.init.
  --base-url    The bundle base URL, the same one passed to Locapush.init.
  --out         Directory to write into, e.g. assets/locapush. Emptied first.
  --locales     Comma-separated locales to ship. Default: every locale in the
                manifest. Narrow it when app size matters -- a locale left out
                shows the source language until the app has downloaded a release
                newer than the one inside it.
''';

Future<void> main(List<String> arguments) async {
  final Map<String, String> options = _parse(arguments);
  final String? projectId = options['project-id'];
  final String? baseUrl = options['base-url'];
  final String? out = options['out'];
  if (options.containsKey('help') || projectId == null || baseUrl == null || out == null) {
    stdout.write(_usage);
    exit(options.containsKey('help') ? 0 : 64);
  }

  final http.Client client = http.Client();
  try {
    final Uri manifestUrl = manifestUri(baseUrl, projectId);
    stdout.writeln('GET $manifestUrl');
    final http.Response manifestResponse = await client.get(manifestUrl);
    if (manifestResponse.statusCode != 200) {
      stderr.writeln('manifest: HTTP ${manifestResponse.statusCode} from $manifestUrl');
      exit(1);
    }
    final LocapushBundleManifest manifest = LocapushBundleManifest.parse(manifestResponse.bodyBytes);

    final Set<String>? only = options['locales']
        ?.split(',')
        .map((String value) => value.trim())
        .where((String value) => value.isNotEmpty)
        .toSet();
    // The source locale is shipped whatever `--locales` says: it is the end of
    // every fallback chain, so an app without it has nothing to fall back to.
    final List<String> locales = manifest.locales.keys
        .where(
          (String locale) =>
              only == null || locale == manifest.sourceLocale || only.contains(locale),
        )
        .toList();
    if (only != null) {
      final Iterable<String> unknown = only.where((String l) => !manifest.locales.containsKey(l));
      if (unknown.isNotEmpty) {
        stderr.writeln('--locales names locales the manifest does not have: ${unknown.join(', ')}');
        exit(1);
      }
    }

    final Directory target = Directory(out);
    // Emptied, not merged. A previous run's version directory would otherwise
    // stay in the app binary forever: dead weight nothing reads, because the
    // manifest names exactly one version.
    if (target.existsSync()) target.deleteSync(recursive: true);
    target.createSync(recursive: true);

    var bytes = 0;
    for (final String locale in locales) {
      final LocapushManifestLocaleEntry entry = manifest.locales[locale]!;
      final Uri url = localeBundleUri(baseUrl, projectId, entry.path);
      final http.Response file = await client.get(url);
      if (file.statusCode != 200) {
        stderr.writeln('$locale: HTTP ${file.statusCode} from $url');
        exit(1);
      }
      if (!hashMatches(file.bodyBytes, entry.hash)) {
        stderr.writeln(
          '$locale: hash ${bundleHash(file.bodyBytes)} does not match manifest ${entry.hash}',
        );
        exit(1);
      }
      final File output = File('${target.path}/${entry.path}');
      output.parent.createSync(recursive: true);
      output.writeAsBytesSync(file.bodyBytes);
      bytes += file.bodyBytes.length;
      stdout.writeln('  ${entry.path}  ${file.bodyBytes.length} bytes  ${entry.hash}');
    }

    File('${target.path}/$manifestObjectName').writeAsBytesSync(manifestResponse.bodyBytes);
    stdout
      ..writeln('')
      ..writeln('v${manifest.version}, ${locales.length} locales, $bytes bytes into $out')
      ..writeln('')
      ..writeln('Declare it in pubspec.yaml (the trailing slash ships the whole tree):')
      ..writeln('')
      ..writeln('  flutter:')
      ..writeln('    assets:')
      ..writeln('      - $out/')
      ..writeln('      - $out/${manifest.version}/');
  } finally {
    client.close();
  }
}

/// `--flag value` and `--flag=value`, and nothing else.
///
/// No `package:args`: this takes four options and a dependency that a build
/// script pulls into every consuming app is a real cost for a parser this size.
Map<String, String> _parse(List<String> arguments) {
  final Map<String, String> parsed = <String, String>{};
  for (var index = 0; index < arguments.length; index++) {
    final String argument = arguments[index];
    if (!argument.startsWith('--')) continue;
    final String body = argument.substring(2);
    final int equals = body.indexOf('=');
    if (equals != -1) {
      parsed[body.substring(0, equals)] = body.substring(equals + 1);
    } else if (index + 1 < arguments.length && !arguments[index + 1].startsWith('--')) {
      parsed[body] = arguments[index + 1];
      index++;
    } else {
      parsed[body] = '';
    }
  }
  return parsed;
}
