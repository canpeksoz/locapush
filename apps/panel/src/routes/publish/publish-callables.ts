/**
 * The two callables this screen exists to reach: `publishRelease` and
 * `rollbackRelease`, both deployed from `functions/src/publish/callables.ts`.
 *
 * WHAT THIS MODULE IS FOR. Everything below the callable boundary is finished
 * and tested inside `functions/`; what has been missing is the wire. So this
 * file holds exactly three things and no product logic: the response shape, the
 * translation from a `FunctionsError` into a sentence a person can act on, and
 * the two mutations that invalidate the right caches when a release lands.
 *
 * `ReleaseOutcome` USED TO BE A SECOND DECLARATION of the interface in
 * `functions/src/publish/publish.ts`, because the panel cannot import from
 * `functions/` — that directory is uploaded on its own by `firebase deploy` and
 * is not a workspace dependency of the panel. It moved to `@locapush/shared` on
 * 2026-09-11, beside `ReleaseDoc`, which is the other half of the same contract;
 * both sides now import the one declaration.
 *
 * The functions handle comes in as a parameter, the way `lib/keys.ts` takes a
 * `Firestore`: the singleton is built once in `lib/firebase.ts` and the screen
 * hands it over.
 *
 * `lib/mt.ts` holds a sibling of {@link describeCallableError} for the
 * machine-translation callable, and the two are still deliberately NOT merged:
 * they are written in different vocabularies ("nothing was queued" against
 * "nothing was published") and the codes each callable can actually raise are
 * different sets. What they share is now a module rather than a convention —
 * `lib/callables.ts`, which reads a `FunctionsError`'s code structurally and
 * narrows an untrusted wire shape. The sentences stay here, because they are
 * copy.
 */

import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
  type QueryClient,
} from '@tanstack/react-query';
import { httpsCallable, type Functions } from 'firebase/functions';
import type { ReleaseOutcome } from '@locapush/shared';
import { callableErrorCode, optionalWireCount, wireCount, wireRecord } from '@/lib/callables';
import { keysQueryKey } from '@/lib/keys';
import { releasesQueryKey } from '@/routes/publish/releases';

/**
 * The DEPLOYED names, from `functions/src/index.ts`:
 * `export { publishRelease, rollbackRelease } from './publish/callables'`.
 * It is the exported name that becomes the callable's name, and a wrong one
 * produces a 404 indistinguishable from a wrong region.
 */
export const PUBLISH_CALLABLE = 'publishRelease';
export const ROLLBACK_CALLABLE = 'rollbackRelease';

/**
 * A response that arrived over the wire, narrowed.
 *
 * The narrowing is `lib/callables.ts`'s and the reason it exists is written
 * there; what this function chooses is the FALLBACKS. A deploy whose shape had
 * moved would otherwise flow straight into a success banner reading "Published
 * vundefined". Every field falls back to something inert, and the one that
 * matters most falls back honestly: a missing `version` reads as 0, which the
 * banner renders as "the release landed, but the server did not say which
 * version" rather than inventing a number. `markedDirtyKeys` and `rolledBackTo`
 * stay ABSENT when the wire did not carry them, because their presence is what
 * tells a rollback from a publish.
 */
export function readOutcome(value: unknown): ReleaseOutcome {
  const raw = wireRecord(value);
  const rawDiff = wireRecord(raw.diff);
  const markedDirtyKeys = optionalWireCount(raw.markedDirtyKeys);
  const rolledBackTo = optionalWireCount(raw.rolledBackTo);
  return {
    version: wireCount(raw.version),
    publishedAt: typeof raw.publishedAt === 'string' ? raw.publishedAt : '',
    locales: Array.isArray(raw.locales)
      ? raw.locales.filter((locale): locale is string => typeof locale === 'string')
      : [],
    keyCount: wireCount(raw.keyCount),
    diff: {
      added: wireCount(rawDiff.added),
      changed: wireCount(rawDiff.changed),
      removed: wireCount(rawDiff.removed),
    },
    clearedDirtyKeys: wireCount(raw.clearedDirtyKeys),
    ...(markedDirtyKeys === undefined ? {} : { markedDirtyKeys }),
    ...(rolledBackTo === undefined ? {} : { rolledBackTo }),
  };
}

/**
 * THE CLIENT TIMEOUT IS RAISED TO MATCH THE FUNCTION'S, and this is the one
 * number in this file that would otherwise be a bug.
 *
 * `functions/src/publish/callables.ts` sizes both callables at
 * `timeoutSeconds: 540`, because a publish writes one locale file per locale
 * sequentially, reads the previous version back for the diff, and reads every
 * key of the project — minutes at the stated 5,000-key / 55-locale target, not
 * seconds. `HttpsCallableOptions.timeout` defaults to **70,000 ms**
 * (`@firebase/functions` 0.14.0, `functions-public.d.ts`), so at the default the
 * browser would give up at 70 seconds on a publish that is still running and
 * will still succeed: the user is told the release failed, presses Publish
 * again, and the second run lands a SECOND version of the same content. Matching
 * the server's budget is what makes a `deadline-exceeded` here mean the function
 * really has stopped.
 */
const CALL_TIMEOUT_MS = 540_000;

export interface PublishRequest {
  projectId: string;
  note?: string;
}

export interface RollbackRequest extends PublishRequest {
  toVersion: number;
}

/** The two operations, distinguished only by the words their failures are written in. */
export type ReleaseAction = 'publish' | 'rollback';

/** The server's own sentence, which is written for the person who pressed the button. */
function serverMessage(error: unknown): string {
  const message: unknown = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message.trim() !== '' ? message.trim() : '';
}

function actionWords(action: ReleaseAction): { nothing: string; retry: string } {
  return action === 'publish'
    ? { nothing: 'Nothing was published.', retry: 'Press Publish again.' }
    : { nothing: 'Nothing was rolled back.', retry: 'Press Roll back again.' };
}

/**
 * One callable failure, as a sentence that says what happened AND what to do.
 *
 * The codes are exactly `PublishErrorCode` in `functions/src/publish/errors.ts`
 * plus the ones the transport itself can produce. Each server-raised code keeps
 * the server's message — it names the version, the locale or the project that
 * was the problem, and a panel that replaced it with "Publish failed" would be
 * throwing away the only actionable half — and adds the part the server cannot
 * know: whether anything changed, and what the person in front of the screen
 * should do next.
 *
 * `internal` is the interesting one. `callables.ts` deliberately does not
 * forward the underlying message (it can carry a bucket name or a stack), and a
 * publish that dies mid-run can have got as far as step 2, at which point the
 * release IS live even though the call reported failure — see the header of
 * `functions/src/publish/publish.ts`. So this branch must never say "nothing
 * changed".
 *
 * IT NO LONGER SAYS "reload and check" EITHER, as of 2026-09-15. That was the panel handing back a
 * question it can answer: {@link landingCheckApplies} marks the codes whose outcome is genuinely
 * unknown from the error alone, and `ReleaseLandingCheck` then asks the bundle URL — the same
 * thing a shipped app reads — and prints a verdict naming a version. The wording here shrank to
 * the CAUSE; the outcome is measured rather than cautioned about.
 */
export function describeCallableError(error: unknown, action: ReleaseAction): string {
  const code = callableErrorCode(error);
  const words = actionWords(action);
  const detail = serverMessage(error);

  switch (code) {
    case 'unauthenticated':
      return `You are signed out, so ${words.nothing.toLowerCase()} Sign in again and retry.`;
    case 'permission-denied':
      // Membership is the whole access control on these callables (rules cannot
      // protect a callable — it runs on the Admin SDK), so this is also what a
      // valid session with the wrong account looks like.
      return `${detail} ${words.nothing} Only members of this project can publish it — ask an admin of the project to add you, or sign in with the account that has access.`;
    case 'not-found':
      // AMBIGUOUS, and the sentence says so. The callable raises `not-found` for
      // a missing project or a missing release document, but the Functions
      // client ALSO maps a bare HTTP 404 onto this code — which is exactly what
      // a region mismatch produces, since a client built without a region calls
      // `us-central1` for a function deployed to `europe-west1`. Naming both is
      // the difference between "the project vanished" and someone checking
      // `FUNCTIONS_REGION` in `lib/firebase.ts`.
      return `${detail} ${words.nothing} Either it was removed while this tab was open — reload the panel — or the release functions are not deployed in the region the panel calls (FUNCTIONS_REGION in lib/firebase.ts).`;
    case 'invalid-argument':
      return `${detail} ${words.nothing}`;
    case 'failed-precondition':
      return `${detail} ${words.nothing}`;
    case 'aborted':
      return `${detail} ${words.nothing} ${words.retry}`;
    case 'deadline-exceeded':
      // The client budget now equals the function's, so this means the function
      // itself ran out of time rather than the browser giving up early.
      return `The release ran out of time on the server.`;
    case 'unavailable':
      return `The panel could not reach the release service. ${words.nothing} Check your connection and ${words.retry.toLowerCase()}`;
    default:
      return `The release could not be completed.`;
  }
}

/**
 * Whether this failure leaves the outcome genuinely unknown, so the landing check is worth running.
 *
 * FOUR CODES SAY NOTHING RAN, and they say it from the server's own refusal path, before any write:
 * `unauthenticated`, `permission-denied`, `invalid-argument` and `failed-precondition` are all
 * raised by the callable's validation, and `aborted` is the version-race guard, which fires inside
 * the transaction that would have made the change. For those, "nothing was published" is already
 * true and a bundle fetch would only add latency to a sentence that is finished.
 *
 * EVERYTHING ELSE IS UNKNOWN FROM THE ERROR ALONE — `internal` (which is also what the SDK returns
 * when the request never reached the server at all, a CORS-blocked preflight included),
 * `deadline-exceeded`, `unavailable`, and any code this list has not met yet. The default is to
 * CHECK, so a code nobody anticipated gets measured rather than assumed harmless.
 */
export function landingCheckApplies(error: unknown): boolean {
  const code = callableErrorCode(error);
  return !(
    code === 'unauthenticated' ||
    code === 'permission-denied' ||
    code === 'invalid-argument' ||
    code === 'failed-precondition' ||
    code === 'aborted' ||
    code === 'not-found'
  );
}

/**
 * Everything a landed release makes stale, in one place so a publish and a
 * rollback cannot refresh different halves of the screen.
 *
 * All four matter, and three of them are outside this screen:
 *
 * - the KEYS, because both operations rewrite `dirty` flags in bulk — a publish
 *   clears them, and a rollback recomputes them in BOTH directions, so the
 *   unpublished count can go up;
 * - the PROJECT document, whose `publishedVersion` the header and this screen's
 *   heading both read;
 * - the header's `count()` aggregate, which is a separate read from the keys and
 *   would otherwise keep showing the pre-publish number;
 * - the release history this screen just added a row to.
 */
function invalidateAfterRelease(
  client: QueryClient,
  projectId: string,
  outcome: ReleaseOutcome,
): void {
  // THE VERSION THE SERVER JUST REPORTED GOES INTO THE CACHE FIRST. The caller's own `onSuccess`
  // runs right after this one and announces "Published v1"; until the refetch below answers, every
  // reader of the project document would still hold the version from before -- after a FIRST
  // publish that is v0, and the Releases page said "Nothing published yet" under its own success
  // banner (production, 2026-11-11). Only ever forwards: `readOutcome` reads a version the wire did
  // not carry as 0, and a number the server never named is not written anywhere.
  client.setQueryData<{ publishedVersion: number }>(['project', projectId], (current) =>
    current === undefined || outcome.version <= current.publishedVersion
      ? current
      : { ...current, publishedVersion: outcome.version },
  );
  void client.invalidateQueries({ queryKey: keysQueryKey(projectId) });
  void client.invalidateQueries({ queryKey: ['project', projectId] });
  void client.invalidateQueries({ queryKey: ['unpublished-count', projectId] });
  void client.invalidateQueries({ queryKey: releasesQueryKey(projectId) });
}

/**
 * The request body, with an empty note left OUT rather than sent as `''`.
 *
 * `optionalNote` in `callables.ts` trims and treats `''` as absent, so the two
 * agree; omitting it here means the wire carries only fields that mean
 * something, and the trim happens once on each side rather than the panel
 * relying on the server to tidy up after it.
 */
function callPayload(
  projectId: string,
  note: string | undefined,
  toVersion?: number,
): Record<string, unknown> {
  const trimmed = (note ?? '').trim();
  return {
    projectId,
    ...(trimmed === '' ? {} : { note: trimmed }),
    ...(toVersion === undefined ? {} : { toVersion }),
  };
}

export function usePublishRelease(
  functions: Functions,
  projectId: string,
): UseMutationResult<ReleaseOutcome, Error, { note?: string }> {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ note }: { note?: string }) => {
      const call = httpsCallable<Record<string, unknown>, unknown>(functions, PUBLISH_CALLABLE, {
        timeout: CALL_TIMEOUT_MS,
      });
      const result = await call(callPayload(projectId, note));
      return readOutcome(result.data);
    },
    onSuccess: (outcome) => {
      invalidateAfterRelease(client, projectId, outcome);
    },
  });
}

export function useRollbackRelease(
  functions: Functions,
  projectId: string,
): UseMutationResult<ReleaseOutcome, Error, { toVersion: number; note?: string }> {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ toVersion, note }: { toVersion: number; note?: string }) => {
      const call = httpsCallable<Record<string, unknown>, unknown>(functions, ROLLBACK_CALLABLE, {
        timeout: CALL_TIMEOUT_MS,
      });
      const result = await call(callPayload(projectId, note, toVersion));
      return readOutcome(result.data);
    },
    onSuccess: (outcome) => {
      invalidateAfterRelease(client, projectId, outcome);
    },
  });
}
