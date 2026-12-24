/**
 * What a machine-translation request will actually do, computed before it is sent.
 *
 * WHY IT IS A MODULE AND NOT PART OF THE DIALOG. Four numbers decide whether somebody presses the
 * button — how many cells, how many characters, roughly what it costs, and which locales the chain
 * cannot take — and every one of them has to agree with what the server then does. They are pure
 * functions over the same `KeyRecord`s the grid is already holding, so they are testable without a
 * render, and the dialog draws them rather than deriving them.
 *
 * THE NUMBER IS THE WORK, NOT THE SELECTION. Selecting 300 keys and 52 locales is 15,600 cells
 * only if every one of those cells is empty. The count subtracts everything already translated,
 * through `localesNeedingMachineTranslation` — the same function the enqueue path uses — so the
 * figure on screen is what will be queued and charged for, not what was ticked.
 *
 * IT IS PRICED AGAINST THE ENGINE THAT WILL ACTUALLY RUN, which is the correction of 2026-09-15
 * and not a refinement. The first version priced everything at Claude's token rates because that is
 * all `mt-pricing.ts` knew, and the head of the default chain is Google, which bills per character:
 * 36,440 characters came out as **about $0.05** when the real figure is **about $0.73**. Fourteen
 * times too small, in the direction that makes a bill look safe, under a caveat about tokens that
 * no token model had produced.
 *
 * SO HOW EXACT THE FIGURE IS DEPENDS ON THE ENGINE, and the dialog says which:
 *
 *   - **A character-billed engine** (Google) is billed on exactly the quantity this module counts
 *     exactly. The only softness left is the free monthly allowance, which is subtracted from OUR
 *     record of what has been sent — `mtUsage`, written by the worker as it makes each call. That
 *     record is not the provider's ledger and drifts from it by construction, so the figure is
 *     close to exact about the job and approximate about the balance, and the dialog says so.
 *   - **A token-billed engine** (Claude) needs characters turned into tokens, and that is where
 *     {@link CHARS_PER_TOKEN} comes in — a rule of thumb, and the reason the hedge exists at all.
 *     It is printed ONLY when a token engine is doing the work.
 *   - **An unpriced engine** (DeepL, whose rate depends on the account's plan) produces no figure
 *     and says so, rather than a plausible number nobody verified.
 *
 * The alternative — showing no money at all until the bill arrives — is what this product already
 * refused once: `autoRetranslateOutdated` defaults to off precisely so an edit cannot silently
 * spend.
 */

import {
  chainKeyTypeCapability,
  charactersSentInMonth,
  localesNeedingMachineTranslation,
  MT_PROVIDER_BILLING,
  type KeyType,
  type MtUsageByBucket,
  type MtBilling,
  type MtModel,
  type MtProvider,
} from '@locapush/shared';
import type { KeyRecord } from '@/lib/keys';

/**
 * Characters per token, for turning a measured character count into an estimated bill.
 *
 * ANTHROPIC'S OWN PUBLISHED RULE OF THUMB for English prose, and it is a rule of thumb rather than
 * a measurement: the real ratio moves with the language and moves a lot. CJK runs denser — closer
 * to one token per character — so a cost shown for Japanese or Chinese is understated by this
 * constant, and a cost shown for German is roughly right.
 *
 * It is deliberately NOT tuned per locale. A per-language table would be a second set of numbers
 * nobody measured, presented with more confidence than the first; one honest constant with the
 * caveat printed beside it is the smaller lie. When a project has real `mtUsage`, the usage card's
 * figures are measured and should be believed over this one.
 */
export const CHARS_PER_TOKEN = 4;

/**
 * Output tokens per input token, for the half of the bill a character count cannot see.
 *
 * A translation is roughly the length of its source, so the output is roughly the input. Both
 * halves are priced, and the output rate is the larger one, so leaving it out would understate
 * every figure by more than half.
 */
const OUTPUT_TO_INPUT_RATIO = 1;

/**
 * Which engine will do the work, as far as a browser can tell.
 *
 * THE FIRST IN THE CHAIN THAT CAN SERVE THE KEY TYPE — the same rule the worker routes by, through
 * the same `chainKeyTypeCapability`. What a browser CANNOT see is credentials and an engine's
 * locale catalogue, so this is a prediction and every caller has to present it as one: if the head
 * of the chain turns out to be unconfigured at run time, the worker falls through to the next
 * engine and the real bill is that engine's.
 *
 * `undefined` means no engine in the chain can serve the key type at all, which is the case the
 * dialog already reports per locale.
 */
export function predictedEngine(
  chain: readonly MtProvider[],
  query: { sourceLocale: string; targetLocale: string; type: KeyType },
): MtProvider | undefined {
  for (const provider of chain) {
    if (chainKeyTypeCapability([provider], query).can) return provider;
  }
  return undefined;
}

export interface MtEstimateInput {
  keys: readonly KeyRecord[];
  sourceLocale: string;
  /** The locales the user ticked. A locale not in here contributes nothing. */
  locales: readonly string[];
  /** The resolved provider chain, for the routing prediction. */
  chain: readonly MtProvider[];
  /** The model the cost is priced at; from `ProjectDoc.mtModel`. */
  model: MtModel;
  /**
   * True to include cells whose translation the source has outgrown.
   *
   * `false` is "fill the holes"; `true` is "fill the holes AND replace what is stale". The dialog
   * states which in words rather than leaving it to be inferred from a checkbox label.
   */
  includeOutdated: boolean;
  /**
   * The project's own `mtUsage` counters, for the free allowance.
   *
   * THE WHOLE MAP RATHER THAN A NUMBER, because which month and which provider to read cannot be
   * decided before the routing is: the engine is predicted here, from the chain and the key types,
   * and a caller that resolved the figure first would have to predict it a second time and could
   * predict it differently.
   *
   * A map with nothing for this month and this engine leaves the remaining allowance `undefined`
   * rather than full — see `charactersSentInMonth` in `@locapush/shared`, which also says why the number
   * is ours rather than the vendor's and drifts from theirs. Print that caveat wherever it shows.
   */
  usage?: MtUsageByBucket;
  /** Now, for the month the allowance belongs to. Injected so a test can pin the boundary. */
  now?: Date;
}

/** One locale the chain cannot serve, and the chain's own reason. */
export interface MtEstimateRefusal {
  locale: string;
  reason: string;
}

export interface MtEstimate {
  /** The cells that would be queued: selected, empty (or outdated), one per key and locale. */
  cells: readonly { keyId: string; locale: string; reason: 'empty' | 'outdated' }[];
  /** How many keys contribute at least one cell. The dialog says "N of M keys". */
  keysAffected: number;
  /** Cells whose current state is `outdated` rather than `empty`; a subset of `cells`. */
  outdatedCells: number;
  /** Exact: the summed length of the source strings that would be sent. */
  characters: number;
  /**
   * The engine this is priced against, or `undefined` when no engine can take any of it.
   *
   * A PREDICTION, not a fact — see {@link predictedEngine}. It is the engine that would take the
   * largest share of the cells, so the figure describes the bulk of the work rather than the first
   * cell in the list.
   */
  engine: MtProvider | undefined;
  /** How that engine bills, so the caller words its caveat from the billing model rather than guessing. */
  billing: MtBilling | undefined;
  /** Estimated, from {@link CHARS_PER_TOKEN}. Zero for a character-billed engine. */
  estimatedInputTokens: number;
  /**
   * US dollars, or `undefined` when the engine is unpriced.
   *
   * For a character engine this is what the job costs AFTER the free monthly allowance is applied,
   * which is why {@link MtEstimate.freeCharactersRemaining} is beside it: a job entirely inside the
   * allowance costs zero, and printing a non-zero figure for it would mislead in the other
   * direction from the bug this replaced.
   */
  estimatedCostUsd: number | undefined;
  /** Characters of this month's allowance left BEFORE this job, or `undefined` when not applicable. */
  freeCharactersRemaining: number | undefined;
  /** Characters of this job that the allowance covers. */
  freeCharactersUsedByJob: number;
  /** Selected locales the chain cannot serve at all, each with the reason, in selection order. */
  refusals: readonly MtEstimateRefusal[];
  /** Cells inside `cells` that the refusals above account for; they are still sent. */
  unroutableCells: number;
}

/**
 * The estimate.
 *
 * ROUTING IS PREDICTED PER (LOCALE, KEY TYPE) AND CACHED, exactly as `planMachineTranslation` does
 * it and for the same measured reason: the answer cannot vary per cell, and a 5,000-key selection
 * across 52 locales would otherwise ask one pure function a quarter of a million times on every
 * keystroke in the search field.
 */
export function estimateMachineTranslation(input: MtEstimateInput): MtEstimate {
  const selected = new Set(input.locales);
  const cells: { keyId: string; locale: string; reason: 'empty' | 'outdated' }[] = [];
  const keysSeen = new Set<string>();
  const refusals: MtEstimateRefusal[] = [];
  const refusedLocales = new Set<string>();

  let characters = 0;
  let outdatedCells = 0;
  let unroutableCells = 0;

  const verdicts = new Map<string, string | undefined>();
  const refusalFor = (locale: string, type: KeyType): string | undefined => {
    const cacheKey = `${locale}\0${type}`;
    if (verdicts.has(cacheKey)) return verdicts.get(cacheKey);
    // The SAME function the worker routes with — not a copy of the plural rule.
    const verdict = chainKeyTypeCapability(input.chain, {
      sourceLocale: input.sourceLocale,
      targetLocale: locale,
      type,
    });
    const reason = verdict.can ? undefined : verdict.reason;
    verdicts.set(cacheKey, reason);
    return reason;
  };

  for (const record of input.keys) {
    const sourceText = record.translations[input.sourceLocale] ?? '';
    const needed = localesNeedingMachineTranslation(record, {
      sourceLocale: input.sourceLocale,
      includeOutdated: input.includeOutdated,
    });

    for (const locale of needed) {
      if (!selected.has(locale)) continue;

      const reason = record.status[locale] === 'outdated' ? 'outdated' : 'empty';
      cells.push({ keyId: record.id, locale, reason });
      keysSeen.add(record.id);
      if (reason === 'outdated') outdatedCells += 1;
      // The source string is sent once per target locale, so it is counted once per cell.
      characters += sourceText.length;

      const refused = refusalFor(locale, record.type);
      if (refused === undefined) continue;
      unroutableCells += 1;
      if (refusedLocales.has(locale)) continue;
      refusedLocales.add(locale);
      refusals.push({ locale, reason: refused });
    }
  }

  /*
   * The engine is predicted from the FIRST selected locale that produced a cell, and the key type
   * of that cell. Routing is per (locale, key type), so a mixed selection can be split across
   * engines — the dialog says "mostly" rather than "all", and the figure describes the bulk.
   */
  const first = cells[0];
  const firstKey =
    first === undefined ? undefined : input.keys.find((record) => record.id === first.keyId);
  const engine =
    first === undefined || firstKey === undefined
      ? undefined
      : predictedEngine(input.chain, {
          sourceLocale: input.sourceLocale,
          targetLocale: first.locale,
          type: firstKey.type,
        });
  const billing = engine === undefined ? undefined : MT_PROVIDER_BILLING[engine];

  let estimatedInputTokens = 0;
  let estimatedCostUsd: number | undefined;
  let freeCharactersRemaining: number | undefined;
  let freeCharactersUsedByJob = 0;

  if (billing?.kind === 'characters' && engine !== undefined) {
    // Exact quantity, exact rate. The only softness is the allowance, and that is a running total
    // rather than a guess.
    const used = charactersSentInMonth(input.usage, input.now ?? new Date(), engine);
    if (used !== undefined) {
      freeCharactersRemaining = Math.max(0, billing.freeCharactersPerMonth - used);
      freeCharactersUsedByJob = Math.min(characters, freeCharactersRemaining);
    }
    const billable = characters - freeCharactersUsedByJob;
    estimatedCostUsd = (billable / 1_000_000) * billing.usdPerMillionCharacters;
  } else if (billing?.kind === 'tokens') {
    estimatedInputTokens = Math.ceil(characters / CHARS_PER_TOKEN);
    const rate = billing.ratesByModel[input.model];
    const perToken = (perMTok: number): number => perMTok / 1_000_000;
    estimatedCostUsd =
      (estimatedInputTokens * perToken(rate.inputPerMTok) +
        estimatedInputTokens * OUTPUT_TO_INPUT_RATIO * perToken(rate.outputPerMTok)) *
      billing.multiplier;
  }
  // `unpriced` and "no engine at all" both leave `estimatedCostUsd` undefined, which is the signal
  // to print the reason rather than a number.

  return {
    cells,
    keysAffected: keysSeen.size,
    outdatedCells,
    characters,
    engine,
    billing,
    estimatedInputTokens,
    estimatedCostUsd,
    freeCharactersRemaining,
    freeCharactersUsedByJob,
    refusals,
    unroutableCells,
  };
}
