/// Generate a compile-checked constants class from a source-locale JSON file.
///
/// Run it from the app that depends on this package:
///
///     dart run locapush_flutter:gen_keys \
///       --in assets/locapush/en.json \
///       --out lib/l10n/locapush_keys.dart
///
/// And in CI, to prove the checked-in file is not stale:
///
///     dart run locapush_flutter:gen_keys --in assets/locapush/en.json \
///       --out lib/l10n/locapush_keys.dart --check
///
/// `--check` writes nothing and exits 1 when the file on disk differs from what
/// would be generated. That is the half that matters: a generated file is only
/// worth having if something notices when it stops matching its source, and a
/// developer who regenerates by hand will one day not.
///
/// It runs on the plain Dart VM and imports no Flutter, like
/// `fetch_bundled_assets`, so it works in CI without a device.
library;

import 'dart:io';

import 'package:locapush_flutter/src/gen_keys.dart';

const String _usage = '''
Usage: dart run locapush_flutter:gen_keys --in <file.json> --out <file.dart> [--class Keys] [--check]

  --in      Source-locale JSON. Three shapes are accepted, decided by content:
            a bundle locale file ({"locale":…,"strings":{…}}), an ARB (whose
            @key.description blocks become doc comments), or flat key/value
            JSON.
  --out     Dart file to write.
  --class   Class name. Default: Keys.
  --check   Write nothing; exit 1 if --out differs from what would be generated.
''';

Future<void> main(List<String> arguments) async {
  final Map<String, String> options;
  try {
    options = _parse(arguments);
  } on FormatException catch (error) {
    stderr.writeln(error.message);
    stdout.write(_usage);
    exitCode = 2;
    return;
  }

  final String? input = options['in'];
  final String? output = options['out'];
  if (options.containsKey('help') || input == null || output == null) {
    stdout.write(_usage);
    exitCode = options.containsKey('help') ? 0 : 2;
    return;
  }

  final File source = File(input);
  if (!source.existsSync()) {
    stderr.writeln('gen_keys: no such file: $input');
    exitCode = 2;
    return;
  }

  final String generated;
  try {
    generated = generate(
      source.readAsStringSync(),
      className: options['class'] ?? 'Keys',
      sourceName: input,
    );
  } on LocapushGenKeysException catch (error) {
    stderr.writeln('gen_keys: ${error.message}');
    exitCode = 1;
    return;
  }

  final File target = File(output);
  if (options.containsKey('check')) {
    final String existing = target.existsSync() ? target.readAsStringSync() : '';
    if (existing == generated) {
      stdout.writeln('gen_keys --check: $output is up to date with $input.');
      return;
    }
    stderr.writeln(
      'gen_keys --check: $output does NOT match what $input generates.\n'
      'Re-run without --check and commit the result.',
    );
    exitCode = 1;
    return;
  }

  target.parent.createSync(recursive: true);
  target.writeAsStringSync(generated);
  final int count = '\n'.allMatches(generated).length;
  stdout.writeln('gen_keys: wrote $output from $input ($count lines).');
}

/// `--name value` and `--flag`, and an error for anything else.
///
/// Deliberately not `package:args`: this package's dependencies are shipped
/// into every app that uses it, and two flags do not earn one.
Map<String, String> _parse(List<String> arguments) {
  const Set<String> flags = <String>{'help', 'check'};
  final Map<String, String> options = <String, String>{};
  for (int i = 0; i < arguments.length; i += 1) {
    final String argument = arguments[i];
    if (!argument.startsWith('--')) {
      throw FormatException('gen_keys: unexpected argument "$argument"');
    }
    final String name = argument.substring(2);
    if (flags.contains(name)) {
      options[name] = '';
      continue;
    }
    if (i + 1 >= arguments.length) {
      throw FormatException('gen_keys: --$name needs a value');
    }
    options[name] = arguments[i + 1];
    i += 1;
  }
  return options;
}
