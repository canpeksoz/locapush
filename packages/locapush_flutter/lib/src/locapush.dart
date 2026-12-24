/// The SDK's front door.
library;

import 'dart:async';
import 'dart:io';
import 'dart:ui' show Locale, PlatformDispatcher, TextDirection;

import 'package:flutter/foundation.dart' show debugPrint;
import 'package:flutter/widgets.dart' show WidgetsFlutterBinding;
import 'package:meta/meta.dart';
import 'package:path_provider/path_provider.dart';

import 'asset_bundle_root.dart';
import 'bundle_root.dart';
import 'catalog.dart';
import 'directory_bundle_root.dart';
import 'http_client.dart';
import 'icu.dart';
import 'locale_codes.dart';
import 'updater.dart';
import 'wire.dart';

/// A placeholder in a translated string: `{name}`, and nothing cleverer.
///
/// It CANNOT match an ICU plural or select message, and that is the point. The
/// format's own note is that "plural values are ICU strings" (`bundle.ts`), and
/// an ICU message opens with `{count, plural, one {...} other {...}}` -- the
/// comma after the argument name keeps it out of this pattern, and `{# item}`
/// stays out because `#` is not a word character. So `tr` interpolating simple
/// placeholders cannot corrupt an ICU string on its way past. Selecting a
/// plural form is left to `package:intl`, which owns the CLDR plural rules;
/// re-implementing them here would be a second, worse copy.
final RegExp _placeholder = RegExp(r'\{([A-Za-z_][A-Za-z0-9_]*)\}');

/// Which of the two roots the strings on screen were read out of.
///
/// Exposed because the alternative is the host INFERRING it, and the example
/// app's first version shows what that costs: it compared `Locapush.version` against
/// the version in its own bundled manifest and had to print "the bundled assets
/// or a cache at the same version", because two equal numbers cannot say which
/// root answered. Worse than the hedge, the inference is WRONG in the case the
/// SDK is built to survive -- an app whose bundled manifest parses at v20 but
/// whose locale files will not load is serving its v14 cache, and a version
/// comparison calls that "the bundled assets" with total confidence.
enum LocapushBundleSource {
  /// The copy of the bundle inside the app binary.
  bundledAssets,

  /// The copy on the device's filesystem, written by an update.
  cache,

  /// NEITHER, which is not the same as "the assets". A fresh install with no
  /// network and no generated assets has no strings at all and every key
  /// renders as itself; reporting `bundledAssets` there would name a root that
  /// served nothing.
  none,
}

/// One locale a bundle publishes, as a locale picker needs it.
///
/// CODE AND DIRECTION TOGETHER, from one manifest entry, because they are one
/// fact. A picker that took the list of codes here and looked direction up
/// somewhere else -- Flutter's RTL language list, a `const {'ar','he','fa'}` in
/// the app -- would lay out a locale the way general knowledge says instead of
/// the way the publisher declared it, which is the exact failure
/// `packages/locapush_flutter_example/test/direction_from_bundle_test.dart` exists
/// to make visible: a bundle that declares `ar` as `ltr` must render left to
/// right.
///
/// It is a type of its own rather than the manifest's [LocapushManifestLocaleEntry]
/// because that entry also carries `path`, `hash` and `bytes` -- cache plumbing
/// a picker has no business reading -- and because the code belongs in the
/// value rather than being a map key the caller has to keep paired with it.
@immutable
class LocapushLocaleOption {
  const LocapushLocaleOption({required this.code, required this.textDirection, required this.isSource});

  /// The manifest's own spelling, which is what [Locapush.setLocaleCode] wants.
  final String code;

  /// `dart:ui`'s direction, the same type [Locapush.textDirection] hands out.
  ///
  /// Not the wire's [LocapushTextDirection]: the front door already converts once,
  /// and a second spelling of direction at the same API surface is how a caller
  /// ends up writing the ternary a third time and getting it backwards.
  final TextDirection textDirection;

  /// Whether this is the locale the others were translated FROM.
  ///
  /// The source locale is published like every other locale and appears in this
  /// list like every other locale -- `bundle-build.ts` writes it an entry, and
  /// it is the end of every fallback chain, so excluding it would offer a
  /// picker that cannot select the one language guaranteed to be complete. The
  /// flag is here so a UI that wants to label it does not have to compare
  /// against `Locapush.fallbackLocale`, which is what the HOST declared and can
  /// disagree with what the manifest says.
  final bool isSource;

  /// Value equality, because Flutter widgets compare these.
  ///
  /// `DropdownButton` finds its selected item by `==` against the values of its
  /// items; with identity equality a rebuilt list would deselect itself on
  /// every frame.
  @override
  bool operator ==(Object other) =>
      other is LocapushLocaleOption &&
      other.code == code &&
      other.textDirection == textDirection &&
      other.isSource == isSource;

  @override
  int get hashCode => Object.hash(code, textDirection, isSource);

  @override
  String toString() => 'LocapushLocaleOption($code, ${textDirection.name}${isSource ? ', source' : ''})';
}

/// Over-the-air translations for a Flutter app.
///
/// One instance, created by [init] and reachable as [instance]. The strings are
/// held in memory and [tr] is synchronous, because a build method cannot await.
class Locapush {
  Locapush._({
    required this.projectId,
    required this.bundleBaseUrl,
    required LocapushBundleRoot bundledAssets,
    required LocapushMutableBundleRoot cache,
    required LocapushHttpClient httpClient,
    required LocapushCatalog catalog,
    required LocapushBundleRoot activeRoot,
    this.fallbackLocale,
  }) : _bundledAssets = bundledAssets,
       _cache = cache,
       _catalog = catalog,
       _activeRoot = activeRoot,
       _updater = LocapushBundleUpdater(
         projectId: projectId,
         bundleBaseUrl: bundleBaseUrl,
         httpClient: httpClient,
         cache: cache,
       );

  static Locapush? _instance;

  /// The initialised SDK.
  ///
  /// Throws rather than returning a null-object, because every failure mode
  /// this package has -- no network, no assets, no cache, a corrupt file --
  /// already resolves to a working [Locapush] that returns key names. Reaching here
  /// means [init] was never awaited, which is a wiring bug and not a runtime
  /// condition an app should be shipping around.
  static Locapush get instance {
    final Locapush? current = _instance;
    if (current == null) {
      throw StateError('Locapush.init() has not completed. Await it before runApp().');
    }
    return current;
  }

  static bool get isInitialized => _instance != null;

  /// Start the SDK. Awaiting this NEVER waits on the network.
  ///
  /// Everything [init] awaits is local: the app's own assets and, if one
  /// exists, the cache directory. The refresh is started and deliberately not
  /// awaited, so the first frame is drawn from bytes that are already on the
  /// device. A launch on a hotel wifi that accepts connections and never
  /// answers must not be a launch that hangs.
  ///
  /// [bundledAssetsPath] is what makes the very first launch work with no
  /// network, so it is required; [fallbackLocale] is the only way this knows
  /// the source locale before the first manifest arrives.
  ///
  /// The remaining parameters are seams. Production passes none of them; the
  /// tests pass all of them, which is how every path in this package is
  /// exercised without a socket or a real filesystem.
  static Future<Locapush> init({
    required String projectId,
    required String bundleBaseUrl,
    required String bundledAssetsPath,
    String? fallbackLocale,
    Locale? locale,
    bool refreshInBackground = true,
    LocapushHttpClient? httpClient,
    LocapushBundleRoot? bundledAssets,
    LocapushMutableBundleRoot? cache,
  }) async {
    // rootBundle and PlatformDispatcher both need a binding, and an SDK that
    // demands the host call this first only produces a support question.
    WidgetsFlutterBinding.ensureInitialized();

    final LocapushBundleRoot assets = bundledAssets ?? LocapushAssetBundleRoot(bundledAssetsPath);
    final LocapushMutableBundleRoot store = cache ?? await _defaultCache(projectId);
    final String localeCode = normalizeLocaleCode(
      (locale ?? PlatformDispatcher.instance.locale).toLanguageTag(),
    );

    final int assetsVersion = (await readManifestFrom(assets))?.version ?? 0;
    final int cacheVersion = (await readManifestFrom(store))?.version ?? 0;

    // The newer root wins, and it is not always the cache: an app updated
    // through the store ships assets from a later publish than the cache it
    // inherited from the previous binary. Whichever loses is still tried, so a
    // cache whose locale files were damaged falls back to the assets rather
    // than to key names.
    final List<LocapushBundleRoot> order = cacheVersion > assetsVersion
        ? <LocapushBundleRoot>[store, assets]
        : <LocapushBundleRoot>[assets, store];

    LocapushCatalog? catalog;
    LocapushBundleRoot active = order.first;
    for (final LocapushBundleRoot root in order) {
      catalog = await loadCatalog(root, localeCode);
      if (catalog != null) {
        active = root;
        break;
      }
    }

    final Locapush locapush = Locapush._(
      projectId: projectId,
      bundleBaseUrl: bundleBaseUrl,
      bundledAssets: assets,
      cache: store,
      httpClient: httpClient ?? LocapushDefaultHttpClient(),
      catalog: catalog ?? LocapushCatalog.empty(localeCode: localeCode, sourceLocale: fallbackLocale),
      activeRoot: active,
      fallbackLocale: fallbackLocale,
    );
    _instance = locapush;

    if (refreshInBackground) {
      // Fire and forget, on purpose: the result is recorded on the instance and
      // the strings it downloads are for the NEXT launch. `unawaited` rather
      // than a bare call so the intent is in the code and not only in a comment.
      unawaited(locapush.refresh());
    }
    return locapush;
  }

  final String projectId;
  final String bundleBaseUrl;

  /// The source locale as the host declared it, used only until a manifest
  /// states one (A7).
  final String? fallbackLocale;

  final LocapushBundleRoot _bundledAssets;
  final LocapushMutableBundleRoot _cache;
  final LocapushBundleUpdater _updater;

  /// The root the live strings came from: the cache, or the bundled assets.
  ///
  /// Kept rather than recomputed from version numbers. `_catalog.version` is
  /// already the higher of the two roots -- `init` picks the newer one and only
  /// falls to the other when the newer one will not load -- so a second
  /// comparison would be a second, weaker copy of a decision already made, and
  /// it would be WRONG in the one case the two disagree: an app whose bundled
  /// manifest parses but whose locale files do not is showing the cache, and
  /// must be allowed to update past its own broken binary.
  LocapushBundleRoot _activeRoot;

  LocapushCatalog _catalog;
  int? _pendingVersion;
  Future<LocapushRefreshResult>? _inFlight;

  /// The bundle version whose strings are being shown.
  int get version => _catalog.version;

  /// A newer version that has been downloaded and verified but is not on
  /// screen.
  ///
  /// Downloaded strings are applied on the NEXT LAUNCH, which is the product's
  /// own promise -- "mobile apps pick up new copy on their next launch"
  /// (README, first paragraph). Swapping mid-session would reflow text under a
  /// user's finger and change a string between a `build` and the `Semantics`
  /// tree that described it. A host that wants to nudge the user can show
  /// something when this is non-null.
  int? get pendingVersion => _pendingVersion;

  /// The locale that was asked for, normalised: `zh_Hans_CN` reads back as
  /// `zh-Hans-CN`.
  String get localeCode => _catalog.localeCode;

  /// The locales actually resolved, most specific first, source locale last.
  ///
  /// Exposed because "why is this screen in English" is the question this
  /// package gets asked, and the chain is the answer.
  List<String> get resolvedChain => _catalog.chain;

  /// The direction of the locale being shown, for a `Directionality` widget.
  TextDirection get textDirection =>
      _catalog.direction == LocapushTextDirection.rtl ? TextDirection.rtl : TextDirection.ltr;

  /// Which root the strings on screen came from.
  ///
  /// REPORTED, NOT RECOMPUTED. [_activeRoot] is the root `init` actually loaded
  /// the catalog out of, and re-deriving this from version numbers would be a
  /// second, weaker copy of that decision -- weaker because it cannot see the
  /// fallback: an app whose own manifest says v20 while its locale files will
  /// not load is showing its v14 cache, and `version > bundledVersion` calls
  /// that the assets.
  ///
  /// A TIE IS NOT AMBIGUOUS HERE, which is the whole point of exposing it.
  /// `init` orders the roots with a strict `>` so equal versions leave the
  /// bundled assets first, and the assets are then what was read; this returns
  /// [LocapushBundleSource.bundledAssets] because that is what happened, not because
  /// a rule had to break the tie. (The two roots hold the same bytes at the
  /// same version, so nothing on screen differs -- only the answer to "where
  /// did this come from" does, and now there is one.)
  ///
  /// It follows [setLocaleCode], which re-picks a root and can land on the
  /// other one. It does NOT follow [refresh], and that is the product's rule
  /// rather than an oversight: a refresh writes the cache and deliberately does
  /// not swap the strings mid-session, so the newly cached root becomes the
  /// source on the NEXT launch, at the same moment the new strings appear.
  /// [pendingVersion] is what says an update is waiting.
  LocapushBundleSource get source {
    // An empty chain is the one catalog no root produced: `loadCatalog` returns
    // null rather than a catalog with nothing loaded, so this is reachable only
    // through `LocapushCatalog.empty` -- a launch that found neither root readable,
    // or a `setLocaleCode` that found no file anywhere.
    if (_catalog.chain.isEmpty) return LocapushBundleSource.none;
    return identical(_activeRoot, _cache) ? LocapushBundleSource.cache : LocapushBundleSource.bundledAssets;
  }

  /// How many distinct keys [tr] can resolve right now.
  ///
  /// The union over the fallback chain, not one file's length -- see
  /// [LocapushCatalog.keyCount] for why that distinction is the whole value of the
  /// number.
  int get stringCount => _catalog.keyCount;

  /// One line saying which bundle this app is actually on.
  ///
  /// WHY THIS EXISTS. Nothing in this package reports to the server, and it
  /// must not: an app that phoned home would be a tracking feature nobody
  /// asked for, and the panel's own connection test says in as many words that
  /// it measures the SERVING side and cannot see any app. So the only way to
  /// answer "is this device on an over-the-air bundle or still on the copy in
  /// the binary" is for the app to print it. Every integration question this
  /// package gets asked is some form of that one, and before this the answer
  /// was "compose five getters yourself" -- which the example app did, and no
  /// integrator would.
  ///
  /// Stable enough to paste into a bug report, deliberately not machine
  /// readable: the getters it composes are the API for that, and a format
  /// somebody parses is a format that cannot be improved.
  ///
  ///     locapush: project prj_8f2k1 · locale tr (chain tr → en) · source cache · v12
  ///          · 260 strings (tr 184, en 260) · pending v13
  String describe() {
    final StringBuffer out = StringBuffer('locapush: project ')
      ..write(projectId)
      ..write(' · locale ')
      ..write(localeCode);

    if (_catalog.chain.isEmpty) {
      // NOT "v0, 0 strings", which reads like an empty bundle. Neither root was
      // readable, so `tr` is returning key names for everything, and that is
      // the one state worth saying outright.
      out.write(' · NO BUNDLE LOADED: neither the cache nor the bundled assets could be read, so'
          ' every key renders as its own name. Run fetch_bundled_assets and declare the asset'
          ' directory in pubspec.yaml.');
      return out.toString();
    }

    out
      ..write(' (chain ')
      ..write(_catalog.chain.join(' → '))
      ..write(') · source ')
      ..write(source.name)
      ..write(' · v')
      ..write(version)
      ..write(' · ')
      ..write(stringCount)
      ..write(' strings (')
      ..write(
        _catalog.keyCountByLocale.entries.map((e) => '${e.key} ${e.value}').join(', '),
      )
      ..write(')');

    final int? pending = pendingVersion;
    if (pending != null) {
      out
        ..write(' · pending v')
        ..write(pending)
        ..write(' (applies on the next launch)');
    }
    return out.toString();
  }

  /// Every locale this build can switch to, in the order the manifest names
  /// them.
  ///
  /// FROM THE ROOT THAT IS SERVING -- the cache when the cache won, the bundled
  /// assets otherwise -- which is the same precedence [source] reports and the
  /// same precedence `init` applied to the strings themselves. So:
  ///
  ///   - a cold install with no cache offers what the binary shipped;
  ///   - a cache newer than the binary offers what the cache publishes,
  ///     INCLUDING a locale added over the air since the binary was built,
  ///     which is the gap this getter exists to close -- reading the bundled
  ///     manifest, as the example app used to, kept an OTA locale invisible
  ///     until the next release;
  ///   - an app updated through the store, whose assets are newer than its
  ///     cache, offers the assets' locales, because those are the ones it can
  ///     actually serve;
  ///   - a cache whose manifest parses but whose files will not load offers the
  ///     assets' locales, for the same reason;
  ///   - a launch that found neither root offers nothing.
  ///
  /// Listing what the SERVING root publishes is what makes tapping an entry
  /// safe: [setLocaleCode] tries that root first, so every code in this list is
  /// one it holds a file for.
  ///
  /// Rebuilt on each call rather than cached, on purpose. It is one small
  /// object per published locale -- 56 for the largest project in the registry
  /// -- and a cached copy would need invalidating at every site that replaces
  /// the catalog, which is exactly the kind of bookkeeping that goes stale and
  /// then reports a locale set the app is no longer serving.
  List<LocapushLocaleOption> get availableLocales {
    // Case-insensitive, for the same reason `resolveChain` matches that way:
    // both spellings come from a project document a human edited, and a project
    // that wrote `sourceLocale: "EN"` beside a `locales` key of `en` published a
    // real bundle whose source locale must not silently stop being flagged.
    final String sourceCode = _catalog.sourceLocale.toLowerCase();
    return <LocapushLocaleOption>[
      for (final MapEntry<String, LocapushManifestLocaleEntry> entry in _catalog.locales.entries)
        LocapushLocaleOption(
          code: entry.key,
          textDirection: entry.value.dir == LocapushTextDirection.rtl
              ? TextDirection.rtl
              : TextDirection.ltr,
          isSource: entry.key.toLowerCase() == sourceCode,
        ),
    ];
  }

  /// The string for [key] in the current locale.
  ///
  /// Falls back down [resolvedChain] and, if no locale carries the key, returns
  /// [key] itself. It never returns an empty string and never throws: an
  /// `empty` cell is omitted from its bundle by design, so absence is the
  /// normal case. The key name is deliberately ugly on screen -- it is
  /// greppable, and it is visible, which a blank box is not.
  ///
  /// [args] substitutes `{name}` placeholders. An argument the string does not
  /// mention is ignored and a placeholder [args] does not supply is left
  /// standing, so a mismatch shows up as `{count}` on screen rather than as a
  /// silently dropped number.
  /// ICU MESSAGES GO THE OTHER WAY, and the routing is by the string, not by a
  /// second method the caller has to pick. A key whose value opens with ICU
  /// argument syntax -- `{count, plural,` or `{gender, select,` -- is rendered
  /// by `package:intl`; everything else takes the placeholder path above. One
  /// call site in the app, and no way to send a plural down the wrong one.
  ///
  /// The app does not know which it has, and should not have to: a key that is
  /// `text` today becomes `plural` the day someone edits it in the panel, and
  /// an OTA publish is exactly the moment nobody is recompiling. A `tr` that
  /// needed a matching `plural()` call site would turn that edit into a silent
  /// regression on a screen; this one just renders it.
  ///
  /// WHEN ICU RENDERING FAILS, THE CHAIN CONTINUES. A broken message is treated
  /// as a missing one -- see [LocapushCatalog.lookupAll] -- so a French string with
  /// broken quoting shows the English sentence rather than an ICU error. The
  /// user never sees `{count, plural, one{...` and never sees
  /// `Undefined parameter - count`; the developer sees a `debugPrint` naming
  /// the key, the locale and the reason, in debug builds only.
  String tr(String key, {Map<String, Object?>? args}) {
    final List<String> candidates = _catalog.lookupAll(key);
    if (candidates.isEmpty) return key;

    for (final String value in candidates) {
      if (!looksLikeIcuMessage(value)) return _interpolate(value, args);

      final LocapushIcuResult result = renderIcu(
        value,
        args ?? const <String, Object?>{},
        locale: _catalog.localeCode,
      );
      if (result.ok) return result.text!;

      assert(() {
        debugPrint(
          'locapush: ICU render failed for "$key" in ${_catalog.localeCode} '
          '(${result.failure!.name}); falling back along the chain '
          '${_catalog.chain.join(' -> ')}.',
        );
        return true;
      }());
    }

    // Every candidate was ICU and none rendered. The key itself is the last
    // resort for the same reason it is when the key is absent: visible and
    // greppable beats a blank, and beats ICU syntax.
    return key;
  }

  /// The `{name}` path: simple substitution, unchanged.
  String _interpolate(String value, Map<String, Object?>? args) {
    if (args == null || args.isEmpty) return value;
    return value.replaceAllMapped(_placeholder, (Match match) {
      final Object? replacement = args[match.group(1)];
      return replacement == null ? match.group(0)! : '$replacement';
    });
  }

  /// Whether a key resolves to a real translation, for a debug overlay or a
  /// test. [tr] itself never needs this.
  bool hasKey(String key) => _catalog.lookup(key) != null;

  /// Switch language.
  ///
  /// Asynchronous because a locale outside the current chain has its file on
  /// disk but not in memory -- see [LocapushCatalog], which loads a chain and not a
  /// bundle. Reloads from whichever root is showing, so it cannot silently
  /// downgrade to an older version.
  Future<void> setLocale(Locale locale) => setLocaleCode(locale.toLanguageTag());

  /// Switch language by code. `zh_Hans_CN`, `zh-Hans-CN` and `ZH-HANS-CN` are
  /// the same request.
  Future<void> setLocaleCode(String code) async {
    final String normalized = normalizeLocaleCode(code);
    final LocapushBundleRoot other = identical(_activeRoot, _cache) ? _bundledAssets : _cache;
    for (final LocapushBundleRoot root in <LocapushBundleRoot>[_activeRoot, other]) {
      final LocapushCatalog? catalog = await loadCatalog(root, normalized);
      if (catalog != null) {
        _catalog = catalog;
        _activeRoot = root;
        return;
      }
    }
    _catalog = LocapushCatalog.empty(localeCode: normalized, sourceLocale: fallbackLocale);
  }

  /// Check for a newer bundle and, if there is one, download and cache it.
  ///
  /// Safe to call whenever the app resumes. Concurrent calls share one cycle:
  /// a resume that races the background refresh started by [init] would
  /// otherwise have two writers in one cache directory.
  Future<LocapushRefreshResult> refresh() {
    final Future<LocapushRefreshResult>? running = _inFlight;
    if (running != null) return running;
    final Future<LocapushRefreshResult> cycle = _refresh().whenComplete(() => _inFlight = null);
    _inFlight = cycle;
    return cycle;
  }

  Future<LocapushRefreshResult> _refresh() async {
    final LocapushRefreshResult result = await _updater.refresh(
      // What is ON SCREEN, which is already the newer of the cache and the
      // binary -- see [_activeRoot]. An app updated through the store therefore
      // does not re-download a version its own assets already carry.
      activeVersion: _catalog.version,
    );
    if (result.didUpdate) _pendingVersion = result.version;
    return result;
  }

  /// The cache directory, once per project.
  ///
  /// Application support, not the caches directory: iOS evicts the caches
  /// directory under disk pressure, and an app that lost its bundle there would
  /// silently drop back to whatever strings its binary shipped with and stay
  /// there until the next successful fetch. Scoped by project id so two SDKs in
  /// one binary cannot write over each other's manifest.
  static Future<LocapushMutableBundleRoot> _defaultCache(String projectId) async {
    final Directory support = await getApplicationSupportDirectory();
    return LocapushDirectoryBundleRoot(
      Directory('${support.path}${Platform.pathSeparator}locapush${Platform.pathSeparator}$projectId'),
    );
  }

  /// Drop the singleton. Tests only; there is no reason to call this in an app.
  @visibleForTesting
  static void debugReset() => _instance = null;
}
