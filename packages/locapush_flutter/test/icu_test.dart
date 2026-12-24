// The ICU layer, and the third-party behaviour it depends on.
//
// Several tests here assert things about `package:intl` rather than about this
// package. That is deliberate: `renderIcu` is a wrapper, and a wrapper's real
// risk is the wrapped thing changing under it. A dependency that explodes when
// violated gets a test, so the explosion happens in CI.
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/message_format.dart';
import 'package:locapush_flutter/src/icu.dart';

void main() {
  group('routing — which renderer gets the string', () {
    test('an ICU CONSTRUCT is recognised, not merely a comma', () {
      expect(looksLikeIcuMessage('{count, plural, one{a} other{b}}'), isTrue);
      expect(looksLikeIcuMessage('{gender, select, male{a} other{b}}'), isTrue);
      expect(looksLikeIcuMessage('{n, selectordinal, other{#th}}'), isTrue);
      expect(looksLikeIcuMessage('  {count , plural, other{a}}'), isTrue);
    });

    test('A COMMA ALONE IS NOT ENOUGH — the bug this narrowing fixed', () {
      // `{first, last}` is an ordinary label. Routed to MessageFormat it renders
      // "Undefined parameter - first, last", renderIcu catches that, the chain
      // runs out, and the user sees the KEY NAME instead of the label. Measured
      // 2026-09-12. It must take the substitution path instead.
      expect(looksLikeIcuMessage('{first, last}'), isFalse);
      expect(looksLikeIcuMessage('{a, b}'), isFalse);
    });

    test('the list is the one the panel declares', () {
      // The Dart half of the cross-language pin; the TS half is in
      // packages/shared/test/icu-quoting.test.ts, which reads this file off disk.
      expect(icuConstructKeywords, <String>['selectordinal', 'plural', 'select']);
    });

    test('a placeholder string is NOT ICU, so it keeps the substitution path', () {
      expect(looksLikeIcuMessage('{name}'), isFalse);
      expect(looksLikeIcuMessage('Hello {name}, you have {n} left'), isFalse);
      expect(looksLikeIcuMessage('Plain text'), isFalse);
    });

    test('ICU further in does not count, because ICU syntax is positional', () {
      expect(looksLikeIcuMessage('You have {count, plural, one{a} other{b}} left'), isFalse);
      expect(looksLikeIcuMessage('Format: {first, last}'), isFalse);
    });

    test('A BARE # IN A TEXT STRING THROWS IN MESSAGEFORMAT — pinned', () {
      // This is why routing exists at all. `Issue #42` is a perfectly ordinary
      // `text` key, and handing it to MessageFormat is not a degraded render,
      // it is an exception. The type system already separates the two, and
      // looksLikeIcuMessage is the runtime half of that separation; if either
      // side stops holding, this test says so rather than a user meeting it.
      expect(() => MessageFormat('Issue #42').format(<String, Object>{}), throwsA(anything));
      expect(looksLikeIcuMessage('Issue #42'), isFalse);
    });
  });

  group('plural selection, per locale', () {
    String render(String locale, num count) {
      const String icu =
          '{count, plural, zero{ZERO} one{ONE} two{TWO} few{FEW} many{MANY} other{OTHER}}';
      final LocapushIcuResult r = renderIcu(icu, <String, Object?>{'count': count}, locale: locale);
      return r.text ?? 'FAILED(${r.failure})';
    }

    test('English and Turkish have one and other', () {
      expect(render('en', 1), 'ONE');
      expect(render('en', 0), 'OTHER');
      expect(render('tr', 1), 'ONE');
      expect(render('tr', 2), 'OTHER');
    });

    test('Russian distinguishes one, few and many', () {
      expect(render('ru', 1), 'ONE');
      expect(render('ru', 2), 'FEW');
      expect(render('ru', 5), 'MANY');
      expect(render('ru', 21), 'ONE');
      expect(render('ru', 22), 'FEW');
    });

    test('Polish differs from Russian at 21, which is why both are tested', () {
      expect(render('pl', 21), 'MANY');
      expect(render('pl', 22), 'FEW');
    });

    test('Arabic uses all six', () {
      expect(render('ar', 0), 'ZERO');
      expect(render('ar', 1), 'ONE');
      expect(render('ar', 2), 'TWO');
      expect(render('ar', 3), 'FEW');
      expect(render('ar', 11), 'MANY');
      expect(render('ar', 100), 'OTHER');
    });
  });

  group('# and placeholders inside a category', () {
    test('# becomes the number and {name} the argument', () {
      final LocapushIcuResult r = renderIcu(
        '{count, plural, one{# item for {name}} other{# items for {name}}}',
        <String, Object?>{'count': 5, 'name': 'Ada'},
        locale: 'en',
      );
      expect(r.text, '5 items for Ada');
    });

    test('# IS FORMATTED FOR THE LOCALE — 1000 is "1.000" in Turkish', () {
      // Measured 2026-09-11 and pinned here because it has a consequence
      // outside this package: extracting `'$count öğe'` into an ICU plural is
      // NOT literally output-preserving for numbers. It is an improvement --
      // 1000 should carry a separator in Turkish -- but any "no rendered string
      // changed" check over an extraction has to exempt number formatting, or
      // it goes red in the right place for the wrong reason.
      final LocapushIcuResult r = renderIcu(
        '{count, plural, one{# öğe} other{# öğe}}',
        <String, Object?>{'count': 1000},
        locale: 'tr',
      );
      expect(r.text, '1.000 öğe');
    });
  });

  group('selectordinal is routed but NOT correctly selected — a known intl limitation', () {
    test('every count takes `other`, so ordinal suffixes are wrong', () {
      // Measured 2026-09-12 against package:intl 0.20.2. English ordinals are
      // one/two/few/other (1st, 2nd, 3rd, 4th); MessageFormat returns `other`
      // for all of them, so 3 renders "3th". It does not throw, which is why
      // nothing else in this package can notice.
      //
      // PINNED RATHER THAN WORKED AROUND. It is still routed, because the
      // alternative is showing raw ICU, and a wrong suffix is a readable
      // sentence. The panel's editor refuses selectordinal anyway
      // (`parseIcuPlural` accepts only `plural`), so nothing ships one today.
      // If intl ever implements ordinal rules this test fails, which is the
      // notification we would otherwise never get.
      final LocapushIcuResult r = renderIcu(
        '{n, selectordinal, one{#st} two{#nd} few{#rd} other{#th}}',
        <String, Object?>{'n': 3},
        locale: 'en',
      );
      expect(r.text, '3th', reason: 'if this is now 3rd, intl gained ordinal rules — good news');
    });
  });

  group('failure is never visible', () {
    test('broken apostrophe quoting fails soft instead of throwing', () {
      // `l'{name}` -- French elision before a placeholder. The lone apostrophe
      // opens an ICU literal, swallowing the closing brace, and MessageFormat
      // reports a missing `other`. The Locapush validates this string today, which
      // is why the SDK must survive it.
      final LocapushIcuResult r = renderIcu(
        "{count, plural, one{l'{name}} other{l'{name}}}",
        <String, Object?>{'count': 1, 'name': 'X'},
        locale: 'fr',
      );
      expect(r.ok, isFalse);
      expect(r.failure, LocapushIcuFailure.malformed);
    });

    test("the correct escaping l''{name} renders", () {
      final LocapushIcuResult r = renderIcu(
        "{count, plural, one{l''{name}} other{l''{name}}}",
        <String, Object?>{'count': 1, 'name': 'X'},
        locale: 'fr',
      );
      expect(r.text, "l'X");
    });

    test('a missing argument is caught BEFORE MessageFormat can word it', () {
      final LocapushIcuResult r = renderIcu(
        '{count, plural, one{a} other{b}}',
        const <String, Object?>{},
        locale: 'en',
      );
      expect(r.failure, LocapushIcuFailure.missingArgument);
    });

    test('INTL STILL SAYS "Undefined parameter - " — pinned', () {
      // The second belt. referencedArguments makes this unreachable through
      // renderIcu, but the output check exists in case the regex ever
      // under-reports. Sniffing another package's wording is how a guard rots
      // silently, so the wording is asserted here: if intl rewords it, this
      // fails rather than a user reading the new wording on a screen.
      final String out = MessageFormat('{a} and {b}').format(<String, Object>{'a': 'x'});
      expect(out, contains(undefinedParameterMarker));
    });

    test('icuArgumentName reads the message\'s own argument and nothing else', () {
      expect(icuArgumentName('{count, plural, one{# {name}} other{# {name}}}'), 'count');
      expect(icuArgumentName('{item_count, select, other{x}}'), 'item_count');
      expect(icuArgumentName('{name}'), isNull, reason: 'no comma, so not an ICU argument');
      expect(icuArgumentName('plain text'), isNull);
    });

    test('a NESTED missing placeholder is caught by the output check, not the pre-check', () {
      // The pre-check cannot see {name}; this is the case the marker exists for.
      final LocapushIcuResult r = renderIcu(
        '{count, plural, one{# for {name}} other{# for {name}}}',
        <String, Object?>{'count': 2},
        locale: 'en',
      );
      expect(r.ok, isFalse);
      expect(r.failure, LocapushIcuFailure.undefinedParameterInOutput);
    });

    test('nothing in a hostile set throws or returns ICU', () {
      const List<String> hostile = <String>[
        '{count, plural, one{a}}', // no `other`
        '{count, plural,}',
        '{count, plural, one{{{{}}}}',
        "{count, plural, other{'}}",
        '{count, select, other{x}}',
        '{count, plural, other{#}}',
      ];
      for (final String message in hostile) {
        late LocapushIcuResult r;
        expect(
          () => r = renderIcu(message, <String, Object?>{'count': 2}, locale: 'en'),
          returnsNormally,
          reason: message,
        );
        if (r.ok) expect(r.text, isNot(contains('plural,')), reason: message);
      }
    });
  });
}
