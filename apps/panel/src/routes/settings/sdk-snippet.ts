/**
 * The SDK-setup snippet of artboard `1f`, corrected to the API that was actually
 * agreed — and, on 2026-09-14, to two values that could not work in a real app.
 *
 * WHAT THE ARTBOARD SHOWS AND WHY IT IS NOT THE CONTRACT (conflict report A7,
 * settled 2026-09-10). Three of its four lines are wrong for this system:
 *
 *   - `loop_tms` is the mock brand of the design's example project. The decided
 *     package name is `locapush_flutter`.
 *   - `^1.4.0` is a version of a package that does not exist. `publish_to: none`
 *     in the package's own pubspec means there is no pub.dev copy, and printing
 *     a caret constraint would hand somebody a `pubspec.yaml` that fails
 *     `flutter pub get` with a resolver error rather than a useful message.
 *   - `https://ota.looptms.dev` is a CDN domain nobody has bought. A7 says the
 *     snippet shows the real bucket URL until one exists.
 *
 * TWO CORRECTIONS MADE ON 2026-09-14, both of which shipped in the live panel and
 * both of which produced a snippet nobody could use:
 *
 *   - **The bucket.** This module built the URL from the Firebase web config's
 *     `storageBucket`, which is the DEFAULT bucket — private by design. Measured
 *     unauthenticated that day, the URL it printed answered `404 NoSuchBucket`;
 *     the real one answers `404 NoSuchKey`, the difference between "wrong
 *     address" and "nothing published there yet". The value now comes from
 *     `DEFAULT_BUNDLE_BASE_URL` in `@locapush/shared`, which a test holds to
 *     `functions/.env.__FIREBASE_PROJECT_ID__` — the file the publisher actually reads.
 *   - **The dependency.** `path: packages/locapush_flutter` resolves only inside this
 *     monorepo. A consuming app is a different repository; it needs the git
 *     dependency in `@locapush/shared`'s SDK constants, pinned to a tag.
 *
 * And one substantive difference: `Locapush.init` takes `projectId`, `bundleBaseUrl`
 * and `bundledAssetsPath` as required and `fallbackLocale` as optional. The
 * artboard omits `bundledAssetsPath`, which is what makes the very first launch
 * work with no network; the build document omitted `fallbackLocale`, which is
 * the only way the SDK knows the source locale before the first manifest
 * arrives. Both earn their place, so both are here.
 *
 * THE SNIPPET IS SPANS, NOT A STRING WITH A HIGHLIGHTER OVER IT. The card paints
 * comments grey and strings green, and the `Copy` button has to put the exact
 * same characters on the clipboard. Building the text and the colouring from one
 * array is what makes "what you copied is what you saw" true by construction
 * instead of by two functions agreeing.
 */

import {
  DEFAULT_BUNDLE_BASE_URL,
  SDK_GIT_REF,
  SDK_GIT_URL,
  SDK_PACKAGE_NAME,
  SDK_PACKAGE_PATH,
} from '@locapush/shared';

/** One coloured run inside a line. `tone` absent means the code's own colour. */
export interface SnippetSpan {
  readonly text: string;
  readonly tone?: 'comment' | 'string';
}

/** A line of the snippet; an empty array is a blank line. */
export type SnippetLine = readonly SnippetSpan[];

export interface SdkSnippetInput {
  projectId: string;
  /** The project's source locale, which is what `fallbackLocale` has to be. */
  sourceLocale: string;
}

/** The snippet, line by line. */
export function sdkSnippetLines(input: SdkSnippetInput): SnippetLine[] {
  const string = (value: string): SnippetSpan => ({ text: `'${value}'`, tone: 'string' });
  return [
    [{ text: '# pubspec.yaml', tone: 'comment' }],
    [{ text: 'dependencies:' }],
    [{ text: `  ${SDK_PACKAGE_NAME}:` }],
    [{ text: '    git:' }],
    [{ text: `      url: ${SDK_GIT_URL}` }],
    // The tag, never a branch: `pub get` resolves a branch at fetch time, so two
    // machines cloning a day apart get different SDKs from one pubspec.yaml.
    [{ text: `      ref: ${SDK_GIT_REF}` }],
    [{ text: `      path: ${SDK_PACKAGE_PATH}` }],
    [],
    [{ text: '// main.dart', tone: 'comment' }],
    [{ text: 'await Locapush.init(' }],
    [{ text: '  projectId: ' }, string(input.projectId), { text: ',' }],
    // The bucket ROOT. The SDK appends `bundles/{projectId}` itself, so a base
    // URL that already carries it asks for that path twice and gets a 404.
    [{ text: '  bundleBaseUrl: ' }, string(DEFAULT_BUNDLE_BASE_URL), { text: ',' }],
    // A path inside the host app's own asset bundle, not something this project
    // knows, so it is shown as the conventional location for someone to change.
    [{ text: '  bundledAssetsPath: ' }, string('assets/locapush'), { text: ',' }],
    [{ text: '  fallbackLocale: ' }, string(input.sourceLocale), { text: ',' }],
    [{ text: ');' }],
  ];
}

/** Exactly the characters the code block renders, for the clipboard. */
export function snippetText(lines: readonly SnippetLine[]): string {
  return lines.map((line) => line.map((span) => span.text).join('')).join('\n');
}
