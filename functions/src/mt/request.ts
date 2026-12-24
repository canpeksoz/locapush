/**
 * What one machine translation asks for, and what its answer means.
 *
 * Everything in this file is pure: no Firestore, no network, no clock. That is
 * deliberate and it is what makes the interesting decisions -- the shape of a
 * request, and what an `expired` or refused result does to a queue document --
 * testable without an emulator and without spending a cent.
 */

import type { KeyType, MtModel, MtUsageDelta, TranslationRequest } from '@locapush/shared';
import {
  categoriesMissingNumber,
  resolveLocale,
  isRtlLocale,
  brokenIcuQuoting,
  placeholdersMatch,
  validatePluralCategories,
} from '@locapush/shared';
import { createHash } from 'node:crypto';
import type { MtBatchIndividualResponse, MtBatchRequest } from './client';

/**
 * Long enough that a translated string is never cut off, short enough that a
 * model which decides to explain itself instead of translating stops quickly.
 * Translations are one sentence to one paragraph; nothing here approaches this.
 */
const MAX_TOKENS = 2048;

/**
 * The JSON shape every request is constrained to.
 *
 * The classic way to force JSON out of a model was to prefill the assistant turn
 * with `{`. Assistant prefill is REMOVED on these models and returns a 400, so
 * that trick is not available and structured outputs is the replacement:
 * `output_config.format`, not the deprecated top-level `output_format`.
 *
 * One field, not two. A `notes` or `confidence` field would be a second thing
 * the model has to be right about, and nothing downstream reads either.
 */
const TRANSLATION_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    translation: {
      type: 'string',
      description: 'The translated string, and nothing else.',
    },
  },
  required: ['translation'],
  additionalProperties: false,
};

/**
 * `custom_id` is how a result finds its queue document, and it cannot BE the
 * queue document id.
 *
 * The API constrains it to `^[a-zA-Z0-9_-]{1,64}$` (checked against the current
 * reference, not recalled). A queue document id is `${keyId}:${locale}` and a
 * keyId is a dotted key name, so `app.home.title:pt-BR` fails that pattern twice
 * over -- on the dots and on the colon -- and a long namespaced key name can
 * also pass 64 characters. A truncated or sanitised id would collide silently:
 * `app.home.title` and `app-home-title` would become the same request, and one
 * key would get the other's translation with no error anywhere.
 *
 * So the id is hashed. 160 bits of SHA-256, hex, prefixed with a letter so the
 * value never looks like a number to anything that guesses: 41 characters,
 * inside the pattern, and collision-free in any batch this system will ever
 * submit. The reverse mapping is not stored -- the worker rebuilds it by hashing
 * the ids of the queue documents that carry the batch id (see `worker.ts`),
 * which is also what keeps a result from ever being matched by POSITION.
 */
export function customIdFor(queueDocId: string): string {
  return `q${createHash('sha256').update(queueDocId).digest('hex').slice(0, 40)}`;
}

/**
 * Everything one cell's request needs to know.
 *
 * The provider-agnostic half is {@link TranslationRequest} — key name, source
 * text, type, placeholders, target locale, plural categories and description —
 * and it arrives from the worker already computed, because the CONTRACT says a
 * provider is told which placeholders and which plural categories it must
 * preserve rather than deriving them itself. What is added here is Claude's:
 * the queue document id it hashes into a `custom_id`, the model, and the source
 * locale the whole run shares.
 */
export interface MtTranslationRequestInput extends TranslationRequest {
  /** `${keyId}:${locale}`; hashed into the `custom_id`. */
  queueDocId: string;
  model: MtModel;
  sourceLocale: string;
}

/** A human name for a locale, falling back to the code when it is not in the registry. */
function localeLabel(code: string): string {
  const info = resolveLocale(code);
  if (info === undefined) return code;
  return `${info.englishName} (${info.nativeName}, ${info.code})`;
}

/**
 * The instructions, which are the same for every cell in a locale group except
 * for the strings they name.
 *
 * NO `cache_control` HERE. The natural instinct is to cache a system prompt that
 * repeats across 500 requests, but the minimum cacheable prefix on these models
 * is measured in thousands of tokens and this one is a few hundred: a breakpoint
 * would cache nothing while looking like an optimisation. `pricing.ts` records
 * that the cache counters are consequently zero, and why they are still summed.
 */
function systemPrompt(input: MtTranslationRequestInput): string {
  const lines = [
    'You translate user-interface strings for a mobile application.',
    `Translate from ${localeLabel(input.sourceLocale)} into ${localeLabel(input.targetLocale)}.`,
    '',
    'Rules:',
    '- Return the translation only. No preamble, no explanation, no quotes around it.',
    '- Keep the register and length of UI copy: this text appears on a screen, not in prose.',
    '- Leave every placeholder exactly as written, spelling and case included. A placeholder is',
    '  a name in braces, e.g. {count} or {userName}. Do not translate, reorder into a different',
    '  set, add or drop one. You may move one within the sentence if the target grammar needs it.',
    '- Leave product names, brand names and code identifiers untranslated.',
  ];

  if (input.type === 'plural') {
    // The categories are the locale's, not the source's: English needs `one` and
    // `other`, Arabic needs six, and a plural that declares the wrong set is
    // rejected by `validateTranslation` below rather than shipped half-right.
    // They arrive on the request rather than being computed here — see
    // `TranslationRequest.pluralCategories`.
    const categories = input.pluralCategories;
    lines.push(
      '- This string is an ICU plural. Return an ICU plural with the SAME argument name and',
      `  exactly these categories for ${input.targetLocale}: ${categories.join(', ')}.`,
      '  Shape: {argument, plural, category{message} category{message}}. `#` inside a message',
      '  stands for the number and must be kept.',
    );
  }

  if (isRtlLocale(input.targetLocale)) {
    // Recorded because the bundle format carries direction per locale, so a
    // translation that arrives wrapped in directional marks would ship them.
    lines.push(
      '- This language is written right to left. Return plain text: no directional control',
      '  characters, no bidi marks.',
    );
  }

  return lines.join('\n');
}

/** The cell's own text, and the context a translator would ask for. */
function userPrompt(input: MtTranslationRequestInput): string {
  const parts = [`Key: ${input.keyName}`];
  if (input.description.trim() !== '') parts.push(`Context: ${input.description.trim()}`);
  const { placeholders } = input;
  if (placeholders.length > 0) {
    parts.push(`Placeholders that must survive: ${placeholders.map((n) => `{${n}}`).join(', ')}`);
  }
  parts.push('', 'Source string:', input.sourceText);
  return parts.join('\n');
}

/**
 * One request in a Message Batches job.
 *
 * `thinking: { type: 'adaptive' }` is the only on-mode these models have --
 * `budget_tokens` returns a 400 -- and effort is `output_config.effort`, inside
 * `output_config` rather than top-level. `low` is the right level for this
 * workload: a UI string is not a reasoning problem, and effort is the first
 * lever that trades quality for spend. `max_tokens` is small for the same
 * reason.
 *
 * The model comes from `ProjectDoc.mtModel` and its id strings are complete as
 * they stand. A date suffix on one of them is not a pinned version, it is a
 * model that does not exist.
 */
export function buildTranslationRequest(input: MtTranslationRequestInput): MtBatchRequest {
  return {
    custom_id: customIdFor(input.queueDocId),
    params: {
      model: input.model,
      max_tokens: MAX_TOKENS,
      system: systemPrompt(input),
      messages: [{ role: 'user', content: userPrompt(input) }],
      thinking: { type: 'adaptive' },
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: TRANSLATION_SCHEMA },
      },
    },
  };
}

/**
 * What one result means for its queue document.
 *
 * Three outcomes, because a result an engine RETURNED can mean exactly three
 * things: apply it, try again, or stop trying. `MtQueueState` carries a fifth
 * state, `unroutable`, and it is deliberately not reachable from here -- that
 * one is for a cell no engine was ever asked about, so there is no result to
 * classify. See {@link classifyBatchResult} for which failure lands where.
 */
export type MtVerdict =
  | { readonly kind: 'translated'; readonly text: string }
  | { readonly kind: 'retry'; readonly error: string }
  | { readonly kind: 'terminal'; readonly error: string };

export interface MtClassifiedResult {
  readonly verdict: MtVerdict;
  /**
   * Present whenever the API produced a message, INCLUDING a refusal.
   *
   * A refusal is an HTTP 200 with tokens spent, so leaving its usage out would
   * make the running total quietly optimistic in exactly the case somebody is
   * looking at the total to find out what went wrong. An `errored`, `expired` or
   * `canceled` result carries no message and therefore no usage.
   */
  readonly usage?: MtUsageDelta;
}

function usageOf(usage: {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number | null;
  cache_read_input_tokens: number | null;
}): MtUsageDelta {
  return {
    inputTokens: usage.input_tokens,
    // Includes thinking tokens: the API bills reasoning as output, and adaptive
    // thinking is on, so subtracting them would under-report the bill.
    outputTokens: usage.output_tokens,
    cacheCreationInputTokens: usage.cache_creation_input_tokens ?? 0,
    cacheReadInputTokens: usage.cache_read_input_tokens ?? 0,
  };
}

/**
 * Turn one line of a batch's results file into a decision.
 *
 * THE DIVIDING LINE IS WHETHER A SECOND ATTEMPT COULD DIFFER.
 *
 * - `expired` -- the batch did not finish inside the documented 24-hour maximum.
 *   Nothing was wrong with the request and nothing was billed, so this goes back
 *   to `pending` and is resubmitted. `MtQueueState` has no `expired` member and
 *   does not need one: `pending` already means "owed, not in flight", which is
 *   exactly true of an expired cell, and `attempts` plus `error` preserve the
 *   fact that it expired once. Inventing a fourth state would add a value every
 *   reader of the queue has to handle to learn something `error` already says.
 * - `canceled` -- an operator cancelled the job. Same reasoning: retry.
 * - `errored` with `invalid_request` -- the request is malformed. Resubmitting
 *   the identical request produces the identical error, so it stops here. This
 *   is the case `attempts` exists to distinguish from the one below.
 * - `errored` with anything else (overloaded, api_error, rate_limit, timeout) --
 *   the server had a bad moment. Retry.
 * - `succeeded` with `stop_reason: 'refusal'` -- a safety classifier declined.
 *   Checked BEFORE `content` is read, because a refusal is an HTTP 200 with a
 *   perfectly ordinary-looking body. The same source text refuses again, so this
 *   is terminal. (The server-side `fallbacks` parameter, which would re-run a
 *   refusal on another model inside the same call, is rejected on the Batches
 *   API -- so the refusal is handled here, per result, instead.)
 * - `succeeded` with `stop_reason: 'max_tokens'` -- the answer was cut off and
 *   the JSON is truncated. The same request truncates again: terminal.
 * - `succeeded` but the JSON is missing or unparsable -- a generation can differ
 *   next time, so this is a retry, and `attempts` is what stops it looping.
 */
export function classifyBatchResult(response: MtBatchIndividualResponse): MtClassifiedResult {
  const result = response.result;

  if (result.type === 'expired') {
    return { verdict: { kind: 'retry', error: 'batch expired before it was processed' } };
  }
  if (result.type === 'canceled') {
    return { verdict: { kind: 'retry', error: 'batch was cancelled' } };
  }
  if (result.type === 'errored') {
    const error = result.error.error;
    const detail = `${error.type}: ${error.message}`;
    // `invalid_request` is the API telling us the request itself is wrong. Every
    // other error type is a condition on their side.
    if (error.type === 'invalid_request_error') {
      return { verdict: { kind: 'terminal', error: detail } };
    }
    return { verdict: { kind: 'retry', error: detail } };
  }

  const message = result.message;
  const usage = usageOf(message.usage);

  if (message.stop_reason === 'refusal') {
    const category = message.stop_details?.category ?? 'unspecified';
    return { verdict: { kind: 'terminal', error: `refused (${category})` }, usage };
  }
  if (message.stop_reason === 'max_tokens') {
    return { verdict: { kind: 'terminal', error: 'answer exceeded max_tokens' }, usage };
  }

  const text = message.content.find((block) => block.type === 'text')?.text;
  if (text === undefined) {
    return { verdict: { kind: 'retry', error: 'no text block in the response' }, usage };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { verdict: { kind: 'retry', error: 'response was not JSON' }, usage };
  }
  if (typeof parsed !== 'object' || parsed === null || !('translation' in parsed)) {
    return { verdict: { kind: 'retry', error: 'response had no translation field' }, usage };
  }
  const { translation } = parsed;
  if (typeof translation !== 'string' || translation.trim() === '') {
    return { verdict: { kind: 'retry', error: 'translation was empty' }, usage };
  }

  return { verdict: { kind: 'translated', text: translation }, usage };
}

/** Why a translation that arrived was not written. */
export type MtRejection = 'placeholders' | 'plural_categories' | 'plural_number' | 'icu_quoting';

export interface MtValidationInput {
  keyType: KeyType;
  targetLocale: string;
  sourceText: string;
  translation: string;
}

/**
 * The gate between "the model answered" and "the string is stored".
 *
 * A translation that dropped `{count}` renders a literal hole in the app, and an
 * ICU plural missing a category throws at runtime in the locale that needs it.
 * Both are silent in review -- nobody reads 55 locales -- so they are caught
 * here and the cell is failed with a reason rather than shipped.
 *
 * Rejection is TERMINAL, not a retry: the same prompt against the same source
 * produced a structurally wrong answer, and `KeyDoc.mtError` exists precisely so
 * a human is told which key needs a hand.
 */
export function validateTranslation(input: MtValidationInput): MtRejection | undefined {
  if (!placeholdersMatch(input.sourceText, input.translation)) return 'placeholders';
  // Apostrophe quoting, and it is keyed off the STRING rather than off `keyType` because the device
  // is: `packages/locapush_flutter/lib/src/icu.dart` routes anything opening with `{name,` to
  // `MessageFormat`, which includes a `select` that `inferKeyType` typed `text`. A lone `'` before a
  // brace opens an ICU literal that swallows the plural's closing brace, and the render THROWS --
  // measured against package:intl 0.20.2, `{count, plural, one{l'{name}} other{l'{name}}}` reports
  // "Missing other key in plural statement". Machine output never reaches this, because
  // `normalizeIcuQuoting` has already repaired it; a human edit and an import do, and get told to
  // double the apostrophe.
  if (brokenIcuQuoting(input.translation)) return 'icu_quoting';
  if (input.keyType === 'plural') {
    if (!validatePluralCategories(input.targetLocale, input.translation).ok) {
      return 'plural_categories';
    }
    // The third silent one, and the cheapest: `#` is the number itself, so a category that
    // drops it publishes a plural that never prints the count while carrying the right
    // argument, the right categories and the right placeholders -- so the two checks above
    // both pass it. `categoriesMissingNumber` is the ONE implementation of the rule, shared
    // with the panel's plural editor and the import preview, which is what stops the machine
    // lane and the human lanes from disagreeing about the same string.
    //
    // Categories first, on purpose: a translation missing a whole form is missing its `#`
    // too, and `plural_categories` is the more actionable of the two sentences.
    //
    // The locale is passed because the rule is not locale-blind: a form the SOURCE never had is
    // required to show the number only where it can cover more than one count (Arabic `zero` is
    // exactly none, Latvian's covers 0 and 10-20). See `categoriesMissingNumber`.
    if (
      categoriesMissingNumber(input.targetLocale, input.sourceText, input.translation).length > 0
    ) {
      return 'plural_number';
    }
  }
  return undefined;
}
