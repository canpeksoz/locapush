import { describe, expect, it } from 'vitest';
import {
  buildTranslationRequest,
  classifyBatchResult,
  customIdFor,
  validateTranslation,
  type MtTranslationRequestInput,
} from '../src/mt/request';
import type { MtBatchRequest } from '../src/mt/client';
import {
  extractPlaceholders,
  placeholdersMatch,
  pluralCategories,
  validatePluralCategories,
} from '@locapush/shared';
import {
  canceledResult,
  erroredResult,
  expiredResult,
  refusedResult,
  succeededResult,
  translatedResult,
} from './mt-fixtures';

/** The API's own constraint on `custom_id`, restated so the test can enforce it. */
const CUSTOM_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * The system prompt as text.
 *
 * `params.system` is `string | TextBlockParam[]`, so `String(...)` on it would
 * quietly become `[object Object]` the day the builder switches to blocks -- and
 * every `toContain` below would then pass by matching nothing.
 */
function systemOf(request: MtBatchRequest): string {
  const system = request.params.system;
  if (system === undefined) return '';
  if (typeof system === 'string') return system;
  return system.map((block) => block.text).join('\n');
}

/** The user turn as text, narrowed for the same reason. */
function userTextOf(request: MtBatchRequest): string {
  const content = request.params.messages[0]?.content;
  if (content === undefined) return '';
  if (typeof content === 'string') return content;
  return content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
}

/**
 * One request, built the way `worker.ts` builds it.
 *
 * `placeholders` and `pluralCategories` are computed HERE rather than defaulted
 * to a literal, because the point of the fields is that the worker computes them
 * and hands them over -- a fixture that hard-coded them could pass while the
 * worker sent something else. Overrides that change `sourceText` or
 * `targetLocale` therefore recompute both, exactly as the worker does.
 */
function requestInput(
  overrides: Partial<MtTranslationRequestInput> = {},
): MtTranslationRequestInput {
  const base = {
    queueDocId: 'app.home.title:tr',
    model: 'claude-sonnet-5',
    sourceLocale: 'en',
    targetLocale: 'tr',
    keyName: 'app.home.title',
    description: 'Headline on the home screen',
    type: 'text',
    sourceText: 'Welcome back, {name}',
    ...overrides,
  } satisfies Omit<MtTranslationRequestInput, 'placeholders' | 'pluralCategories'>;
  return {
    placeholders: extractPlaceholders(base.sourceText),
    pluralCategories: base.type === 'plural' ? pluralCategories(base.targetLocale) : [],
    ...base,
    ...overrides,
  };
}

describe('customIdFor', () => {
  it('turns a queue document id the API would reject into one it accepts', () => {
    // A CONTROL FIRST: the raw id really is illegal, or the hashing below would
    // be solving a problem that does not exist.
    expect(CUSTOM_ID_PATTERN.test('app.home.title:pt-BR')).toBe(false);
    expect(CUSTOM_ID_PATTERN.test(customIdFor('app.home.title:pt-BR'))).toBe(true);
  });

  it('accepts a key name long enough to blow the 64-character limit', () => {
    const long = `${'a'.repeat(200)}.title:pt-BR`;
    expect(long.length).toBeGreaterThan(64);
    expect(CUSTOM_ID_PATTERN.test(customIdFor(long))).toBe(true);
  });

  it('separates ids that a naive sanitiser would collapse together', () => {
    // `app.home.title` and `app-home-title` both become `app_home_title` under a
    // replace-the-illegal-characters scheme, and one key would then be handed
    // the other key's translation.
    expect(customIdFor('app.home.title:tr')).not.toBe(customIdFor('app-home-title:tr'));
  });

  it('is stable, because the reverse mapping is rebuilt rather than stored', () => {
    expect(customIdFor('app.home.title:tr')).toBe(customIdFor('app.home.title:tr'));
    expect(customIdFor('app.home.title:tr')).not.toBe(customIdFor('app.home.title:de'));
  });
});

describe('buildTranslationRequest', () => {
  it('asks the project’s model, with adaptive thinking and low effort', () => {
    const request = buildTranslationRequest(requestInput({ model: 'claude-opus-5' }));
    expect(request.params.model).toBe('claude-opus-5');
    // A date suffix here would be a model that does not exist, not a pinned one.
    expect(request.params.model).not.toMatch(/-\d{8}$/);
    expect(request.params.thinking).toEqual({ type: 'adaptive' });
    expect(request.params.output_config?.effort).toBe('low');
  });

  it('constrains the answer with a json_schema instead of an assistant prefill', () => {
    const request = buildTranslationRequest(requestInput());
    // Prefill returns a 400 on these models, so the last message must be the
    // user's: an assistant turn at the end is the bug this pins.
    expect(request.params.messages.at(-1)?.role).toBe('user');
    const format = request.params.output_config?.format;
    expect(format?.type).toBe('json_schema');
    expect(format?.schema.required).toEqual(['translation']);
    expect(format?.schema.additionalProperties).toBe(false);
  });

  it('names the placeholders the source carries', () => {
    expect(userTextOf(buildTranslationRequest(requestInput()))).toContain('{name}');
  });

  it('tells a plural request which categories the TARGET locale needs', () => {
    const system = systemOf(
      buildTranslationRequest(
        requestInput({
          type: 'plural',
          targetLocale: 'ar',
          sourceText: '{count, plural, one{1 item} other{# items}}',
        }),
      ),
    );
    // Arabic needs six categories; English needs two. A prompt that asked for
    // the source's categories would be wrong in every locale that has more.
    for (const category of ['zero', 'one', 'two', 'few', 'many', 'other']) {
      expect(system).toContain(category);
    }
  });

  it('says nothing about plural categories for a text key', () => {
    expect(systemOf(buildTranslationRequest(requestInput()))).not.toContain('ICU plural');
  });

  it('mentions direction only for a right-to-left locale', () => {
    expect(systemOf(buildTranslationRequest(requestInput({ targetLocale: 'he' })))).toContain(
      'right to left',
    );
    expect(systemOf(buildTranslationRequest(requestInput()))).not.toContain('right to left');
  });
});

describe('classifyBatchResult', () => {
  it('reads the translation out of the structured output', () => {
    const classified = classifyBatchResult(translatedResult('q1', 'Tekrar hoş geldin, {name}'));
    expect(classified.verdict).toEqual({ kind: 'translated', text: 'Tekrar hoş geldin, {name}' });
    expect(classified.usage?.inputTokens).toBe(100);
    expect(classified.usage?.outputTokens).toBe(20);
  });

  it('treats an expired batch as retryable, not as a failure', () => {
    // `MtQueueState` has no `expired`: an expired cell is owed and not in
    // flight, which is what `pending` means.
    expect(classifyBatchResult(expiredResult('q1')).verdict.kind).toBe('retry');
    expect(classifyBatchResult(canceledResult('q1')).verdict.kind).toBe('retry');
  });

  it('separates a malformed request from a bad moment on the server', () => {
    expect(classifyBatchResult(erroredResult('q1', 'invalid_request_error')).verdict.kind).toBe(
      'terminal',
    );
    expect(classifyBatchResult(erroredResult('q1', 'overloaded_error')).verdict.kind).toBe('retry');
    expect(classifyBatchResult(erroredResult('q1', 'rate_limit_error')).verdict.kind).toBe('retry');
  });

  it('stops on a refusal, and still counts the tokens it cost', () => {
    const classified = classifyBatchResult(refusedResult('q1', 'cyber'));
    expect(classified.verdict).toEqual({ kind: 'terminal', error: 'refused (cyber)' });
    // A refusal is an HTTP 200 that was billed. Dropping its usage would make the
    // running total quietly optimistic.
    expect(classified.usage?.inputTokens).toBe(100);
  });

  it('does not mistake a refusal’s content for an answer', () => {
    // The dangerous shape: `stop_reason: refusal` on a body that also carries
    // parsable JSON. Checking `content` first would translate the refusal.
    const result = refusedResult('q1');
    if (result.result.type === 'succeeded') {
      result.result.message.content = [
        { type: 'text', text: JSON.stringify({ translation: 'nope' }), citations: null },
      ];
    }
    expect(classifyBatchResult(result).verdict.kind).toBe('terminal');
  });

  it('stops on a truncated answer and retries an unparsable one', () => {
    expect(
      classifyBatchResult(
        succeededResult('q1', { stopReason: 'max_tokens', text: '{"translation": "yar' }),
      ).verdict.kind,
    ).toBe('terminal');
    expect(classifyBatchResult(succeededResult('q1', { text: 'not json' })).verdict.kind).toBe(
      'retry',
    );
    expect(
      classifyBatchResult(succeededResult('q1', { text: JSON.stringify({ other: 1 }) })).verdict
        .kind,
    ).toBe('retry');
    expect(classifyBatchResult(translatedResult('q1', '   ')).verdict.kind).toBe('retry');
  });

  it('reports no usage for a result that carries no message', () => {
    expect(classifyBatchResult(expiredResult('q1')).usage).toBeUndefined();
    expect(
      classifyBatchResult(erroredResult('q1', 'api_error' as 'overloaded_error')).usage,
    ).toBeUndefined();
  });
});

describe('validateTranslation', () => {
  it("rejects a lone ' before a brace, which ICU reads as a quote", () => {
    // Structurally perfect by every other check -- both categories, the
    // placeholder kept, `#` kept -- and it throws on the device. Measured
    // against package:intl 0.20.2: "Missing other key in plural statement".
    expect(
      validateTranslation({
        keyType: 'plural',
        targetLocale: 'fr',
        sourceText: '{count, plural, one{{name} #} other{{name} #}}',
        translation: "{count, plural, one{l'{name} #} many{l'{name} #} other{l'{name} #}}",
      }),
    ).toBe('icu_quoting');
  });

  it('accepts the doubled apostrophe, which is the repair it asks for', () => {
    expect(
      validateTranslation({
        keyType: 'plural',
        targetLocale: 'fr',
        sourceText: '{count, plural, one{{name} #} other{{name} #}}',
        // French needs one, many and other -- `pluralCategories('fr')`. Supplying
        // only one and other would fail on categories and never reach the rule
        // under test, which is the shape of a test that passes for the wrong reason.
        translation: "{count, plural, one{l''{name} #} many{l''{name} #} other{l''{name} #}}",
      }),
    ).toBeUndefined();
  });

  it('says nothing about an apostrophe in an ordinary text string', () => {
    // `Bienvenue dans l'{app}` is rendered by simple substitution on the device,
    // never by MessageFormat, so the quote rule must not fire on it. Keying this
    // off the key TYPE would have been wrong in the other direction; it is keyed
    // off whether the STRING opens with ICU argument syntax, as the device is.
    expect(
      validateTranslation({
        keyType: 'text',
        targetLocale: 'fr',
        sourceText: 'Welcome to {app}',
        translation: "Bienvenue dans l'{app}",
      }),
    ).toBeUndefined();
  });

  it('passes a translation that keeps every placeholder', () => {
    expect(
      validateTranslation({
        keyType: 'text',
        targetLocale: 'tr',
        sourceText: 'Welcome back, {name}',
        translation: 'Tekrar hoş geldin, {name}',
      }),
    ).toBeUndefined();
  });

  it('rejects one that dropped a placeholder', () => {
    expect(
      validateTranslation({
        keyType: 'text',
        targetLocale: 'tr',
        sourceText: 'Welcome back, {name}',
        translation: 'Tekrar hoş geldin',
      }),
    ).toBe('placeholders');
  });

  it('rejects a plural that declares the wrong categories for its locale', () => {
    // Two forms is right for Turkish and wrong for Arabic, and nobody reviewing
    // 55 locales would notice the difference.
    const twoForms = '{count, plural, one{1 öğe} other{# öğe}}';
    expect(
      validateTranslation({
        keyType: 'plural',
        targetLocale: 'tr',
        sourceText: '{count, plural, one{1 item} other{# items}}',
        translation: twoForms,
      }),
    ).toBeUndefined();
    expect(
      validateTranslation({
        keyType: 'plural',
        targetLocale: 'ar',
        sourceText: '{count, plural, one{1 item} other{# items}}',
        translation: twoForms,
      }),
    ).toBe('plural_categories');
  });

  describe('the # rule', () => {
    // The product owner's rule of 2026-09-11: a category whose source message shows the number
    // and whose translation does not is rejected. Nothing checked `#` before this — the two
    // checks above pass every case here, which is the gap and is measured in the first test.
    const SOURCE = '{count, plural, one{1 item} other{# items}}';

    it('rejects a plural that dropped the # the source shows', () => {
      const dropped = '{count, plural, one{1 öğe} other{öğe}}';
      // The gap, stated as a measurement: the argument, the categories and the placeholders are
      // all right, so neither older check fires and this string used to ship.
      expect(placeholdersMatch(SOURCE, dropped)).toBe(true);
      expect(validatePluralCategories('tr', dropped).ok).toBe(true);
      expect(
        validateTranslation({
          keyType: 'plural',
          targetLocale: 'tr',
          sourceText: SOURCE,
          translation: dropped,
        }),
      ).toBe('plural_number');
    });

    it('passes the same translation once the # is back', () => {
      expect(
        validateTranslation({
          keyType: 'plural',
          targetLocale: 'tr',
          sourceText: SOURCE,
          translation: '{count, plural, one{1 öğe} other{# öğe}}',
        }),
      ).toBeUndefined();
    });

    it('is per category: a form whose source carries no # may drop it', () => {
      // The source's `one` says "1 item" with no `#`, so a Turkish `one` without one is not a
      // finding. A per-string rule would reject this and train everyone to ignore the reason.
      expect(
        validateTranslation({
          keyType: 'plural',
          targetLocale: 'tr',
          sourceText: SOURCE,
          translation: '{count, plural, one{bir öğe} other{# öğe}}',
        }),
      ).toBeUndefined();
    });

    it('holds the RANGE forms Arabic adds, and leaves its exact-count forms alone', () => {
      // Arabic `few` covers 3-10 and has no counterpart in a two-form English source, so it is
      // measured against the source's `other` and must show the number.
      //
      // `few{birkaç adet}` rather than `few{adet}` on purpose: `extractPlaceholders` reads a
      // one-word category message as the placeholder `{adet}`, so the shorter string is
      // rejected by `placeholders` before this rule is ever reached and would have made the
      // assertion below pass for the wrong reason. Recorded for the backlog.
      expect(
        validateTranslation({
          keyType: 'plural',
          targetLocale: 'ar',
          sourceText: SOURCE,
          translation:
            '{count, plural, zero{0 adet} one{1 adet} two{2 adet} few{birkaç adet} many{# adet} other{# adet}}',
        }),
      ).toBe('plural_number');

      // The control, and the measurement that changed this rule: the same translation with
      // `few` restored is CORRECT Arabic even though zero, one and two show no `#` — those
      // categories are exactly 0, 1 and 2. The first draft of the rule held every extra form to
      // the source's `other` and terminally rejected this string, which is what the emulator
      // suite's own Arabic fixture is written as.
      expect(
        validateTranslation({
          keyType: 'plural',
          targetLocale: 'ar',
          sourceText: SOURCE,
          translation:
            '{count, plural, zero{0 adet} one{1 adet} two{2 adet} few{# adet} many{# adet} other{# adet}}',
        }),
      ).toBeUndefined();
    });

    it('allows a translation that adds a # the source never had', () => {
      expect(
        validateTranslation({
          keyType: 'plural',
          targetLocale: 'tr',
          sourceText: '{count, plural, one{an item} other{some items}}',
          translation: '{count, plural, one{# öğe} other{# öğe}}',
        }),
      ).toBeUndefined();
    });

    it('leaves a text key alone, # or no #', () => {
      // `#` means nothing outside a plural; a text key that happens to contain one is ordinary
      // copy. Dropping the key-type guard would make this a rejection.
      expect(
        validateTranslation({
          keyType: 'text',
          targetLocale: 'tr',
          sourceText: 'Issue # 42',
          translation: '42 numaralı sorun',
        }),
      ).toBeUndefined();
    });

    it('still reports a missing FORM as plural_categories, not as a missing number', () => {
      // Both are true of this string. The categories verdict is the more actionable sentence and
      // is checked first; swapping the order makes this fail rather than passing silently.
      expect(
        validateTranslation({
          keyType: 'plural',
          targetLocale: 'tr',
          sourceText: SOURCE,
          translation: '{count, plural, other{öğe}}',
        }),
      ).toBe('plural_categories');
    });
  });
});
