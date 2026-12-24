/**
 * After a failed publish or rollback: did it land, or did it not?
 *
 * WHY THIS EXISTS. The failure message used to end "It may have landed anyway — reload this screen
 * and check the release history before trying again." That sentence is honest about the uncertainty
 * and useless about the answer: it hands a question the panel can answer to the one person who
 * cannot answer it. On 2026-09-15 a publish failed on a 428-key project and the caution was all the
 * user got; the answer — nothing landed, the bucket held zero objects — took one unauthenticated
 * GET to establish.
 *
 * WHY FIRESTORE ALONE CANNOT ANSWER IT, and this is the whole reason the check asks the bucket.
 * `publish.ts` writes in three steps: locale files, then the manifest, then the release document
 * and `publishedVersion`. Its header states the accepted cost of that order — a run that dies
 * AFTER step 2 leaves the apps holding a release the panel knows nothing about. In exactly that
 * case `publishedVersion` still names the old version, the release history has no row, and a panel
 * that trusted Firestore would report "nothing landed" about a version already on every device.
 * The manifest is what the apps read, so the manifest is what gets asked.
 *
 * `checkServing` is that question, already built and already deployed: it fetches the public
 * manifest server-side with no credentials. It runs server-side because the bundles bucket sends no
 * `Access-Control-Allow-Origin`, so a browser fetch of the same URL is blocked by CORS while
 * everything is in fact correct.
 *
 * WHAT IT REFUSES TO SAY. Every branch below either names a version or says it does not know. The
 * negative control (`controlOk`) is honoured rather than skipped: when a bucket that cannot exist
 * fails to answer `NoSuchBucket`, this check cannot tell a wrong bucket from an unpublished
 * project, and an answer derived from it would be a guess wearing a number.
 */

import type { ServingReport } from '@locapush/shared';

export type LandingVerdict =
  /** The manifest names the version the panel already had. Nothing was published. */
  | { kind: 'nothing-landed'; liveVersion: number }
  /** No manifest at all, and the panel never had a version either. Nothing was ever published. */
  | { kind: 'never-published' }
  /**
   * The apps are serving a version the panel's record does not have.
   *
   * The publish reached step 2 and died before step 3 — or an earlier one did. Either way the
   * action is the same and the finding is the bigger one: the release history is missing a row for
   * a version that is live.
   */
  | { kind: 'landed-unrecorded'; liveVersion: number }
  /** The record is AHEAD of the apps: Firestore names a version the manifest does not. */
  | { kind: 'record-ahead'; liveVersion: number; recordedVersion: number }
  /** The record names a version and the bucket serves nothing at all. */
  | { kind: 'serving-nothing'; recordedVersion: number }
  /** The check could not establish anything, and says which part failed. */
  | { kind: 'unknown'; why: string };

export interface LandingCheckInput {
  /**
   * `ProjectDoc.publishedVersion` as the screen held it BEFORE the attempt.
   *
   * Before, not after: a failed mutation invalidates nothing, so this is still the pre-attempt
   * value — which is exactly the number the live manifest has to be compared against.
   */
  recordedVersion: number;
  /** What `checkServing` answered, or `undefined` when the call itself failed. */
  report: ServingReport | undefined;
  /** Why the call failed, when it did. */
  callFailure?: string;
}

export function verifyLanding(input: LandingCheckInput): LandingVerdict {
  const { recordedVersion, report } = input;

  if (report === undefined) {
    return {
      kind: 'unknown',
      why:
        input.callFailure ??
        'the serving check could not be reached, so the live manifest was never read',
    };
  }

  // THE CONTROL FIRST, because everything under it is read through it. A bucket that cannot exist
  // must answer `NoSuchBucket`; when it does not, a 404 on the real manifest proves nothing.
  if (!report.controlOk) {
    return {
      kind: 'unknown',
      why: 'the serving check’s negative control did not answer as it must, so a missing manifest cannot be told apart from a wrong bucket',
    };
  }

  if (report.state === 'problem') {
    return {
      kind: 'unknown',
      why:
        report.problems.length === 0
          ? 'the serving check reported a problem it did not name'
          : `the bundle URL answered with a problem: ${report.problems.map((p) => p.kind).join(', ')}`,
    };
  }

  if (report.state === 'not-published') {
    return recordedVersion === 0
      ? { kind: 'never-published' }
      : { kind: 'serving-nothing', recordedVersion };
  }

  const liveVersion = report.version;
  if (liveVersion === undefined) {
    return {
      kind: 'unknown',
      why: 'the manifest was served but carried no version, so nothing can be compared',
    };
  }

  if (liveVersion === recordedVersion) return { kind: 'nothing-landed', liveVersion };
  if (liveVersion > recordedVersion) return { kind: 'landed-unrecorded', liveVersion };
  return { kind: 'record-ahead', liveVersion, recordedVersion };
}

/** The sentence for each verdict. Separate from the verdict so the wording is testable alone. */
export function describeLanding(verdict: LandingVerdict): string {
  switch (verdict.kind) {
    case 'never-published':
      return 'Nothing landed: this project has never published, and the bundle URL still serves no manifest. The draft is untouched and it is safe to try again.';
    case 'nothing-landed':
      return `Nothing landed: the apps are still being served v${String(verdict.liveVersion)}, which is what they had before. The draft is untouched and it is safe to try again.`;
    case 'landed-unrecorded':
      // The step-2/step-3 hole, named rather than smoothed over. Retrying would publish a SECOND
      // version of content the apps already have, so the instruction is the opposite of "retry".
      return `It DID land. The apps are being served v${String(verdict.liveVersion)}, but this panel has no release record for it — the publish wrote the bundle and then failed before recording it. Do not publish again to "fix" this: the content is live. Reload this screen, and report v${String(verdict.liveVersion)} as a release missing from the history.`;
    case 'record-ahead':
      return `The apps are being served v${String(verdict.liveVersion)} while this project's record says v${String(verdict.recordedVersion)}. Nothing landed just now, but those two disagreeing is its own problem and is worth reporting before publishing again.`;
    case 'serving-nothing':
      return `The bundle URL serves no manifest at all, while this project's record says v${String(verdict.recordedVersion)} is published. Nothing landed just now, and the apps have nothing to fetch — report this before publishing again.`;
    case 'unknown':
      return `Whether it landed could not be established: ${verdict.why}. Reload this screen and check the release history before trying again.`;
  }
}
