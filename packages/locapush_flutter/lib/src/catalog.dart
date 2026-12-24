/// The strings that are live right now, and the lookup over them.
library;

import 'dart:typed_data';

import 'package:meta/meta.dart';

import 'bundle_root.dart';
import 'locale_codes.dart';
import 'wire.dart';

/// A resolved set of strings: one manifest, and the locale files along one
/// fallback chain.
///
/// ONLY THE CHAIN IS LOADED, never every locale in the manifest. A 56-locale
/// project's bundle root holds 56 files; an app reads at most three of them
/// (the device locale, its base language, the source locale), and loading the
/// rest would be tens of megabytes of parsed maps held for a locale the user
/// will never switch to in this session. `setLocale` loads what a switch needs,
/// when it happens.
@immutable
class LocapushCatalog {
  const LocapushCatalog({
    required this.localeCode,
    required this.chain,
    required this.strings,
    required this.direction,
    required this.version,
    required this.sourceLocale,
    required this.locales,
  });

  /// The catalog an app has before anything at all has loaded.
  ///
  /// It resolves every key to the key itself, which is the same thing a missing
  /// key does. There is no state in this package that makes `tr` throw.
  factory LocapushCatalog.empty({required String localeCode, String? sourceLocale}) => LocapushCatalog(
    localeCode: localeCode,
    chain: const <String>[],
    strings: const <String, Map<String, String>>{},
    direction: LocapushTextDirection.ltr,
    version: 0,
    sourceLocale: sourceLocale ?? localeCode,
    // No manifest was read, so there is no locale to offer. An app in this
    // state shows key names for everything; a picker that listed locales here
    // would be offering switches to a bundle that is not on the device.
    locales: const <String, LocapushManifestLocaleEntry>{},
  );

  /// The locale that was asked for, normalised.
  final String localeCode;

  /// The locales actually loaded, most specific first, source locale last.
  final List<String> chain;

  /// Locale code to that locale's strings. Keyed by the manifest's spellings.
  final Map<String, Map<String, String>> strings;

  /// The direction of the locale that is being SHOWN.
  ///
  /// It follows [chain]'s first entry rather than [localeCode], because if a
  /// bundle has no Arabic the user is reading English and laying that out
  /// right-to-left would be wrong.
  final LocapushTextDirection direction;

  /// The bundle version these strings came from; `0` when nothing loaded.
  final int version;

  final String sourceLocale;

  /// EVERY locale the serving root's manifest names, not only the ones in
  /// [chain] -- entries and all, because the entry is where `dir` lives.
  ///
  /// The chain is what got LOADED (three files at most, per [LocapushCatalog]'s own
  /// rule); this is what the bundle PUBLISHES, which is a different question
  /// and the one a locale picker asks. Carried on the catalog rather than
  /// re-read from a root on demand because the catalog is already the thing
  /// that changes when the serving root changes -- `init` and `setLocaleCode`
  /// both replace it -- so a list taken from here cannot drift out of step
  /// with the strings that are actually on screen.
  ///
  /// The manifest's own key order is preserved (`Map` literals and
  /// `jsonDecode` both keep insertion order): `bundle-build.ts` writes the
  /// source locale first, and a picker that re-sorted would stop matching the
  /// order the panel shows.
  final Map<String, LocapushManifestLocaleEntry> locales;

  /// The string for [key], or `null` when no locale in the chain carries it.
  ///
  /// A key being absent is the FORMAT'S NORMAL CASE, not an error: a target
  /// string with status `empty` is omitted from its locale bundle on purpose,
  /// precisely so this walk reaches the source string instead of the app
  /// drawing a blank box.
  String? lookup(String key) {
    for (final String locale in chain) {
      final String? value = strings[locale]?[key];
      if (value != null) return value;
    }
    return null;
  }

  /// Every string [key] has, in chain order, so a caller that can REJECT one
  /// can ask for the next.
  ///
  /// [lookup] answers "what does this key say" and stops at the first hit,
  /// which is right for a string that is simply displayed. An ICU message can
  /// fail to render -- broken quoting in one translation, an argument the
  /// translator added that the call site does not supply -- and the product's
  /// answer there is the SAME answer as a missing key: keep walking. The chain
  /// ends at the source locale, so the last candidate is always the string the
  /// developer wrote, and the fallback bottoms out on something that was
  /// rendered in CI rather than on ICU syntax in front of a user.
  ///
  /// Returned in chain order and not deduplicated: two locales may legitimately
  /// carry the same text, and a caller that rejected the first because it will
  /// not render would reject the copy for the same reason and move on. Silently
  /// collapsing them would only hide how far the fallback walked.
  List<String> lookupAll(String key) {
    final List<String> found = <String>[];
    for (final String locale in chain) {
      final String? value = strings[locale]?[key];
      if (value != null) found.add(value);
    }
    return found;
  }

  /// How many distinct keys [lookup] can answer right now.
  ///
  /// THE UNION OVER THE CHAIN, not the count of one locale's file, and the
  /// difference is the point. A target locale carries only the strings that
  /// have been translated -- an `empty` cell is omitted from its bundle on
  /// purpose -- so `tr` resolves far more keys than any single file holds, by
  /// falling through to the source locale. A diagnostic that printed the
  /// target's file size would say "184 strings" for an app that renders 260,
  /// and the reader would go looking for 76 missing ones.
  ///
  /// Computed on demand rather than cached: it is a diagnostic, called once in
  /// a `debugPrint` and not per frame, and a cached count is one more thing
  /// that can disagree with the catalog after `Locapush.setLocaleCode` replaces it.
  int get keyCount {
    final Set<String> keys = <String>{};
    for (final String locale in chain) {
      final Map<String, String>? held = strings[locale];
      if (held != null) keys.addAll(held.keys);
    }
    return keys.length;
  }

  /// Per locale of the chain, how many strings that locale's own file carries.
  ///
  /// In chain order, so the first entry is what is mostly on screen. This is
  /// what makes [keyCount] readable: `tr 184, en 260` says a great deal about
  /// how far a translation has got, and one number cannot.
  Map<String, int> get keyCountByLocale => <String, int>{
    for (final String locale in chain) locale: strings[locale]?.length ?? 0,
  };
}

/// Read a manifest and one fallback chain's locale files out of a bundle root.
///
/// Returns `null` when the root carries no readable manifest, which is the
/// state of a cache directory before the first update and of an app whose
/// developer has not generated bundled assets. Both are ordinary.
Future<LocapushCatalog?> loadCatalog(LocapushBundleRoot root, String localeCode) async {
  final LocapushBundleManifest? manifest = await readManifestFrom(root);
  if (manifest == null) return null;

  final List<String> chain = resolveChain(
    localeCode,
    available: manifest.locales.keys,
    sourceLocale: manifest.sourceLocale,
  );

  final Map<String, Map<String, String>> strings = <String, Map<String, String>>{};
  final List<String> loaded = <String>[];
  for (final String locale in chain) {
    final LocapushManifestLocaleEntry entry = manifest.locales[locale]!;
    final Uint8List? bytes = await root.read(entry.path);
    if (bytes == null) continue;
    // Verified on every load, not only on download. The bytes were checked when
    // they were written, but a cache lives on a device's filesystem for months;
    // a locale that no longer hashes to what the manifest says is skipped so
    // the chain reaches the next locale, which is a correct string, rather than
    // showing whatever the damaged file decoded to.
    if (!hashMatches(bytes, entry.hash)) continue;
    try {
      strings[locale] = LocapushLocaleBundle.parse(bytes, objectName: entry.path).strings;
      loaded.add(locale);
    } on LocapushFormatException {
      continue;
    }
  }
  if (loaded.isEmpty) return null;

  return LocapushCatalog(
    localeCode: normalizeLocaleCode(localeCode),
    chain: List<String>.unmodifiable(loaded),
    strings: Map<String, Map<String, String>>.unmodifiable(strings),
    direction: manifest.locales[loaded.first]?.dir ?? LocapushTextDirection.ltr,
    version: manifest.version,
    sourceLocale: manifest.sourceLocale,
    locales: manifest.locales,
  );
}

/// The manifest of a bundle root, or `null` if it is absent or unreadable.
Future<LocapushBundleManifest?> readManifestFrom(LocapushBundleRoot root) async {
  final Uint8List? bytes = await root.read(manifestObjectName);
  if (bytes == null) return null;
  try {
    return LocapushBundleManifest.parse(bytes);
  } on LocapushFormatException {
    return null;
  }
}
