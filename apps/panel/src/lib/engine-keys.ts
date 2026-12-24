/**
 * BYO key (option B): the panel's half of `setEngineKey`, `clearEngineKey` and
 * `getEngineKeyStatus`. The key is sent once, to `setEngineKey`, and never comes back: every
 * response carries at most the last four characters.
 *
 * Responses are NARROWED, never trusted (`lib/callables.ts`, rule 2): a malformed answer reads as
 * "no key set, not available", which is the safe direction — it hides a Remove button rather than
 * claiming a key is connected.
 */

import { httpsCallable, type Functions } from 'firebase/functions';
import {
  BYO_ENGINES,
  type ByoEngine,
  type EngineKeyStatus,
  type EngineKeyStatusResponse,
  type SetEngineKeyResponse,
} from '@locapush/shared';
import { callableErrorCode, wireRecord } from './callables';

export const SET_ENGINE_KEY_CALLABLE = 'setEngineKey';
export const CLEAR_ENGINE_KEY_CALLABLE = 'clearEngineKey';
export const GET_ENGINE_KEY_STATUS_CALLABLE = 'getEngineKeyStatus';

export function engineKeyStatusQueryKey(projectId: string): readonly unknown[] {
  return ['engine-keys', projectId];
}

function narrowStatus(value: unknown): EngineKeyStatus {
  const record = wireRecord(value);
  return {
    set: record.set === true,
    suffix: typeof record.suffix === 'string' ? record.suffix.slice(-4) : null,
    verifiedAt: typeof record.verifiedAt === 'string' ? record.verifiedAt : null,
  };
}

/** Status with nothing set and nothing available: the reading for a missing or broken answer. */
export function emptyEngineKeyStatus(): EngineKeyStatusResponse {
  const engines = {} as Record<ByoEngine, EngineKeyStatus>;
  for (const engine of BYO_ENGINES)
    engines[engine] = { set: false, suffix: null, verifiedAt: null };
  return { engines, available: false, canManage: false };
}

export function narrowEngineKeyStatus(value: unknown): EngineKeyStatusResponse {
  const record = wireRecord(value);
  const wireEngines = wireRecord(record.engines);
  const status = emptyEngineKeyStatus();
  for (const engine of BYO_ENGINES) status.engines[engine] = narrowStatus(wireEngines[engine]);
  status.available = record.available === true;
  status.canManage = record.canManage === true;
  return status;
}

/**
 * The status, or the empty reading when the callable is not deployed yet (`not-found`/`internal`
 * is what an absent function answers, as `checkServing` learned). Any other failure is thrown.
 */
export async function fetchEngineKeyStatus(
  functions: Functions,
  projectId: string,
): Promise<EngineKeyStatusResponse> {
  const call = httpsCallable<{ projectId: string }, unknown>(
    functions,
    GET_ENGINE_KEY_STATUS_CALLABLE,
  );
  try {
    return narrowEngineKeyStatus((await call({ projectId })).data);
  } catch (error: unknown) {
    const code = callableErrorCode(error);
    if (code === 'not-found' || code === 'internal') return emptyEngineKeyStatus();
    throw error;
  }
}

export async function saveEngineKey(
  functions: Functions,
  input: { projectId: string; engine: ByoEngine; key: string },
): Promise<SetEngineKeyResponse> {
  const call = httpsCallable<typeof input, unknown>(functions, SET_ENGINE_KEY_CALLABLE);
  const record = wireRecord((await call(input)).data);
  return {
    engine: input.engine,
    suffix: typeof record.suffix === 'string' ? record.suffix.slice(-4) : '',
    verified: record.verified === true,
  };
}

export async function removeEngineKey(
  functions: Functions,
  input: { projectId: string; engine: ByoEngine },
): Promise<void> {
  const call = httpsCallable<typeof input, unknown>(functions, CLEAR_ENGINE_KEY_CALLABLE);
  await call(input);
}

/** Why a save or remove failed, from the error's code and `details.reason`. */
export function engineKeyRefusal(error: unknown): string | undefined {
  const details = wireRecord((error as { details?: unknown } | null)?.details);
  return typeof details.reason === 'string' ? details.reason : undefined;
}
