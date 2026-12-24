/**
 * Every provider is priced by the model it actually bills on.
 *
 * WHAT WENT WRONG, 2026-09-15. `MT_MODEL_RATES` is keyed by `MtModel`, which is the two Claude
 * models, and for a while it was the only rate table there was. `docs/mt-providers.md` recorded the
 * consequence in as many words — *"`mt-pricing.ts` … knows Claude models only. Google and DeepL
 * therefore report no usage at all — they bill per character"* — and then Google became the head of
 * the default chain and the note was never closed. The translate dialog priced 36,440 characters of
 * Google work at Claude's token rates: **about $0.05** where the real figure is **about $0.73**.
 *
 * THE POINT OF THIS FILE IS THE AGREEMENT, not the numbers. A rate is a fact about a vendor that
 * this repo can only record; what it CAN check is that every provider the chain may resolve to has
 * a billing model, that the model matches how that vendor charges, and that no provider is priced
 * by a model it does not use. That is the disagreement that produced a figure fourteen times too
 * small, and it is the one a test can catch.
 */

import { describe, expect, it } from 'vitest';
import { MT_PROVIDERS } from '../src/mt-provider';
import { MT_MODEL_RATES, MT_PROVIDER_BILLING } from '../src/mt-pricing';

describe('every provider has a billing model', () => {
  it('covers MT_PROVIDERS exactly — no provider unpriced by omission', () => {
    // Control: the list is not empty, so the loop below measures something.
    expect(MT_PROVIDERS.length).toBeGreaterThan(0);
    expect(Object.keys(MT_PROVIDER_BILLING).sort()).toEqual([...MT_PROVIDERS].sort());
  });

  it.each(MT_PROVIDERS)('%s carries a complete, positive rate for its own model', (provider) => {
    const billing = MT_PROVIDER_BILLING[provider];

    switch (billing.kind) {
      case 'characters':
        expect(billing.usdPerMillionCharacters).toBeGreaterThan(0);
        expect(billing.freeCharactersPerMonth).toBeGreaterThanOrEqual(0);
        break;
      case 'tokens':
        // Priced per model, and every model must be in it: a model missing from the table would
        // throw at the point of pricing rather than at the point of adding the model.
        expect(Object.keys(billing.ratesByModel).sort()).toEqual(
          Object.keys(MT_MODEL_RATES).sort(),
        );
        for (const rate of Object.values(billing.ratesByModel)) {
          expect(rate.inputPerMTok).toBeGreaterThan(0);
          expect(rate.outputPerMTok).toBeGreaterThan(0);
        }
        expect(billing.multiplier).toBeGreaterThan(0);
        break;
      case 'unpriced':
        // An unverified rate is allowed, but it must say why in a sentence somebody can read —
        // this string is printed verbatim where a figure would otherwise go.
        expect(billing.why.length).toBeGreaterThan(30);
        break;
    }
  });
});

describe('the billing model matches how the vendor charges', () => {
  /*
   * THE JOIN THIS FILE EXISTS FOR. These three facts are about vendors rather than about code, so
   * they are written down once, here, where a change to `MT_PROVIDER_BILLING` has to come past
   * them. Changing Google to `tokens` — which is exactly the mistake that shipped — turns this red.
   */
  it('google bills per character', () => {
    expect(MT_PROVIDER_BILLING.google.kind).toBe('characters');
  });

  it('deepl bills per character, and this build has no verified rate for it', () => {
    // Not `characters` with an invented number: DeepL's price depends on whether the key is Free
    // or Pro, so a single figure would be right for one account and wrong for another.
    expect(MT_PROVIDER_BILLING.deepl.kind).toBe('unpriced');
  });

  it('claude bills per token, at the batch multiplier', () => {
    const billing = MT_PROVIDER_BILLING.claude;
    expect(billing.kind).toBe('tokens');
    if (billing.kind !== 'tokens') return;
    // Everything this worker sends goes through Message Batches, documented at half price.
    expect(billing.multiplier).toBe(0.5);
  });

  it('no character engine is priced with a token rate, or the other way round', () => {
    // The generalisation of the bug: the two units must never be mixed, whichever provider it is.
    for (const provider of MT_PROVIDERS) {
      const billing = MT_PROVIDER_BILLING[provider];
      if (billing.kind === 'characters') {
        expect(billing, `${provider} bills per character`).not.toHaveProperty('ratesByModel');
      }
      if (billing.kind === 'tokens') {
        expect(billing, `${provider} bills per token`).not.toHaveProperty(
          'usdPerMillionCharacters',
        );
      }
    }
  });

  it('prices the measured example the way the product owner measured it', () => {
    /*
     * 36,440 characters — the figure the dialog showed on screen — at Google's rate.
     * 36,440 / 1,000,000 x $20 = $0.7288, which rounds to the $0.73 the product owner computed.
     * The old code produced $0.05. This assertion is the arithmetic, not a rendering.
     */
    const billing = MT_PROVIDER_BILLING.google;
    expect(billing.kind).toBe('characters');
    if (billing.kind !== 'characters') return;
    const cost = (36_440 / 1_000_000) * billing.usdPerMillionCharacters;
    expect(cost).toBeCloseTo(0.73, 2);
    expect(cost).not.toBeCloseTo(0.05, 2);
  });
});
