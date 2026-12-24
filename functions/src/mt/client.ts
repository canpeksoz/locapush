/**
 * The one place in this codebase that talks to the Anthropic API.
 *
 * THE SEAM EXISTS SO THE WORKER CAN BE TESTED WITHOUT SPENDING MONEY. Everything
 * that decides anything -- which cells go into which batch, what a request looks
 * like, what an `expired` result does to a queue document -- lives behind
 * {@link MtBatchClient} and is exercised by `test/__integration__/mt-worker.test.ts`
 * against a fake that never opens a socket. What is left here is three
 * delegations with no branches in them, which is the part no test can cover and
 * therefore the part that must contain nothing worth covering.
 *
 * The seam is typed in the SDK's OWN types rather than in a local mirror of
 * them. A hand-rolled `{ text: string }` result type would let the fake return a
 * shape the real API never produces, and the classification of a refusal or an
 * `expired` result -- the interesting part -- would then be tested against
 * fiction. `classifyBatchResult` in `request.ts` takes a real
 * `MessageBatchIndividualResponse`, so the fake has to build one.
 */

import Anthropic from '@anthropic-ai/sdk';
import { optionalSecret } from './secrets';

/**
 * The API key, as an OPTIONAL Cloud Functions secret.
 *
 * Set with `firebase functions:secrets:set ANTHROPIC_API_KEY`. It is the only
 * real secret in this system: it must never be committed, never land in
 * `functions/.env` (which rides no commit and has caused wrong claims about what
 * production is running), and never reach the panel. See `DEPLOY.md`.
 *
 * A function that needs it must spread `ANTHROPIC_API_KEY.binding` into its
 * `secrets` option, or the value is simply absent at runtime. Optional means the
 * deploy succeeds while the secret has no version — see `secrets.ts` for what
 * firebase-functions 7.3.2 does and does not offer here — and the Claude
 * provider then reports itself unavailable instead of being built around an
 * empty key.
 */
export const ANTHROPIC_API_KEY = optionalSecret('ANTHROPIC_API_KEY');

/** One request inside a Message Batches job. */
export type MtBatchRequest = Anthropic.Messages.Batches.BatchCreateParams.Request;

/** One line of a batch's results file. */
export type MtBatchIndividualResponse = Anthropic.Messages.Batches.MessageBatchIndividualResponse;

/** What the worker needs from the Message Batches API, and nothing else. */
export interface MtBatchClient {
  /** Submit one job and return its id. */
  create(requests: readonly MtBatchRequest[]): Promise<string>;
  /**
   * True once the job has finished processing.
   *
   * `processing_status` is `in_progress`, `canceling` or `ended`; only `ended`
   * means the results file exists. Most batches end within an hour and the
   * documented maximum is 24 hours, which is why the worker polls on a schedule
   * instead of waiting on a job it just submitted.
   */
  hasEnded(batchId: string): Promise<boolean>;
  /** The results, in whatever order the API produced them. */
  results(batchId: string): Promise<AsyncIterable<MtBatchIndividualResponse>>;
}

/**
 * How long one API call may take before the SDK gives up.
 *
 * MILLISECONDS. The TypeScript SDK's `timeout` is in milliseconds while the
 * Python and Ruby ones take seconds, and the same number in the wrong unit is
 * either a 60-millisecond timeout that fails every call or a 60,000-second one
 * that hangs the whole scheduled run.
 */
const REQUEST_TIMEOUT_MS = 60_000;

/** The real client. Constructed per run so the secret is read after it is bound. */
export function anthropicBatchClient(apiKey: string): MtBatchClient {
  const client = new Anthropic({ apiKey, timeout: REQUEST_TIMEOUT_MS });
  return {
    async create(requests) {
      const batch = await client.messages.batches.create({ requests: [...requests] });
      return batch.id;
    },
    async hasEnded(batchId) {
      const batch = await client.messages.batches.retrieve(batchId);
      return batch.processing_status === 'ended';
    },
    async results(batchId) {
      return client.messages.batches.results(batchId);
    },
  };
}
