/**
 * The three BYO-key callables (option B). The cores, the document shape and the secrecy rules are
 * in `./store.ts`; this file is the boundary: identity, the role gate, payload validation, and the
 * mapping to `HttpsError`.
 *
 * AUTHORIZE FIRST, PARSE SECOND, as `functions/test/callable-shape.test.ts` holds every callable.
 *
 * WHO: `setEngineKey` and `clearEngineKey` need `manageEngineKeys` (Owner, Admin) — narrower than
 * `editSettings`, because a key bills a customer account. `getEngineKeyStatus` needs only `read`, so
 * every role sees whether a key is connected; the masked suffix is returned to managers only.
 *
 * NO KEY IN ANY ERROR. Every refusal below is a fixed sentence; an unexpected error becomes a fixed
 * `internal` sentence and is logged by its NAME only, never its message.
 */

import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/https';
import {
  canManageEngineKeys,
  type ByoEngine,
  type EngineKeyStatusResponse,
  type SetEngineKeyResponse,
} from '@locapush/shared';
import { isPublishError, PublishError } from '../publish/errors';
import type { CallerIdentity } from '../publish/membership';
import { assertProjectCapability, projectRoleOf } from '../workspaces/authorize';
import { BYO_KEK_SECRET, liveKek } from './crypto';
import {
  clearEngineKey,
  getEngineKeyStatus,
  isEngineKeyError,
  requireByoEngine,
  requireEngineKey,
  setEngineKey,
  type EngineKeyDeps,
} from './store';
import { liveEngineKeyVerifier } from './verify';

/*
 * DO NOT ADD `invoker` HERE — see `publish/callables.ts` and `callable-shape.test.ts`.
 */
const RUNTIME = {
  region: 'europe-west1' as const,
  timeoutSeconds: 60,
  // Empty until BYO_KEY_ENCRYPTION_KEY has a version and is listed in SECRETS_WITH_A_VERSION.
  secrets: [...BYO_KEK_SECRET.binding],
};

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
  if (typeof value !== 'string' || value === '' || value.includes('/')) {
    throw new PublishError('invalid-argument', 'A projectId is required.');
  }
  return value;
}

function liveDeps(): EngineKeyDeps {
  return {
    db: getFirestore(),
    now: () => new Date(),
    kek: liveKek,
    verify: liveEngineKeyVerifier,
  };
}

export function toHttpsError(error: unknown, fallback: string): HttpsError {
  if (isPublishError(error)) return new HttpsError(error.code, error.message);
  if (isEngineKeyError(error)) {
    return new HttpsError(error.code, error.message, { reason: error.reason });
  }
  // The name only: a message from deep inside a dependency is not ours to vouch for.
  logger.error('engine keys: unexpected failure', {
    errorName: error instanceof Error ? error.name : typeof error,
  });
  return new HttpsError('internal', fallback);
}

/** `{ projectId, engine, key }` → `{ engine, suffix, verified }`. */
export const setEngineKeyCallable = onCall(
  RUNTIME,
  async (request): Promise<SetEngineKeyResponse> => {
    try {
      const projectId = requireProjectId(request.data);
      const caller = await assertProjectCapability(
        getFirestore(),
        projectId,
        callerOf(request),
        'manageEngineKeys',
      );
      const engine: ByoEngine = requireByoEngine(request.data);
      const key = requireEngineKey(request.data);
      return await setEngineKey(liveDeps(), { projectId, engine, key, uid: caller.uid });
    } catch (error) {
      throw toHttpsError(error, 'The key did not save. Try again.');
    }
  },
);

/** `{ projectId, engine }` → `{ engine, cleared: true }`. */
export const clearEngineKeyCallable = onCall(RUNTIME, async (request) => {
  try {
    const projectId = requireProjectId(request.data);
    await assertProjectCapability(getFirestore(), projectId, callerOf(request), 'manageEngineKeys');
    const engine = requireByoEngine(request.data);
    return await clearEngineKey(liveDeps(), { projectId, engine });
  } catch (error) {
    throw toHttpsError(error, 'The key was not removed. Try again.');
  }
});

/** `{ projectId }` → per engine `{ set, suffix, verifiedAt }`. Never the key. */
export const getEngineKeyStatusCallable = onCall(
  RUNTIME,
  async (request): Promise<EngineKeyStatusResponse> => {
    try {
      const projectId = requireProjectId(request.data);
      const caller = await assertProjectCapability(
        getFirestore(),
        projectId,
        callerOf(request),
        'read',
      );
      const role = await projectRoleOf(getFirestore(), projectId, caller.uid);
      return await getEngineKeyStatus(liveDeps(), {
        projectId,
        canManage: role !== undefined && canManageEngineKeys(role),
      });
    } catch (error) {
      throw toHttpsError(error, 'Key status could not be read. Reload and try again.');
    }
  },
);
