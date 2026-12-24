/**
 * What the configured chain can do TODAY, as opposed to what its engines could do in principle.
 *
 * WHY THIS IS A SEPARATE MODULE FROM `mt-chain-summary.ts`. That one answers "can these engines
 * produce this key type at all", which is arithmetic over CLDR plural categories and is true
 * whatever is deployed. This one answers "does this deployment have what it takes to call them",
 * which is a fact about credentials. The card used to print only the first and phrase it as though
 * it were the second: on 2026-09-14 it said "Plural keys: this chain can produce them in all 1
 * target locale" while `SECRETS_WITH_A_VERSION` was empty and no cell of any kind could be
 * translated.
 *
 * The two must stay visibly separate on screen, which is why they are separate here. A single
 * merged verdict would have to pick one of them to be silent about.
 */

import {
  MT_PROVIDER_SECRET,
  mtCredentialState,
  type MtCredentialState,
  type MtProvider,
} from '@locapush/shared';

/** One engine of the chain, and what this build knows about its credential. */
export interface MtEngineReadiness {
  provider: MtProvider;
  state: MtCredentialState;
  /** The secret it needs, or `null` when it authenticates without one. */
  secret: string | null;
}

export interface MtChainReadiness {
  engines: readonly MtEngineReadiness[];
  /** True when no engine is `configured` — so nothing is known to be callable. */
  noneConfigured: boolean;
  /** True when at least one engine's readiness cannot be read from this artifact. */
  anyUnknown: boolean;
  /**
   * Engines that could produce a PLURAL if they had a credential, but do not have one.
   *
   * Plurals are the case that made this visible: `plainTextCapability` refuses every plural
   * unconditionally, so `claude` is the only engine in this build that can produce one, and a
   * missing `ANTHROPIC_API_KEY` means every plural key stays in its source language however many
   * engines the chain names.
   */
  pluralBlockedBy: readonly MtEngineReadiness[];
}

/**
 * Which engines can produce plural forms at all, if configured.
 *
 * It restates the rule the worker routes by — `plainTextCapability` refuses every plural for
 * `google` and `deepl`, regardless of locale — and a restatement is a second copy, so it is written
 * as a total `Record` over `MtProvider`: adding an engine to that union is a COMPILE ERROR here
 * rather than a quiet `false`. `mt-chain-summary.ts` calls the real rule and is what the card's
 * capability list is built from; this exists only to name the engine a missing credential is
 * blocking, which the capability rule cannot say because it does not know about credentials.
 */
const PRODUCES_PLURALS: Readonly<Record<MtProvider, boolean>> = {
  google: false,
  deepl: false,
  claude: true,
};

/**
 * The credential lookup is a parameter with a default, for the same reason `lib/keys.ts` takes a
 * `Firestore` rather than importing one: the real one reads a constant that is EMPTY today, so
 * every `configured` branch would otherwise be unreachable from a test, and an unreachable branch
 * is one nobody has ever run. Production passes nothing and gets the real answer.
 */
export function chainReadiness(
  chain: readonly MtProvider[],
  stateOf: (provider: MtProvider) => MtCredentialState = mtCredentialState,
): MtChainReadiness {
  const engines: MtEngineReadiness[] = chain.map((provider) => ({
    provider,
    state: stateOf(provider),
    secret: MT_PROVIDER_SECRET[provider],
  }));

  return {
    engines,
    noneConfigured: !engines.some((engine) => engine.state === 'configured'),
    anyUnknown: engines.some((engine) => engine.state === 'unknown-here'),
    pluralBlockedBy: engines.filter(
      (engine) => PRODUCES_PLURALS[engine.provider] && engine.state === 'missing-secret',
    ),
  };
}

/**
 * The sentence for one engine, in the card's voice.
 *
 * `unknown-here` gets a sentence of its own rather than being folded into either answer: an engine
 * whose readiness lives in Google Cloud has not been checked, and saying so is the difference
 * between a report and a guess.
 */
export function describeEngine(engine: MtEngineReadiness): string {
  if (engine.state === 'configured') {
    return `${engine.provider}: ${engine.secret ?? 'credential'} has a version in this deploy.`;
  }
  if (engine.state === 'missing-secret') {
    return `${engine.provider}: ${engine.secret ?? 'its credential'} is not set, so this engine is skipped.`;
  }
  return `${engine.provider}: no API key to check — it signs in with this project’s Google Cloud identity, so whether it works depends on the Cloud Translation API being enabled and the role being granted. This panel cannot see either.`;
}
