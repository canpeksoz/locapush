/**
 * Batch results, in the API's own shape.
 *
 * These build real `MessageBatchIndividualResponse` values rather than a local
 * simplification of one, so the classification tests and the emulator test are
 * both arguing about the thing the API actually returns. If a field moves in the
 * SDK, this file stops compiling -- which is the point.
 */

import type Anthropic from '@anthropic-ai/sdk';
import type { MtBatchIndividualResponse } from '../src/mt/client';

/** The `usage` block, with the two cache counters explicit rather than absent. */
export function usage(
  inputTokens: number,
  outputTokens: number,
): {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number | null;
  cache_read_input_tokens: number | null;
  cache_creation: null;
  inference_geo: null;
  output_tokens_details: null;
  server_tool_use: null;
  service_tier: 'batch';
} {
  return {
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    cache_creation_input_tokens: null,
    cache_read_input_tokens: null,
    cache_creation: null,
    inference_geo: null,
    output_tokens_details: null,
    server_tool_use: null,
    service_tier: 'batch',
  };
}

/** The refusal categories the SDK declares, so a made-up one cannot reach a test. */
export type RefusalCategory = NonNullable<Anthropic.Messages.RefusalStopDetails['category']>;

interface MessageOptions {
  text?: string;
  stopReason?: 'end_turn' | 'refusal' | 'max_tokens';
  refusalCategory?: RefusalCategory;
  inputTokens?: number;
  outputTokens?: number;
}

/** A `succeeded` result carrying a message. */
export function succeededResult(
  customId: string,
  options: MessageOptions,
): MtBatchIndividualResponse {
  const stopReason = options.stopReason ?? 'end_turn';
  return {
    custom_id: customId,
    result: {
      type: 'succeeded',
      message: {
        id: `msg_${customId}`,
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-5',
        container: null,
        content: [{ type: 'text', text: options.text ?? '', citations: null }],
        stop_reason: stopReason,
        stop_sequence: null,
        stop_details:
          stopReason === 'refusal'
            ? { type: 'refusal', category: options.refusalCategory ?? 'cyber', explanation: null }
            : null,
        usage: usage(options.inputTokens ?? 100, options.outputTokens ?? 20),
      },
    },
  };
}

/** A successful translation, already wrapped in the structured-output envelope. */
export function translatedResult(
  customId: string,
  translation: string,
  tokens: { input?: number; output?: number } = {},
): MtBatchIndividualResponse {
  return succeededResult(customId, {
    text: JSON.stringify({ translation }),
    ...(tokens.input === undefined ? {} : { inputTokens: tokens.input }),
    ...(tokens.output === undefined ? {} : { outputTokens: tokens.output }),
  });
}

/** An HTTP 200 the safety classifiers declined. */
export function refusedResult(
  customId: string,
  category: RefusalCategory = 'cyber',
): MtBatchIndividualResponse {
  return succeededResult(customId, { stopReason: 'refusal', refusalCategory: category });
}

/** A batch that did not finish inside the documented 24-hour maximum. */
export function expiredResult(customId: string): MtBatchIndividualResponse {
  return { custom_id: customId, result: { type: 'expired' } };
}

/** An operator cancellation. */
export function canceledResult(customId: string): MtBatchIndividualResponse {
  return { custom_id: customId, result: { type: 'canceled' } };
}

/** An `errored` result of a given error type. */
export function erroredResult(
  customId: string,
  type: 'invalid_request_error' | 'overloaded_error' | 'rate_limit_error',
  message = 'boom',
): MtBatchIndividualResponse {
  return {
    custom_id: customId,
    result: {
      type: 'errored',
      error: { type: 'error', request_id: null, error: { type, message } },
    },
  };
}
