/**
 * The integration content. One tree, three renderings, no values.
 *
 * WHAT MAY NOT APPEAR IN THIS FILE: a project id, a bucket name, a URL host, a git tag. Every one
 * of those is a `{{placeholder}}` filled from `values.ts`, and `src/test/integration/content.test.ts`
 * asserts their absence — because the whole point is that what the panel prints cannot disagree
 * with what the deployment serves.
 *
 * PLATFORM HONESTY IS THE STRUCTURE, not a disclaimer. Flutter's setup guide is here; the Swift
 * package has its own, its README, and iOS points at it. Every platform but Flutter gets the WIRE
 * CONTRACT: the same thing the SDKs read and the TypeScript publisher writes, specified precisely
 * enough to implement against. Where no official SDK exists, its first line says so. Writing a setup
 * guide for an SDK we do not ship would be the most expensive kind of stale record — one that
 * describes something that never existed at all.
 *
 * EVERY SECTION SAYS WHETHER THIS REPO PROVES IT. `tested-here` names the test file; `described`
 * says why no test of ours can reach it. That distinction is the reader's answer to "how do you
 * know", and it is required by the type rather than left to discipline.
 */

import { EXAMPLE_KEY_PREFIX, EXAMPLE_MARKER, TEMPLATE_EXAMPLES } from '@/lib/export/template';
import type { Block, PlatformDoc, Section } from './types';

/**
 * The file-format section, GENERATED from the template's own example rows.
 *
 * It is generated rather than written because the alternative is two descriptions of one file: the
 * template button emits the examples, this page describes them, and the first time somebody edits
 * one the other becomes a confident lie. `TEMPLATE_EXAMPLES` is the single source, and
 * `src/test/export/template-round-trip.test.ts` is what keeps that source honest — it feeds the
 * emitted file back through the import parser and requires zero warnings.
 *
 * The conventions below are therefore never restated here. Each example's `teaches` sentence IS the
 * documentation, and the table is a rendering of it.
 */
function templateFormatSection(): Section {
  const exampleRows: Block = {
    kind: 'table',
    head: ['Key', 'Source cell', 'What it teaches'],
    rows: TEMPLATE_EXAMPLES.map((example) => [
      `\`${example.key}\``,
      `\`${example.sourceText}\``,
      example.teaches,
    ]),
  };

  return {
    id: 'format-template',
    title: 'The translation file, column by column',
    summary: 'What the Download template button emits, and what a filled-in file has to look like.',
    verification: {
      level: 'tested-here',
      by: 'apps/panel/src/test/export/template-round-trip.test.ts — the emitted template is fed back through the import parser and must produce exactly the expected rows and zero warnings',
    },
    blocks: [
      {
        kind: 'prose',
        text: 'Keys → Export → `Download template` writes this file in the format selected beside it. CSV and XLSX are a grid; JSON, ARB and XLIFF are one file per locale, with no header row, so their template is the empty container rather than examples.',
      },
      {
        kind: 'table',
        head: ['Column', 'Meaning'],
        rows: [
          [
            '`Key`',
            'The key name, and the row’s identity. A key that does not exist yet is created; one that does is updated. Renaming a key here creates a second key rather than renaming the first.',
          ],
          [
            '`Description`',
            'Context for the translator and for machine translation. Optional, and never shipped to the app.',
          ],
          [
            '`{{sourceLocale}}` (first locale column)',
            'The source text. This project authors in `{{sourceLocale}}`, so this column is what every other one is translated FROM.',
          ],
          [
            'One column per target locale',
            'Headed with the locale CODE, not its name — the importer maps a column by its code, and a column headed `Turkish` maps to nothing and is silently dropped.',
          ],
        ],
      },
      {
        kind: 'note',
        tone: 'info',
        text: 'AN EMPTY CELL OFFERS NOTHING AND CHANGES NOTHING. It is not "clear this translation": the importer skips it and keeps whatever is already there. That is what makes it safe to send an agency a file with most cells blank, and it is why a translation is deleted in the panel rather than by blanking a cell in a spreadsheet.',
      },
      {
        kind: 'prose',
        text: `Every template carries these five example rows. They are marked twice — the key begins with \`${EXAMPLE_KEY_PREFIX}\` and the description begins with "${EXAMPLE_MARKER}" — because one mark is skipped past, and the key prefix is the one that survives a spreadsheet opened with the description column hidden. Delete or overwrite them before sending the file back.`,
      },
      exampleRows,
      {
        kind: 'note',
        tone: 'warn',
        text: 'The apostrophe rule applies INSIDE a plural and nowhere else. A string is ICU only if it starts with a construct like `{count, plural,` — in a plain string an apostrophe is an ordinary character and doubling it prints two of them.',
      },
      {
        kind: 'prose',
        text: 'The import preview names every one of these before anything is written: a placeholder the translation dropped, a plural missing a category the language needs, and an apostrophe that would stop a string rendering. Each imports with a warning rather than being refused — a file of two hundred rows is not rejected because three of them carry a French apostrophe.',
      },
    ],
  };
}

/* -------------------------------------------------------------------------- */
/* Flutter                                                                    */
/* -------------------------------------------------------------------------- */

const FLUTTER_SECTIONS: readonly Section[] = [
  {
    id: 'flutter-depend',
    title: 'Add the dependency',
    summary: 'A git dependency pinned to a tag, because the package is not on pub.dev.',
    verification: {
      level: 'tested-here',
      by: 'packages/shared/test/sdk-pin.test.ts — the tag exists, and the package tree at that tag is byte-identical to the one at HEAD',
    },
    blocks: [
      {
        kind: 'prose',
        text: 'Add these lines to `pubspec.yaml`, then run `flutter pub get`:',
      },
      {
        kind: 'code',
        lang: 'yaml',
        text: `dependencies:
  {{sdkPackage}}:
    git:
      url: {{sdkGitUrl}}
      ref: {{sdkRef}}
      path: {{sdkPath}}`,
      },
      {
        kind: 'prose',
        text: 'Pin the tag, never a branch. `pub get` resolves a branch ref at fetch time, so two machines cloning a day apart get different SDKs from the same `pubspec.yaml`, and CI gets a third.',
      },
    ],
  },
  {
    id: 'flutter-assets',
    title: 'Ship a bundle inside the app',
    summary:
      'The first launch has no cache and may have no network, so a copy travels in the binary.',
    verification: {
      level: 'described',
      why: 'the generator is a CLI with no test file of its own; what it produces is read by the package’s own tests, but the command itself is described',
    },
    blocks: [
      {
        kind: 'code',
        lang: 'bash',
        text: `dart run {{sdkPackage}}:fetch_bundled_assets \\
  --project-id {{projectId}} \\
  --base-url {{bundleBaseUrl}} \\
  --out assets/locapush`,
      },
      {
        kind: 'prose',
        text: 'It fetches the published manifest, verifies every locale file against the hash in it, writes the manifest LAST, and then prints the exact `pubspec.yaml` lines to paste — including the version directory, which changes with every publish.',
      },
      {
        kind: 'code',
        lang: 'yaml',
        text: `flutter:
  assets:
    - assets/locapush/
    - assets/locapush/<version>/`,
      },
      {
        kind: 'note',
        tone: 'info',
        text: 'Nothing published yet is not an error here — it is a 404 on the manifest, and the command says so. Ship the app with no bundled assets and the first launch simply has nothing to fall back to until an over-the-air bundle arrives.',
      },
    ],
  },
  {
    id: 'flutter-keys',
    title: 'Generate key constants',
    summary: 'A mistyped key is a screen reading `app.home.emtpy` in production, not a crash.',
    verification: {
      level: 'tested-here',
      by: 'packages/locapush_flutter/test/gen_keys_test.dart — 16 cases covering the three input shapes, identifier derivation and every refusal',
    },
    blocks: [
      {
        kind: 'code',
        lang: 'bash',
        text: `dart run {{sdkPackage}}:gen_keys \\
  --in assets/locapush/<version>/{{sourceLocale}}.json \\
  --out lib/l10n/locapush_keys.dart`,
      },
      {
        kind: 'prose',
        text: '`tr` takes a `String` and a missing key returns the key itself, so a typo never fails a build or a test — it ships. Generated constants turn that into a compile error. Put `gen_keys --check` in CI: it writes nothing and exits 1 when the generated file is out of date.',
      },
      {
        kind: 'note',
        tone: 'warn',
        text: 'Two constraints are cheaper to respect than to discover: `app.foo_bar` and `app.foo.bar` both generate `appFooBar` and the tool refuses the pair rather than picking a winner, and a key whose first segment starts with a digit has no legal Dart name.',
      },
    ],
  },
  {
    id: 'flutter-init',
    title: 'Initialise before runApp',
    summary: 'One await, four values, and the network is never on the critical path.',
    verification: {
      level: 'tested-here',
      by: 'packages/locapush_flutter/test/locapush_test.dart — 28 cases, including a first launch with no network and an app with neither root still starting',
    },
    apiRefs: ['Locapush', 'Locapush.init', 'Locapush.instance'],
    blocks: [
      {
        kind: 'code',
        lang: 'dart',
        text: `await Locapush.init(
  projectId: '{{projectId}}',
  bundleBaseUrl: '{{bundleBaseUrl}}',
  bundledAssetsPath: 'assets/locapush',
  fallbackLocale: '{{sourceLocale}}',
);`,
      },
      {
        kind: 'note',
        tone: 'warn',
        text: '`bundleBaseUrl` is the bucket ROOT. The SDK appends `bundles/{{projectId}}` itself, so passing the longer URL asks for that path twice and gets a 404 — a failure that reads like a permissions problem.',
      },
      {
        kind: 'prose',
        text: '`init` calls `WidgetsFlutterBinding.ensureInitialized()` itself and does NOT await the network: it loads whichever root is newer — the cached bundle or the one in the binary — and starts a refresh in the background. A new publish therefore appears on the next launch, not mid-session.',
      },
    ],
  },
  {
    id: 'flutter-use',
    title: 'Read strings, and follow the locale',
    summary: 'One call per string, ICU plurals included; direction comes from the bundle.',
    verification: {
      level: 'tested-here',
      by: 'packages/locapush_flutter/test/locapush_test.dart and source_and_locales_test.dart — fallback per key, a broken translation falling through, and direction taken from the manifest even where it contradicts the language',
    },
    apiRefs: [
      'Locapush.tr',
      'Locapush.textDirection',
      'Locapush.setLocale',
      'Locapush.availableLocales',
      'LocapushLocaleOption',
    ],
    blocks: [
      {
        kind: 'code',
        lang: 'dart',
        text: `Text(Locapush.instance.tr(Keys.appHomeTitle))
Text(Locapush.instance.tr(Keys.cartItems, args: {'count': 3}))

Directionality(
  textDirection: Locapush.instance.textDirection,
  child: child,
)`,
      },
      {
        kind: 'prose',
        text: '`tr` renders ICU plurals itself — there is no separate plural call and no `context.tr` extension. A message that cannot render falls back to the next fallback locale rather than showing ICU source or an error, and a key that resolves nowhere returns the key.',
      },
      {
        kind: 'note',
        tone: 'info',
        text: 'Nothing rebuilds the widget tree when the locale changes at runtime. `setLocale` loads the new locale and swaps what `tr` returns; the host decides how to rebuild. `availableLocales` comes from the manifest that is actually serving, so a locale published over the air is offerable the launch after it downloads, with no new binary.',
      },
    ],
  },
  {
    id: 'flutter-diagnose',
    title: 'Is the app really on an over-the-air bundle?',
    summary: 'Four getters answer it; nothing phones home, so this is the only way to know.',
    verification: {
      level: 'tested-here',
      by: 'packages/locapush_flutter/test/source_and_locales_test.dart — 16 cases over every root configuration, including a tie and a cache that cannot serve its files',
    },
    apiRefs: [
      'Locapush.describe',
      'Locapush.stringCount',
      'Locapush.source',
      'Locapush.version',
      'Locapush.pendingVersion',
      'Locapush.localeCode',
      'Locapush.resolvedChain',
      'LocapushBundleSource',
    ],
    blocks: [
      {
        kind: 'code',
        lang: 'dart',
        text: `debugPrint(Locapush.instance.describe());
// One line: project {{projectId}}, locale tr and the locales it falls back through
// (tr → {{sourceLocale}}), the root that loaded (cache), the version on screen (v12),
// 260 strings (tr 184, {{sourceLocale}} 260), and a pending v13 (applies on the next launch).`,
      },
      {
        kind: 'table',
        head: ['Value', 'What it tells you'],
        rows: [
          [
            '`source`',
            '`bundledAssets`, `cache` or `none` — reported from the root that loaded, never recomputed from version numbers',
          ],
          ['`version`', 'the bundle version on screen right now'],
          [
            '`pendingVersion`',
            'non-null when a newer bundle is downloaded and verified but not yet shown; it appears on the next launch',
          ],
          ['`resolvedChain`', 'the locale codes actually loaded, most specific first'],
          [
            '`stringCount`',
            'how many distinct keys `tr` can resolve — the UNION over every fallback locale, not one file’s length, because a target locale carries only what has been translated',
          ],
        ],
      },
      {
        kind: 'note',
        tone: 'info',
        text: 'The panel’s connection test checks OUR side — that the manifest is reachable, parses and hash-verifies. It cannot see your app, because your app does not report to us and should not start. This print is the app-side half.',
      },
    ],
  },
  {
    id: 'flutter-verify',
    title: 'Prove it works',
    summary: 'Three checks, each of which has caught a real failure.',
    verification: {
      level: 'described',
      why: 'these are steps for your app, not ours; the equivalents for the example app are in packages/locapush_flutter_example/test',
    },
    blocks: [
      {
        kind: 'steps',
        items: [
          'Publish from the panel, then do a REAL process restart of the app — not a hot restart and not an in-process simulation. The new copy appears on the launch after the download.',
          'Cold start with the network unreachable: the cached bundle must serve. Delete the cache and cold start again: the bundled assets must serve.',
          'Switch to an RTL locale and confirm the layout flips from `textDirection`, not from a hardcoded list of languages.',
        ],
      },
      {
        kind: 'note',
        tone: 'warn',
        text: 'In `flutter_test`, the default `HttpOverrides` answers every request with 400. An offline test that does not account for that is testing the harness, not your fallback.',
      },
    ],
  },
];

/* -------------------------------------------------------------------------- */
/* The wire contract — for every platform but Flutter                         */
/* -------------------------------------------------------------------------- */

const CONTRACT_SECTIONS: readonly Section[] = [
  {
    id: 'contract-shape',
    title: 'What you are implementing',
    summary: 'Fetch a manifest, compare one integer, download what changed, verify, cache.',
    verification: {
      level: 'tested-here',
      by: 'rules-tests/bundle-over-the-air.test.ts — the published bundle fetched over plain HTTP with no Firebase SDK at all, every manifest path resolved, every hash recomputed from the downloaded bytes',
    },
    blocks: [
      {
        kind: 'steps',
        items: [
          'GET the manifest. It is small and cached for 60 seconds.',
          'If `manifest.version` is not strictly greater than the version you are showing, stop. You are up to date.',
          'For each locale in your fallback order, GET the file at `locales[code].path`, resolved against the bundle root.',
          'Hash each downloaded body and compare with `locales[code].hash`. A mismatch rejects the WHOLE update; nothing is written.',
          'Write the locale files, then your own index, then the manifest LAST. A run that dies halfway must leave the previous bundle intact.',
        ],
      },
      {
        kind: 'prose',
        text: 'The Dart implementation of exactly this is 1,414 lines of `lib/` (measured), but most of that is a carry-forward optimisation, version pruning, ICU rendering and locale-code normalisation. A minimum client that fetches, verifies, caches and reads is roughly 200 lines — that figure is an estimate, not a measurement.',
      },
    ],
  },
  {
    id: 'contract-urls',
    title: 'The two URLs',
    summary: 'Real slashes, no percent-encoding, no query string.',
    verification: {
      level: 'tested-here',
      by: 'packages/locapush_flutter/test/wire_test.dart — including trailing-slash tolerance on the base URL',
    },
    apiRefs: ['manifestUri', 'localeBundleUri', 'manifestObjectName'],
    blocks: [
      {
        kind: 'code',
        lang: 'text',
        text: `manifest     {{bundleBaseUrl}}/bundles/{{projectId}}/manifest.json
locale file  {{bundleBaseUrl}}/bundles/{{projectId}}/<version>/<locale>.json`,
      },
      {
        kind: 'prose',
        text: 'Always build the locale URL by joining the `path` from its manifest entry, never by reconstructing the version number yourself. The bundle base URL is the bucket root and nothing more.',
      },
      {
        kind: 'note',
        tone: 'warn',
        text: 'Do NOT use the Firebase Storage download endpoint (`/v0/b/{bucket}/o/{percent-encoded}`). It percent-encodes the whole object path into one segment, no CDN fronts it naturally, and it is not the surface these objects are public on — public read here comes from an IAM binding, not from storage rules.',
      },
    ],
  },
  {
    id: 'contract-manifest',
    title: 'The manifest',
    summary: 'The only mutable object in a bundle, and the only thing you poll.',
    verification: {
      level: 'tested-here',
      by: 'packages/locapush_flutter/test/wire_test.dart — every published field read, and every field an update depends on refused when absent',
    },
    apiRefs: ['LocapushBundleManifest', 'LocapushManifestLocaleEntry'],
    blocks: [
      {
        kind: 'code',
        lang: 'json',
        text: `{
  "version": 12,
  "publishedAt": "2026-09-14T10:00:00Z",
  "sourceLocale": "{{sourceLocale}}",
  "locales": {
    "{{sourceLocale}}": { "path": "12/{{sourceLocale}}.json", "hash": "5e61837c", "bytes": 1841, "dir": "ltr" },
    "ar": { "path": "12/ar.json", "hash": "b0c41d2e", "bytes": 2013, "dir": "rtl" }
  }
}`,
      },
      {
        kind: 'table',
        head: ['Field', 'Required', 'Note'],
        rows: [
          ['`version`', 'yes', 'an integer; refuse a manifest whose version is not one'],
          ['`sourceLocale`', 'yes', 'non-empty; it is also the last fallback for every locale'],
          [
            '`locales`',
            'yes',
            'code to entry; the source locale is published like any other locale',
          ],
          ['`publishedAt`', 'no', 'ISO 8601 UTC; informational'],
          ['`locales[].path`', 'yes', 'version-relative, e.g. `12/ar.json`'],
          [
            '`locales[].hash`',
            'yes',
            'see below; a locale without one cannot be verified and must not be applied',
          ],
          ['`locales[].bytes`', 'no', 'UTF-8 byte length; useful for a progress figure'],
          ['`locales[].dir`', 'no', '`rtl` or anything else, which means `ltr`'],
        ],
      },
      {
        kind: 'note',
        tone: 'info',
        text: 'Direction rides on the manifest entry, not on a language list in your app. A locale can be published `ltr` or `rtl` deliberately, and a client that looked it up separately would eventually disagree with what shipped.',
      },
    ],
  },
  {
    id: 'contract-locale-file',
    title: 'A locale file',
    summary: 'Three fields, and deliberately no version inside.',
    verification: {
      level: 'tested-here',
      by: 'packages/locapush_flutter/test/wire_test.dart and updater_test.dart — including the pin that identical strings hash identically at every version',
    },
    apiRefs: ['LocapushLocaleBundle'],
    blocks: [
      {
        kind: 'code',
        lang: 'json',
        text: `{"locale":"ar","dir":"rtl","strings":{"app.home.title":"اليوم"}}`,
      },
      {
        kind: 'prose',
        text: 'The body carries NO version, and that is load-bearing rather than an omission. It is what makes the manifest hash a content hash: a locale nobody touched hashes the same at v12 and v13, so a client can carry the bytes it already has forward instead of re-downloading 55 files after a one-string publish.',
      },
      {
        kind: 'note',
        tone: 'warn',
        text: 'A key with no translation is OMITTED from the file, never written as `""`. Your renderer must fall back to the next fallback locale for a missing key — an empty string on screen is the failure this rule exists to prevent.',
      },
      {
        kind: 'prose',
        text: 'Drop any value in `strings` that is not a string rather than coercing it, and ignore unknown fields at both levels: a future publisher may add one, and refusing it would strand every old client.',
      },
    ],
  },
  {
    id: 'contract-version-hash',
    title: 'Version and hash semantics',
    summary: 'Strictly newer only, and the hash is truncated on purpose.',
    verification: {
      level: 'tested-here',
      by: 'packages/locapush_flutter/test/wire_test.dart and updater_test.dart — a bad hash rejects the whole update and leaves the prior bundle byte-identical',
    },
    apiRefs: ['bundleHash', 'hashMatches', 'bundleHashLength'],
    blocks: [
      {
        kind: 'table',
        head: ['Rule', 'Exactly'],
        rows: [
          [
            'Apply when',
            '`manifest.version > versionYouAreShowing`. Equal is not newer; older is not a rollback',
          ],
          [
            'A rollback',
            'arrives as a NEW, higher version whose contents are an old release copied forward — never as a version going backwards',
          ],
          ['Hash', 'SHA-256 of the raw downloaded bytes, hex, truncated to the FIRST 8 characters'],
          [
            'Compare',
            'case-insensitively, and refuse an expected hash that is not 8 characters long',
          ],
          ['Expected value', '`manifest.locales[code].hash`, and nowhere else'],
        ],
      },
      {
        kind: 'note',
        tone: 'warn',
        text: 'Hash the bytes as they arrived. Decoding to a string and re-encoding it will eventually disagree with the publisher on non-ASCII content, and the failure looks like a corrupt download.',
      },
      {
        kind: 'prose',
        text: 'Verify on every read, not only after a download. A cached file damaged on disk must be skipped so reading falls through to the next fallback locale, rather than rendering whatever the bytes decoded to.',
      },
    ],
  },
  {
    id: 'contract-cache',
    title: 'Cache, bundled assets, and which one wins',
    summary: 'Two roots, one rule, and a write order that survives being killed.',
    verification: {
      level: 'tested-here',
      by: 'packages/locapush_flutter/test/updater_test.dart and directory_bundle_root_test.dart — 24 and 6 cases, including an update surviving to the next launch with the network gone',
    },
    apiRefs: ['LocapushBundleRoot', 'LocapushMutableBundleRoot', 'LocapushAssetBundleRoot'],
    blocks: [
      {
        kind: 'steps',
        items: [
          'Read the manifest of both roots — the cache and the copy shipped in the binary — and serve whichever version is higher. A tie favours the bundled assets: after a store update the binary is the fresher thing.',
          'Write an update in this order: every locale file, then your index of what you hold, then the manifest LAST, then delete older version directories.',
          'Store the cache where the operating system will not evict it. On iOS that means Application Support, not Caches.',
        ],
      },
      {
        kind: 'prose',
        text: 'The manifest is written last because it is the commit: a run killed at any earlier point leaves a manifest naming the previous version, and every file that manifest names is still present. Replace root-level objects atomically — write a temporary file and rename over.',
      },
      {
        kind: 'note',
        tone: 'info',
        text: 'Cache-Control is set for you: the manifest is `public, max-age=60` and a versioned locale file is `public, max-age=31536000, immutable`. A locale file at a given version never changes, which is what makes that safe.',
      },
    ],
  },
  {
    id: 'contract-failure',
    title: 'Failure',
    summary: 'Never fatal, never partial, and two different answers.',
    verification: {
      level: 'tested-here',
      by: 'packages/locapush_flutter/test/updater_test.dart — a throwing client writes nothing, a never-published project is unreachable rather than an error, and a mid-update 404 leaves the old bundle',
    },
    apiRefs: ['LocapushRefreshOutcome', 'LocapushRefreshResult'],
    blocks: [
      {
        kind: 'table',
        head: ['Situation', 'Answer'],
        rows: [
          [
            'Transport error, or any non-2xx on the manifest',
            'unreachable — try again later, change nothing',
          ],
          [
            'Manifest parses but is not a manifest',
            'rejected — this is a publisher problem, not a network one',
          ],
          ['Any locale file fails its hash', 'rejected, and the WHOLE update is abandoned'],
          [
            'Nothing published for this project yet',
            'a 404 on the manifest. Unreachable, not an error to show a user',
          ],
        ],
      },
      {
        kind: 'prose',
        text: 'Nothing is written until every byte of an update verifies, so a failure at any point leaves the previous bundle exactly as it was. Startup must never await the network: load what you have, refresh in the background.',
      },
    ],
  },
  {
    id: 'contract-icu',
    title: 'The ICU subset a renderer must support',
    summary: 'Three constructs, and two traps that are measured rather than theoretical.',
    verification: {
      level: 'tested-here',
      by: 'packages/locapush_flutter/test/icu_test.dart — 20 cases including plural selection for en, tr, ru, pl and ar',
    },
    blocks: [
      {
        kind: 'prose',
        text: 'A string is an ICU message when it STARTS with `{arg, plural,`, `{arg, select,` or `{arg, selectordinal,` — leading whitespace tolerated. Anything else is plain text with `{name}` placeholder substitution. That test is positional on purpose: `Format: {first, last}` is not ICU, and treating it as ICU is a rendering failure.',
      },
      {
        kind: 'code',
        lang: 'text',
        text: `{count, plural, one {# item} other {# items}}
Hello, {name}.`,
      },
      {
        kind: 'note',
        tone: 'warn',
        text: 'A lone apostrophe before `{` or `}` opens an ICU quote and the message does not render at all: write `l’’{name}` with two. This bites translations more than source strings, and a broken source string breaks every locale that falls back to it.',
      },
      {
        kind: 'note',
        tone: 'warn',
        text: 'A bare `#` outside a plural throws in most ICU implementations. `Issue #42` must be routed away from the ICU path — which the rule above already does, because it does not start with a construct.',
      },
      {
        kind: 'prose',
        text: 'Plural categories are the locale’s, not English’s: Arabic has six, Polish diverges from Russian at 21. Use a real CLDR implementation rather than an `if (n == 1)`. Rendering must fail SOFT — fall back to the next fallback locale, and show the key rather than ICU source if nothing renders.',
      },
    ],
  },
];

/* -------------------------------------------------------------------------- */

const TEMPLATE_SECTION = templateFormatSection();
const CONTRACT_PLUS_TEMPLATE: readonly Section[] = [...CONTRACT_SECTIONS, TEMPLATE_SECTION];

const NO_SDK_INTRO =
  'There is no official SDK for this platform yet. What follows is the wire contract our SDKs read and the publisher writes — specified precisely enough to implement against, and the same contract our own client is held to by tests. Where a rule says "must", a client that breaks it will disagree with what the panel shows.';

export const PLATFORMS: readonly PlatformDoc[] = [
  {
    id: 'flutter',
    name: 'Flutter',
    sdk: '`{{sdkPackage}}`, pinned at `{{sdkRef}}`',
    intro:
      'The `{{sdkPackage}}` package reads published bundles, caches them on the device and answers `tr`.',
    sections: [...FLUTTER_SECTIONS, TEMPLATE_SECTION],
  },
  // The translation file is the same file on every platform: it is how strings get INTO Locapush,
  // and has nothing to do with how an app reads them back out.
  {
    id: 'ios',
    name: 'iOS',
    sdk: '`LocapushKit`, a Swift package in {{sdkGitUrl}}',
    intro:
      'The Swift package `LocapushKit` reads published bundles, caches them on the device and answers `string` and `plural`. Its setup guide is the README in `packages/locapush_swift` of {{sdkGitUrl}}. What follows is the wire contract underneath it, for a client of your own.',
    sections: CONTRACT_PLUS_TEMPLATE,
  },
  {
    id: 'android',
    name: 'Android',
    intro: NO_SDK_INTRO,
    sections: CONTRACT_PLUS_TEMPLATE,
  },
  {
    id: 'react_native',
    name: 'React Native',
    intro: NO_SDK_INTRO,
    sections: CONTRACT_PLUS_TEMPLATE,
  },
];

export function platformDoc(id: string): PlatformDoc {
  // A project whose platform is not in the list still gets a page: the wire contract is true for
  // every platform, and an empty screen would be the least useful possible answer.
  return PLATFORMS.find((platform) => platform.id === id) ?? PLATFORMS[2]!;
}
