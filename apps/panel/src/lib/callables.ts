/**
 * The half of a callable that is mechanism, not copy.
 *
 * THREE CALLABLES REACH THE PANEL TODAY — `enqueueMachineTranslation` in
 * `lib/mt.ts`, and `publishRelease` / `rollbackRelease` in
 * `routes/publish/publish-callables.ts` — and each one answered the same two
 * questions in its own words. Both answers are counter-intuitive enough that
 * re-deriving them per callable is how one of them ends up wrong, so they are
 * one module as of 2026-09-11 rather than a convention repeated a fourth time.
 *
 * 1. A `FunctionsError`'s CODE IS READ STRUCTURALLY, NEVER WITH `instanceof`.
 *    `instanceof` across a module boundary silently answers "no" whenever two
 *    copies of `@firebase/functions` end up on the page — a duplicated
 *    transitive dependency, or a test that mocks the module — and the failure
 *    mode is not an error but a WRONG SENTENCE: every refusal would fall through
 *    to "the server could not be reached", telling a user to retry a call that
 *    will be refused identically forever. `code` is part of the documented
 *    `FirebaseError` shape, so reading it is both narrower and more reliable.
 *
 * 2. A CALLABLE'S RESPONSE IS NARROWED, NEVER TRUSTED. `httpsCallable` types its
 *    result by ASSERTION and never checks it, so a deployed function whose shape
 *    has moved flows straight into a sentence claiming a number that is
 *    `undefined`. Every field falls back to something inert, and each caller
 *    picks a fallback that degrades in the safe direction.
 *
 * WHAT STAYS WITH THE CALLERS, deliberately: the SENTENCES. Those are copy, not
 * mechanism — they are written in different vocabularies ("nothing was queued"
 * against "nothing was published"), the set of codes each callable can actually
 * raise is different, and so is what a reader should do next. Merging them would
 * produce one sentence that fits neither call. The message each caller prints
 * alongside its own code stays with it too, because the two differ on purpose:
 * the machine-translation copy always shows a parenthetical detail and so
 * stringifies whatever it was given, while the release copy drops a blank server
 * message rather than printing an empty gap.
 */

/**
 * A `FunctionsError`'s code, without the SDK's product prefix.
 *
 * `@firebase/functions` types the code as `` `functions/${FunctionsErrorCodeCore}` ``,
 * so `functions/permission-denied` comes back as `permission-denied`. Anything
 * that is not a callable error at all — a `TypeError` from a broken bundle, a
 * string, `null` — yields `undefined`, which every caller's switch handles in its
 * generic branch.
 */
export function callableErrorCode(error: unknown): string | undefined {
  const code: unknown = (error as { code?: unknown } | null)?.code;
  if (typeof code !== 'string') return undefined;
  return code.startsWith('functions/') ? code.slice('functions/'.length) : undefined;
}

/**
 * A callable error's message as the SERVER wrote it, or `''`.
 *
 * `@firebase/functions` appends the HTTP status to every callable error it builds
 * (`_errorForResponse`: `` `${description} [${httpStatus}]` ``), so a refusal the server worded as
 * "That invite no longer exists." reaches the panel as "That invite no longer exists. [404]". The
 * status is the transport's, not the sentence's: any text shown to a person goes through here.
 * Only that trailing bracketed three-digit status is removed; brackets the server wrote are kept.
 */
export function callableErrorMessage(error: unknown): string {
  const message: unknown = (error as { message?: unknown } | null)?.message;
  if (typeof message !== 'string') return '';
  return message.replace(/\s*\[\d{3}\]\s*$/, '').trim();
}

/** A wire response as a bag of unknown fields; anything that is not an object reads as empty. */
export function wireRecord(value: unknown): Record<string, unknown> {
  return (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
}

/**
 * A count off the wire, or `0`.
 *
 * `Number.isFinite` rather than `typeof === 'number'` alone, because `NaN` and
 * the infinities are numbers that render as "NaN cells" and "Infinity keys".
 */
export function wireCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * A count off the wire that is allowed to be ABSENT, and stays absent.
 *
 * The difference from {@link wireCount} matters where a field's presence is
 * itself information — `ReleaseOutcome.markedDirtyKeys` is written only by a
 * rollback, so a `0` substituted for a missing field would claim a publish
 * marked nothing dirty when it was never asked.
 */
export function optionalWireCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
