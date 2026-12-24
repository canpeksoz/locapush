/**
 * M4: a bulk-translate refusal with a machine-readable reason.
 *
 * Separate from `PublishError` only because a run needs two things that type does not carry: the
 * `already-exists` code (a client-chosen run id that is taken) and a `reason` the panel can branch
 * on without parsing the sentence — `HttpsError.details.reason` at the callable boundary. The
 * membership check still throws `PublishError`, and `runs/callables.ts` maps both.
 */

export type RunErrorCode =
  'invalid-argument' | 'not-found' | 'already-exists' | 'failed-precondition';

export class RunError extends Error {
  readonly code: RunErrorCode;
  /** Stable, for code: e.g. `undo-window-expired`. The message is for a person. */
  readonly reason: string;

  constructor(code: RunErrorCode, reason: string, message: string) {
    super(message);
    this.code = code;
    this.reason = reason;
    this.name = 'RunError';
  }
}

export function isRunError(error: unknown): error is RunError {
  return error instanceof RunError;
}
