/// Loading a catalog out of a bundle root, and the lookup over it.
library;

import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:locapush_flutter/locapush_flutter.dart';

import 'support/fakes.dart';

void main() {
  Map<String, Uint8List> published({int version = 12}) => bundleRootObjects(
    version: version,
    sourceLocale: 'en',
    localeStrings: <String, Map<String, String>>{
      'en': <String, String>{
        'app.title': 'Locapush',
        'cart.empty': 'Your cart is empty',
        'greeting': 'Hello {name}',
      },
      // `cart.empty` is deliberately absent from Turkish: that is what an
      // `empty` cell looks like on the wire. The bundle omits it so the SDK
      // falls back.
      'tr': <String, String>{'app.title': 'Locapush', 'greeting': 'Merhaba {name}'},
      'zh-Hans': <String, String>{'app.title': 'Locapush 简体'},
    },
  );

  test('loads only the fallback chain, not every locale in the manifest', () async {
    final MemoryBundleRoot root = MemoryBundleRoot(published());
    final LocapushCatalog catalog = (await loadCatalog(root, 'tr'))!;
    expect(catalog.chain, <String>['tr', 'en']);
    expect(catalog.strings.keys, unorderedEquals(<String>['tr', 'en']));
    expect(catalog.strings.containsKey('zh-Hans'), isFalse);
    expect(catalog.version, 12);
    expect(catalog.sourceLocale, 'en');
  });

  test('a key absent from the locale resolves down the chain', () async {
    final LocapushCatalog catalog = (await loadCatalog(MemoryBundleRoot(published()), 'tr'))!;
    expect(catalog.lookup('app.title'), 'Locapush');
    expect(catalog.lookup('greeting'), 'Merhaba {name}');
    // Omitted from tr, present in en.
    expect(catalog.lookup('cart.empty'), 'Your cart is empty');
    // Present nowhere: null, and never the empty string.
    expect(catalog.lookup('does.not.exist'), isNull);
  });

  test('a script-based locale resolves from a region-only device code', () async {
    final LocapushCatalog catalog = (await loadCatalog(MemoryBundleRoot(published()), 'zh_CN'))!;
    expect(catalog.chain, <String>['zh-Hans', 'en']);
    expect(catalog.lookup('app.title'), 'Locapush 简体');
    expect(catalog.lookup('cart.empty'), 'Your cart is empty');
  });

  test('an empty bundle root is not an error', () async {
    expect(await loadCatalog(MemoryBundleRoot(), 'tr'), isNull);
  });

  test('a manifest that will not parse reads as no bundle at all', () async {
    final Map<String, Uint8List> objects = published()
      ..[manifestObjectName] = Uint8List.fromList(utf8.encode('<html>403</html>'));
    expect(await loadCatalog(MemoryBundleRoot(objects), 'tr'), isNull);
    expect(await readManifestFrom(MemoryBundleRoot(objects)), isNull);
  });

  test('a locale file damaged on disk is skipped, not shown', () async {
    // Verified on every load and not only on download, because a cache lives on
    // a device for months. The chain must reach English rather than showing
    // whatever the damaged file decoded to.
    final Map<String, Uint8List> objects = published()
      ..['12/tr.json'] = localeBundleBytes(
        locale: 'tr',
        strings: <String, String>{'app.title': 'TAMPERED'},
      );
    final LocapushCatalog catalog = (await loadCatalog(MemoryBundleRoot(objects), 'tr'))!;
    expect(catalog.chain, <String>['en']);
    expect(catalog.lookup('app.title'), 'Locapush');
  });

  test('a locale file missing from the root is skipped', () async {
    final Map<String, Uint8List> objects = published()..remove('12/tr.json');
    final LocapushCatalog catalog = (await loadCatalog(MemoryBundleRoot(objects), 'tr'))!;
    expect(catalog.chain, <String>['en']);
  });

  test('direction follows the locale being shown, not the one asked for', () async {
    final Map<String, Uint8List> files = <String, Uint8List>{
      'en': localeBundleBytes(locale: 'en', strings: <String, String>{'a': 'A'}),
      'ar': localeBundleBytes(locale: 'ar', strings: <String, String>{'a': 'أ'}, dir: 'rtl'),
    };
    // The manifest fixture writes `ltr` for every locale, so this one is built
    // by hand to carry a real `rtl` entry.
    final Uint8List manifest = Uint8List.fromList(
      utf8.encode(
        '{"version":3,"publishedAt":"2026-09-10T10:00:00Z","sourceLocale":"en","locales":{'
        '"en":{"path":"3/en.json","hash":"${bundleHash(files['en']!)}","bytes":1,"dir":"ltr"},'
        '"ar":{"path":"3/ar.json","hash":"${bundleHash(files['ar']!)}","bytes":1,"dir":"rtl"}}}',
      ),
    );
    final MemoryBundleRoot root = MemoryBundleRoot(<String, Uint8List>{
      manifestObjectName: manifest,
      '3/en.json': files['en']!,
      '3/ar.json': files['ar']!,
    });

    expect((await loadCatalog(root, 'ar'))!.direction, LocapushTextDirection.rtl);
    // Arabic is asked for but the file is gone, so English is what is on
    // screen, and laying English out right-to-left would be wrong.
    root.objects.remove('3/ar.json');
    final LocapushCatalog fallenBack = (await loadCatalog(root, 'ar'))!;
    expect(fallenBack.chain, <String>['en']);
    expect(fallenBack.direction, LocapushTextDirection.ltr);
  });

  test('the empty catalog resolves nothing and reports version zero', () {
    final LocapushCatalog empty = LocapushCatalog.empty(localeCode: 'tr', sourceLocale: 'en');
    expect(empty.lookup('anything'), isNull);
    expect(empty.version, 0);
    expect(empty.chain, isEmpty);
    expect(empty.direction, LocapushTextDirection.ltr);
  });
}
