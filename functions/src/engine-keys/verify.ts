/**
 * The cheapest call each provider offers that proves a key is accepted, and spends nothing.
 *
 * Read against the providers' references on 2026-11-06, not recalled:
 *
 * - DeepL: `GET /v2/usage` with `Authorization: DeepL-Auth-Key <key>`, on `api-free.deepl.com` for
 *   a `:fx` key and `api.deepl.com` otherwise. An invalid key is HTTP 403 ("Authorization failed.
 *   Please supply a valid DeepL-Auth-Key"). Quota-exhausted (456) still proves the key is real.
 * - Anthropic: `GET /v1/models` (List Models), through the SDK's `models.list({ limit: 1 })`, which
 *   sends the auth and version headers itself. It runs no model and spends no tokens. An invalid
 *   key is 401 (`AuthenticationError`), a key without access 403.
 *
 * THE VERDICT IS THREE-WAY. `rejected` means the provider positively refused the key, and the key
 * is not stored. `unverified` means the provider could not be asked (network, timeout, 429, 5xx):
 * the key is stored, marked unchecked, and the panel says so. `verified` is a 2xx.
 *
 * NO PROVIDER MESSAGE IS PASSED ON. Only the HTTP status is read, so whatever a vendor puts in an
 * error body (some echo a key prefix) never reaches a log, a document or a person.
 */

import Anthropic from '@anthropic-ai/sdk';
import type { ByoEngine } from '@locapush/shared';
import { deeplBaseUrl } from '../mt/providers/deepl';

export type KeyCheck = 'verified' | 'rejected' | 'unverified';

/** The seam the callable is handed; tests pass a fake and never open a socket. */
export type EngineKeyVerifier = (engine: ByoEngine, key: string) => Promise<KeyCheck>;

const TIMEOUT_MS = 15_000;

/** A status code to a verdict. Exported for its unit test. */
export function verdictForStatus(engine: ByoEngine, status: number): KeyCheck {
  if (status >= 200 && status < 300) return 'verified';
  if (status === 401 || status === 403) return 'rejected';
  // DeepL: quota exhausted. The key authenticated; it is only out of characters this month.
  if (engine === 'deepl' && status === 456) return 'verified';
  return 'unverified';
}

async function checkDeepl(key: string): Promise<KeyCheck> {
  try {
    const response = await fetch(`${deeplBaseUrl(key)}/v2/usage`, {
      method: 'GET',
      headers: { Authorization: `DeepL-Auth-Key ${key}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // The body is not read: only the status decides, and nothing of it is kept.
    return verdictForStatus('deepl', response.status);
  } catch {
    return 'unverified';
  }
}

async function checkClaude(key: string): Promise<KeyCheck> {
  try {
    const client = new Anthropic({ apiKey: key, timeout: TIMEOUT_MS, maxRetries: 0 });
    await client.models.list({ limit: 1 });
    return 'verified';
  } catch (error) {
    if (error instanceof Anthropic.APIError && typeof error.status === 'number') {
      return verdictForStatus('claude', error.status);
    }
    return 'unverified';
  }
}

/** The real verifier. Never throws. */
export const liveEngineKeyVerifier: EngineKeyVerifier = (engine, key) =>
  engine === 'deepl' ? checkDeepl(key) : checkClaude(key);
