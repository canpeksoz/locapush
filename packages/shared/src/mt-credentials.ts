/**
 * Which machine-translation engines this DEPLOY can actually call, as opposed to which ones the
 * chain names.
 *
 * WHY IT MOVED HERE, 2026-09-14. `SECRETS_WITH_A_VERSION` lived in `functions/src/mt/secrets.ts`,
 * where the deploy needs it, and the panel had no access to it at all. So the Settings card
 * answered a question nobody asked — "could these engines produce plurals in principle?" — with a
 * confident yes, while the truthful answer was that not one engine in the chain had a credential.
 * The card printed "Plural keys: this chain can produce them in all 1 target locale" on a
 * deployment where no plural key could be translated at all, and `docs/m5a-prompt.md` had been
 * telling the app author the opposite, in bold, for two days.
 *
 * THE LIST IS STILL A CONSTANT IN THE TREE, AND STILL MUST BE. `functions/src/mt/secrets.ts`
 * explains why in full: the binding decision is made at MODULE LOAD during firebase-tools'
 * discovery run, which is given almost no environment — not `functions/.env*`, not the deployer's
 * shell — so it cannot be read from configuration. What changed is only that the constant lives
 * where both the deploy and the panel can import it. `@locapush/shared` is inlined into the functions
 * bundle by esbuild, so the discovery run still sees a literal.
 *
 * WHAT THIS CAN AND CANNOT SEE, and the card is required to say so:
 *
 * | engine   | credential                | visible from here?                                  |
 * | -------- | ------------------------- | --------------------------------------------------- |
 * | `claude` | `ANTHROPIC_API_KEY`       | YES — the list below is the deploy's own decision    |
 * | `deepl`  | `DEEPL_API_KEY`           | YES — same list                                      |
 * | `google` | none: ADC, no API key     | **NO** — needs the Cloud Translation API enabled and |
 * |          |                           | an IAM role, both facts in Google Cloud, not here    |
 *
 * Cloud Translation v3 takes no API key at all (it authenticates as the function's service
 * account), so `google` cannot be reported as configured or unconfigured by any constant. That is
 * not a gap to paper over with a guess: it is stated, and the thing that can actually answer it is
 * the provider's own `capabilities()` call at run time, which the worker already makes.
 *
 * A PANEL BUILD CAN BE OLDER THAN A FUNCTIONS DEPLOY. Both read this list, but they ship as two
 * artifacts, so the panel's answer is "as of this build" and says that too. It is still enormously
 * better than the previous answer, which was not about credentials at all.
 */

import type { MtProvider } from './mt-provider';

/**
 * The secrets this deploy may bind, because they have an ENABLED version in Cloud Secret Manager
 * for the project being deployed to.
 *
 * EDIT THIS LIST WHEN A SECRET GETS ITS FIRST VERSION, in the same change that runs
 * `firebase functions:secrets:set <NAME>`; until then the provider that needs it reports itself
 * unavailable and the worker skips it. Adding a name whose secret has no version puts the deploy
 * back into the failure documented at the top of `functions/src/mt/secrets.ts`, and it is not a
 * silent one — every function in the codebase fails to deploy, health check included.
 *
 * Empty on 2026-09-11 and still empty on 2026-09-14: `ANTHROPIC_API_KEY` exists in `__FIREBASE_PROJECT_ID__`
 * with no version, `DEEPL_API_KEY` does not exist, and machine translation is therefore off in
 * production.
 */
export const SECRETS_WITH_A_VERSION: readonly string[] = [];

/** The secret an engine needs, or `null` when it needs none because it authenticates another way. */
export const MT_PROVIDER_SECRET: Readonly<Record<MtProvider, string | null>> = {
  // Cloud Translation v3 supports no API key: it uses Application Default Credentials, which inside
  // a 2nd-gen function are the attached service account's. See docs/SELF-HOSTING.md, step 6.
  google: null,
  deepl: 'DEEPL_API_KEY',
  claude: 'ANTHROPIC_API_KEY',
};

/**
 * What this build can say about one engine's credential.
 *
 * `unknown-here` is a first-class answer rather than an absence. An engine whose readiness lives in
 * Google Cloud is not "probably fine"; it is a question this artifact cannot answer, and a card
 * that rendered it as either yes or no would be inventing a measurement.
 */
export type MtCredentialState = 'configured' | 'missing-secret' | 'unknown-here';

export function mtCredentialState(provider: MtProvider): MtCredentialState {
  const secret = MT_PROVIDER_SECRET[provider];
  if (secret === null) return 'unknown-here';
  return SECRETS_WITH_A_VERSION.includes(secret) ? 'configured' : 'missing-secret';
}

/**
 * The engines of a chain that this build knows are unusable, in chain order.
 *
 * Deliberately NOT "the engines that will work": the complement of this list is engines that are
 * either configured or unknowable, and lumping those together is the conflation that produced the
 * bug. A caller that wants a positive claim has to ask for `configured` explicitly.
 */
export function chainMissingSecrets(chain: readonly MtProvider[]): MtProvider[] {
  return chain.filter((provider) => mtCredentialState(provider) === 'missing-secret');
}
