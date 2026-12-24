/**
 * The Claude provider as an implementation of the contract, with no emulator and
 * no socket.
 *
 * What is being argued here is the ADAPTATION: that a `TranslationRequest` turns
 * into the same Message Batches request the builder always produced, that a
 * result finds its way back by `custom_id` and never by position, and that the
 * retry/terminal split survives the trip through `TranslationFailure.retryable`.
 * The prompt itself is `mt-request.test.ts`'s subject and is not re-argued.
 */

import { describe, expect, it } from 'vitest';
import {
  mtQueueDocId,
  supportsBatchLifecycle,
  type TranslationRef,
  type TranslationRequest,
  type TranslationResult,
} from '@locapush/shared';
import { claudeTranslationProvider } from '../src/mt/providers/claude';
import { translationProviderFor } from '../src/mt/providers';
import { customIdFor } from '../src/mt/request';
import type { MtBatchClient, MtBatchIndividualResponse, MtBatchRequest } from '../src/mt/client';
import { erroredResult, expiredResult, refusedResult, translatedResult } from './mt-fixtures';

class RecordingClient implements MtBatchClient {
  submitted: MtBatchRequest[] = [];
  rows: MtBatchIndividualResponse[] = [];
  ended = true;

  create(requests: readonly MtBatchRequest[]): Promise<string> {
    this.submitted = [...requests];
    return Promise.resolve('batch_1');
  }

  hasEnded(): Promise<boolean> {
    return Promise.resolve(this.ended);
  }

  results(): Promise<AsyncIterable<MtBatchIndividualResponse>> {
    const rows = this.rows;
    return Promise.resolve(
      (async function* () {
        for (const row of rows) yield await Promise.resolve(row);
      })(),
    );
  }
}

const TITLE: TranslationRequest = {
  keyName: 'app.home.title',
  targetLocale: 'tr',
  sourceText: 'Welcome back, {name}',
  type: 'text',
  placeholders: ['name'],
  pluralCategories: [],
  description: 'Headline on the home screen',
};

const ITEMS: TranslationRequest = {
  keyName: 'app.cart.items',
  targetLocale: 'tr',
  sourceText: '{count, plural, one{1 item} other{# items}}',
  type: 'plural',
  placeholders: ['count'],
  pluralCategories: ['one', 'other'],
  description: 'Cart line count',
};

function refOf(request: TranslationRequest): TranslationRef {
  return { keyName: request.keyName, targetLocale: request.targetLocale };
}

function providerWith(client: MtBatchClient) {
  return claudeTranslationProvider({ client, model: 'claude-sonnet-5', sourceLocale: 'en' });
}

async function drain(results: AsyncIterable<TranslationResult>): Promise<TranslationResult[]> {
  const collected: TranslationResult[] = [];
  for await (const result of results) collected.push(result);
  return collected;
}

describe('claudeTranslationProvider', () => {
  it('offers the batch lifecycle, which is what the worker branches on', () => {
    expect(supportsBatchLifecycle(providerWith(new RecordingClient()))).toBe(true);
  });

  it('submits one Message Batches request per translation, keyed by the queue document id', async () => {
    const client = new RecordingClient();
    const jobId = await providerWith(client).submit([TITLE, ITEMS]);

    expect(jobId).toBe('batch_1');
    expect(client.submitted).toHaveLength(2);
    // The hash is of `${keyName}:${targetLocale}` — the queue document id — so
    // the id a request is built with and the id a result is matched by are the
    // same string derived the same way, with no reverse mapping stored anywhere.
    expect(client.submitted[0]?.custom_id).toBe(customIdFor(mtQueueDocId('app.home.title', 'tr')));
    expect(client.submitted[1]?.custom_id).toBe(customIdFor(mtQueueDocId('app.cart.items', 'tr')));
  });

  it('asks for what it was TOLD to preserve, not for what it could re-derive', async () => {
    // The categories and the placeholder names deliberately do NOT match what
    // this locale and this source string would produce on their own: Turkish
    // needs `one, other`, and the source carries `{count}`. A provider that
    // recomputed either -- which is what the code did before the contract
    // existed -- would print the derived values and fail here. That is the whole
    // point of the two fields being on the request.
    const client = new RecordingClient();
    await providerWith(client).submit([
      {
        ...ITEMS,
        targetLocale: 'tr',
        pluralCategories: ['zero', 'one', 'two', 'few', 'many', 'other'],
        placeholders: ['surname'],
      },
    ]);
    // Narrowed rather than stringified: `params.system` is
    // `string | TextBlockParam[]`, and `String(...)` on the array form is
    // `[object Object]`, which every `toContain` below would then match nothing
    // against while passing.
    const system = client.submitted[0]?.params.system;
    if (typeof system !== 'string') throw new Error('expected a string system prompt');
    expect(system).toContain('zero, one, two, few, many, other');

    const content = client.submitted[0]?.params.messages[0]?.content;
    if (typeof content !== 'string') throw new Error('expected a string user turn');
    expect(content).toContain('{surname}');
  });

  it('matches results by custom_id even when they arrive reversed', async () => {
    const client = new RecordingClient();
    const provider = providerWith(client);
    await provider.submit([TITLE, ITEMS]);
    // REVERSED. Anything matching by position would hand the title's answer to
    // the plural key, and the swap would be invisible except that the plural
    // validation would then fail for the wrong reason.
    client.rows = [
      translatedResult(customIdFor(mtQueueDocId('app.cart.items', 'tr')), 'plural answer'),
      translatedResult(customIdFor(mtQueueDocId('app.home.title', 'tr')), 'title answer'),
    ];

    const results = await drain(await provider.collect('batch_1', [refOf(TITLE), refOf(ITEMS)]));
    expect(results).toEqual([
      expect.objectContaining({ keyName: 'app.cart.items', text: 'plural answer' }),
      expect.objectContaining({ keyName: 'app.home.title', text: 'title answer' }),
    ]);
  });

  it('carries the retry/terminal split across as `retryable`, with the tokens it cost', async () => {
    const client = new RecordingClient();
    const provider = providerWith(client);
    const customId = customIdFor(mtQueueDocId('app.home.title', 'tr'));
    client.rows = [expiredResult(customId)];
    const [expired] = await drain(await provider.collect('batch_1', [refOf(TITLE)]));
    // An expired batch could differ next time; the worker turns that into
    // `pending`, and the retry BUDGET stays the worker's.
    expect(expired?.error?.retryable).toBe(true);
    expect(expired?.usage).toBeUndefined();

    client.rows = [erroredResult(customId, 'invalid_request_error')];
    const [malformed] = await drain(await provider.collect('batch_1', [refOf(TITLE)]));
    expect(malformed?.error?.retryable).toBe(false);

    client.rows = [refusedResult(customId, 'cyber')];
    const [refused] = await drain(await provider.collect('batch_1', [refOf(TITLE)]));
    expect(refused?.error?.retryable).toBe(false);
    // A refusal is an HTTP 200 that was billed; dropping its usage would make
    // the running total quietly optimistic.
    expect(refused?.usage?.inputTokens).toBe(100);
  });

  it('does not validate — a structurally wrong translation comes back as a success', async () => {
    // THE LOAD-BEARING ONE. `Willkommen` has lost `{name}`. The provider hands it
    // over as an ordinary answer, and the worker's `validateTranslation` is what
    // rejects it. A provider that "fixed" this, or that was special cased for
    // being unable to preserve placeholders, is the thing the contract forbids.
    const client = new RecordingClient();
    const provider = providerWith(client);
    client.rows = [
      translatedResult(customIdFor(mtQueueDocId('app.home.title', 'tr')), 'Willkommen'),
    ];
    const [result] = await drain(await provider.collect('batch_1', [refOf(TITLE)]));
    expect(result?.text).toBe('Willkommen');
    expect(result?.error).toBeUndefined();
  });

  it('drops a result nothing was waiting for rather than guessing whose it is', async () => {
    const client = new RecordingClient();
    const provider = providerWith(client);
    client.rows = [
      translatedResult('qdeadbeef', 'orphan'),
      translatedResult(customIdFor(mtQueueDocId('app.home.title', 'tr')), 'title answer'),
    ];
    const results = await drain(await provider.collect('batch_1', [refOf(TITLE)]));
    expect(results).toHaveLength(1);
    expect(results[0]?.text).toBe('title answer');
  });

  it('refuses `translate`, and says why', async () => {
    // Claude cannot answer in one call: the Batches API is submit-now,
    // collect-later and a job may take 24 hours. The worker never reaches this,
    // because it branches on `supportsBatchLifecycle` first.
    await expect(providerWith(new RecordingClient()).translate([TITLE])).rejects.toThrow(
      /submit\/hasFinished\/collect/,
    );
  });

  it('reports whether a job has finished, without reading its results', async () => {
    const client = new RecordingClient();
    client.ended = false;
    await expect(providerWith(client).hasFinished('batch_1')).resolves.toBe(false);
    client.ended = true;
    await expect(providerWith(client).hasFinished('batch_1')).resolves.toBe(true);
  });
});

describe('translationProviderFor', () => {
  it('builds the named engine, and the name it reports is the one recorded', () => {
    const provider = translationProviderFor('claude', {
      sourceLocale: 'en',
      model: 'claude-sonnet-5',
      // Never used: constructing the SDK client opens no connection, and this
      // suite makes no call that would.
      anthropicApiKey: 'sk-ant-not-a-real-key',
    });
    expect(provider.name).toBe('claude');
    expect(supportsBatchLifecycle(provider)).toBe(true);
    // The other half of the pair below: a configured engine says nothing about
    // being unavailable, which is what the worker and the coming chain read.
    expect(provider.unavailable).toBeUndefined();
  });

  // Both shapes a missing credential arrives in: absent, and present-but-empty.
  // `SecretParam.value()` returns `''` for a secret that was never bound, so the
  // empty case is not hypothetical -- it is what a deploy that forgot the
  // `secrets` option produces, and it must not build a client either.
  it.each([
    ['no key at all', undefined],
    ['an empty key', ''],
  ])('reports itself unavailable, by name, given %s', (_label, anthropicApiKey) => {
    const provider = translationProviderFor('claude', {
      sourceLocale: 'en',
      model: 'claude-sonnet-5',
      anthropicApiKey,
    });

    // Still the engine that was asked for: a chain skipping it has to be able to
    // say WHICH provider it skipped, and Settings has to name the secret.
    expect(provider.name).toBe('claude');
    expect(provider.unavailable?.missingCredential).toBe('ANTHROPIC_API_KEY');
    expect(provider.unavailable?.reason).toContain('ANTHROPIC_API_KEY');
    // No lifecycle either, so a caller that checked only `supportsBatchLifecycle`
    // cannot mistake it for a one-call engine and ask it to translate.
    expect(supportsBatchLifecycle(provider)).toBe(false);
  });

  it('reports DeepL unavailable, by the secret name someone has to set', () => {
    const provider = translationProviderFor('deepl', {
      sourceLocale: 'en',
      model: 'claude-sonnet-5',
      deeplApiKey: undefined,
    });
    expect(provider.name).toBe('deepl');
    expect(provider.unavailable?.missingCredential).toBe('DEEPL_API_KEY');
    // The control that this is a real absence check: given a key, the same call
    // builds a usable engine.
    const configured = translationProviderFor('deepl', {
      sourceLocale: 'en',
      model: 'claude-sonnet-5',
      deeplApiKey: 'not-a-real-key:fx',
    });
    expect(configured.unavailable).toBeUndefined();
  });

  it('reports Google unavailable for a missing PROJECT, and never asks for an API key', () => {
    // Cloud Translation v3 does not accept API keys at all — it authenticates
    // with the runtime service account's ADC — so the thing that can be missing
    // is the ambient project id, and the sentence has to say so. Telling someone
    // to set a secret that does not exist is how an hour disappears.
    const provider = translationProviderFor('google', {
      sourceLocale: 'en',
      model: 'claude-sonnet-5',
      googleProjectId: undefined,
    });
    expect(provider.name).toBe('google');
    expect(provider.unavailable?.missingCredential).toBe('GCLOUD_PROJECT');
    expect(provider.unavailable?.reason).toContain('no API key');
    expect(provider.unavailable?.reason).not.toContain('secret has no value');

    const configured = translationProviderFor('google', {
      sourceLocale: 'en',
      model: 'claude-sonnet-5',
      googleProjectId: '__FIREBASE_PROJECT_ID__',
    });
    expect(configured.unavailable).toBeUndefined();
    // A one-call engine, so the worker translates inline rather than opening a job.
    expect(supportsBatchLifecycle(configured)).toBe(false);
  });

  it('gives the two character engines the same plural answer, from the same rule', async () => {
    // Two engines, one arithmetic. If these ever disagree, one of them has grown
    // a private opinion about ICU and the chain's routing has stopped being
    // explicable.
    const config = { sourceLocale: 'en', model: 'claude-sonnet-5' as const };
    const google = translationProviderFor('google', { ...config, googleProjectId: 'p' });
    const deepl = translationProviderFor('deepl', { ...config, deeplApiKey: 'k:fx' });
    const query = { sourceLocale: 'en', targetLocale: 'ar', type: 'plural' } as const;

    const fromGoogle = await google.capabilities(query);
    const fromDeepl = await deepl.capabilities(query);
    expect(fromGoogle.can).toBe(false);
    expect(fromDeepl.reason).toBe(fromGoogle.reason);
    // And Claude, the terminal fallback, says yes to exactly the same question —
    // which is the whole reason the chain ends with it.
    const claude = translationProviderFor('claude', {
      ...config,
      anthropicApiKey: 'sk-ant-not-a-real-key',
    });
    expect((await claude.capabilities(query)).can).toBe(true);
  });

  it('rejects `translate` on an unavailable engine rather than answering nothing', async () => {
    // Reaching this is a caller bug -- the worker checks `unavailable` first --
    // and the contract says a throw leaves every cell in the call still owed.
    // Answering with failures instead would spend the cells' `attempts` on a
    // configuration problem and eventually mark them `failed`.
    const provider = translationProviderFor('claude', {
      sourceLocale: 'en',
      model: 'claude-sonnet-5',
      anthropicApiKey: undefined,
    });
    await expect(provider.translate([TITLE])).rejects.toThrow(/ANTHROPIC_API_KEY/);
  });
});
