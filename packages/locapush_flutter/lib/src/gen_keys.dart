/// Turn a source-locale JSON file into a Dart constants class.
///
/// WHY THIS EXISTS. `tr` takes a `String`, and a key that does not exist
/// returns the key itself — visible, greppable, and shipped. That is the right
/// runtime behaviour (`Locapush.tr` documents why) but it is a terrible authoring
/// contract: a
/// typo in `'app.habits.emtpy'` is not a crash, not a test failure and not a
/// compile error. It is a screen in production reading `app.habits.emtpy`. At
/// two hundred call sites the odds of that stop being theoretical, so the key
/// strings are generated once from the file Locapush itself holds, and the app
/// spells them as identifiers the compiler checks.
///
/// This library holds the logic and imports no Flutter and no `dart:io`, so it
/// is testable without a device and without a filesystem. `bin/gen_keys.dart`
/// is the thin shell around it.
library;

import 'dart:convert';

/// One key and the description that documents it, if the source carried one.
class LocapushKeyEntry {
  const LocapushKeyEntry({required this.key, required this.identifier, this.description});

  /// The key as Locapush spells it: `app.habits.empty`.
  final String key;

  /// The Dart identifier generated for it: `appHabitsEmpty`.
  final String identifier;

  /// The ARB `@key.description`, when the source was an ARB. Emitted as a doc
  /// comment, because the reason a key exists belongs where it is referenced
  /// and not only in the panel.
  final String? description;
}

/// Everything that can go wrong, as one type, so the CLI prints and the test
/// asserts the same message.
class LocapushGenKeysException implements Exception {
  const LocapushGenKeysException(this.message);
  final String message;
  @override
  String toString() => message;
}

/// Dart's reserved words, which cannot be used as identifiers.
///
/// Only the RESERVED words are here, not the built-in identifiers (`async`,
/// `covariant`, `dynamic`...): a built-in identifier is legal as a static field
/// name, so suffixing one would rename a key for no reason. Measured against
/// the language specification's reserved-word list rather than recalled.
const Set<String> _reservedWords = <String>{
  'assert',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'default',
  'do',
  'else',
  'enum',
  'extends',
  'false',
  'final',
  'finally',
  'for',
  'if',
  'in',
  'is',
  'new',
  'null',
  'rethrow',
  'return',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'var',
  'void',
  'while',
  'with',
};

/// The key/value pairs of a source file, whatever shape it arrived in.
///
/// THREE SHAPES, decided by CONTENT and never by the file extension, which is
/// the rule `apps/panel/src/lib/import/parse.ts` already applies on the other
/// side of the same pipeline — a `.json` file that is really an ARB is the
/// case both of them exist to survive.
///
///   1. A bundle locale file — `{"locale": "en", "dir": "ltr", "strings": {…}}`
///      — which is what `fetch_bundled_assets` writes into `assets/`.
///   2. An ARB — flat JSON in which at least one top-level key starts with `@`.
///      `@@locale` and the `@key` blocks are dropped from the key list, and a
///      `@key.description` becomes the constant's doc comment.
///   3. Flat `{"app.a.b": "text"}` — the shape the panel imports and the shape
///      a Phase 1 extraction produces.
///
/// A NON-STRING VALUE IS AN ERROR HERE, and that is a deliberate difference
/// from `LocapushLocaleBundle.parse`, which drops one. The runtime drops it because
/// an absent key falls back to the source and a coerced `1` on screen cannot be
/// fallen back from. A generator has the opposite duty: dropping the key would
/// silently omit the constant, and the app author would meet it as
/// "undefined name 'appHabitsEmpty'" with nothing pointing at the JSON. Failing
/// here names the key and the file once.
Map<String, String> readSourceStrings(String jsonText, {required String fileName}) {
  final Object? decoded;
  try {
    decoded = jsonDecode(jsonText);
  } on FormatException catch (error) {
    throw LocapushGenKeysException('$fileName is not valid JSON: ${error.message}');
  }
  if (decoded is! Map<String, Object?>) {
    throw LocapushGenKeysException('$fileName is not a JSON object');
  }

  final Object? strings = decoded['strings'];
  final Map<String, Object?> source;
  if (strings is Map<String, Object?>) {
    source = strings;
  } else {
    source = decoded;
  }

  final Map<String, String> result = <String, String>{};
  final List<String> nonStrings = <String>[];
  source.forEach((String key, Object? value) {
    if (key.startsWith('@')) return; // ARB metadata, and `@@locale`.
    if (value is String) {
      result[key] = value;
      return;
    }
    nonStrings.add(key);
  });

  if (nonStrings.isNotEmpty) {
    nonStrings.sort();
    throw LocapushGenKeysException(
      '$fileName: ${nonStrings.length} key(s) have a value that is not a string, so no constant '
      'can be generated for them: ${nonStrings.join(', ')}. Fix the source file rather than '
      'letting the app meet this as a missing identifier.',
    );
  }
  if (result.isEmpty) {
    throw LocapushGenKeysException(
      '$fileName holds no key/value pairs. Generating an empty class would compile and then fail '
      'at every call site, so this is an error rather than an empty file.',
    );
  }
  return result;
}

/// ARB `@key.description` values, empty for any other shape.
Map<String, String> readDescriptions(String jsonText) {
  final Object? decoded = jsonDecode(jsonText);
  if (decoded is! Map<String, Object?>) return const <String, String>{};
  final Map<String, String> out = <String, String>{};
  decoded.forEach((String key, Object? value) {
    if (!key.startsWith('@') || key.startsWith('@@')) return;
    if (value is! Map<String, Object?>) return;
    final Object? description = value['description'];
    if (description is String && description.trim().isNotEmpty) {
      out[key.substring(1)] = description.trim();
    }
  });
  return out;
}

/// `app.habits.empty` becomes `appHabitsEmpty`.
///
/// THIS IS ALSO THE ONLY GATE ON WHAT REACHES THE EMITTED FILE, and that is why
/// [renderLibrary] writes the key into a single-quoted literal without escaping
/// it. Derivation splits on `.` and `_` and concatenates the parts, so it
/// removes nothing: every other character in the key survives into the
/// identifier and has to match `[A-Za-z0-9_]` below. A key carrying a quote, a
/// dollar or a backslash therefore fails HERE, by name, instead of emitting a
/// Dart file that does not parse. An escaping helper alongside this check would
/// be unreachable code sold as protection, which this repository keeps finding
/// under other names.
///
/// Splits on `.` and `_` — Locapush permits `[a-z0-9_.]` in a key and nothing
/// else — lower-cases the first part and capitalises the rest. A reserved word
/// gets a trailing underscore, which is the language's own convention for the
/// case, and a leading digit gets nothing: it is reported as an error instead,
/// because every automatic fix for it (`k1`, `n1`, `$1`) is a rename the author
/// did not write and would have to reverse-engineer from the generated file.
String identifierFor(String key) {
  final List<String> parts = key
      .split(RegExp(r'[._]'))
      .where((String part) => part.isNotEmpty)
      .toList();
  if (parts.isEmpty) {
    throw LocapushGenKeysException('the key ${jsonEncode(key)} has no usable characters');
  }
  final StringBuffer buffer = StringBuffer(parts.first.toLowerCase());
  for (final String part in parts.skip(1)) {
    buffer
      ..write(part.substring(0, 1).toUpperCase())
      ..write(part.substring(1).toLowerCase());
  }
  final String identifier = buffer.toString();
  if (RegExp(r'^[0-9]').hasMatch(identifier)) {
    throw LocapushGenKeysException(
      'the key ${jsonEncode(key)} generates the identifier "$identifier", which starts with a '
      'digit and is not a legal Dart name. Rename the key in Locapush.',
    );
  }
  if (!RegExp(r'^[A-Za-z_][A-Za-z0-9_]*$').hasMatch(identifier)) {
    throw LocapushGenKeysException(
      'the key ${jsonEncode(key)} generates "$identifier", which is not a legal Dart identifier. '
      'Locapush keys are [a-z0-9_.]; this one is not.',
    );
  }
  return _reservedWords.contains(identifier) ? '${identifier}_' : identifier;
}

/// The key list, sorted, with collisions refused.
///
/// TWO KEYS CAN COLLIDE — `app.foo_bar` and `app.foo.bar` both become
/// `appFooBar`, and both are keys a person would plausibly write — and the only
/// safe answer is to stop. Renaming one silently would give the
/// app a constant whose name says nothing about which key it fetches, and
/// picking a winner would make the generated file depend on map order.
List<LocapushKeyEntry> buildEntries(
  Map<String, String> strings, {
  Map<String, String> descriptions = const <String, String>{},
}) {
  final List<String> keys = strings.keys.toList()..sort();
  final Map<String, String> claimed = <String, String>{};
  final List<LocapushKeyEntry> entries = <LocapushKeyEntry>[];

  for (final String key in keys) {
    final String identifier = identifierFor(key);
    final String? existing = claimed[identifier];
    if (existing != null) {
      throw LocapushGenKeysException(
        'the keys ${jsonEncode(existing)} and ${jsonEncode(key)} both generate the identifier '
        '"$identifier". Rename one in Locapush; this tool will not pick a winner, because the '
        'choice would not survive a reordering of the source file.',
      );
    }
    claimed[identifier] = key;
    entries.add(LocapushKeyEntry(key: key, identifier: identifier, description: descriptions[key]));
  }
  return entries;
}

/// Render the Dart file.
///
/// `all` is emitted alongside the constants and is the point of the exercise as
/// much as the constants are: it lets the app write ONE test that asserts every
/// generated key is present in the bundle it ships, which is the check that
/// turns "the name compiles" into "the string exists".
String renderLibrary(
  List<LocapushKeyEntry> entries, {
  required String className,
  required String sourceName,
}) {
  final StringBuffer out = StringBuffer()
    ..writeln('// GENERATED BY `dart run locapush_flutter:gen_keys` -- DO NOT EDIT.')
    ..writeln('//')
    ..writeln('// Source: $sourceName')
    ..writeln('//')
    ..writeln('// Re-generate after every key change, and run gen_keys with --check in CI so a')
    ..writeln('// stale copy of this file fails the build instead of shipping a key that moved.')
    ..writeln()
    ..writeln('/// Every Locapush key this app references, as a compile-checked name.')
    ..writeln('///')
    ..writeln('/// `Locapush.instance.tr($className.someKey)` instead of a string literal: a typo is')
    ..writeln('/// then a compile error rather than the key itself rendered on screen.')
    ..writeln('abstract final class $className {');

  for (final LocapushKeyEntry entry in entries) {
    final String? description = entry.description;
    if (description != null) {
      for (final String line in const LineSplitter().convert(description)) {
        out.writeln('  /// $line');
      }
      out.writeln('  ///');
    }
    out
      ..writeln('  /// `${entry.key}`')
      ..writeln("  static const String ${entry.identifier} = '${entry.key}';")
      ..writeln();
  }

  out
    ..writeln('  /// Every key above, in the same order, for a test that checks the bundle')
    ..writeln('  /// actually contains them.')
    ..writeln('  static const List<String> all = <String>[');
  for (final LocapushKeyEntry entry in entries) {
    out.writeln('    ${entry.identifier},');
  }
  out
    ..writeln('  ];')
    ..writeln('}');
  return out.toString();
}

/// The whole pipeline, so the CLI and the tests run the same path.
String generate(String jsonText, {required String className, required String sourceName}) {
  final Map<String, String> strings = readSourceStrings(jsonText, fileName: sourceName);
  final Map<String, String> descriptions = readDescriptions(jsonText);
  return renderLibrary(
    buildEntries(strings, descriptions: descriptions),
    className: className,
    sourceName: sourceName,
  );
}
