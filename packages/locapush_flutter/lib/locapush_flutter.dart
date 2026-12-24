/// Over-the-air translation delivery for Flutter, reading the Locapush bundle
/// format.
///
/// See `README.md` in this package for the five-minute integration. The wire
/// format this reads is defined in `packages/shared/src/bundle.ts` and written
/// by `functions/src/publish/`; this package never writes it.
library;

export 'src/asset_bundle_root.dart' show LocapushAssetBundleRoot;
export 'src/bundle_root.dart' show LocapushBundleRoot, LocapushMutableBundleRoot;
export 'src/cache_index.dart' show LocapushCacheIndex, cacheIndexObjectName, readCacheIndexFrom;
export 'src/catalog.dart' show LocapushCatalog, loadCatalog, readManifestFrom;
export 'src/directory_bundle_root.dart' show LocapushDirectoryBundleRoot;
export 'src/http_client.dart' show LocapushDefaultHttpClient, LocapushHttpClient, LocapushHttpResponse;
export 'src/locale_codes.dart' show fallbackChain, languageOf, normalizeLocaleCode, resolveChain;
export 'src/locapush.dart' show Locapush, LocapushBundleSource, LocapushLocaleOption;
export 'src/updater.dart' show LocapushBundleUpdater, LocapushRefreshOutcome, LocapushRefreshResult;
export 'src/wire.dart'
    show
        LocapushBundleManifest,
        LocapushFormatException,
        LocapushLocaleBundle,
        LocapushManifestLocaleEntry,
        LocapushTextDirection,
        bundleHash,
        bundleHashLength,
        hashMatches,
        localeBundleUri,
        manifestObjectName,
        manifestUri;
