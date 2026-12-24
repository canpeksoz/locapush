/**
 * The dependency pin the panel prints must serve the code the docs describe.
 *
 * WHAT THIS IS FOR. Three surfaces print `ref: sdk-v0.1.1` — the Settings snippet, the integration
 * docs and the generated setup prompt — and all three read it from `SDK_GIT_REF`. That makes them
 * agree with each other. It does not make any of them agree with the REPOSITORY, and that is the
 * failure worth catching: a tag that does not exist sends `flutter pub get` to a ref it cannot
 * resolve, and a tag that exists but predates the package's current source hands a developer an
 * older SDK than the one these docs were written from. The second is the quiet one.
 *
 * SO THE ASSERTION IS A TREE COMPARISON, not a version string. `git rev-parse
 * <tag>:packages/locapush_flutter` is the SHA-1 of that directory's tree at the tag; the same command at
 * HEAD is the tree at the last commit. Not equal means somebody changed the package without cutting
 * a tag, and every doc naming the old tag is describing code nobody will get.
 *
 * AND "AT HEAD" IS NOT "ON DISK", which is a hole this file had and no longer does. Measured
 * 2026-09-14, while making exactly the change this test exists to catch: the package was edited —
 * two library files, the README, the pubspec — and this suite stayed GREEN, because the edits were
 * uncommitted and `HEAD:packages/locapush_flutter` still named the old tree. The failure would have
 * appeared one commit later, after the moment somebody was looking. An uncommitted change inside
 * the package is itself the drift: while it exists, the pin every doc prints serves code that is
 * not what is in front of you. So `git status` on that directory must be clean too, and it is
 * asserted separately so the failure says which of the two things is wrong.
 *
 * WHAT IT DELIBERATELY DOES NOT ASSERT YET: that `pubspec.yaml`'s `version:` matches the tag's
 * suffix. Measured 2026-09-14 — the package declares `0.1.0` while the tag everything pins is
 * `sdk-v0.1.1`, because the tag was cut for an `icu.dart` fix and the version was never bumped.
 * Correcting that means editing a file inside `packages/locapush_flutter`, which by construction breaks
 * the tree comparison above until a new tag exists — so it belongs to the round that cuts one, and
 * this comment is here so its absence reads as scheduled rather than forgotten.
 *
 * IT ANNOUNCES A SKIP RATHER THAN PASSING QUIETLY. A shallow clone, or a checkout fetched without
 * tags, cannot answer these questions at all. A test that silently passed there would be at its
 * most useless exactly where drift is most likely.
 *
 * AND THE SKIP IS NARROW, which is the correction that matters. The first version of this file
 * skipped whenever `SDK_GIT_REF` could not be resolved — which meant the single most important
 * defect it could ever find, a printed tag that does not exist, came out as a green skip. The gate
 * is now "does this checkout have any tags at all": if it does, a missing `SDK_GIT_REF` is a
 * FAILURE, because a repository that knows about tags and not about this one is telling the truth.
 */

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  SDK_GIT_REF,
  SDK_GIT_TRANSPORTS,
  SDK_GIT_URL,
  SDK_PACKAGE_NAME,
  SDK_PACKAGE_PATH,
} from '../src/sdk';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

/** `git` output, or `undefined` when the command fails for any reason. */
function git(...args: string[]): string | undefined {
  try {
    return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: 'pipe' }).trim();
  } catch {
    return undefined;
  }
}

/** The SHA-1 of the SDK package's tree at a revision, or `undefined` if the revision is unknown. */
function packageTreeAt(revision: string): string | undefined {
  return git('rev-parse', `${revision}:${SDK_PACKAGE_PATH}`);
}

const hasGit = git('rev-parse', '--git-dir') !== undefined;
/** Tags of ANY kind. Their absence is an environment fact; the absence of ours is a defect. */
const hasAnyTag = hasGit && (git('tag', '--list') ?? '') !== '';
const unanswerable = !hasGit || !hasAnyTag;

if (unanswerable) {
  process.stderr.write(
    `\n!!! SDK PIN NOT VERIFIED, NOTHING WAS CHECKED: ${
      hasGit ? `no tags in the checkout at ${REPO_ROOT}` : `no git repository at ${REPO_ROOT}`
    } — run \`git fetch --tags\`. The tag this panel tells apps to pin was compared with ` +
      'nothing.\n\n',
  );
}

describe.skipIf(unanswerable)('the SDK pin the panel prints', () => {
  it('names a tag that exists in this repository', () => {
    // NOT a skip condition: a checkout that has tags and not this one is answering the question,
    // and the answer is that every app told to pin it gets a resolver error.
    expect(
      git('rev-parse', '--verify', `${SDK_GIT_REF}^{commit}`),
      `${SDK_GIT_REF} is not a tag in this repository, and three surfaces print it as one`,
    ).toMatch(/^[0-9a-f]{40}$/);
  });

  it('has no uncommitted changes, because a pin cannot serve an uncommitted file', () => {
    const dirty = git('status', '--porcelain', '--', SDK_PACKAGE_PATH);
    expect(
      dirty,
      `${SDK_PACKAGE_PATH} has uncommitted changes, so ${SDK_GIT_REF} does not serve what is in ` +
        `this working copy:\n${dirty ?? ''}\nCommit them, and cut a new tag if the package's ` +
        'behaviour changed.',
    ).toBe('');
  });

  it('serves the package exactly as it is at HEAD', () => {
    const tagged = packageTreeAt(SDK_GIT_REF);
    const head = packageTreeAt('HEAD');
    expect(tagged, `could not read ${SDK_PACKAGE_PATH} at ${SDK_GIT_REF}`).toMatch(
      /^[0-9a-f]{40}$/,
    );

    // The count-before-value control in its own shape: a tree that could not be read is a failure
    // here rather than an `undefined === undefined` that passes.
    expect(head, `could not read ${SDK_PACKAGE_PATH} at HEAD`).toMatch(/^[0-9a-f]{40}$/);
    expect(
      tagged,
      `${SDK_GIT_REF} serves a different ${SDK_PACKAGE_PATH} than HEAD does. Either cut a new tag ` +
        'and point SDK_GIT_REF at it, or revert the package change — until then every app that ' +
        'follows the printed pin gets different code from the one these docs describe.',
    ).toBe(head);
  });

  it('is a tag and not a branch, because pub resolves a branch at fetch time', () => {
    const branches = git('branch', '--list', SDK_GIT_REF);
    expect(branches).toBe('');
    expect(git('tag', '--list', SDK_GIT_REF)).toBe(SDK_GIT_REF);
  });

  it('describes a package that is really at that path, under that name', () => {
    // The pin is three values and all three have to be true together: a correct tag pointing at a
    // path with no package in it fails `pub get` just as hard as a missing tag.
    const pubspec = git('show', `${SDK_GIT_REF}:${SDK_PACKAGE_PATH}/pubspec.yaml`);
    expect(pubspec, `no pubspec.yaml at ${SDK_PACKAGE_PATH} in ${SDK_GIT_REF}`).toBeDefined();
    expect(pubspec).toContain(`name: ${SDK_PACKAGE_NAME}`);
    // Not on pub.dev, which is why the dependency is a git one at all.
    expect(pubspec).toContain('publish_to: none');
  });

  /*
   * THE TRANSPORT ASSERTION, added 2026-09-14, and the reason it exists is a hole in the test
   * BELOW it.
   *
   * That one compares only the name, deliberately: a checkout's remote may be HTTPS while the docs
   * print SSH, and holding them equal would fail for a difference that does not matter. That
   * scope note was right — and it rested on something else measuring the transport, which was never
   * written. So for three weeks the panel printed `git@github.com:…` as the one line a developer
   * copies, on a machine with no `~/.ssh` directory at all, and nothing anywhere could notice.
   *
   * What an instrument declares out of scope has to be in something else's scope, or it is not out
   * of scope — it is unmeasured. This is that something else.
   */
  it('prints a transport we have actually resolved, not merely a well-formed URL', () => {
    // A LIST, not a pattern. `https://github.com/someone-else/tms.git` matches every regex worth
    // writing and clones the wrong SDK; the question is "is this one of the two addresses we have
    // resolved", and only an enumeration asks that.
    expect(SDK_GIT_TRANSPORTS).toContain(SDK_GIT_URL);
    expect(SDK_GIT_TRANSPORTS.length).toBe(2);

    // Both forms name the same repository, so the choice between them is about keys and never about
    // which code arrives.
    const repoOf = (url: string): string | undefined =>
      /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(url)?.[1];
    const repos = new Set(SDK_GIT_TRANSPORTS.map(repoOf));
    expect(
      repos.size,
      `the two transports name different repositories: ${[...repos].join(', ')}`,
    ).toBe(1);
    expect([...repos][0]).toBeDefined();
  });

  /*
   * ASKED WHERE IT HAS AN ANSWER (2026-12-24). Apps install the SDKs from the repository on GitHub. A
   * copy whose origin is somewhere else is not that repository, so the question is not about it. (The
   * maintainers' own is one: what writes the GitHub copy from it compares the package with the tag.)
   * A fork keeps the name and not the owner, so the name is what is compared.
   */
  it('points at this repository', (context) => {
    const remote = git('remote', 'get-url', 'origin') ?? '';
    const nameOf = (url: string) => /github\.com[:/][^/]+\/([^/]+?)(?:\.git)?$/.exec(url)?.[1];
    const name = nameOf(remote);
    context.skip(name === undefined, `origin is not a GitHub repository: ${remote}`);
    expect(nameOf(SDK_GIT_URL)).toBe(name);
  });
});
