/// Turning what a device says its locale is into codes a bundle actually holds.
///
/// The bundle's codes are the registry's codes -- `packages/shared/src/locales.ts`,
/// BCP 47 and CLDR-derived -- and the platform's are not always spelled the
/// same way. Android hands Flutter `zh_Hans_CN`, older Android hands it
/// `zh_CN`, iOS hands it `zh-Hans-CN`, and the bundle holds `zh-Hans`. All four
/// have to land on one file.
///
/// The strip-a-subtag walk is the same rule as `localeFallbackChain` in
/// `locales.ts`, deliberately: the panel's coverage numbers and this lookup are
/// then talking about the same fallback, so a locale the panel calls covered is
/// a locale this resolves.
library;

/// The separator a platform used is not information. Flutter's `Locale` prints
/// `zh_Hans_CN` with underscores while the registry and every manifest use
/// dashes, and the two are the same locale.
const String _canonicalSeparator = '-';

/// Chinese is the ONLY language in the registry that splits by script.
///
/// Measured over `packages/shared/src/locales.ts` on 2026-09-10: of the 75
/// codes, exactly four carry a second subtag -- `zh-Hans`, `zh-Hant`, `pt-BR`
/// and `es-419` -- and only the two Chinese ones are scripts rather than
/// regions. So the general CLDR likely-subtags table would be several hundred
/// lines to serve one language, and this is that one language.
///
/// It matters because the strip walk alone cannot get there: `zh-CN` strips to
/// `zh`, and neither `zh-CN` nor `zh` is in any bundle, so a device on older
/// Android would fall through Chinese entirely and show English. Conflict
/// report C4 chose `zh-Hans` over `zh-CN` precisely so a script-based chain is
/// possible; this is the step that makes it work for a device that disagrees.
const Map<String, String> _likelyChineseScript = <String, String>{
  // CLDR likely subtags: these regions write Simplified.
  'CN': 'zh-Hans',
  'SG': 'zh-Hans',
  'MY': 'zh-Hans',
  // ...and these write Traditional.
  'TW': 'zh-Hant',
  'HK': 'zh-Hant',
  'MO': 'zh-Hant',
};

/// What a bare `zh` means when a device names no region at all.
///
/// CLDR resolves `zh` to `zh-Hans-CN`. Guessing Simplified is a guess, but the
/// alternative is showing the source locale to a reader who asked for Chinese.
const String _bareChineseScript = 'zh-Hans';

/// A locale code in the registry's spelling.
///
/// Language subtag lowercase, a four-letter script subtag in title case, a
/// two-letter region uppercase, a three-digit region unchanged: `ZH_hans_cn`
/// becomes `zh-Hans-CN` and `es_419` becomes `es-419`. Case is normalised
/// rather than compared case-insensitively at every use site, because the code
/// is also what a manifest's `locales` map is keyed by and what a cache
/// directory is named after.
String normalizeLocaleCode(String code) {
  final List<String> parts = code
      .trim()
      .split(RegExp(r'[-_]'))
      .where((String part) => part.isNotEmpty)
      .toList();
  if (parts.isEmpty) return '';

  final StringBuffer out = StringBuffer(parts.first.toLowerCase());
  for (final String part in parts.skip(1)) {
    out.write(_canonicalSeparator);
    if (part.length == 4 && _isAlpha(part)) {
      out.write(part[0].toUpperCase());
      out.write(part.substring(1).toLowerCase());
    } else if (part.length == 2 && _isAlpha(part)) {
      out.write(part.toUpperCase());
    } else {
      out.write(part.toLowerCase());
    }
  }
  return out.toString();
}

/// The base language subtag, which is what a regional locale falls back to.
String languageOf(String code) {
  final int separator = code.indexOf(_canonicalSeparator);
  return separator == -1 ? code : code.substring(0, separator);
}

/// Every code to try, most specific first, ending at the source locale.
///
/// `pt-BR` gives `[pt-BR, pt, en]`; `zh-Hans-CN` gives
/// `[zh-Hans-CN, zh-Hans, zh, en]`; `zh-CN` gives `[zh-CN, zh-Hans, zh, en]`.
/// Each code appears once and the source locale is last, so a key that exists
/// nowhere else still resolves to the string a human actually wrote.
///
/// The chain is built from the code alone and knows nothing about which locales
/// a bundle holds -- [resolveChain] is what intersects it with reality. Keeping
/// them apart is what lets the chain be tested for a locale set that does not
/// exist yet.
List<String> fallbackChain(String code, {String? sourceLocale}) {
  final List<String> chain = <String>[];
  void push(String? candidate) {
    if (candidate == null || candidate.isEmpty) return;
    final String normalized = normalizeLocaleCode(candidate);
    if (normalized.isNotEmpty && !chain.contains(normalized)) chain.add(normalized);
  }

  var current = normalizeLocaleCode(code);
  push(current);

  if (languageOf(current) == 'zh') {
    final List<String> parts = current.split(_canonicalSeparator);
    // A code that already names its script needs no guess; one that names only
    // a region needs the region's script; a bare `zh` needs the default.
    final bool hasScript = parts.length > 1 && parts[1].length == 4;
    if (!hasScript) {
      push(
        parts.length > 1
            ? _likelyChineseScript[parts[1]] ?? _bareChineseScript
            : _bareChineseScript,
      );
    }
  }

  while (current.contains(_canonicalSeparator)) {
    current = current.substring(0, current.lastIndexOf(_canonicalSeparator));
    push(current);
  }
  push(sourceLocale);
  return chain;
}

/// The chain, cut down to the locales a bundle actually holds.
///
/// Matching is case-insensitive against [available] because the manifest's keys
/// come from a project document a human edited, and a project that wrote
/// `zh-hans` published a real bundle that a case-sensitive lookup would refuse
/// to read. The returned codes are the manifest's OWN spellings, not the
/// normalised ones, because they are what a manifest's `locales` map must be
/// indexed by afterwards.
List<String> resolveChain(
  String code, {
  required Iterable<String> available,
  String? sourceLocale,
}) {
  final Map<String, String> byLowercase = <String, String>{
    for (final String entry in available) entry.toLowerCase(): entry,
  };
  final List<String> resolved = <String>[];
  for (final String candidate in fallbackChain(code, sourceLocale: sourceLocale)) {
    final String? match = byLowercase[candidate.toLowerCase()];
    if (match != null && !resolved.contains(match)) resolved.add(match);
  }
  return resolved;
}

bool _isAlpha(String value) {
  for (final int unit in value.codeUnits) {
    final bool upper = unit >= 0x41 && unit <= 0x5A;
    final bool lower = unit >= 0x61 && unit <= 0x7A;
    if (!upper && !lower) return false;
  }
  return true;
}
