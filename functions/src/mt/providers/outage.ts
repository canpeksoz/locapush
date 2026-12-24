/**
 * An engine declaring ITSELF out, so the chain can move on without reading error
 * messages.
 *
 * THE PROBLEM THIS SOLVES, IN ONE CASE. DeepL API Free answers HTTP 456 when the
 * monthly character quota is gone, and its documentation is explicit that this is
 * "a stop condition, not a retry condition" — retrying "will not succeed until
 * the quota is raised or the period resets". The product owner's instruction is
 * to fall through to the next provider in the chain rather than fail the item, so
 * three things have to be true at once:
 *
 * - the cells must not be written to, failed, or charged an `attempts` — nothing
 *   about them is wrong (a provider throws for that, and the worker leaves every
 *   cell in the call pending);
 * - the NEXT engine in the chain must get them, in the same run, not five minutes
 *   later;
 * - and the other 54 locale groups of the same run must not each rediscover the
 *   same 456.
 *
 * The mechanism is the one the contract already has: the engine changes what
 * `capabilities()` answers. The worker re-asks after a call that threw, sees the
 * engine now says no, and continues down the chain — no error-message parsing, no
 * new field, and the same rule covers a revoked key and an unenabled API.
 *
 * WHY IT IS A CLOCK AND NOT A FLAG. A quota resets; a key gets fixed. A flag with
 * no expiry would keep an engine switched off until the next cold start, which on
 * a warm instance can be hours after the problem went away.
 *
 * WHY IT IS PROCESS-WIDE IN PRODUCTION. `translationProviderFor` builds a fresh
 * provider per project per run, so an outage remembered on the instance would be
 * forgotten before the next group asked. Providers take one of these as an
 * option; only the real wiring in `./index.ts` reaches for the shared one, so no
 * test shares state with another.
 */

/**
 * How long an engine stays declared out.
 *
 * One hour, for two conditions that both fix themselves outside this codebase: a
 * DeepL quota that resets with the billing period or is raised in their console,
 * and an API enablement or IAM grant that someone applies in the GCP console.
 * Long enough that a five-minute worker does not rediscover the same 456 twelve
 * times an hour; short enough that a fix is picked up the same morning without a
 * redeploy. The cost of guessing wrong in either direction is one wasted request
 * that returns an error and is not billed.
 */
export const OUTAGE_TTL_MS = 60 * 60 * 1000;

/** An engine's own memory of being unusable. */
export interface ProviderOutage {
  /** Record that this engine cannot be used, and why. */
  declare(reason: string): void;
  /** The reason, while it still stands; `undefined` once it has expired. */
  current(): string | undefined;
}

/** Options only a test sets. */
export interface ProviderOutageOptions {
  ttlMs?: number;
  /** Injected so a test can move time without sleeping. */
  now?: () => number;
}

/** A fresh, empty outage memory. */
export function providerOutage(options: ProviderOutageOptions = {}): ProviderOutage {
  const ttlMs = options.ttlMs ?? OUTAGE_TTL_MS;
  const now = options.now ?? Date.now;
  let until = 0;
  let reason = '';

  return {
    declare(next: string): void {
      until = now() + ttlMs;
      reason = next;
    },
    current(): string | undefined {
      return now() < until ? reason : undefined;
    },
  };
}

/**
 * The process-wide outage memory, one per key.
 *
 * Keyed for the same reason as the catalogue cache: what is out is an ACCOUNT,
 * not a vendor, and folding two credentials into one entry would switch off an
 * engine that was working.
 */
const SHARED = new Map<string, ProviderOutage>();

/** The shared outage memory for `key`, created the first time the key is seen. */
export function sharedProviderOutage(key: string): ProviderOutage {
  const existing = SHARED.get(key);
  if (existing !== undefined) return existing;
  const outage = providerOutage();
  SHARED.set(key, outage);
  return outage;
}
