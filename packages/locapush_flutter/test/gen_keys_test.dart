// `gen_keys` exists to turn a typo into a compile error, so the thing under
// test is not "does it produce a file" but "does it refuse every input that
// would produce a file whose names lie about which keys they fetch".
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:locapush_flutter/src/gen_keys.dart';

String gen(Object? json, {String className = 'Keys'}) =>
    generate(jsonEncode(json), className: className, sourceName: 'en.json');

void main() {
  group('input shapes, decided by content', () {
    test('flat key/value JSON', () {
      final String out = gen(<String, String>{
        'app.habits.empty': 'No habits yet',
        'app.paywall.cta': 'Start free trial',
      });
      expect(out, contains("static const String appHabitsEmpty = 'app.habits.empty';"));
      expect(out, contains("static const String appPaywallCta = 'app.paywall.cta';"));
    });

    test('a bundle locale file reads `strings` and ignores locale and dir', () {
      final String out = gen(<String, Object>{
        'locale': 'en',
        'dir': 'ltr',
        'strings': <String, String>{'app.a.b': 'A'},
      });
      expect(out, contains("static const String appAB = 'app.a.b';"));
      expect(out, isNot(contains('locale =')));
      expect(out, isNot(contains('dir =')));
    });

    test('an ARB drops @@locale and @key, and a description becomes a doc comment', () {
      final String out = gen(<String, Object>{
        '@@locale': 'en',
        'app.habits.empty': 'No habits yet',
        '@app.habits.empty': <String, String>{'description': 'Empty state on the habit list'},
      });
      expect(out, contains('/// Empty state on the habit list'));
      expect(out, contains("static const String appHabitsEmpty = 'app.habits.empty';"));
      expect(out, isNot(contains('locale')), reason: '@@locale is metadata, not a key');
    });
  });

  group('identifiers', () {
    test('dots and underscores both become camel humps', () {
      expect(identifierFor('app.habits.empty'), 'appHabitsEmpty');
      expect(identifierFor('app.paywall.cta_primary'), 'appPaywallCtaPrimary');
      expect(identifierFor('app.a1.b2'), 'appA1B2');
    });

    test('a reserved word gets the language\'s own trailing underscore', () {
      expect(identifierFor('class'), 'class_');
      expect(identifierFor('default'), 'default_');
    });

    test('a built-in identifier is NOT renamed, because it is legal as a field name', () {
      expect(identifierFor('async'), 'async');
      expect(identifierFor('dynamic'), 'dynamic');
    });

    test('a leading digit is refused rather than silently prefixed', () {
      expect(
        () => identifierFor('1st.place'),
        throwsA(
          isA<LocapushGenKeysException>().having((e) => e.message, 'message', contains('starts with a')),
        ),
      );
    });
  });

  group('refusals — each one is a wrong string on a screen if it does not fire', () {
    test('two keys that generate the same identifier stop the run and both are named', () {
      expect(
        () => gen(<String, String>{'app.foo_bar': 'A', 'app.foo.bar': 'B'}),
        throwsA(
          isA<LocapushGenKeysException>().having(
            (e) => e.message,
            'message',
            allOf(contains('app.foo_bar'), contains('app.foo.bar'), contains('appFooBar')),
          ),
        ),
      );
    });

    test('a non-string value is an error, not a dropped key', () {
      expect(
        () => gen(<String, Object>{'app.a': 'ok', 'app.count': 7}),
        throwsA(
          isA<LocapushGenKeysException>().having((e) => e.message, 'message', contains('app.count')),
        ),
      );
    });

    test('an empty source is an error, because an empty class compiles', () {
      expect(() => gen(<String, String>{}), throwsA(isA<LocapushGenKeysException>()));
    });

    test('invalid JSON names the file', () {
      expect(
        () => generate('{not json', className: 'Keys', sourceName: 'en.json'),
        throwsA(
          isA<LocapushGenKeysException>().having((e) => e.message, 'message', contains('en.json')),
        ),
      );
    });
  });

  group('the output itself', () {
    test('is byte-identical whatever order the source lists keys in', () {
      final String a = gen(<String, String>{'b.z': '1', 'a.y': '2', 'c.x': '3'});
      final String b = gen(<String, String>{'c.x': '3', 'a.y': '2', 'b.z': '1'});
      expect(a, b);
    });

    test('`all` lists every generated identifier', () {
      final String out = gen(<String, String>{'a.one': '1', 'a.two': '2', 'a.three': '3'});
      final String tail = out.substring(out.indexOf('static const List<String> all'));
      expect(tail, contains('aOne,'));
      expect(tail, contains('aTwo,'));
      expect(tail, contains('aThree,'));
    });

    test('carries the source name and a do-not-edit marker', () {
      final String out = gen(<String, String>{'a.b': 'x'});
      expect(out, contains('DO NOT EDIT'));
      expect(out, contains('en.json'));
    });

    test('honours --class', () {
      expect(gen(<String, String>{'a.b': 'x'}, className: 'LocapushKeys'), contains('class LocapushKeys {'));
    });

    test('a key needing escaping is REFUSED by name, which is why the literal is raw', () {
      // The emitted literal is unescaped. That is only safe because identifier
      // derivation removes nothing, so any character that would break the
      // literal also breaks the identifier and is caught here first. If this
      // ever stops throwing, renderLibrary starts emitting a file that does not
      // parse -- so this test is the reason the escaping helper was deleted
      // rather than kept as unreachable insurance.
      for (final String key in <String>["a.it's", r'a.b$c', r'a.b\c']) {
        expect(
          () => gen(<String, String>{key: 'x'}),
          throwsA(
            isA<LocapushGenKeysException>().having(
              (e) => e.message,
              'message',
              contains('not a legal Dart identifier'),
            ),
          ),
          reason: '$key must be refused, not escaped',
        );
      }
    });
  });
}
