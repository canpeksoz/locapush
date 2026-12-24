# locapush_flutter

The Flutter SDK for [Locapush](https://github.com/canpeksoz/locapush). Your app loads its text from the
release you published last, so you can change copy without a store release.

- `tr('key')` is synchronous and answers from memory.
- A copy of the release ships inside the app, and a verified copy stays on the device. The first launch
  works without a network, and so does every launch after it.
- It sends nothing about your users. The only request it makes is the download.

## Install

The package is not on pub.dev. Add it from git, pinned to a tag:

```yaml
dependencies:
  locapush_flutter:
    git:
      url: https://github.com/canpeksoz/locapush.git
      path: packages/locapush_flutter
      ref: sdk-v0.3.1
```

It needs Flutter 3.35 or newer (Dart 3.9).

## Set it up

You need two values: the **project id** and the **bundle base URL**. The connector's `create_app` tool
returns both, and the panel shows them on the Integrations page. Below, `YOUR_PROJECT` and
`https://storage.googleapis.com/YOUR-BUCKET` stand for them.

### 1. Ship a release inside the app

Publish once in Locapush first: this step downloads a published release.

```bash
dart run locapush_flutter:fetch_bundled_assets \
  --project-id YOUR_PROJECT \
  --base-url https://storage.googleapis.com/YOUR-BUCKET \
  --out assets/locapush
```

It checks every file against the hash in the manifest and prints the lines for `pubspec.yaml`. The
version folder needs its own line, because Flutter's `assets:` does not include subfolders:

```yaml
flutter:
  assets:
    - assets/locapush/
    - assets/locapush/12/
```

Run it again before each store release, and commit the result: the diff shows which strings the app
starts with. `--locales en,tr` ships fewer languages when the size of the app matters. The source language
is always included. A language you leave out shows the source language until the app has downloaded a release
newer than the one inside it.

`--base-url` is the root of the bucket. The SDK adds `bundles/YOUR_PROJECT` itself; a longer address
answers 404.

### 2. Start it

```dart
import 'package:locapush_flutter/locapush_flutter.dart';

Future<void> main() async {
  await Locapush.init(
    projectId: 'YOUR_PROJECT',
    bundleBaseUrl: 'https://storage.googleapis.com/YOUR-BUCKET',
    bundledAssetsPath: 'assets/locapush',
    fallbackLocale: 'en',
  );
  runApp(const MyApp());
}
```

`init` does not wait for the network. It loads the newer of two copies, the one in the app and the one on
the device, and looks for a new release in the background.

### 3. Use it

```dart
Text(Locapush.instance.tr('cart.empty'))
Text(Locapush.instance.tr('greeting', args: {'name': user.firstName}))
Text(Locapush.instance.tr('cart.items', args: {'count': 3}))   // an ICU plural, same call
```

A key that does not exist shows as the key itself. `tr` never throws and never returns an empty string.

**When do changes appear?** On the next launch after the download, never in the middle of a session.
`Locapush.instance.pendingVersion` is not null while a new release is waiting.

## Catch typos in key names

`gen_keys` writes a constant for every key, so a wrong name fails the build:

```bash
dart run locapush_flutter:gen_keys \
  --in assets/locapush/12/en.json \
  --out lib/l10n/locapush_keys.dart
```

```dart
Text(Locapush.instance.tr(Keys.cartEmpty))
```

It reads a release file, an ARB file or flat JSON, and stops with a message when two keys would get the
same name. In CI, add `--check`: it writes nothing and exits with 1 when the file is out of date.

`Keys.all` lists every key, so one test can check that the release you ship contains them all.

## Languages

```dart
await Locapush.instance.setLocale(const Locale('tr'));

for (final option in Locapush.instance.availableLocales)
  ChoiceChip(
    label: Directionality(textDirection: option.textDirection, child: Text(option.code)),
    selected: option.code == Locapush.instance.localeCode,
    onSelected: (_) => Locapush.instance.setLocaleCode(option.code),
  ),
```

`availableLocales` comes from the release that is loaded, so a language you publish becomes available
without a new version of the app. `setLocale` changes what `tr` returns; your app decides how to rebuild.
For right-to-left languages, use `Locapush.instance.textDirection`. It comes from the release, too.

A key is looked up in the device's language, then in the more general ones, then in the source language:

| Device       | Looks in                                  |
| ------------ | ----------------------------------------- |
| `pt_BR`      | `pt-BR` → `pt` → source                   |
| `zh_Hans_CN` | `zh-Hans-CN` → `zh-Hans` → `zh` → source  |
| `zh_CN`      | `zh-CN` → `zh-Hans` → `zh` → source       |
| `zh_TW`      | `zh-TW` → `zh-Hant` → `zh` → source       |

So a text that is not translated yet shows in the source language, not as a blank.

## Placeholders and plurals

`args` fills `{name}` placeholders. A string that starts with `{count, plural,`, `{x, select,` or
`{x, selectordinal,` is an ICU message and goes to `package:intl`, which knows the plural rules of each
language. If a translation cannot be rendered, the next language in the list is used, and a debug build
prints the key, the language and the reason.

Three things to know:

- `#` is formatted for the language: 1000 becomes `1.000` in Turkish.
- Before `{`, `}` or `#`, an apostrophe has to be written twice inside an ICU message: `l''{name}`.
- `selectordinal` always uses `other` for now, because `package:intl` 0.20 does not select ordinals.

## See which release the app uses

```dart
debugPrint(Locapush.instance.describe());
// locapush: project prj_8f2k1 · locale tr (chain tr → en) · source cache · v12
//      · 260 strings (tr 184, en 260) · pending v13 (applies on the next launch)
```

`Locapush.instance.source` says where the loaded strings came from: `bundledAssets`, `cache` or `none`.

## How an update works

1. Only a **newer** version is used. A rollback in Locapush publishes the old text as a new version, so it
   reaches every device the same way.
2. Every file must match the hash in the manifest. If one does not, the whole update is dropped and the
   previous release stays.
3. Every language of the release is downloaded, so switching the language works offline. Languages that did
   not change since the last update are not downloaded again.
4. The manifest is written last. An app that is stopped halfway keeps the previous release.

The files are in the platform's application support folder, not in the caches folder, which iOS may empty.

`Locapush.instance.refresh()` checks again, for example when the app comes back to the foreground.

## Test an app that uses it

`init` takes an HTTP client, a bundle root and a cache, so a test needs no network and no disk:

```dart
await Locapush.init(
  projectId: 'p',
  bundleBaseUrl: 'https://example.test',
  bundledAssetsPath: 'assets/locapush',
  refreshInBackground: false,
  httpClient: myFakeClient,      // LocapushHttpClient
  bundledAssets: myFakeAssets,   // LocapushBundleRoot
  cache: myFakeCache,            // LocapushMutableBundleRoot
);
```

Call `Locapush.debugReset()` between tests. Two things that cost time when you do not know them:

- `testWidgets` runs on a fake clock, so awaiting `init` with a real folder or a real socket never returns.
  Use the fakes above, or wrap the call in `tester.runAsync`.
- `flutter_test` answers every HTTP request with 400. For a test that means "no network", set
  `HttpOverrides.global = null` first.

## Example

[`locapush_flutter_example`](../locapush_flutter_example) is a small app that shows all of this, and runs
against the Firebase emulators without an account.

## License

MIT. See [LICENSE](LICENSE).
