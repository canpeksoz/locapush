/// The wire format reader, against bytes and digests produced OUTSIDE Dart.
library;

import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:locapush_flutter/locapush_flutter.dart';

void main() {
  group('bundleHash', () {
    // These digests were produced by Node's `crypto` -- the third here on
    // 2026-09-10, the rest re-produced on 2026-09-11 when `v` left the locale
    // body -- with the same library `functions/src/publish/bundle-build.ts`
    // hashes with:
    //
    //   createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 8)
    //
    // Hard-coded rather than round-tripped through this package, so a broken
    // Dart hash cannot agree with itself. `ba7816bf` is also the published
    // SHA-256 of "abc", which pins the algorithm to the standard and not merely
    // to Node.
    // The bodies below are the exact bytes those digests were computed from (the product was
    // called TMS then); they are data, so the rename left them as they were.
    test('matches the digests the publisher computes', () {
      expect(bundleHash(utf8.encode('abc')), 'ba7816bf');
      expect(bundleHash(utf8.encode('')), 'e3b0c442');
      // The body a publisher writes today: `locale, dir, strings`, in that
      // order, and no version.
      expect(
        bundleHash(
          utf8.encode(
            '{"locale":"en","dir":"ltr","strings":{"app.title":"TMS",'
            '"cart.items":"{count, plural, one {# item} other {# items}}"}}',
          ),
        ),
        '2aae559b',
      );
    });

    test('hashes bytes, so a non-ASCII locale is not understated', () {
      // 66 bytes, 64 characters. `renderBundle` in bundle-build.ts records the
      // BYTE length for the same reason, and a hash over UTF-16 code units
      // would disagree with the publisher on every Turkish bundle.
      final List<int> body = utf8.encode(
        '{"locale":"tr","dir":"ltr","strings":{"app.title":"TMS Türkçe"}}',
      );
      expect(body.length, 66);
      expect(bundleHash(body), '08b51bf9');
    });

    test('hashMatches is case-insensitive and refuses a wrong-length hash', () {
      final List<int> body = utf8.encode('abc');
      expect(hashMatches(body, 'ba7816bf'), isTrue);
      expect(hashMatches(body, 'BA7816BF'), isTrue);
      expect(hashMatches(body, 'ba7816'), isFalse);
      expect(hashMatches(body, 'ba7816bf8f01cfea'), isFalse);
      expect(hashMatches(body, 'deadbeef'), isFalse);
    });

    test('is truncated to the publisher\'s length', () {
      expect(bundleHashLength, 8);
      expect(bundleHash(utf8.encode('abc')).length, 8);
    });
  });

  group('LocapushBundleManifest.parse', () {
    final List<int> good = utf8.encode('''
{
  "version": 12,
  "publishedAt": "2026-09-09T10:00:00Z",
  "sourceLocale": "en",
  "locales": {
    "en": { "path": "12/en.json", "hash": "6f790457", "bytes": 125, "dir": "ltr" },
    "ar": { "path": "12/ar.json", "hash": "0784faa0", "bytes": 76, "dir": "rtl" }
  }
}
''');

    test('reads every field the publisher writes', () {
      final LocapushBundleManifest manifest = LocapushBundleManifest.parse(good);
      expect(manifest.version, 12);
      expect(manifest.publishedAt, '2026-09-09T10:00:00Z');
      expect(manifest.sourceLocale, 'en');
      expect(manifest.locales.keys, unorderedEquals(<String>['en', 'ar']));
      expect(manifest.locales['ar']!.path, '12/ar.json');
      expect(manifest.locales['ar']!.hash, '0784faa0');
      expect(manifest.locales['ar']!.bytes, 76);
      expect(manifest.locales['ar']!.dir, LocapushTextDirection.rtl);
      expect(manifest.locales['en']!.dir, LocapushTextDirection.ltr);
    });

    test('refuses a manifest missing anything an update depends on', () {
      for (final String body in <String>[
        '{"publishedAt":"x","sourceLocale":"en","locales":{}}',
        '{"version":"12","sourceLocale":"en","locales":{}}',
        '{"version":12,"locales":{}}',
        '{"version":12,"sourceLocale":"","locales":{}}',
        '{"version":12,"sourceLocale":"en"}',
        '{"version":12,"sourceLocale":"en","locales":{"en":{"hash":"aaaaaaaa"}}}',
        '{"version":12,"sourceLocale":"en","locales":{"en":{"path":"12/en.json"}}}',
        'not json at all',
        '[]',
      ]) {
        expect(
          () => LocapushBundleManifest.parse(utf8.encode(body)),
          throwsA(isA<LocapushFormatException>()),
          reason: body,
        );
      }
    });

    test('survives what it does not need', () {
      // `publishedAt` is decoration -- the version is the ordering -- and an
      // unknown direction is not a reason to refuse a release.
      final LocapushBundleManifest manifest = LocapushBundleManifest.parse(
        utf8.encode(
          '{"version":3,"sourceLocale":"en","futureField":true,'
          '"locales":{"en":{"path":"3/en.json","hash":"aaaaaaaa","dir":"sideways"}}}',
        ),
      );
      expect(manifest.publishedAt, '');
      expect(manifest.locales['en']!.bytes, 0);
      expect(manifest.locales['en']!.dir, LocapushTextDirection.ltr);
    });
  });

  group('LocapushLocaleBundle.parse', () {
    test('reads strings and drops non-string values', () {
      final LocapushLocaleBundle bundle = LocapushLocaleBundle.parse(
        utf8.encode('{"locale":"tr","dir":"ltr","strings":{"a":"bir","b":2,"c":null}}'),
        objectName: '12/tr.json',
      );
      expect(bundle.locale, 'tr');
      expect(bundle.strings, <String, String>{'a': 'bir'});
    });

    test('a body written by an older publisher, with `v`, still reads', () {
      // Every device that updated before 2026-09-11 has one of these in its
      // cache. Ignoring the field rather than rejecting it is what stops an SDK
      // upgrade from blanking an app's strings until its next successful fetch
      // -- which, on a phone that is offline, could be days.
      final LocapushLocaleBundle bundle = LocapushLocaleBundle.parse(
        utf8.encode('{"v":12,"locale":"tr","dir":"ltr","strings":{"a":"bir"}}'),
        objectName: '12/tr.json',
      );
      expect(bundle.locale, 'tr');
      expect(bundle.strings, <String, String>{'a': 'bir'});
    });

    test('refuses bytes that are not a locale bundle', () {
      expect(
        () => LocapushLocaleBundle.parse(utf8.encode('{"locale":"tr"}'), objectName: '1/tr.json'),
        throwsA(isA<LocapushFormatException>()),
      );
      expect(
        () => LocapushLocaleBundle.parse(utf8.encode('<html>404</html>'), objectName: '1/tr.json'),
        throwsA(isA<LocapushFormatException>()),
      );
    });
  });

  group('URLs', () {
    test('are built from the paths the shared contract defines', () {
      expect(
        manifestUri('https://ota.example.com', 'prj_8f2k1').toString(),
        'https://ota.example.com/bundles/prj_8f2k1/manifest.json',
      );
      // The manifest's entry path is version-relative, so the locale URL is the
      // project root plus that path, not a path this package reconstructs.
      expect(
        localeBundleUri('https://ota.example.com', 'prj_8f2k1', '12/zh-Hans.json').toString(),
        'https://ota.example.com/bundles/prj_8f2k1/12/zh-Hans.json',
      );
    });

    test('a trailing slash on the base URL is not a 404', () {
      expect(
        manifestUri('https://ota.example.com///', 'p').toString(),
        'https://ota.example.com/bundles/p/manifest.json',
      );
    });
  });
}
