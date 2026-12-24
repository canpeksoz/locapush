/**
 * The panel's one door to the machine-translation queue.
 *
 * WHY A CALLABLE AND NOT A WRITE. `firestore.rules` denies every client write to
 * `projects/{projectId}/mtQueue/**` — measured against the emulator, a genuine
 * member's create comes back `403 false for 'create'` — because the queue is the
 * server's. So the panel computes WHICH cells are owed
 * (`planMachineTranslation` in `lib/keys.ts`, which writes nothing) and hands
 * that list to `enqueueMachineTranslation`, deployed from
 * `functions/src/mt/enqueue.ts`. The two halves have existed separately since
 * M1; this module is the join.
 *
 * THE `Functions` HANDLE IS A PARAMETER, not an import, for exactly the reason
 * `lib/keys.ts` takes a `Firestore`: the composition root is the screen. See the
 * header of `lib/firebase.ts`.
 *
 * NOTHING HERE INVALIDATES A QUERY, ON PURPOSE. A successful enqueue changes no
 * document the panel can read: `mtQueue` is unreadable by clients, and the
 * translated strings land on the key documents minutes later, when the scheduled
 * worker drains the queue — where the keys screen's `onSnapshot` listener picks
 * them up on its own. An invalidation here would re-read every key to observe a
 * change that has not happened yet.
 */

import { useMutation, type UseMutationResult } from '@tanstack/react-query';
import { httpsCallable, type Functions } from 'firebase/functions';
import {
  createKeyState,
  localesNeedingMachineTranslation,
  type MtQueueReason,
} from '@locapush/shared';
import { callableErrorCode, wireCount, wireRecord } from '@/lib/callables';

/**
 * The deployed name, from `functions/src/index.ts`:
 * `export { enqueueMachineTranslationCallable as enqueueMachineTranslation }`.
 * The EXPORTED name is the callable's name, not the const's — getting that wrong
 * produces a 404 that reads exactly like a wrong region.
 */
export const ENQUEUE_MT_CALLABLE = 'enqueueMachineTranslation';

/** One cell owed a machine translation, in the shape `parseEnqueuePayload` validates. */
export interface MtCell {
  keyId: string;
  locale: string;
  reason: MtQueueReason;
}

/** The payload the callable takes. Mirrors `EnqueueMtData` in `functions/src/mt/enqueue.ts`. */
export interface EnqueueMtPayload {
  projectId: string;
  cells: readonly MtCell[];
}

/** What the callable returns. Mirrors `EnqueueMtResult` there. */
export interface EnqueueMtResult {
  /** Queue documents this call wrote. */
  queued: number;
  /** Cells already `pending` or `in_flight`; the request collapsed onto them. */
  alreadyQueued: number;
  /** Cells naming a locale this project does not target any more. */
  skipped: number;
  /**
   * Cells the server translated DURING this call, before answering.
   *
   * Since 2026-09-15 the callable drains the project's queue itself rather than leaving every cell
   * to the five-minute schedule — measured, the schedule was most of what a bulk translate waited
   * for. The number is here so the sentence can say what happened instead of what will.
   */
  drained: number;
  /**
   * Cells still waiting when the server answered.
   *
   * NOT ALWAYS ZERO, and that is the design rather than a shortfall: a callable has a 300-second
   * ceiling, so the server drains what fits inside its budget and leaves the rest queued for the
   * scheduled worker. A request larger than one drain window is normal at 52 locales, so the
   * sentence has to name the remainder rather than imply the work is done.
   */
  stillPending: number;
}

/**
 * A result that arrived over the wire, narrowed.
 *
 * The narrowing itself is `lib/callables.ts`'s, and the reason lives there: a
 * callable's response is asserted rather than checked, so a deploy that changed
 * the shape would flow straight into a sentence. What is local is the CHOICE of
 * fallback — missing counts read as zero, so the sentence degrades to "nothing
 * was queued", which is the safe direction: it never claims work that may not
 * exist.
 */
function readResult(value: unknown): EnqueueMtResult {
  const raw = wireRecord(value);
  return {
    queued: wireCount(raw.queued),
    alreadyQueued: wireCount(raw.alreadyQueued),
    skipped: wireCount(raw.skipped),
    drained: wireCount(raw.drained),
    // Absent reads as zero everywhere else here, and zero is the safe direction for every other
    // count. Not for this one: a deploy where the server does not send `stillPending` would say
    // "nothing is left to do" about a queue nobody has drained. Fall back to what was queued.
    stillPending:
      raw.stillPending === undefined
        ? wireCount(raw.queued) + wireCount(raw.alreadyQueued)
        : wireCount(raw.stillPending),
  };
}

/**
 * Call the callable.
 *
 * The callable is built here rather than at module scope so that importing this
 * file costs nothing — a test that never presses translate never constructs one,
 * and the handle it would have been built from may legitimately be a stub.
 */
/**
 * How long the panel waits for one enqueue call: longer than the callable's own 300-second
 * `timeoutSeconds` (functions/src/mt/enqueue.ts), because the call drains the queue for up to 240 s
 * before answering.
 *
 * THE SDK DEFAULT IS 70 SECONDS, and that is what ran until 2026-11-17: importing Cobalt's 281 new
 * keys asked for 14,612 cells in four chunks; the first took 263 s on the server, the client gave up
 * at 70, `enqueueMachineTranslationChunked` stopped at that "failure", and the other 10,612 cells
 * were never sent. A test reads the server's figure off disk and holds this one above it.
 */
export const ENQUEUE_MT_TIMEOUT_MS = 310_000;

export async function enqueueMachineTranslation(
  functions: Functions,
  payload: EnqueueMtPayload,
): Promise<EnqueueMtResult> {
  const callable = httpsCallable<EnqueueMtPayload, unknown>(functions, ENQUEUE_MT_CALLABLE, {
    timeout: ENQUEUE_MT_TIMEOUT_MS,
  });
  const response = await callable(payload);
  return readResult(response.data);
}

/**
 * Turn a refusal into a sentence somebody can act on.
 *
 * THE THREE THE CALLABLE ACTUALLY THROWS are `unauthenticated`,
 * `permission-denied` and `invalid-argument`, and they mean three different
 * things to the person reading them: sign in again, ask for access, and report a
 * bug. Printing `error.message` alone would put "sign in first" and "not a
 * member of this project" on screen with no idea what to do next — and for
 * `invalid-argument` it would print a sentence written for a developer
 * (`not a valid key name: …`) as if the user had typed something wrong.
 *
 * `not-found` IS AMBIGUOUS AND THE SENTENCE SAYS SO. The callable throws it for
 * a project that does not exist, but the Functions client ALSO maps a plain HTTP
 * 404 onto it — which is what a region mismatch produces, because
 * `getFunctions(app)` without a region builds a `us-central1` URL for a function
 * deployed to `europe-west1`. Naming both is the difference between a user
 * filing "the project disappeared" and someone checking `FUNCTIONS_REGION`.
 */
export function describeEnqueueFailure(
  error: unknown,
  /** What failed, as the sentence's subject. Both UIs say "Auto translation" (2026-11-09). */
  subject = 'Auto translation',
  /**
   * `v2` words the same cases for the redesign (guideline section 7, Item 4 follow-up): no
   * "queued", no source file or constant, one next step each. The default keeps the old UI's text.
   */
  wording: 'v1' | 'v2' = 'v1',
): string {
  if (wording === 'v2') return describeEnqueueFailureV2(error, subject);
  // The code arrives without the SDK's `functions/` prefix -- see
  // `callableErrorCode`, which is also where the reason it is read structurally
  // rather than with `instanceof` is written down.
  const code = callableErrorCode(error);
  // Stringified rather than dropped when it is not an `Error`: every sentence
  // below that shows a detail shows it in parentheses, and an empty gap there
  // reads as a bug in the panel rather than as a server that said nothing.
  const detail = error instanceof Error ? error.message : String(error);

  switch (code) {
    case 'unauthenticated':
      return `${subject} was not queued: you are signed out. Sign in again and retry.`;
    case 'permission-denied':
      return `${subject} was not queued: you are not a member of this project. Ask someone who is to add you, then retry.`;
    case 'invalid-argument':
      return `${subject} was not queued: the server rejected the request (${detail}). Nothing was queued, and retrying will not help — this is a bug in the panel.`;
    case 'not-found':
      return `${subject} was not queued: the server had nothing to answer with. Either this project has been deleted, or the function is not deployed in the region the panel is calling (FUNCTIONS_REGION in lib/firebase.ts).`;
    case 'resource-exhausted':
      return `${subject} was not queued: the server is rate-limited right now. Try again in a minute.`;
    default:
      // Includes `internal`, which the client also produces when the
      // request never reached a server at all. "Could not be reached" covers
      // both without asserting which one happened.
      return `${subject} was not queued: the server could not be reached (${detail}). Nothing was queued, so retrying is safe.`;
  }
}

/** The v2 sentences of `describeEnqueueFailure`, by the same codes. */
function describeEnqueueFailureV2(error: unknown, subject: string): string {
  switch (callableErrorCode(error)) {
    case 'unauthenticated':
      return `${subject} did not start because you are signed out. Sign in again, then retry.`;
    case 'permission-denied':
      return `${subject} did not start because you are not a member of this project. Ask an admin to add you, then retry.`;
    case 'invalid-argument':
      return `${subject} did not start because the server refused the request. Retrying will not help, so please contact us.`;
    case 'not-found':
      return `${subject} did not start because this project could not be found. Reload the page and try again.`;
    case 'resource-exhausted':
      return `${subject} did not start because the server is busy. Try again in a minute.`;
    default:
      return `${subject} did not start because the server could not be reached. Check your connection and try again.`;
  }
}

/**
 * What the bulk bar says after a successful call, in the callable's own units.
 *
 * `alreadyQueued` is reported rather than folded into the total because it is
 * the visible half of the thing that stops a second press paying twice: one
 * document per cell, id `${keyId}:${locale}`, so a re-request collapses onto the
 * one already in flight. Silently reporting those as "queued" would make the
 * collapse look like a duplicate charge.
 */
export function describeEnqueueOutcome(result: EnqueueMtResult): string {
  const parts: string[] = [];
  const cells = (n: number): string => `${n.toLocaleString('en-US')} ${n === 1 ? 'cell' : 'cells'}`;

  if (result.queued > 0) {
    parts.push(`Queued ${cells(result.queued)} for machine translation.`);
  }
  if (result.alreadyQueued > 0) {
    parts.push(
      `${cells(result.alreadyQueued)} ${result.alreadyQueued === 1 ? 'was' : 'were'} already waiting.`,
    );
  }
  if (result.skipped > 0) {
    parts.push(
      `${cells(result.skipped)} named a locale this project no longer targets and ${result.skipped === 1 ? 'was' : 'were'} skipped.`,
    );
  }
  if (parts.length === 0) return 'Nothing was queued.';

  /*
   * WHAT HAPPENED, NOT WHAT WILL. The line used to read "the worker picks it up on its next run",
   * which was true and useless: the run is every five minutes, so it described a wait rather than
   * an outcome. The callable now drains what fits inside its own 300-second budget before
   * answering, and both halves of that have to be said — a job larger than one window really does
   * leave cells queued, and a sentence that only reported the drained ones would read as finished.
   */
  if (result.drained > 0) {
    parts.push(`${cells(result.drained)} ${result.drained === 1 ? 'was' : 'were'} translated now.`);
  }
  if (result.stillPending > 0) {
    parts.push(
      `${cells(result.stillPending)} ${result.stillPending === 1 ? 'is' : 'are'} still queued and will be translated within five minutes.`,
    );
  }
  return parts.join(' ');
}

/**
 * The cells a brand-new key owes, so that "Machine translation starts on create"
 * is a statement about something that happened.
 *
 * BUILT FROM `createKeyState`, NOT BY HAND, and that is the whole point: it is
 * the same function `writeCreateKey` uses to build the document, so the cells
 * enqueued here are derived from the same state the key was actually written
 * with. A hand-rolled `locales.filter(l => l !== sourceLocale)` would agree with
 * it today and drift the moment either side changes what a new key holds.
 *
 * Every target of a new key is an `empty` hole, so `localesNeedingMachineTranslation`
 * returns all of them and the reason is `empty` for each — there is nothing
 * outdated on a key that is one second old.
 */
export function cellsForNewKey(input: {
  keyId: string;
  sourceLocale: string;
  locales: readonly string[];
  sourceText: string;
}): MtCell[] {
  const state = createKeyState({
    sourceLocale: input.sourceLocale,
    locales: input.locales,
    sourceText: input.sourceText,
  });
  return localesNeedingMachineTranslation(state, { sourceLocale: input.sourceLocale }).map(
    (locale) => ({ keyId: input.keyId, locale, reason: 'empty' as const }),
  );
}

/**
 * Cells per request, one fifth of what the server will take.
 *
 * THE SERVER'S LIMIT IS 20,000 (`MAX_CELLS_PER_CALL` in `functions/src/mt/enqueue.ts`) AND THIS IS
 * DELIBERATELY WELL UNDER IT, for two measured reasons rather than caution:
 *
 *   1. **Time.** The callable runs on the 60-second default — it sets no `timeoutSeconds` — and a
 *      full 20,000-cell request is 67 sequential `getAll` round trips at `READ_CHUNK = 300` plus 40
 *      sequential `batch.commit()` calls. Sizing a chunk to the limit means sizing it to the run
 *      that is most likely to hit the timeout, and a timeout mid-request is the one failure whose
 *      outcome nobody can see.
 *   2. **Bytes, which nothing in this repo had written down.** A cell is `{keyId, locale, reason}`;
 *      at the scale fixture's key names that is roughly 70 bytes of JSON, so 20,000 cells is about
 *      1.4 MB and 140,000 would cross Cloud Functions' 10 MB request cap — a wall with no constant,
 *      no comment and no test anywhere, which would surface as a transport error the panel
 *      currently describes as "the server could not be reached … retrying is safe". Chunking at
 *      4,000 keeps every request around 280 KB, which is nowhere near it.
 *
 * WHY THE PANEL CHUNKS RATHER THAN THE SERVER RAISING ITS LIMIT: the limit exists because the
 * server's work per cell is real, and the next project is larger than this one. Splitting is the
 * caller's job, and the queue collapses duplicates by document id, so a split request and a single
 * one produce the same queue.
 */
export const MAX_CELLS_PER_REQUEST = 4_000;

/** What one enqueue call is asked to do. */
export interface EnqueueMtVariables {
  cells: readonly MtCell[];
}

/** The keys a chunk was carrying when it failed, so a retry can be exactly the remainder. */
export interface EnqueueMtFailure {
  /** Cells that were never attempted, including the ones in the chunk that failed. */
  remaining: readonly MtCell[];
  /** The sentence for the reader, from {@link describeEnqueueFailure}. */
  message: string;
  /** Distinct key ids among `remaining`, for "N keys were not queued". */
  keysNotQueued: number;
  /** What the failing call threw, so a screen with its own wording can describe it (v2). */
  error?: unknown;
}

/**
 * Every cell, in requests the server will accept, sent one after another.
 *
 * SEQUENTIALLY AND NOT IN PARALLEL. Firestore's write throughput is the constraint at the far end,
 * and five concurrent 4,000-cell requests would contend for the same queue collection rather than
 * finishing sooner. Sequential also makes a partial failure legible: everything before the failing
 * chunk landed, everything from it onward did not, and the boundary is a cell index rather than a
 * guess.
 *
 * ON FAILURE IT STOPS AND SAYS WHERE. It does not continue past a failed chunk: a request that
 * fails for a reason that will recur — a signed-out session, a project the caller is not a member
 * of — would otherwise repeat that failure five more times and report the last one. What comes back
 * is the totals that DID land plus the exact remainder, so the retry is the remainder and not the
 * whole selection again.
 */
export async function enqueueMachineTranslationChunked(
  functions: Functions,
  payload: EnqueueMtPayload,
  options: {
    /** Called after each chunk lands, for a progress line. */
    onProgress?: (done: number, total: number) => void;
    chunkSize?: number;
    /**
     * How one chunk is sent. Defaults to the real callable.
     *
     * A SEAM, for the same reason every other module here takes its database as an argument: the
     * thing worth testing is the SPLIT — how many requests, how big, what happens when one fails —
     * and none of that is about Firebase. With this parameter the boundary tests need no network,
     * no emulator and no mock of the SDK, so they can afford to run at 20,020 cells, which is the
     * size at which the bug lived.
     */
    send?: (chunk: readonly MtCell[]) => Promise<EnqueueMtResult>;
  } = {},
): Promise<EnqueueMtResult & { failure?: EnqueueMtFailure }> {
  const size = options.chunkSize ?? MAX_CELLS_PER_REQUEST;
  const send =
    options.send ??
    ((chunk: readonly MtCell[]) =>
      enqueueMachineTranslation(functions, { projectId: payload.projectId, cells: chunk }));
  const cells = payload.cells;
  const totals: EnqueueMtResult = {
    queued: 0,
    alreadyQueued: 0,
    skipped: 0,
    drained: 0,
    stillPending: 0,
  };

  for (let start = 0; start < cells.length; start += size) {
    const chunk = cells.slice(start, start + size);
    try {
      const result = await send(chunk);
      totals.queued += result.queued;
      totals.alreadyQueued += result.alreadyQueued;
      totals.skipped += result.skipped;
      totals.drained += result.drained;
      /*
       * SUMMED ACROSS CHUNKS, and a later chunk's figure does not replace an earlier one's. Each
       * call reports the whole project's queue as it stood when that call answered, so the last
       * number alone would describe a queue the earlier chunks had already added to and drained.
       * Summing over-counts a cell that two chunks both saw pending; it errs towards "there is
       * still work", which is the direction that does not promise a finished job.
       */
      totals.stillPending += result.stillPending;
      options.onProgress?.(Math.min(start + size, cells.length), cells.length);
    } catch (error) {
      const remaining = cells.slice(start);
      return {
        ...totals,
        failure: {
          remaining,
          message: describeEnqueueFailure(error),
          keysNotQueued: new Set(remaining.map((cell) => cell.keyId)).size,
          error,
        },
      };
    }
  }

  return totals;
}

/**
 * The mutation the screens use.
 *
 * One instance per PLACE that can trigger it, not one per screen: the bulk bar
 * and the new-key row report their outcome in different parts of the screen, and
 * a shared instance would make one of them narrate the other's call.
 */
export function useEnqueueMachineTranslation(
  functions: Functions,
  context: {
    projectId: string;
    /** Called as each chunk lands, so a long request can show where it has got to. */
    onProgress?: (done: number, total: number) => void;
  },
): UseMutationResult<EnqueueMtResult & { failure?: EnqueueMtFailure }, Error, EnqueueMtVariables> {
  return useMutation({
    mutationFn: (variables: EnqueueMtVariables) =>
      enqueueMachineTranslationChunked(
        functions,
        { projectId: context.projectId, cells: variables.cells },
        context.onProgress === undefined ? {} : { onProgress: context.onProgress },
      ),
  });
}
