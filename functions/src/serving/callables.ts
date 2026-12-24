/**
 * `checkBundleServing`, as a callable, so the panel can ask it with one button.
 *
 * WHY SERVER-SIDE, AND IT IS MEASURED RATHER THAN PREFERRED. A browser cannot make this request.
 * Measured 2026-09-14: a GET of a bundles-bucket object with an `Origin` header comes back with no
 * `Access-Control-Allow-Origin` at all, because the bucket carries no CORS configuration — so a
 * `fetch` from the panel would fail while everything was perfectly correct, which is the exact
 * class of instrument this repo deletes. The real client is a Flutter app on `dart:io`, where CORS
 * does not exist. A callable fetching the public URL with no credentials is therefore MORE faithful
 * to the app's view than a browser would be, not less: it is an unauthenticated client that simply
 * is not a browser.
 *
 * The alternative was putting a CORS policy on the bucket so the panel could fetch it directly.
 * That was rejected: it is another piece of console state nothing measures, and it would exist
 * solely to support a check, on a path no shipped app uses.
 *
 * ACCESS CONTROL IS `assertProjectMember` AND NOTHING ELSE, for the reason `publish/membership.ts`
 * states at length: this runs on the Admin SDK, which bypasses every rule. It is the first thing
 * the handler does — before the bucket name is read and before any URL is built — so a caller who
 * is not a member cannot learn from a message whether a project exists.
 *
 * THE LOGIC ITSELF IS IN `@locapush/shared`, shared with the terminal probe
 * (`packages/shared/test/serving-live.test.ts`) and with the unit tests that exercise the SUCCESS
 * path against a fake GCS — which is the only place that path is exercised at all, because nothing
 * has ever been published to the production bucket.
 */

import { createHash } from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/https';
import { BUNDLE_HASH_LENGTH, checkBundleServing, type ServingReport } from '@locapush/shared';
import { BUNDLES_BUCKET } from '../publish/callables';
import { isPublishError } from '../publish/errors';
import { assertProjectMember, type CallerIdentity } from '../publish/membership';
import { bundleBucketName } from '../publish/store';

/** Stated here rather than inherited; see the note in `publish/callables.ts`. */
const REGION = 'europe-west1';

/**
 * Three small HTTP round trips and one SHA-256. Nothing is held in memory but a JSON document, so
 * this is the default shape rather than the publish runtime.
 */
/*
 * DO NOT ADD `invoker` HERE — it type-checks and does nothing. The reasoning is in
 * `publish/callables.ts` beside its own RUNTIME, and the measurement is in DEPLOY.md;
 * `functions/test/callable-shape.test.ts` fails if it is typed.
 */
const RUNTIME = { region: REGION, memory: '256MiB', timeoutSeconds: 60 } as const;

function callerOf(request: CallableRequest<unknown>): CallerIdentity | undefined {
  const auth = request.auth;
  if (auth === undefined) return undefined;
  const token = auth.token;
  return {
    uid: auth.uid,
    email: typeof token.email === 'string' ? token.email : undefined,
    emailVerified: token.email_verified === true,
  };
}

function requireProjectId(data: unknown): string {
  const value = (data as { projectId?: unknown } | null | undefined)?.projectId;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpsError('invalid-argument', 'projectId is required.');
  }
  return value;
}

/**
 * Check that a project's published bundle is reachable, parseable and hash-verifiable.
 *
 * Request: `{ projectId: string }`. Response: {@link ServingReport}.
 *
 * IT DOES NOT THROW ON A BAD RESULT. A wrong bucket and an unpublished project are ANSWERS, and
 * turning them into errors would make the panel show a stack trace where it should show a sentence.
 * The only errors are "you may not ask" and "this call was malformed".
 */
export const checkServing = onCall(RUNTIME, async (request): Promise<ServingReport> => {
  const projectId = requireProjectId(request.data);
  try {
    await assertProjectMember(getFirestore(), projectId, callerOf(request));
  } catch (error) {
    if (isPublishError(error)) throw new HttpsError(error.code, error.message);
    throw new HttpsError('internal', 'The request could not be checked.');
  }

  const bucket = bundleBucketName(BUNDLES_BUCKET.value());

  return await checkBundleServing({
    baseUrl: `https://storage.googleapis.com/${bucket}`,
    projectId,
    // No credentials, no headers, no Firebase client: an anonymous GET and nothing more. If this
    // ever needed an SDK, the instrument would have stopped measuring its subject.
    fetchPublic: async (url) => {
      const response = await fetch(url, { redirect: 'follow' });
      return { status: response.status, bytes: new Uint8Array(await response.arrayBuffer()) };
    },
    hash: (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, BUNDLE_HASH_LENGTH),
  });
});
