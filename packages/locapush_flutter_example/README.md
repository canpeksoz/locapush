# locapush_flutter_example

A small app that shows what [locapush_flutter](../locapush_flutter) does. It draws a few strings, switches
between the languages of the loaded release (Arabic turns the layout around), and says which release is on
the screen and where it came from: the app itself or the cache on the device.

It works against the Firebase emulators on your computer, so you need no account. You need Flutter,
Node 24, Java 21, the [Firebase CLI](https://firebase.google.com/docs/cli), and `pnpm install` once at the
root of the repository.

## Run it

The first release is committed in `assets/locapush/`, so the app starts without a server:

```sh
cd packages/locapush_flutter_example
flutter run
```

## Watch a change arrive

1. Start the emulators from the root of the repository:

   ```sh
   firebase emulators:start --only firestore,storage --project demo-locapush
   ```

2. In another terminal, create the project and publish its first release:

   ```sh
   cd packages/locapush_flutter_example
   export FIRESTORE_EMULATOR_HOST=127.0.0.1:8080
   export FIREBASE_STORAGE_EMULATOR_HOST=127.0.0.1:9199
   export GCLOUD_PROJECT=demo-locapush

   node tool/locapush_emulator.mjs seed    --project example-app
   node tool/locapush_emulator.mjs publish --project example-app
   ```

   The tool calls the same function as the panel's Publish button. It refuses to run without the two
   emulator addresses.

3. Run the app as above. On an Android emulator, add
   `--dart-define=LOCAPUSH_BUNDLE_BASE_URL=http://10.0.2.2:9199/demo-locapush`.

4. Change a string and publish again:

   ```sh
   node tool/locapush_emulator.mjs source \
     --project example-app --key home.title --text "Changed over the air"
   node tool/locapush_emulator.mjs publish --project example-app
   ```

5. Tap **Check for new copy** in the app. It says that v2 is downloaded, and the title is still the old
   one: a new release appears on the next launch, never under the user's finger.

6. Restart the app. `R` in the `flutter run` console is enough. The title has changed, and the card says
   that v2 came from the cache on the device.

Stop the emulators and restart the app once more: it still shows v2.

## Change the release that ships inside the app

With the emulators running:

```sh
dart run locapush_flutter:fetch_bundled_assets \
  --project-id example-app \
  --base-url http://127.0.0.1:9199/demo-locapush \
  --out assets/locapush
```

It prints the version it downloaded. The second line under `assets:` in `pubspec.yaml` has to name that
folder, because Flutter does not include subfolders by itself.

## Tests

```sh
flutter test          # needs no emulator
tool/checkpoint.sh    # starts the emulators, publishes for real, and checks that the string arrives
```

If `flutter` is not on your PATH, use `FLUTTER=~/flutter/bin/flutter tool/checkpoint.sh`.

The offline test cannot pass by accident. The release in the app and the one in the cache say different
things, so the screen shows which of the two was used.

Two things are not covered by a test: the Android project was generated and has not been built, and a
"restart" in the tests is a new `Locapush.init` over the same folder, not a new process on a device.

## Use your own server

```sh
flutter run \
  --dart-define=LOCAPUSH_PROJECT_ID=YOUR_PROJECT \
  --dart-define=LOCAPUSH_BUNDLE_BASE_URL=https://storage.googleapis.com/YOUR-BUCKET
```

`YOUR-BUCKET` is the root of the bucket. The SDK adds `/bundles/YOUR_PROJECT` itself.
