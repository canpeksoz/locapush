/**
 * Claude, as one implementation of {@link TranslationProvider} — and the reason
 * the interface has a batch half at all.
 *
 * WHAT MOVED IN HERE AND WHAT DELIBERATELY DID NOT. This file owns the prompt,
 * the Message Batches call, the `custom_id` round trip and the classification of
 * one result. It owns no Firestore reference, no queue document, no `attempts`
 * and no status write: everything about the DATABASE stayed in `worker.ts`, so a
 * second provider cannot get any of it wrong. What it hands back is
 * {@link TranslationResult}, which says only "here is a string" or "here is why
 * there is none, and whether asking again could help".
 *
 * IT ALSO DOES NOT VALIDATE. A translation that dropped `{count}` or declared
 * the wrong plural categories comes out of here as an ordinary success, and is
 * rejected afterwards by the worker's `validateTranslation`. That is the whole
 * point of putting validation outside the provider — see `docs/mt-providers.md`.
 *
 * WHY `translate()` REJECTS HERE. The Batches API is submit-now / collect-later:
 * a job is documented to finish within an hour typically and 24 hours at worst.
 * A `translate()` that awaited one would block a scheduled function for hours,
 * and answering through the ordinary Messages API instead would abandon the 50%
 * batch price and add a second, untested path to the same model. Claude answers
 * through the batch lifecycle below, which the worker prefers whenever a
 * provider offers it.
 */

import { logger } from 'firebase-functions';
import {
  engineKeyTypeCapability,
  mtQueueDocId,
  type MtCapability,
  type MtCapabilityQuery,
  type MtModel,
  type TranslationBatchProvider,
  type TranslationRef,
  type TranslationRequest,
  type TranslationResult,
} from '@locapush/shared';
import type { MtBatchClient, MtBatchRequest } from '../client';
import { buildTranslationRequest, classifyBatchResult, customIdFor } from '../request';

/** What one project's Claude provider is built from. */
export interface ClaudeProviderOptions {
  /** The Message Batches seam. A test supplies a fake; nothing here opens a socket itself. */
  client: MtBatchClient;
  /** `ProjectDoc.mtModel`, already defaulted. */
  model: MtModel;
  /** The project's source locale; every request in a run shares it. */
  sourceLocale: string;
}

/**
 * The `custom_id` a translation maps onto.
 *
 * Deliberately routed through `mtQueueDocId`: the id Claude hashes is the queue
 * document id, so the hash a request is built with and the hash a result is
 * matched by are the same string derived the same way, and neither the worker
 * nor this file stores a reverse mapping. `TranslationRef` is `{ keyName,
 * targetLocale }` and a key's document id IS its name, which is what makes the
 * two coincide.
 */
function customIdOf(ref: TranslationRef): string {
  return customIdFor(mtQueueDocId(ref.keyName, ref.targetLocale));
}

/** Claude's batch-based implementation of the provider contract. */
export function claudeTranslationProvider(
  options: ClaudeProviderOptions,
): TranslationBatchProvider {
  function batchRequests(requests: readonly TranslationRequest[]): MtBatchRequest[] {
    return requests.map((request) =>
      buildTranslationRequest({
        ...request,
        queueDocId: mtQueueDocId(request.keyName, request.targetLocale),
        model: options.model,
        sourceLocale: options.sourceLocale,
      }),
    );
  }

  return {
    name: 'claude',

    /**
     * YES TO EVERYTHING, and the two halves of that have different reasons.
     *
     * PLURALS: yes, and it is the only engine in the chain that can say so. The
     * prompt is already handed the TARGET locale's CLDR categories and asked for
     * exactly those (`buildTranslationRequest`, pinned in `mt-request.test.ts`),
     * so producing Arabic's six forms from English's two is a thing a language
     * model does and a character API structurally cannot. This is what makes
     * Claude the chain's terminal fallback rather than merely its last entry.
     *
     * LOCALES: yes, because there is no list to read. Anthropic publishes no
     * supported-languages endpoint and the model is not a fixed matrix; inventing
     * a table here would be exactly the hardcoded list the product owner's rule
     * rejects, and it would be the thing that decided a locale was impossible
     * when the model would have translated it. A locale the model genuinely
     * cannot write comes back and is rejected by the worker's validation, which
     * is where every other quality question about a translation is already
     * decided — see `docs/mt-providers.md`.
     *
     * SYNCHRONOUS, so the chain's first question costs nothing: no catalogue, no
     * cache, no network.
     */
    capabilities(query: MtCapabilityQuery): Promise<MtCapability> {
      // Through the shared switch rather than answering `CAN_TRANSLATE` here, so
      // that "which engine can produce a plural" has ONE copy. The panel reads
      // that switch to count what a chain cannot take before a bulk action runs
      // (`engineKeyTypeCapability`), and a yes written locally here would be a
      // second copy able to drift from the one the panel promises.
      return Promise.resolve(engineKeyTypeCapability('claude', query));
    },

    translate(): Promise<TranslationResult[]> {
      return Promise.reject(
        new Error(
          'the claude provider answers through submit/hasFinished/collect, not translate(): the Message Batches API is submit-now, collect-later and a scheduled function cannot wait up to 24 hours for one job',
        ),
      );
    },

    /**
     * One Message Batches job. The caller decides what goes in it — the worker
     * opens one per target locale, which is what makes a job describable as
     * "everything owed in Turkish".
     */
    async submit(requests) {
      return await options.client.create(batchRequests(requests));
    },

    /**
     * `processing_status` is `in_progress`, `canceling` or `ended`; only `ended`
     * means the results file exists.
     */
    async hasFinished(jobId) {
      return await options.client.hasEnded(jobId);
    },

    /**
     * RESULTS ARE KEYED BY `custom_id`, NEVER BY POSITION — the API returns them
     * in any order it likes, and matching by index would hand one key's
     * translation to another key. The map is rebuilt from `expected`, which is
     * the caller's list of translations still owed against this job, so nothing
     * has to be stored to make the round trip work.
     *
     * A result matching nothing in `expected` is logged rather than silently
     * dropped: it is the signature of a `custom_id` collision or of one job being
     * collected twice, and neither should pass unremarked.
     */
    async collect(jobId, expected) {
      const byCustomId = new Map(expected.map((ref) => [customIdOf(ref), ref]));
      const responses = await options.client.results(jobId);
      return (async function* () {
        for await (const response of responses) {
          const ref = byCustomId.get(response.custom_id);
          if (ref === undefined) {
            logger.warn('claude provider: result matched nothing that was expected', { jobId });
            continue;
          }
          const classified = classifyBatchResult(response);
          const verdict = classified.verdict;
          const usage = classified.usage === undefined ? {} : { usage: classified.usage };
          yield verdict.kind === 'translated'
            ? { ...ref, ...usage, text: verdict.text }
            : {
                ...ref,
                ...usage,
                // The retry/terminal split `classifyBatchResult` makes IS the
                // `retryable` flag: an expired or overloaded batch could differ
                // next time, a malformed request or a refusal could not.
                error: { message: verdict.error, retryable: verdict.kind === 'retry' },
              };
        }
      })();
    },
  };
}
