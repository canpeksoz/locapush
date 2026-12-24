/**
 * The error type the publish and rollback core raises.
 *
 * It is NOT `HttpsError`, and that is the whole point of the file. Everything
 * under `publish/` except `callables.ts` is free of `firebase-functions`, so
 * the emulator suite in `rules-tests/` -- which resolves its packages from the
 * repo root, where `firebase-functions` is not installed -- can import and run
 * the real publish path rather than a re-implementation of it. `callables.ts`
 * is the only file that knows about the callable protocol, and it maps these
 * codes straight onto `HttpsError`.
 *
 * The codes are deliberately the subset of `FunctionsErrorCode` this lane can
 * produce, spelled identically, so that mapping is a cast-free lookup and a new
 * code here cannot silently become `internal` at the boundary.
 */

/** The `FunctionsErrorCode` values publish and rollback can raise. */
export type PublishErrorCode =
  | 'unauthenticated'
  | 'permission-denied'
  | 'not-found'
  | 'invalid-argument'
  | 'failed-precondition'
  | 'already-exists'
  | 'aborted';

/**
 * A refusal with a code the panel can branch on.
 *
 * The message is written for the person who pressed Publish, because a callable
 * error message is the only thing that reaches them: "v11 has no release
 * document" is actionable, "Error: not found" is not.
 */
export class PublishError extends Error {
  readonly code: PublishErrorCode;
  /**
   * Machine-readable facts for the panel to branch on, passed through as `HttpsError.details` by the
   * boundaries that forward it (`workspaces/callables.ts`). Optional; most refusals carry none.
   * Company domains (2026-11-09): `{ reason: 'company-not-registered', domain }` on a refused invite.
   */
  readonly details: Record<string, string> | undefined;

  constructor(code: PublishErrorCode, message: string, details?: Record<string, string>) {
    super(message);
    this.code = code;
    this.name = 'PublishError';
    this.details = details;
  }
}

/** True for an error this lane raised deliberately, as opposed to a bug or an outage. */
export function isPublishError(error: unknown): error is PublishError {
  return error instanceof PublishError;
}
