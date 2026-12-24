/**
 * The two callables the panel invokes, and the only file in this directory that
 * knows `firebase-functions` exists.
 *
 * Everything below the callable boundary -- `publish.ts`, `rollback.ts`,
 * `store.ts`, `bundle-build.ts`, `diff.ts`, `versions.ts`, `membership.ts` --
 * takes plain arguments and raises `PublishError`. That keeps the whole
 * behaviour reachable from `rules-tests/`, which resolves its packages from the
 * repo root where `firebase-functions` is not installed, so the emulator suite
 * runs the real code rather than a copy of it.
 *
 * RULES CANNOT PROTECT A CALLABLE. These functions run on the Admin SDK, which
 * bypasses `firestore.rules` and `storage.rules` completely. `assertProjectCapability`
 * (`../workspaces/authorize.ts`: the caller's workspace role on the project, and since Item 1
 * nothing else) is the entire access control for both of them, and it is the FIRST thing each
 * handler does -- before reading a project document, before touching the
 * bucket, and before deciding whether the request is even well formed, so that
 * a caller who is not a member cannot learn from an error message whether a
 * project exists.
 */

import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/https';
import { defineString } from 'firebase-functions/params';
import { PublishError, isPublishError } from './errors';
import type { CallerIdentity } from './membership';
import { assertProjectCapability } from '../workspaces/authorize';
import { publishProject, type PublishDeps, type ReleaseOutcome } from './publish';
import { rollbackProject } from './rollback';
import { bundleBucketName } from './store';

/**
 * The deployed region, stated on each function rather than inherited.
 *
 * `functions/src/index.ts` calls `setGlobalOptions({ region: 'europe-west1' })`,
 * and that call CANNOT reach these definitions. `onCall` computes its
 * `__endpoint` eagerly, at the moment it is called, from the global options as
 * they stand then -- and ES modules evaluate every import before the importing
 * module's own body, so this file runs to completion before `index.ts` reaches
 * its `setGlobalOptions` line. Relying on the global would deploy both
 * callables to us-central1 while the code, the database and the bucket all sit
 * in europe-west1, and nothing would fail: it would just pay a cross-region
 * round trip on every read. Naming the region here removes the ordering
 * question entirely.
 */
const REGION = 'europe-west1';

/**
 * A publish reads every key of a project and holds every rendered locale file
 * in memory at once. The measured page in `docs/design-conflict-report.md` puts
 * 5,000 keys at 17-37 MB as JSON, and the bundles are a second copy of the
 * translations, so 512 MiB (the default) is the wrong order of magnitude to be
 * comfortable at the stated target. The timeout is sized for the round trips
 * rather than the CPU: 55 sequential locale uploads plus 55 downloads of the
 * previous version plus a 5,000-document read is minutes, not seconds, and the
 * 60-second default would abort a large publish somewhere in step 1.
 */
/*
 * DO NOT ADD `invoker` HERE. It type-checks — `CallableOptions extends HttpsOptions` — and it does
 * nothing: firebase-functions emits `callableTrigger: {}` and never serialises it, and
 * firebase-tools' update path has no callable branch to read it with. The public invoker binding is
 * written ONCE, when the function is created, and no redeploy re-applies it. See DEPLOY.md, "can a
 * browser actually reach them?". `functions/test/callable-shape.test.ts` fails if this is typed.
 */
const RUNTIME = { region: REGION, memory: '1GiB', timeoutSeconds: 540 } as const;

/** `PublishError`'s codes are a subset of `FunctionsErrorCode`, spelled identically. */
function toHttpsError(error: unknown): HttpsError {
  if (isPublishError(error)) return new HttpsError(error.code, error.message);
  // Anything else is a bug or an outage. The message is deliberately not
  // forwarded: it can carry a bucket name, a document path or a stack, and the
  // caller is a browser.
  return new HttpsError('internal', 'The release could not be completed.');
}

/** The identity the membership check reads, taken off the verified Auth token. */
function callerOf(request: CallableRequest<unknown>): CallerIdentity | undefined {
  const auth = request.auth;
  if (auth === undefined) return undefined;
  return {
    uid: auth.uid,
    email: typeof auth.token.email === 'string' ? auth.token.email : undefined,
    emailVerified: auth.token.email_verified === true,
  };
}

function requireProjectId(data: unknown): string {
  const value = (data as { projectId?: unknown } | null)?.projectId;
  if (typeof value !== 'string' || value === '') {
    throw new PublishError('invalid-argument', 'A projectId is required.');
  }
  return value;
}

/**
 * The optional release note (A2).
 *
 * The length cap is a guard, not a product rule: the note is free text written
 * by a person, it lands in a Firestore document the release history renders,
 * and an unbounded string on an Admin-SDK write path is somebody else's
 * incident. 1,000 characters is far past any real note and far short of the
 * 1 MiB document limit. If the publish dialog wants a shorter one, that is a
 * product decision and belongs in the panel.
 */
function optionalNote(data: unknown): string | undefined {
  const value = (data as { note?: unknown } | null)?.note;
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new PublishError('invalid-argument', 'A release note must be text.');
  }
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  if (trimmed.length > 1_000) {
    throw new PublishError('invalid-argument', 'A release note must be under 1,000 characters.');
  }
  return trimmed;
}

function requireVersion(data: unknown): number {
  const value = (data as { toVersion?: unknown } | null)?.toVersion;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new PublishError('invalid-argument', 'A version to roll back to is required.');
  }
  return value;
}

/**
 * The bucket published bundles are written to.
 *
 * Published bundles live in a SEPARATE, PUBLIC bucket; the default bucket stays
 * private. {@link bundleBucketName} carries the reasoning -- in one sentence, the
 * URL shipped apps read is IAM-governed and IAM cannot be scoped to a prefix, so
 * "public" has to mean a whole bucket and that bucket must contain nothing else.
 * `DEPLOY.md` step 5 creates it.
 *
 * `defineString` and not a bare `process.env` read because that is how a Cloud
 * Functions deploy learns a parameter exists: the value lands in `functions/.env`
 * (or is prompted for) and the CLI records it against the deployed function,
 * rather than being an undeclared variable somebody has to know to set. The
 * repo declares `ANTHROPIC_API_KEY` the same way, as a secret -- but only when
 * that secret has a version, because one without a version fails the deploy of
 * every function here. See `../mt/secrets.ts`. A required parameter like this
 * one has no such problem: `BUNDLES_BUCKET` is committed in
 * `functions/.env.__FIREBASE_PROJECT_ID__`.
 *
 * THE `default` IS A PROMPTING DEFAULT, NOT A RUNTIME ONE, and that is not
 * obvious enough to leave to the reader. Measured against
 * `firebase-functions@7.3.2`: `StringParam.runtimeValue()` is
 * `process.env[name] || ''`, so an unset variable reads as the EMPTY STRING at
 * runtime whatever `default` says -- `default: ''` only stops `firebase deploy`
 * prompting for it interactively. So the fallback is implemented in code, in
 * {@link bundleBucketName}, and not assumed from the declaration.
 */
/*
 * EXPORTED, AND DECLARED EXACTLY ONCE. `serving/callables.ts` needs the same value; declaring a
 * second `defineString('BUNDLES_BUCKET')` there would put two declarations of one parameter into
 * the deploy manifest, and `firebase-functions` reconciles those by name with no guarantee about
 * which options survive. One declaration, imported.
 */
export const BUNDLES_BUCKET = defineString('BUNDLES_BUCKET', {
  default: '',
  label: 'Published bundles bucket',
  description:
    'Name of the public Cloud Storage bucket published bundles are written to, e.g. ' +
    '__FIREBASE_PROJECT_ID__-bundles. REQUIRED: a blank value makes every publish fail loudly rather ' +
    'than writing into the private default bucket, where the release would look successful ' +
    'and serve 403 to every app. See docs/SELF-HOSTING.md, step 1.',
});

/** The Admin handles, resolved per call so this module can be imported before `initializeApp`. */
function deps(): PublishDeps {
  // `bucket(undefined)` is the DEFAULT bucket, which is the unset case and the
  // one every emulator suite runs under.
  return {
    db: getFirestore(),
    bucket: getStorage().bucket(bundleBucketName(BUNDLES_BUCKET.value())),
    now: () => new Date(),
  };
}

/**
 * Publish the draft as a new immutable release.
 *
 * Request: `{ projectId: string, note?: string }`.
 * Response: {@link ReleaseOutcome}.
 */
export const publishRelease = onCall(RUNTIME, async (request): Promise<ReleaseOutcome> => {
  try {
    const projectId = requireProjectId(request.data);
    const caller = await assertProjectCapability(
      getFirestore(),
      projectId,
      callerOf(request),
      'publish',
    );
    const note = optionalNote(request.data);
    return await publishProject(deps(), {
      projectId,
      uid: caller.uid,
      ...(note === undefined ? {} : { note }),
    });
  } catch (error) {
    throw toHttpsError(error);
  }
});

/**
 * Republish an earlier release's content as a new version.
 *
 * Request: `{ projectId: string, toVersion: number, note?: string }`.
 * Response: {@link ReleaseOutcome}, with `rolledBackTo` set.
 */
export const rollbackRelease = onCall(RUNTIME, async (request): Promise<ReleaseOutcome> => {
  try {
    const projectId = requireProjectId(request.data);
    const caller = await assertProjectCapability(
      getFirestore(),
      projectId,
      callerOf(request),
      'publish',
    );
    const note = optionalNote(request.data);
    return await rollbackProject(deps(), {
      projectId,
      toVersion: requireVersion(request.data),
      uid: caller.uid,
      ...(note === undefined ? {} : { note }),
    });
  } catch (error) {
    throw toHttpsError(error);
  }
});
