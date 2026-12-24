/**
 * What the configured chain can and cannot do, computed in the browser, for the
 * Settings card that says so out loud.
 *
 * WHY THIS EXISTS. The product owner, 2026-09-11: "with the chain at google,
 * deepl, claude and no Anthropic credential, every plural key is unroutable,
 * because a text translation API cannot invent plural categories. The Settings
 * screen should say plainly which key types the configured chain can and cannot
 * handle, rather than leaving the user to discover it from a queue that never
 * drains."
 *
 * WHAT IS KNOWABLE HERE AND WHAT IS NOT — the whole design of this module.
 * Routing asks three questions of each engine, and only one of them is pure:
 *
 * | question                       | where the answer lives                    | here? |
 * | ------------------------------ | ----------------------------------------- | ----- |
 * | can it serve this KEY TYPE?    | arithmetic over CLDR plural categories    | YES   |
 * | is it configured?              | Cloud Secret Manager, read by the worker  | no    |
 * | does it carry this LOCALE?     | the engine's own list-languages endpoint  | no    |
 *
 * So this computes the first and claims nothing about the other two. It calls
 * `chainKeyTypeCapability` — the same function every provider's `capabilities`
 * begins with, and the same one the bulk bar counts with — rather than
 * re-deriving the plural rule, which is what keeps the card, the bar and the
 * worker from ever disagreeing.
 *
 * The consequence, stated rather than hidden: a key type reported as servable
 * here can still turn out unroutable for a locale no configured engine carries.
 * That is measured by the worker, not predicted, and reaches the panel as
 * `KeyDoc.mtUnroutable` — the Keys screen's `Unroutable` filter. The card says
 * this in as many words; a card that implied it had checked the credentials
 * would be worse than one that said nothing.
 */

import { chainKeyTypeCapability, type KeyType, type MtProvider } from '@locapush/shared';

/** The two key types, in the order the card lists them. */
export const MT_KEY_TYPES: readonly KeyType[] = ['text', 'plural'];

/** One target locale the chain cannot serve for a key type, and why. */
export interface MtChainRefusal {
  locale: string;
  reason: string;
}

/** What the chain can do with one key type, across the project's target locales. */
export interface MtChainKeyTypeVerdict {
  type: KeyType;
  /** Target locales nothing about the key type stops the chain from serving. */
  servable: readonly string[];
  /** Target locales the key-type rule alone rules out, each with the chain's reason. */
  refused: readonly MtChainRefusal[];
}

/**
 * The verdict per key type, over the project's real target locales.
 *
 * PER LOCALE AND NOT ONE BLANKET ANSWER, even though today's rule happens to
 * refuse every plural for a chain of character engines. The two refusals
 * `plainTextCapability` gives are different facts — `en -> ar` needs forms that
 * cannot be invented, `en -> de` needs ICU structure preserved — and only the
 * second becomes possible when the ICU protection layer lands. A summary that
 * collapsed them would start lying on the day half the locales change answer.
 */
export function summariseMtChain(input: {
  chain: readonly MtProvider[];
  sourceLocale: string;
  /** The project's target locales; the source locale is never machine-translated. */
  locales: readonly string[];
}): MtChainKeyTypeVerdict[] {
  const targets = input.locales.filter((locale) => locale !== input.sourceLocale);
  return MT_KEY_TYPES.map((type) => {
    const servable: string[] = [];
    const refused: MtChainRefusal[] = [];
    for (const locale of targets) {
      const verdict = chainKeyTypeCapability(input.chain, {
        sourceLocale: input.sourceLocale,
        targetLocale: locale,
        type,
      });
      if (verdict.can) servable.push(locale);
      else refused.push({ locale, reason: verdict.reason });
    }
    return { type, servable, refused };
  });
}

/** The distinct reasons in a verdict, in the order met, so the card prints each once. */
export function distinctReasons(verdict: MtChainKeyTypeVerdict): string[] {
  const reasons: string[] = [];
  for (const refusal of verdict.refused) {
    if (!reasons.includes(refusal.reason)) reasons.push(refusal.reason);
  }
  return reasons;
}
