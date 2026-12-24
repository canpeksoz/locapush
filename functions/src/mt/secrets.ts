/**
 * Credentials that a deploy is allowed not to have.
 *
 * THE PROBLEM, MEASURED RATHER THAN RECALLED. `firebase deploy --only functions`
 * failed on 2026-09-11 with
 *
 * ```
 * Error: Cloud Secret Manager has no latest version of the secret defined by param ANTHROPIC_API_KEY
 * ```
 *
 * The secret EXISTS in Secret Manager; it carries no version. Two independent
 * checks in firebase-tools 15.6.0 make that fatal, and both had to be found
 * before this file could be written, because closing one leaves the other:
 *
 * 1. `lib/deploy/functions/params.js` -> `handleSecret`, which throws that exact
 *    message for every DECLARED secret param without a latest version. The
 *    declaration alone is enough: `defineSecret()` pushes onto the SDK's global
 *    `declaredParams` (`firebase-functions/lib/params/index.js`) and the runtime
 *    loader copies all of them into the deploy manifest's `params`
 *    (`lib/runtime/loader.js`), whether or not any function uses them. So a
 *    top-level `defineSecret` that nothing binds still blocks the deploy.
 * 2. `lib/deploy/functions/validate.js` -> `validateSecretVersions`, which
 *    resolves `latest` for every secret BOUND to an endpoint and fails the
 *    deploy if it does not resolve to an ENABLED version. This one fires on the
 *    `secrets` array, and it fires for a plain string name too — the array's
 *    type is `SupportedSecretParam[] = (string | SecretParam | ...)[]`, so
 *    writing the name as a string does not dodge it.
 *
 * WHAT THE SDK OFFERS INSTEAD: nothing. In firebase-functions 7.3.2 —
 * `npm view firebase-functions version` says 7.3.2 is also the latest published
 * release — `defineSecret(name, options?)` takes `SecretParamOptions`, which is
 * `{ label?, description? }` and has no `optional` and no `default`
 * (`node_modules/firebase-functions/lib/params/types.d.ts`). The published guide
 * at https://firebase.google.com/docs/functions/config-env documents only that
 * secret params are "checked against existence in Cloud Secret Manager" at
 * deploy time. There is no optional secret. The only way a deploy can succeed
 * without a version is for the secret to be neither declared nor bound.
 *
 * WHY THE DECISION IS A CONSTANT IN THE TREE AND NOT AN ENV VAR. It has to be
 * made at MODULE LOAD, during the CLI's discovery run, and discovery is given
 * almost no environment: `lib/deploy/functions/prepare.js` -> `loadCodebases`
 * passes `loadFirebaseEnvs()` plus `GOOGLE_CLOUD_QUOTA_PROJECT`, and
 * `runtimes/node/index.js` -> `spawnFunctionsProcess` adds only
 * `FUNCTIONS_CONTROL_API`, `HOME`, `PATH` and `NODE_ENV`. `functions/.env*` is
 * loaded AFTER discovery, for parameter resolution, so nothing in
 * `.env.__FIREBASE_PROJECT_ID__` can be read here, and the deployer's own shell environment
 * is not forwarded either. A committed constant is what is left — which is also
 * the arrangement `.env.__FIREBASE_PROJECT_ID__` argues for in its own header: the tree says
 * what production is running, instead of a file that rides no commit.
 */

import { defineSecret, type SecretParam } from 'firebase-functions/params';
import { SECRETS_WITH_A_VERSION } from '@locapush/shared';

/**
 * THE LIST MOVED TO `@locapush/shared` ON 2026-09-14, and the reason is a bug it caused here.
 *
 * It was declared in this file, where only the deploy could see it. The Settings card therefore
 * had no way to say which engines were configured, so it said what it could compute instead —
 * "this chain can produce plurals in all N target locales" — on a deployment where this list was
 * empty and no plural key could be translated at all.
 *
 * Nothing about the deploy-time contract changed. It is still a constant resolved at MODULE LOAD,
 * because discovery is given almost no environment (see the header above); `@locapush/shared` is inlined
 * into this bundle by esbuild, so the literal still reaches `defineSecret` the same way. The only
 * difference is that the panel can now import the same declaration instead of guessing.
 *
 * EDIT IT THERE, in `packages/shared/src/mt-credentials.ts`, in the same change that runs
 * `firebase functions:secrets:set <NAME>`.
 */

/** A credential that may or may not exist, and what a function does with it. */
export interface OptionalSecret {
  /** The Secret Manager secret name, which is also the environment variable's. */
  readonly name: string;
  /**
   * Spread into a function's `secrets` option: `secrets: [...X.binding]`.
   *
   * One param when this deploy binds it, EMPTY when it does not — an empty
   * spread is how a function stops referencing a secret without the call site
   * growing a conditional.
   */
  readonly binding: readonly SecretParam[];
  /**
   * The value at runtime, or `undefined` when there is none.
   *
   * Read from `process.env` rather than through `SecretParam.value()` for two
   * reasons: an unbound secret has no param to read through at all, and
   * `value()` collapses a missing secret to `''` after logging a warning
   * (`SecretParam.runtimeValue()` returns `val || ''`), so a caller that trusted
   * it would build a client with an empty API key and get a 401 per cell
   * instead of an engine that says it is not configured. Empty string is folded
   * into `undefined` here for the same reason.
   */
  value(): string | undefined;
}

/**
 * Declare a credential whose absence must not break the deploy.
 *
 * The asymmetry is deliberate: the BINDING is decided here, at deploy time, from
 * the list above; the VALUE is decided at runtime, from the environment. They
 * are two different facts and neither is inferred from the other — a secret that
 * is bound but somehow empty still reports `undefined`, so the provider built
 * from it is unavailable rather than broken.
 */
export function optionalSecret(name: string): OptionalSecret {
  const binding = SECRETS_WITH_A_VERSION.includes(name) ? [defineSecret(name)] : [];
  return {
    name,
    binding,
    value(): string | undefined {
      const value = process.env[name];
      return value === undefined || value === '' ? undefined : value;
    },
  };
}
