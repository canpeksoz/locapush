/**
 * M4 bulk translate: the four callables. Identity, membership, payload, and the mapping onto
 * `HttpsError` — the behaviour itself is `runs.ts`.
 *
 * AUTHORIZE FIRST, PARSE SECOND, with `assertProjectCapability(..., 'editKeys')`: the Admin SDK
 * bypasses `firestore.rules`, so this check is the whole enforcement. Item 1: all four need an
 * owner/admin/developer workspace role on the project (a translator or viewer is refused, as the
 * Translate UI is hidden from them); the legacy project membership grants nothing.
 * `functions/test/callable-shape.test.ts` holds every callable here to that order.
 *
 * ERRORS: `HttpsError(code, message, { reason })`. `message` is a sentence for a toast; `reason` is
 * stable for code (`undo-window-expired`, `published-since`, `already-undone`, `run-in-progress`,
 * `run-not-found`, `no-engine`, `run-id-taken`, `unknown-locales`, `bad-*`).
 */

import { getFirestore } from 'firebase-admin/firestore';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/https';
import type {
  EstimateTranslationResult,
  RunBulkTranslationResult,
  StopTranslationRunResult,
  UndoTranslationRunResult,
} from '@locapush/shared';
import { FUNCTION_REGION } from '../region';
import { ANTHROPIC_API_KEY } from '../mt/client';
import { DEEPL_API_KEY } from '../mt/providers/deepl';
import { liveWorkerDeps } from '../mt/worker';
import { BYO_KEK_SECRET } from '../engine-keys/crypto';
import { isPublishError, PublishError } from '../publish/errors';
import type { CallerIdentity } from '../publish/membership';
import { assertProjectCapability } from '../workspaces/authorize';
import { isRunError } from './errors';
import {
  estimateTranslation,
  parseRunId,
  parseRunScope,
  requireRunId,
  runBulkTranslation,
  stopRun,
  undoRun,
} from './runs';

/*
 * DO NOT ADD `invoker` TO ANY OF THESE — it type-checks and does nothing. The reasoning is in
 * `publish/callables.ts` beside its own RUNTIME; `functions/test/callable-shape.test.ts` fails if
 * it is typed.
 */

/** The engine credentials, bound the way `mt/enqueue.ts` binds them (empty while unset). */
const SECRETS = [...ANTHROPIC_API_KEY.binding, ...DEEPL_API_KEY.binding, ...BYO_KEK_SECRET.binding];

/**
 * The run: nine minutes, of which the drive gets eight. Whatever does not fit is pending work the
 * scheduled worker finishes, so the budget is a latency choice, not a correctness one.
 */
const RUN_RUNTIME = {
  region: FUNCTION_REGION,
  memory: '1GiB',
  timeoutSeconds: 540,
  secrets: SECRETS,
} as const;
const DRIVE_BUDGET_MS = 480_000;
const DRIVE_MARGIN_MS = 60_000;

/** The estimate reads every key once; the secrets tell it which engines are configured. */
const ESTIMATE_RUNTIME = {
  region: FUNCTION_REGION,
  memory: '512MiB',
  timeoutSeconds: 120,
  secrets: SECRETS,
} as const;

/** Stop and undo write at most every key of one run. */
const CONTROL_RUNTIME = { region: FUNCTION_REGION, memory: '512MiB', timeoutSeconds: 300 } as const;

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

function toHttpsError(error: unknown): HttpsError {
  if (isRunError(error)) return new HttpsError(error.code, error.message, { reason: error.reason });
  if (isPublishError(error)) return new HttpsError(error.code, error.message);
  return new HttpsError('internal', 'The translation could not be completed.');
}

/**
 * Exact cell and character counts for a scope, plus the three modes' counts. Reads only.
 *
 * Request: {@link import('@locapush/shared').EstimateTranslationRequest}.
 */
export const estimateTranslationCallable = onCall(
  ESTIMATE_RUNTIME,
  async (request): Promise<EstimateTranslationResult> => {
    try {
      const projectId = requireProjectId(request.data);
      await assertProjectCapability(getFirestore(), projectId, callerOf(request), 'editKeys');
      return await estimateTranslation(liveWorkerDeps(), parseRunScope(projectId, request.data));
    } catch (error) {
      throw toHttpsError(error);
    }
  },
);

/**
 * Start a bulk-translate run and drive it for up to eight minutes.
 *
 * Request: {@link import('@locapush/shared').RunBulkTranslationRequest}.
 */
export const runBulkTranslationCallable = onCall(
  RUN_RUNTIME,
  async (request): Promise<RunBulkTranslationResult> => {
    try {
      const projectId = requireProjectId(request.data);
      const caller = await assertProjectCapability(
        getFirestore(),
        projectId,
        callerOf(request),
        'editKeys',
      );
      const startedAt = Date.now();
      const scope = parseRunScope(projectId, request.data);
      const runId = parseRunId(request.data);
      return await runBulkTranslation(
        liveWorkerDeps(),
        { ...scope, uid: caller.uid, ...(runId === undefined ? {} : { runId }) },
        { deadline: new Date(startedAt + DRIVE_BUDGET_MS), marginMs: DRIVE_MARGIN_MS },
      );
    } catch (error) {
      throw toHttpsError(error);
    }
  },
);

/** Stop a run. Request: `{ projectId, runId }`. */
export const stopTranslationRunCallable = onCall(
  CONTROL_RUNTIME,
  async (request): Promise<StopTranslationRunResult> => {
    try {
      const projectId = requireProjectId(request.data);
      const caller = await assertProjectCapability(
        getFirestore(),
        projectId,
        callerOf(request),
        'editKeys',
      );
      return await stopRun(liveWorkerDeps(), {
        projectId,
        runId: requireRunId(request.data),
        uid: caller.uid,
      });
    } catch (error) {
      throw toHttpsError(error);
    }
  },
);

/** Undo a run. Request: `{ projectId, runId }`. */
export const undoTranslationRunCallable = onCall(
  CONTROL_RUNTIME,
  async (request): Promise<UndoTranslationRunResult> => {
    try {
      const projectId = requireProjectId(request.data);
      const caller = await assertProjectCapability(
        getFirestore(),
        projectId,
        callerOf(request),
        'editKeys',
      );
      return await undoRun(liveWorkerDeps(), {
        projectId,
        runId: requireRunId(request.data),
        uid: caller.uid,
      });
    } catch (error) {
      throw toHttpsError(error);
    }
  },
);
