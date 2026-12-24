/**
 * Bring-your-own engine keys (option B, 2026-11-06): the wire contract both the panel and the
 * callables read. Nothing in here ever holds a key; the plaintext exists only inside one callable
 * invocation and inside one worker run, in memory.
 *
 * WHICH ENGINES. `deepl` and `claude` take an API key. `google` does not: Cloud Translation v3
 * authenticates as the function's own identity (`MT_PROVIDER_SECRET.google === null`), so there is
 * no key a customer could bring, and the panel says so on the Google card.
 */

import type { MtProvider } from './mt-provider';

/** The engines a project may bring its own key for, in a stable order. */
export const BYO_ENGINES = ['deepl', 'claude'] as const satisfies readonly MtProvider[];
export type ByoEngine = (typeof BYO_ENGINES)[number];

export function isByoEngine(value: unknown): value is ByoEngine {
  return typeof value === 'string' && (BYO_ENGINES as readonly string[]).includes(value);
}

/**
 * The deployment secret holding the key-encryption key: 32 random bytes, base64. Declared with
 * `optionalSecret` like the engine secrets, so it is UNBOUND until it is listed in
 * `SECRETS_WITH_A_VERSION`, and every BYO path refuses with a human sentence while it is absent.
 */
export const BYO_KEY_ENCRYPTION_KEY = 'BYO_KEY_ENCRYPTION_KEY';

/** Where a project's encrypted key for one engine lives. Server-only: the rules deny every client. */
export function engineKeyDocPath(projectId: string, engine: ByoEngine): string {
  return `projects/${projectId}/engineKeys/${engine}`;
}

/** One engine's key, as a status a person may see. Never the key. */
export interface EngineKeyStatus {
  set: boolean;
  /** The key's last four characters, for Owner and Admin only; `null` for everyone else or unset. */
  suffix: string | null;
  /** ISO time of the last successful check against the provider, or `null` if it never passed. */
  verifiedAt: string | null;
}

/** `getEngineKeyStatus` response. */
export interface EngineKeyStatusResponse {
  engines: Record<ByoEngine, EngineKeyStatus>;
  /** False while the deployment has no key-encryption key: keys can be neither saved nor used. */
  available: boolean;
  /** Whether the caller may set, replace or remove keys (Owner, Admin). */
  canManage: boolean;
}

/** `setEngineKey` response. */
export interface SetEngineKeyResponse {
  engine: ByoEngine;
  suffix: string;
  verified: boolean;
}

/**
 * Why a `setEngineKey` was refused, carried in the HttpsError's `details.reason` so the panel can
 * pick a sentence without parsing the server's message.
 */
export type EngineKeyRefusal =
  | 'not-available' // no key-encryption key in this deployment
  | 'rejected' // the provider said the key is not valid
  | 'malformed'; // empty, too long, or not printable

/** The longest key accepted. Real DeepL and Anthropic keys are well under 200 characters. */
export const MAX_ENGINE_KEY_LENGTH = 512;

/** The masked suffix shown in the panel: the last four characters. */
export function engineKeySuffix(key: string): string {
  return key.slice(-4);
}
