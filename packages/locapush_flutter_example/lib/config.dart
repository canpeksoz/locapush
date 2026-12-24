/// Where this build of the example app looks for its bundle.
///
/// COMPILE-TIME, NOT RUNTIME, and that is the shape a real app has too: the
/// project id and the bundle base URL are build configuration, not something a
/// user can point somewhere else. `--dart-define` is how they are overridden:
///
///     flutter run \
///       --dart-define=LOCAPUSH_PROJECT_ID=prj_8f2k1 \
///       --dart-define=LOCAPUSH_BUNDLE_BASE_URL=https://storage.googleapis.com/my-locapush-bundles
///
/// THE DEFAULTS POINT AT THE STORAGE EMULATOR ON PURPOSE: it is the one place a
/// fresh clone can publish to without a Google project.
library;

/// The Locapush project id. `tool/locapush_emulator.mjs seed` creates this project.
const String exampleProjectId = String.fromEnvironment(
  'LOCAPUSH_PROJECT_ID',
  defaultValue: 'example-app',
);

/// Everything under the bundle tree, without a trailing slash.
///
/// `127.0.0.1` rather than `localhost`: an iOS simulator resolves both to the
/// host machine, but an Android emulator resolves neither -- it needs
/// `10.0.2.2`. Stating the loopback address makes the substitution obvious
/// instead of leaving a name that silently means something different per
/// platform.
///
/// The path shape is the bucket's, `{host}/{bucket}`, because the SDK appends
/// `/bundles/{projectId}/...` to it. Measured 2026-09-11: the Storage emulator
/// serves exactly that shape, which is the same shape production serves at
/// `https://storage.googleapis.com/{bucket}`. It is NOT the Firebase Storage
/// download endpoint (`/v0/b/{bucket}/o/{percent-encoded path}`), which the SDK
/// cannot build and which 404s on a path with real slashes in it -- see
/// `rules-tests/bundle-client.ts`, where both were measured.
const String exampleBundleBaseUrl = String.fromEnvironment(
  'LOCAPUSH_BUNDLE_BASE_URL',
  defaultValue: 'http://127.0.0.1:9199/demo-locapush',
);

/// Where the assets `fetch_bundled_assets` generated live inside the binary.
///
/// It has to agree with `pubspec.yaml`'s `assets:` entries; there is no way for
/// the SDK to check that, because an asset that is not declared simply is not
/// in the bundle and reads as absent.
const String bundledAssetsPath = 'assets/locapush';

/// The source locale, told to the SDK before any manifest has been read.
///
/// Optional in `Locapush.init` and worth passing: until the first manifest arrives
/// it is the only way the SDK knows which locale ends a fallback chain.
const String exampleFallbackLocale = 'en';
