/**
 * The callable that changes a project's target locales after it has keys.
 *
 * The pass itself, its three-phase ordering and everything it deliberately does not touch are in
 * `set-locales.ts`. This file is the boundary: identity, membership, payload validation, and the
 * translation from a `PublishError` into an `HttpsError`.
 *
 * AUTHORIZE FIRST, PARSE SECOND. Only the project id is read before the gate, because the gate needs
 * it; the locale list is validated afterwards. `functions/test/callable-shape.test.ts` holds every
 * callable in this codebase to that order, so this is the rule rather than this file's taste.
 *
 * `PublishError` rather than an error type of its own: it is the type `assertProjectMember` throws,
 * and a second one would mean two mappings to `HttpsError` that can disagree. The name is now
 * broader than its module, which is a rename waiting for a round with nothing else in it.
 */

import { getFirestore } from 'firebase-admin/firestore';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/https';
import { resolveLocale } from '@locapush/shared';
import { isPublishError, PublishError } from '../publish/errors';
import type { CallerIdentity } from '../publish/membership';
import { assertProjectCapability } from '../workspaces/authorize';
import { setProjectLocales, type SetProjectLocalesResult } from './set-locales';

const REGION = 'europe-west1';

/*
 * DO NOT ADD `invoker` HERE — it type-checks and does nothing. The reasoning is in
 * `publish/callables.ts` beside its own RUNTIME, and the measurement is in DEPLOY.md;
 * `functions/test/callable-shape.test.ts` fails if it is typed.
 */
/**
 * 540 seconds and 512 MiB: this reads every key of a project and writes most of them twice. At the
 * stated ceiling of 5,000 keys that is one collection read and up to twenty 500-write batches, which
 * is minutes rather than seconds — the same sizing argument `publish/callables.ts` makes.
 */
const RUNTIME = { region: REGION, memory: '512MiB', timeoutSeconds: 540 } as const;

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
 * The locale list, checked against the registry rather than trusted.
 *
 * EVERY CODE MUST RESOLVE. `resolveLocale` is the same function the panel's editor and its bulk
 * paste field use, so a code this refuses is a code the panel would have refused too — and a code
 * nobody recognises would become a locale file nothing can ever fill, published forever.
 *
 * The RESOLVED spelling is what gets stored, not what was typed: `resolveLocale('ZH-hans')` answers
 * the registry's `zh-Hans`, and two spellings of one locale in a project's list would be two locale
 * files, two coverage rows and two bundles of the same language.
 */
const MAX_TARGET_LOCALES = 200;

function requireLocales(data: unknown): string[] {
  const value = (data as { locales?: unknown } | null)?.locales;
  if (!Array.isArray(value)) {
    throw new PublishError('invalid-argument', 'locales must be an array.');
  }
  if (value.length > MAX_TARGET_LOCALES) {
    throw new PublishError(
      'invalid-argument',
      `A project may target at most ${String(MAX_TARGET_LOCALES)} locales; this asked for ${String(value.length)}.`,
    );
  }
  const resolved: string[] = [];
  for (const entry of value as unknown[]) {
    if (typeof entry !== 'string' || entry.trim() === '') {
      throw new PublishError('invalid-argument', 'Every locale must be a non-empty string.');
    }
    const info = resolveLocale(entry);
    if (info === undefined) {
      throw new PublishError(
        'invalid-argument',
        `Not a locale this build recognises: ${entry}. The registry is LOCALES in @locapush/shared.`,
      );
    }
    // Duplicates are refused rather than deduplicated: a caller that sent the same locale twice, or
    // two spellings of it, has a bug, and silently fixing it hides the bug in the caller.
    if (resolved.includes(info.code)) {
      throw new PublishError(
        'invalid-argument',
        `${entry} resolves to ${info.code}, which is already in this list.`,
      );
    }
    resolved.push(info.code);
  }
  return resolved;
}

function toHttpsError(error: unknown): HttpsError {
  if (isPublishError(error)) return new HttpsError(error.code, error.message);
  return new HttpsError('internal', 'The locale list could not be changed.');
}

/**
 * Set a project's target locales, backfilling every key.
 *
 * Request: `{ projectId: string, locales: string[] }`. Response: {@link SetProjectLocalesResult}.
 */
export const setProjectLocalesCallable = onCall(
  RUNTIME,
  async (request): Promise<SetProjectLocalesResult> => {
    try {
      const projectId = requireProjectId(request.data);
      await assertProjectCapability(getFirestore(), projectId, callerOf(request), 'editSettings');
      const locales = requireLocales(request.data);
      return await setProjectLocales({ db: getFirestore() }, { projectId, locales });
    } catch (error) {
      throw toHttpsError(error);
    }
  },
);
