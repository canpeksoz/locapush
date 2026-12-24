# LocapushKit

The Swift SDK for [Locapush](https://github.com/canpeksoz/locapush), for iOS 15 and newer. Your app loads
its text from the release you published last, so you can change copy without a store release.

It sends nothing about your users. The only request it makes is the download.

## Install

In Xcode, choose **File › Add Package Dependencies**, paste this address and add the product
**LocapushKit** to your app target:

```
https://github.com/canpeksoz/locapush.git
```

The package is under the [MIT license](LICENSE). The AGPL license at the top of the repository is for the
server and the panel, not for this package.

In a `Package.swift`:

```swift
// dependencies:
.package(url: "https://github.com/canpeksoz/locapush.git", from: "0.3.1")
// target dependencies:
.product(name: "LocapushKit", package: "locapush")
```

## Set it up

You need two values: the **project id** and the **bundle base URL**. The connector's `create_app` tool
returns both, and the panel shows them on the Integrations page.

### 1. Ship a release inside the app

The first launch may have no network, so the app carries a copy. Publish once in Locapush, then run:

```sh
git clone --depth 1 https://github.com/canpeksoz/locapush.git
swift run --package-path locapush locapush-fetch YOUR_PROJECT YourApp/Locapush https://storage.googleapis.com/YOUR-BUCKET
```

Add the folder `YourApp/Locapush` to the app target as a **folder reference** (blue in Xcode) named
`Locapush`. Run the command again before each store release.

### 2. Start it

```swift
import LocapushKit

@main
struct YourApp: App {
  init() {
    Locapush.start(
      projectId: "YOUR_PROJECT",
      bundleBaseURL: URL(string: "https://storage.googleapis.com/YOUR-BUCKET")!,
      fallbackLocale: "en")
  }
  // ...
}
```

Without `bundleBaseURL`, the hosted version of Locapush is used. If you run your own server, always pass
it.

### 3. Use it

```swift
let t = Locapush.shared!
t.string("home.title")
t.string("home.greeting", ["name": user.name])   // {name}
t.plural("stats.streak_days", count: 3)          // an ICU plural
```

A key that does not exist shows as the key itself. A placeholder without a value stays as `{name}`.

**When do changes appear?** On the next launch after the download, never in the middle of a session.

## Languages

```swift
t.availableLocales   // the languages of the loaded release
t.locale = "tr"      // an in-app language picker
```

At the start, the SDK takes the first of the user's preferred languages that the release has. A text that
is not translated yet shows in the source language.

## How an update works

At launch the SDK reads the newer of two copies: the one shipped in the app and the one cached on the
device. Then it looks for a newer release in the background, checks every file against the hash in the
manifest, and stores it for the next launch. If a file does not match, the previous release stays.

## Work on it

```sh
swift test                          # on macOS, Linux or Windows
node scripts/gen-swift-plurals.mjs  # from the repository root: writes PluralTable.swift again
```

## License

MIT. See [LICENSE](LICENSE).
