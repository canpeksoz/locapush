/**
 * The deploy-blocking half of "credentials are optional", asserted where it can
 * actually be measured.
 *
 * WHAT IS UNDER TEST IS A DEPLOY, WHICH NO UNIT TEST CAN RUN. So this measures
 * the two facts `firebase deploy` reads — and only those two, because they are
 * the ones that failed on 2026-09-11 with `Cloud Secret Manager has no latest
 * version of the secret defined by param ANTHROPIC_API_KEY`:
 *
 * 1. the SDK's global `declaredParams`, which the runtime loader copies into the
 *    manifest's `params` and which firebase-tools resolves one by one
 *    (`handleSecret`), failing on any secret without a latest version — whether
 *    or not a function uses it;
 * 2. a function's `__endpoint.secretEnvironmentVariables`, which firebase-tools
 *    validates separately (`validateSecretVersions`), failing on any bound
 *    secret whose `latest` does not resolve to an ENABLED version.
 *
 * EACH ASSERTION HAS A LIVENESS CONTROL IN THE SAME TEST, because both are
 * absence checks and an absence check passes for free if the instrument is
 * pointed at nothing: an empty array proves as much when the field was renamed
 * as when the secret is genuinely unbound. The controls declare and bind a
 * secret of their own and require it to SHOW UP in the same place that was just
 * found empty.
 */

import { describe, expect, it } from 'vitest';
import { declaredParams, defineSecret } from 'firebase-functions/params';
import { onSchedule } from 'firebase-functions/scheduler';
import { ANTHROPIC_API_KEY } from '../src/mt/client';
import { mtWorkerScheduled } from '../src/mt/worker';
import { BYO_KEK_SECRET } from '../src/engine-keys/crypto';
import {
  clearEngineKeyCallable,
  getEngineKeyStatusCallable,
  setEngineKeyCallable,
} from '../src/engine-keys/callables';

/** What firebase-tools reads off a deployed function; not in the public types. */
function secretsBoundTo(fn: unknown): string[] {
  const endpoint = (fn as { __endpoint?: { secretEnvironmentVariables?: { key: string }[] } })
    .__endpoint;
  return (endpoint?.secretEnvironmentVariables ?? []).map((secret) => secret.key);
}

describe('an optional secret with no version', () => {
  it('declares no param, so nothing asks Secret Manager to resolve it', () => {
    expect(ANTHROPIC_API_KEY.binding).toHaveLength(0);
    expect(declaredParams.map((param) => param.name)).not.toContain('ANTHROPIC_API_KEY');

    // THE CONTROL. `declaredParams` is a module-global the SDK pushes onto at
    // `defineSecret` time; if this import ever stopped pointing at the same
    // global -- a bundling change, a major version bump, a rename -- the
    // assertion above would pass against an array that could never contain
    // anything. This proves it can.
    defineSecret('MT_TEST_CONTROL_DECLARED');
    expect(declaredParams.map((param) => param.name)).toContain('MT_TEST_CONTROL_DECLARED');
  });

  it('BYO_KEY_ENCRYPTION_KEY is off by default: undeclared, and bound to no BYO callable', () => {
    expect(BYO_KEK_SECRET.name).toBe('BYO_KEY_ENCRYPTION_KEY');
    expect(BYO_KEK_SECRET.binding).toHaveLength(0);
    expect(declaredParams.map((param) => param.name)).not.toContain('BYO_KEY_ENCRYPTION_KEY');
    for (const fn of [setEngineKeyCallable, clearEngineKeyCallable, getEngineKeyStatusCallable]) {
      expect(secretsBoundTo(fn)).toEqual([]);
    }
  });

  it('binds nothing to the worker, so the deploy has no version to validate', () => {
    expect(secretsBoundTo(mtWorkerScheduled)).toEqual([]);

    // THE CONTROL, for the same reason and against the same reader: a function
    // that DOES bind a secret must come back non-empty through `secretsBoundTo`.
    const bound = onSchedule(
      { schedule: 'every 24 hours', secrets: [defineSecret('MT_TEST_CONTROL_BOUND')] },
      () => Promise.resolve(),
    );
    expect(secretsBoundTo(bound)).toEqual(['MT_TEST_CONTROL_BOUND']);
  });

  it('reads its value from the environment, and folds an empty one into undefined', () => {
    // The runtime half, which is independent of the binding: a bound secret that
    // somehow arrives empty must read as "no credential" rather than as `''`,
    // because `''` is what `SecretParam.value()` returns for a missing secret
    // and what would otherwise be handed to the Anthropic client.
    const before = process.env.ANTHROPIC_API_KEY;
    try {
      delete process.env.ANTHROPIC_API_KEY;
      expect(ANTHROPIC_API_KEY.value()).toBeUndefined();

      process.env.ANTHROPIC_API_KEY = '';
      expect(ANTHROPIC_API_KEY.value()).toBeUndefined();

      process.env.ANTHROPIC_API_KEY = 'sk-ant-not-a-real-key';
      expect(ANTHROPIC_API_KEY.value()).toBe('sk-ant-not-a-real-key');
    } finally {
      if (before === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = before;
    }
  });
});
