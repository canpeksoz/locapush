/**
 * How a consuming app depends on the Flutter SDK.
 *
 * WHY THIS IS A SHARED CONSTANT AND NOT A STRING IN THE PANEL. The panel prints a dependency
 * snippet, the integration docs print the same one, and a generated setup prompt hands it to
 * someone's coding agent. Three renderings of one fact: the first time they disagree, one of them
 * sends a developer to a ref that does not exist, and nothing would have noticed.
 *
 * WHAT WAS PRINTED BEFORE, and why it could never work: `path: packages/locapush_flutter`. That resolves
 * only inside this monorepo. A real app is a different repository and needs a git dependency —
 * which is what `docs/m5a-prompt.md` has said, correctly, since it was written.
 *
 * THE PIN IS A TAG, NEVER A BRANCH. `pub get` resolves a branch ref at fetch time, so two machines
 * cloning a day apart get different SDKs with the same `pubspec.yaml`, and CI gets a third. A tag
 * is a fixed commit.
 *
 * THE REPOSITORY IS PUBLIC, so the dependency needs no credential, on a developer machine or in CI.
 * `publish_to: none` in the package's own pubspec means there is no pub.dev copy.
 *
 * `packages/shared/test/sdk-pin.test.ts` holds these to the repository: the tag must exist, and the
 * `packages/locapush_flutter` tree at that tag must be byte-identical to the one at HEAD. A pin that
 * serves different code from the one the docs describe is the same failure as a stale record.
 */

import { SDK_REPOSITORY } from './deployment';

/** The package name, as `pubspec.yaml` declares it and as `import 'package:…'` spells it. */
export const SDK_PACKAGE_NAME = 'locapush_flutter';

/**
 * HTTPS, because it reads a public repository without a key; SSH needs one even for that.
 *
 * ONE FORM IS PRINTED, NOT TWO. The product owner's ruling, 2026-09-14: a copy-paste snippet exists
 * to be used rather than chosen from, and printing both transports would hand the reader a decision
 * they have no way to make.
 *
 * {@link SDK_GIT_TRANSPORTS} is what stops a third spelling: the pin test requires this value to be
 * one of the two known forms of THIS repository, so a fork, a typo or a personal remote fails rather
 * than shipping.
 */
export const SDK_GIT_URL: string = SDK_REPOSITORY.https;

/**
 * The two spellings of this repository, and the only values {@link SDK_GIT_URL} may hold.
 *
 * WHY A LIST AND NOT A REGEX. The question the pin test asks is not "does this look like a git
 * URL"; it is "is this one of the two addresses we have actually resolved". A pattern would accept
 * `https://github.com/someone-else/tms.git`, which is precisely the failure — a snippet that sends
 * a developer to a repository that is not ours resolves, clones, and builds the wrong SDK.
 */
export const SDK_GIT_TRANSPORTS: readonly string[] = [SDK_REPOSITORY.https, SDK_REPOSITORY.ssh];

/** The tag a consuming app pins. Moving it is a release, not an edit. */
export const SDK_GIT_REF = 'sdk-v0.3.1';

/** Where the package sits inside the monorepo; `pub` needs it because the repo root is not a package. */
export const SDK_PACKAGE_PATH = 'packages/locapush_flutter';
