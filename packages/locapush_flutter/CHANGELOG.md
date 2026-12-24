# Changelog

## 0.3.1

First public release, under the MIT license.

- An update now downloads every language of the release. Before, only the language in use and the source
  language were stored, so a person who switched the language later saw the source language until the next
  release. A device that an older version updated gets the missing languages with the next release.

What the package does:

- `Locapush.init`, `tr`, `setLocale`, `setLocaleCode`, `refresh`, `describe`.
- Reads the release shipped in the app or the newer one cached on the device, and checks every file against
  its hash.
- ICU plurals and selects through `package:intl`, with a fallback to the next language when a message
  cannot be rendered.
- `dart run locapush_flutter:fetch_bundled_assets` ships a release inside the app.
- `dart run locapush_flutter:gen_keys` writes constants for the key names.

Versions before 0.3.1 were used in our own apps only.
