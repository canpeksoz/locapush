/// Locale normalisation and the fallback chain.
///
/// The locale codes asserted here are the registry's own
/// (`packages/shared/src/locales.ts`): `zh-Hans`, `zh-Hant`, `pt-BR`,
/// `es-419`, and 71 plain language subtags.
library;

import 'package:flutter_test/flutter_test.dart';
import 'package:locapush_flutter/locapush_flutter.dart';

void main() {
  group('normalizeLocaleCode', () {
    test('agrees with the registry on how a code is spelled', () {
      expect(normalizeLocaleCode('zh_Hans_CN'), 'zh-Hans-CN');
      expect(normalizeLocaleCode('ZH-HANS'), 'zh-Hans');
      expect(normalizeLocaleCode('pt_br'), 'pt-BR');
      expect(normalizeLocaleCode('PT'), 'pt');
      expect(normalizeLocaleCode('es_419'), 'es-419');
      expect(normalizeLocaleCode('  tr  '), 'tr');
      expect(normalizeLocaleCode(''), '');
    });

    test('a script subtag is title case and a region is upper case', () {
      // Four letters is a script, two is a region: `sr-Latn-RS` exercises both
      // in one code, which is the only place the two rules can be told apart.
      expect(normalizeLocaleCode('sr-latn-rs'), 'sr-Latn-RS');
    });
  });

  group('fallbackChain', () {
    test('walks from specific to general and ends at the source locale', () {
      expect(fallbackChain('pt-BR', sourceLocale: 'en'), <String>['pt-BR', 'pt', 'en']);
      expect(fallbackChain('es-419', sourceLocale: 'en'), <String>['es-419', 'es', 'en']);
      expect(fallbackChain('tr', sourceLocale: 'en'), <String>['tr', 'en']);
    });

    test('the source locale appears once, even when it is the device locale', () {
      expect(fallbackChain('en', sourceLocale: 'en'), <String>['en']);
      expect(fallbackChain('en-GB', sourceLocale: 'en'), <String>['en-GB', 'en']);
    });

    test('a script-based code reaches its script bundle from every spelling', () {
      // Why bundles are named `zh-Hans` and not `zh-CN`: all four of these are
      // what a real device hands Flutter, and all four have to reach the one
      // file the bundle actually holds.
      expect(fallbackChain('zh-Hans-CN', sourceLocale: 'en'), <String>[
        'zh-Hans-CN',
        'zh-Hans',
        'zh',
        'en',
      ]);
      expect(fallbackChain('zh_Hans', sourceLocale: 'en'), <String>['zh-Hans', 'zh', 'en']);
      // Older Android reports a region and no script. Stripping subtags alone
      // gives `zh`, which is in no bundle, so the region's script is inserted.
      expect(fallbackChain('zh-CN', sourceLocale: 'en'), <String>['zh-CN', 'zh-Hans', 'zh', 'en']);
      expect(fallbackChain('zh-TW', sourceLocale: 'en'), <String>['zh-TW', 'zh-Hant', 'zh', 'en']);
      expect(fallbackChain('zh-HK', sourceLocale: 'en'), <String>['zh-HK', 'zh-Hant', 'zh', 'en']);
      // A bare `zh` resolves to Simplified, as CLDR's likely subtags do.
      expect(fallbackChain('zh', sourceLocale: 'en'), <String>['zh', 'zh-Hans', 'en']);
    });

    test('an unknown Chinese region takes the default script', () {
      // `zh-XX` is in no CLDR likely-subtags row, so it is treated exactly like
      // a bare `zh`: Simplified. The alternative -- falling straight through to
      // English -- is worse for a reader who asked for Chinese, and the failure
      // mode of guessing wrong is Traditional text shown to a Simplified
      // reader, which is legible.
      expect(fallbackChain('zh-XX', sourceLocale: 'en'), <String>['zh-XX', 'zh-Hans', 'zh', 'en']);
    });

    test('works with no source locale at all', () {
      expect(fallbackChain('pt-BR'), <String>['pt-BR', 'pt']);
    });
  });

  group('resolveChain', () {
    const List<String> published = <String>['en', 'tr', 'zh-Hans', 'zh-Hant', 'pt-BR', 'ar'];

    test('keeps only what the bundle holds, in chain order', () {
      expect(resolveChain('pt-BR', available: published, sourceLocale: 'en'), <String>[
        'pt-BR',
        'en',
      ]);
      // `pt` is not published, so it drops out rather than becoming a lookup
      // that always misses.
      expect(resolveChain('pt-PT', available: published, sourceLocale: 'en'), <String>['en']);
      expect(resolveChain('zh_CN', available: published, sourceLocale: 'en'), <String>[
        'zh-Hans',
        'en',
      ]);
    });

    test('matches a project that spelled its locale differently', () {
      // The manifest's keys come from a project document a human edited. A
      // project that wrote `ZH-hans` published a real bundle, and the returned
      // code is the manifest's own spelling because that is what indexes it.
      expect(
        resolveChain('zh-Hans-CN', available: <String>['ZH-hans', 'en'], sourceLocale: 'en'),
        <String>['ZH-hans', 'en'],
      );
    });

    test('an unpublished locale still resolves to the source locale', () {
      expect(resolveChain('is', available: published, sourceLocale: 'en'), <String>['en']);
    });

    test('is empty when the bundle holds nothing useful', () {
      expect(resolveChain('is', available: const <String>[], sourceLocale: 'en'), isEmpty);
    });
  });
}
