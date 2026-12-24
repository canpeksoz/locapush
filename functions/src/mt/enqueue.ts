/**
 * The callable that puts work on the machine-translation queue.
 *
 * WHY A CALLABLE AT ALL. `firestore.rules` denies clients every write to
 * `projects/{projectId}/mtQueue/**` -- measured against the emulator, a genuine
 * member's create comes back `403 false for 'create'` -- because the queue is
 * the server's. The panel therefore stops at `planMachineTranslation`, which
 * computes which cells are owed and writes nothing, and hands the result here.
 *
 * WHICH MEANS THE AUTHORISATION IS MINE TO WRITE. The Admin SDK bypasses
 * security rules entirely; a callable that forgot to check its caller would let
 * anyone on the internet spend this project's Anthropic budget on any project id
 * they can guess. `authorizeCaller` below is that check. Since Item 1 it asks
 * the WORKSPACE role on the project (owner, admin or developer -- the roles that
 * edit keys), never the legacy project membership, and each clause is pinned
 * separately (`test/mt-enqueue.test.ts`, `test/__integration__/mt-worker.test.ts`)
 * -- a check that cannot fail is worse than none.
 */

import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/https';
import { logger } from 'firebase-functions';
import { FUNCTION_REGION } from '../region';
import { ANTHROPIC_API_KEY } from './client';
import { DEEPL_API_KEY } from './providers/deepl';
import { drainProjectNow, liveWorkerDeps, type DrainNowResult } from './worker';
import { BYO_KEK_SECRET } from '../engine-keys/crypto';
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore';
import { loadAllowedDomains, projectRoleOf } from '../workspaces/authorize';
import {
  canEditKeys,
  isAllowedEmail,
  isAllowedEmailFor,
  isMtProvider,
  isValidKeyName,
  mtQueueDocId,
  type MtProvider,
  type MtQueueReason,
  type ProjectDoc,
} from '@locapush/shared';

/** How many cells one call may enqueue. */
const MAX_CELLS_PER_CALL = 20_000;

/** Firestore commits at most 500 writes per batch. */
const MAX_BATCH_WRITES = 500;

/** The payload `planMachineTranslation` produces, as it arrives over the wire. */
export interface EnqueueMtData {
  projectId: string;
  cells: readonly EnqueueMtCell[];
  /**
   * Translate THIS action with a named engine instead of the project's setting.
   *
   * PER ACTION, NOT PER CELL, because that is the gesture: somebody presses
   * translate on a selection and chooses an engine for it. Absent means "use the
   * project's `mtProvider`", which is resolved when the cell is actually
   * submitted rather than now -- see `providerOf` in `worker.ts` for what that
   * means when the project's setting changes underneath queued work.
   */
  provider?: MtProvider;
  /**
   * M4: the bulk-translate run these cells belong to. SERVER-ONLY: `parseEnqueuePayload` never
   * passes it through, so a client cannot set it; only `runBulkTranslation` does.
   *
   * With a run id, a cell already `pending` is TAKEN OVER (rewritten carrying the run id) instead of
   * collapsing onto it, because the run has to hear about every cell it counted. A cell `in_flight`
   * still collapses: it belongs to an open engine job, and rewriting it would orphan that job.
   */
  runId?: string;
}

/** One cell owed a machine translation. */
export interface EnqueueMtCell {
  keyId: string;
  locale: string;
  reason: MtQueueReason;
  /** M4, server-only like `runId`: what existing text this cell may replace. */
  replace?: 'machine' | 'reviewed';
}

/** What the panel gets back, in units it can put in a toast. */
export interface EnqueueMtResult {
  /** Queue documents written by this call. */
  queued: number;
  /** Cells already `pending` or `in_flight`; a re-request collapses onto them. */
  alreadyQueued: number;
  /** Cells naming a locale this project does not target any more. */
  skipped: number;
  /**
   * M4, present only when `runId` was given: the queue document ids that collapsed onto a cell
   * already in flight, so the run can count each one as skipped in its own locale.
   */
  collapsedIds?: string[];
}

/** Why a caller was refused, in the vocabulary of the access model. */
export type MtAuthFailure =
  | 'unauthenticated'
  | 'email-unverified'
  | 'domain-not-allowed'
  | 'not-a-member'
  | 'role-not-allowed';

/** The slice of a callable's auth this check reads; narrowed so a test can build one. */
export interface MtCallerIdentity {
  uid: string;
  emailVerified: boolean;
  email: string | undefined;
}

/**
 * The domain half of the access model, without touching Firestore.
 *
 * Split from the membership lookup so the three ways an identity can be wrong
 * are each provable on their own, with no emulator: an unsigned call, an
 * unverified address, and a lookalike domain.
 */
export function authorizeIdentity(
  identity: MtCallerIdentity | undefined,
): MtAuthFailure | undefined {
  if (identity === undefined) return 'unauthenticated';
  if (!identity.emailVerified) return 'email-unverified';
  // The domain, the anchored pattern and the lowercasing all live in
  // `@locapush/shared`; this file used to carry its own copy of all three. See
  // `packages/shared/src/auth-domain.ts`, and `packages/shared/test/
  // allowed-domain.test.ts` for the test that holds `firestore.rules` to it.
  if (!isAllowedEmail(identity.email)) return 'domain-not-allowed';
  return undefined;
}

/**
 * The whole check: the token, then the WORKSPACE role on the project (Item 1).
 *
 * The domain is the hard lock OR a domain listed in `config/auth`, as everywhere else; the
 * configuration is read only for an address the hard lock refuses. Then the caller needs a role in
 * the project's workspace (`projectRoleOf`: no `workspaceId`, no membership or an unknown role all
 * mean `not-a-member`), and that role must edit keys -- owner, admin or developer. A translator or
 * viewer is `role-not-allowed`: enqueueing spends the project's translation budget and writes
 * machine text into every listed locale, which is a key edit, not a translation of their own
 * locales. The legacy `projects/{id}/members/{uid}` document is never read.
 */
export async function authorizeCaller(
  db: Firestore,
  projectId: string,
  identity: MtCallerIdentity | undefined,
): Promise<MtAuthFailure | undefined> {
  const failure = authorizeIdentity(identity);
  if (failure === 'domain-not-allowed') {
    const email = identity?.email;
    if (email === undefined || !isAllowedEmailFor(email, await loadAllowedDomains(db))) {
      return failure;
    }
  } else if (failure !== undefined) {
    return failure;
  }
  // `identity` is defined here: `authorizeIdentity` returns 'unauthenticated' otherwise.
  const role = await projectRoleOf(db, projectId, identity?.uid ?? '');
  if (role === undefined) return 'not-a-member';
  return canEditKeys(role) ? undefined : 'role-not-allowed';
}

/** A parsed payload, or the sentence explaining why it was refused. */
export type ParsedEnqueuePayload =
  | { readonly ok: true; readonly value: EnqueueMtData }
  | { readonly ok: false; readonly message: string };

function isReason(value: unknown): value is MtQueueReason {
  return value === 'empty' || value === 'outdated';
}

/**
 * The project id, and NOTHING else, so the caller can be authorized before the payload is read.
 *
 * WHY IT IS SEPARATE FROM {@link parseEnqueuePayload}. Authorization needs one thing out of the
 * request — which project is being asked about — and every other field is hostile input that an
 * unauthorized caller has no business having validated for them. Measured in production on
 * 2026-09-15: this callable answered `400 "cells must be an array"` to a caller with no
 * credentials at all, because the full parse ran first. Nothing was written and no project data
 * leaked, but it is the opposite order from `publish/callables.ts`, and two callables disagreeing
 * about a security-shaped rule is how the third one gets it wrong.
 *
 * The id is validated here rather than trusted, because it is about to be interpolated into a
 * document path. The same three clauses run again inside the full parse, and that duplication is
 * deliberate: this function is the gate's input and that one is the handler's, and neither should
 * depend on the other having run.
 */
export function enqueueProjectId(data: unknown): string {
  const value = (data as { projectId?: unknown } | null)?.projectId;
  if (typeof value !== 'string' || value.trim() === '' || value.includes('/')) {
    throw new HttpsError('invalid-argument', 'projectId must be a non-empty document id');
  }
  return value;
}

/**
 * Validate what arrived over the wire.
 *
 * Pure, and separate from the callable, because the callable cannot be invoked
 * without a Functions runtime while this is the part that has to be right about
 * hostile input. Everything is re-checked: `data` is whatever the caller sent,
 * not whatever `planMachineTranslation` would have sent.
 *
 * A key id that is not a valid key name is refused rather than skipped. Key
 * names are the document ids, so an id like `../../projects` is not a typo, and
 * a call carrying one is not a call worth half-serving.
 */
export function parseEnqueuePayload(data: unknown): ParsedEnqueuePayload {
  if (typeof data !== 'object' || data === null)
    return { ok: false, message: 'payload must be an object' };
  const { projectId, cells } = data as { projectId?: unknown; cells?: unknown };

  if (typeof projectId !== 'string' || projectId.trim() === '' || projectId.includes('/')) {
    return { ok: false, message: 'projectId must be a non-empty document id' };
  }
  // Checked against the union rather than stored as typed: an unknown name would
  // reach the worker as a provider nothing can construct, inside a scheduled
  // function where nobody is watching. Absent is fine and means the default.
  const { provider } = data as { provider?: unknown };
  if (provider !== undefined && !isMtProvider(provider)) {
    // The value is echoed only when it is a string. Anything else is described
    // by its type: a payload can carry an object here, and `String(...)` on one
    // is `[object Object]`, which tells the caller nothing.
    const shown = typeof provider === 'string' ? provider : typeof provider;
    return { ok: false, message: `not a translation provider: ${shown}` };
  }
  if (!Array.isArray(cells)) return { ok: false, message: 'cells must be an array' };
  if (cells.length === 0) return { ok: false, message: 'cells must not be empty' };
  if (cells.length > MAX_CELLS_PER_CALL) {
    return { ok: false, message: `cells must hold at most ${String(MAX_CELLS_PER_CALL)} entries` };
  }

  const parsed: EnqueueMtCell[] = [];
  for (const entry of cells as unknown[]) {
    if (typeof entry !== 'object' || entry === null) {
      return { ok: false, message: 'every cell must be an object' };
    }
    const { keyId, locale, reason } = entry as {
      keyId?: unknown;
      locale?: unknown;
      reason?: unknown;
    };
    if (typeof keyId !== 'string' || !isValidKeyName(keyId)) {
      return { ok: false, message: `not a valid key name: ${String(keyId)}` };
    }
    if (typeof locale !== 'string' || locale.trim() === '') {
      return { ok: false, message: 'every cell needs a locale' };
    }
    if (!isReason(reason)) {
      return { ok: false, message: `reason must be empty or outdated, got ${String(reason)}` };
    }
    parsed.push({ keyId, locale, reason });
  }

  return {
    ok: true,
    value: { projectId, cells: parsed, ...(provider === undefined ? {} : { provider }) },
  };
}

/** Split a list into chunks of at most `size`. */
function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/**
 * Write the queue documents.
 *
 * ONE DOCUMENT PER CELL, id `${keyId}:${locale}`, which is what makes a second
 * request for a cell already in flight collapse onto the first instead of paying
 * for the same translation twice. A document that is `pending` or `in_flight` is
 * left exactly as it is; one that is `done` or `failed` is reset to `pending`,
 * because asking again for a cell whose last attempt finished is a request to
 * try again.
 *
 * THE READ AND THE WRITE SHARE A TRANSACTION, one per chunk of cells (see below). Before
 * 2026-11-11 they did not: a transaction per CELL was rejected as 20,000 serialised transactions
 * against one project (the shape of failure `commitImportPlan` documents at length), and the
 * race was written down as bounded. It was not bounded for a bulk-translate run, whose cells an
 * enqueue could replace; a transaction per chunk closes it at the price of 80 for 20,000 cells.
 */
export async function enqueueMachineTranslation(
  db: Firestore,
  payload: EnqueueMtData,
): Promise<EnqueueMtResult> {
  const projectRef = db.collection('projects').doc(payload.projectId);
  const projectSnapshot = await projectRef.get();
  const project = projectSnapshot.data() as ProjectDoc | undefined;
  if (project === undefined) throw new HttpsError('not-found', 'no such project');

  // The project's own locale list, not the registry's: a cell naming a locale
  // this project stopped targeting is stale, and translating it would write a
  // string no bundle ships. The source locale is never a target.
  const targets = new Set(project.locales.filter((locale) => locale !== project.sourceLocale));

  const queue = projectRef.collection('mtQueue');
  const wanted: { docId: string; cell: EnqueueMtCell }[] = [];
  const seen = new Set<string>();
  let skipped = 0;

  for (const cell of payload.cells) {
    if (!targets.has(cell.locale)) {
      skipped += 1;
      continue;
    }
    const docId = mtQueueDocId(cell.keyId, cell.locale);
    // A payload that names the same cell twice must produce one document, not a
    // write that races itself inside a single batch.
    if (seen.has(docId)) continue;
    seen.add(docId);
    wanted.push({ docId, cell });
  }

  if (wanted.length === 0) return { queued: 0, alreadyQueued: 0, skipped };

  /*
   * READ AND WRITE IN ONE TRANSACTION PER CHUNK (2026-11-11).
   *
   * Until then the states were read for every cell first and the documents written afterwards in
   * plain batches. A bulk-translate run that started between the two (CI, golden path: a run
   * pressed while a new key's own enqueue was still working) had its cells replaced by this
   * function's `set`, which dropped their run id: the run's drive found nothing `pending` of its
   * own, stayed at "0 of N" for good, and the worker that later translated the cells had no run
   * to tell. The same window is the one the comment above prices for a cell going `in_flight`.
   *
   * A transaction per CHUNK, not per cell: 20,000 cells are 80 transactions, each reading its
   * queue documents and the keys it may touch and then writing. A concurrent writer of the same
   * documents makes the transaction retry with what is there now, which is the point.
   *
   * Half the batch limit per chunk, because a cell can cost two writes: its queue document and
   * the mark on its key.
   *
   * A CELL ASKED FOR AGAIN SHEDS ITS LAST FAILURE — `KeyDoc.mtFailed.{locale}` is deleted in the
   * same transaction that resets the queue document to `pending`.
   *
   * Without this the panel cannot tell a retry that is still running from one that failed again:
   * the old mark sits on the key until the cell lands or fails, so a re-run reads "failed" from the
   * moment it is pressed. With it, a re-queued cell reads as waiting until its new outcome arrives,
   * which is what the panel's automatic retry waits on before deciding to try again.
   *
   * Only where a mark exists, so the common case writes nothing extra; read first because `update`
   * on a key that has been deleted would abort the whole write, and a cell for a deleted key is a
   * legitimate thing to queue (the worker finishes it as `done`).
   */
  const keysRef = projectRef.collection('keys');
  const live = new Set<string>();
  let queued = 0;
  for (const group of chunk(wanted, MAX_BATCH_WRITES / 2)) {
    const outcome = await db.runTransaction(async (tx) => {
      // Everything here is local to the attempt: a retried transaction starts from nothing.
      const liveNow: string[] = [];
      const snapshots = await tx.getAll(...group.map((item) => queue.doc(item.docId)));
      for (const snapshot of snapshots) {
        const state = (snapshot.data() as { state?: unknown } | undefined)?.state;
        // A run takes over a `pending` cell (see `EnqueueMtData.runId`); nothing takes over
        // `in_flight`.
        if (state === 'in_flight' || (state === 'pending' && payload.runId === undefined)) {
          liveNow.push(snapshot.id);
        }
      }
      const skip = new Set(liveNow);
      const toWrite = group.filter((item) => !skip.has(item.docId));

      const marked = new Set<string>();
      const keyIds = [...new Set(toWrite.map((item) => item.cell.keyId))];
      if (keyIds.length > 0) {
        const keySnapshots = await tx.getAll(...keyIds.map((id) => keysRef.doc(id)));
        for (const snapshot of keySnapshots) {
          const failed = (snapshot.data() as { mtFailed?: Record<string, unknown> } | undefined)
            ?.mtFailed;
          if (failed === undefined) continue;
          for (const locale of Object.keys(failed)) marked.add(mtQueueDocId(snapshot.id, locale));
        }
      }

      for (const item of toWrite) {
        if (marked.has(item.docId)) {
          tx.update(keysRef.doc(item.cell.keyId), {
            [`mtFailed.${item.cell.locale}`]: FieldValue.delete(),
          });
        }
        tx.set(queue.doc(item.docId), {
          keyId: item.cell.keyId,
          locale: item.cell.locale,
          reason: item.cell.reason,
          requestedAt: FieldValue.serverTimestamp(),
          state: 'pending',
          // A reset starts the retry budget over: this is a new request from a
          // person, not another attempt at the old one.
          attempts: 0,
          // `set` without merge, so a cell reset by a request that names no
          // provider genuinely drops the override the last request carried. The
          // field is omitted rather than written as `undefined`, which Firestore
          // rejects outright.
          ...(payload.provider === undefined ? {} : { providerOverride: payload.provider }),
          ...(payload.runId === undefined ? {} : { runId: payload.runId }),
          ...(item.cell.replace === undefined ? {} : { replace: item.cell.replace }),
        });
      }
      return { liveNow, written: toWrite.length };
    });
    for (const id of outcome.liveNow) live.add(id);
    queued += outcome.written;
  }

  return {
    queued,
    alreadyQueued: live.size,
    skipped,
    ...(payload.runId === undefined ? {} : { collapsedIds: [...live] }),
  };
}

/**
 * How long the handler gives the drain, against a 300-second deadline.
 *
 * The gap is the reserve for everything that is not draining: authorising the caller, the enqueue
 * writes themselves, and the response. `drainProjectNow` keeps its own margin inside this.
 */
const DRAIN_BUDGET_MS = 240_000;

/** The identity a callable request carries, in the shape `authorizeIdentity` reads. */
export function identityOf(request: CallableRequest<unknown>): MtCallerIdentity | undefined {
  const auth = request.auth;
  if (auth === undefined) return undefined;
  const token = auth.token as { email?: unknown; email_verified?: unknown };
  return {
    uid: auth.uid,
    emailVerified: token.email_verified === true,
    email: typeof token.email === 'string' ? token.email : undefined,
  };
}

/** Map a refusal onto the callable error code the panel will see. */
function httpsErrorFor(failure: MtAuthFailure): HttpsError {
  if (failure === 'unauthenticated') {
    return new HttpsError('unauthenticated', 'sign in first');
  }
  // Everything else is a signed-in caller who may not touch this project. They
  // are told the same thing whichever clause refused them: a signed-in stranger
  // must not learn from the error message whether a project id exists.
  return new HttpsError('permission-denied', 'not a member of this project');
}

/**
 * Enqueue machine translation for a set of cells.
 *
 * REGION IS STATED HERE, NOT INHERITED, AND THAT IS NOT A STYLE CHOICE. The
 * v2 builders compute `__endpoint` EAGERLY from `getGlobalOptions()` at the
 * moment they are called, and ES modules evaluate an import fully before the
 * importing module's body runs -- so `src/index.ts`'s `setGlobalOptions({
 * region: 'europe-west1' })` executes AFTER this line, not before it. Measured
 * 2026-09-10 on the built bundle: with the region inherited, `__endpoint.region`
 * came back `undefined` here while `healthCheck` -- declared inside `index.ts`
 * itself, after the call -- came back `["europe-west1"]`. An inherited region
 * would have deployed this to `us-central1`, paying a cross-region round trip
 * on every Firestore read, which is the exact cost `setGlobalOptions` exists to
 * avoid. Nothing in any test suite would have shown it; `functions/test/
 * region.test.ts` now asserts it on every export.
 */
export const enqueueMachineTranslationCallable = onCall(
  {
    region: FUNCTION_REGION,
    /*
     * FIVE MINUTES, RAISED FROM THE 60-SECOND DEFAULT ON 2026-09-15, because this call now drains
     * as well as enqueues. Sixty seconds was never sized for anything: the option was simply
     * absent, and a full 20,000-cell enqueue at that size is 67 sequential `getAll` round trips plus
     * 40 batch commits before a single cell is translated.
     *
     * It is not the 540 the worker uses. A person is watching this one, and a request that has
     * been spinning for nine minutes has stopped being a button press; the budget below stops
     * cleanly and leaves the remainder to the scheduled run, which is where a long tail belongs.
     */
    timeoutSeconds: 300,
    /*
     * The drain holds a provider client and a batch of results in memory, which the enqueue half
     * never did. Sized to the worker's own experience of the same work rather than measured here.
     */
    memory: '512MiB',
    secrets: [...ANTHROPIC_API_KEY.binding, ...DEEPL_API_KEY.binding, ...BYO_KEK_SECRET.binding],
    /*
     * DO NOT ADD `invoker` HERE — it type-checks and does nothing. The reasoning is in
     * `publish/callables.ts` beside its own RUNTIME, and the measurement is in DEPLOY.md;
     * `functions/test/callable-shape.test.ts` fails if it is typed.
     */
  },
  async (request) => {
    const startedAt = Date.now();

    /*
     * AUTHORIZE FIRST, PARSE SECOND, and the order is the rule rather than this handler's taste —
     * `functions/test/callable-shape.test.ts` holds every callable in this codebase to it. Only the
     * project id may be read before the gate, because the gate needs it to know what to check.
     */
    // Resolved inside the handler, not at module load: `src/index.ts` calls
    // `initializeApp()` after it imports this module, and `getFirestore()` at
    // module scope would run first and throw on a cold start.
    const db = getFirestore();
    const failure = await authorizeCaller(db, enqueueProjectId(request.data), identityOf(request));
    if (failure !== undefined) throw httpsErrorFor(failure);

    const parsed = parseEnqueuePayload(request.data);
    if (!parsed.ok) throw new HttpsError('invalid-argument', parsed.message);

    const enqueued = await enqueueMachineTranslation(db, parsed.value);

    /*
     * DRAIN IMMEDIATELY, because a person pressed a button.
     *
     * The queue exists so that a Firestore TRIGGER does not fire 52 requests at once. That
     * reasoning does not cover an explicit request, and measured, the clock is most of what a bulk
     * translate waits for: `mtWorker` runs every five minutes, so the average wait before anything
     * starts is 150 seconds.
     *
     * A FAILED DRAIN IS NOT A FAILED ENQUEUE, which is why this is caught rather than thrown. The
     * queue documents are written and durable by this point; if draining throws — a provider
     * outage, a credential that turns out to be missing — the cells stay `pending` and the
     * scheduled run takes them, which is exactly the behaviour this call had before it drained at
     * all. Turning that into an error would tell the caller nothing was queued when everything was.
     */
    let drain: DrainNowResult | undefined;
    try {
      drain = await drainProjectNow(liveWorkerDeps(), parsed.value.projectId, {
        deadline: new Date(startedAt + DRAIN_BUDGET_MS),
      });
    } catch (error) {
      logger.error('enqueueMachineTranslation: immediate drain failed, cells stay pending', {
        projectId: parsed.value.projectId,
        error: String(error),
      });
    }

    return {
      ...enqueued,
      drained: drain?.drained ?? 0,
      stillPending: drain?.stillPending ?? enqueued.queued + enqueued.alreadyQueued,
    };
  },
);
