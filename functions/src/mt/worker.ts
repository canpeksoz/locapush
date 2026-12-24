/**
 * The scheduled worker: drain the queue, submit batches, write results back.
 *
 * THE ARCHITECTURE IS docs/ARCHITECTURE.md'S, NOT A NEW ONE. Cloud Functions never call
 * the translation API from a Firestore trigger. The queue is written by the
 * callable in `enqueue.ts`; this drains it, groups by target locale, and also
 * polls the batches it already opened. One key edit produces one queue document,
 * not 55 API requests.
 *
 * POLL BEFORE SUBMIT. A run finishes what is already in flight before it starts
 * anything new, so a burst of enqueues cannot keep pushing the first batch's
 * results behind newer work, and `MAX_IN_FLIGHT_CELLS` gives the whole thing
 * backpressure: no new batch is opened while that much is already out.
 *
 * NO COLLECTION GROUP QUERY. The obvious way to find pending work across every
 * project is `collectionGroup('mtQueue').where('state','==','pending')`. It is
 * not used, and that is deliberate: a collection-group query needs an index with
 * collection-group scope, and `DEPLOY.md` records the trap -- the emulator does
 * not enforce indexes, so a missing one is green locally and
 * `FAILED_PRECONDITION` in production, which is exactly the failure this
 * codebase has agreed not to ship. Projects are a fully loaded collection
 * everywhere else in this system (the panel reads all of them into the browser),
 * so this reads them too and asks each one's own subcollection with a single
 * `where`, which needs only the automatic single-field index.
 *
 * THE PROVIDER IS BEHIND A SEAM AND THE DATABASE IS NOT. Everything below --
 * queue documents, `batchId`, `attempts`, `fillMachine`, the history entry, the
 * usage counters -- is this file's, and a `TranslationProvider` never sees any
 * of it (`packages/shared/src/mt-provider.ts`). Validation is this file's too,
 * which is what makes "a provider that cannot preserve placeholders is rejected
 * by validation rather than special cased" true by construction rather than by
 * politeness. See `docs/mt-providers.md`.
 */

import {
  getFirestore,
  FieldValue,
  type CollectionReference,
  type Firestore,
  type Transaction,
} from 'firebase-admin/firestore';
import { onSchedule } from 'firebase-functions/scheduler';
import { FUNCTION_REGION } from '../region';
import { logger } from 'firebase-functions';
import {
  DEFAULT_MT_MODEL,
  DEFAULT_MT_PROVIDER,
  SYSTEM_MT_ACTOR,
  extractPlaceholders,
  fillMachine,
  legacyMtProviderFault,
  mtChainCandidates,
  mtQueueDocId,
  pluralCategories,
  providerCapability,
  resolveMtProviderChain,
  supportsBatchLifecycle,
  type KeyDoc,
  type KeyHistoryDoc,
  type KeyType,
  type MtModel,
  type MtProvider,
  type MtQueueDoc,
  type MtQueueState,
  type MtUsageDelta,
  type ProjectDoc,
  type TranslationBatchProvider,
  type TranslationProvider,
  type TranslationRef,
  type TranslationRequest,
  type TranslationResult,
  addMtUsage,
  emptyMtUsageTotals,
  isEmptyMtUsage,
  mtUsageBucketKey,
  MT_USAGE_DEFAULT_VARIANT,
  MT_PROVIDER_BILLING,
  type MtUsageTotals,
  normalizeIcuQuoting,
  unavailableProvider,
  BYO_KEY_ENCRYPTION_KEY,
} from '@locapush/shared';
import { ANTHROPIC_API_KEY } from './client';
import { translationProviderFor } from './providers';
import { DEEPL_API_KEY } from './providers/deepl';
import { googleCloudProjectId } from './providers/google';
import { BYO_KEK_SECRET, liveKek } from '../engine-keys/crypto';
import { readProjectEngineKeys, type ProjectEngineKeys } from '../engine-keys/store';
import { validateTranslation, type MtRejection, type MtVerdict } from './request';
import { mtUsageIncrement } from './usage';
import {
  emptyRunDeltas,
  recordRunProgress,
  tallyRunOutcome,
  type RunDeltas,
  type RunOutcome,
} from '../runs/progress';

/**
 * How many pending cells one run submits per project.
 *
 * Far below the API's 100,000-requests-per-batch ceiling on purpose: the bound
 * that matters is the scheduled function's own runtime, and a run that tried to
 * submit an entire 5,000-key import at once would spend it building requests.
 * What is left over is still pending and the next run takes it.
 */
const MAX_CELLS_PER_RUN = 2_000;

/**
 * Backpressure. While this many cells are already in flight for a project, the
 * run polls but submits nothing. Without it a queue that fills faster than
 * batches end would open a new job every five minutes forever.
 */
const MAX_IN_FLIGHT_CELLS = 6_000;

/**
 * Headroom {@link drainProjectNow} keeps before it stops.
 *
 * One more pass is a provider call plus up to {@link MAX_CELLS_PER_RUN} write-back transactions,
 * each a Firestore round trip. Ninety seconds is deliberately generous against a 300-second
 * callable: the cost of stopping early is that the remainder waits for the next scheduled run, and
 * the cost of stopping late is an invocation killed mid-write, whose outcome nobody can see.
 */
const DRAIN_MARGIN_MS = 90_000;

/**
 * How many times a cell may be tried before it is given up on.
 *
 * `attempts` exists for exactly this. Three is enough to ride out a rate limit
 * or an expired batch and few enough that a cell which is somehow always
 * unlucky stops costing money and starts being visible as `failed`.
 */
const MT_MAX_ATTEMPTS = 3;

/** `getAll` is variadic; the key documents for one run are read in chunks. */
const KEY_READ_CHUNK = 300;

/** What one run did, for the log line and for the test to assert on. */
export interface MtWorkerReport {
  projects: number;
  /** Batches whose results were read this run. */
  batchesPolled: number;
  /** Batches opened this run. A provider that answers in one call opens none. */
  batchesSubmitted: number;
  cellsSubmitted: number;
  cellsApplied: number;
  cellsFailed: number;
  cellsRetried: number;
  /**
   * Cells left EXACTLY as they were because the engine they need has no
   * credential in this deployment.
   *
   * A counter rather than a log line alone, because it is the one number that
   * says "machine translation is off and here is how much work is waiting" --
   * and because without it the skip is invisible to any test: every other
   * observable of a skipped cell is identical to those of a cell that was tried
   * and quietly failed. It counts cells and not providers so that the figure is
   * comparable with `cellsSubmitted` in the same log line.
   */
  cellsUnavailable: number;
  /**
   * Cells left EXACTLY as they were because NO engine in their chain could serve
   * them — every one was unconfigured, did not support the locale, could not
   * produce the plural, or could not say what it supports.
   *
   * SEPARATE FROM `cellsUnavailable` because the fix is different and the number
   * is the only thing that says which fix is needed. An unavailable engine wants
   * a credential; an unroutable cell wants a chain that ends in an engine able to
   * do the work — in practice, Claude configured. Folding them together would
   * produce one figure that no action follows from.
   *
   * The two do not double count: a group reaches this only after the whole chain
   * has been walked, and a chain that contained an unconfigured engine and then
   * found a usable one is counted in neither.
   */
  cellsUnroutable: number;
  /**
   * Projects this run refused to touch because their document still carries the
   * removed `ProjectDoc.mtProvider` field.
   *
   * A number and not only a log line, for the reason `cellsUnavailable` is one:
   * a refusal that exists only in a scheduled function's logs is invisible, and
   * this one stops ALL machine translation for a project. See
   * `legacyMtProviderFault` for why refusing beats interpreting.
   */
  projectsRefused: number;
}

/** Everything the worker needs from the outside world, so a test can supply all of it. */
export interface MtWorkerDeps {
  db: Firestore;
  /**
   * Where the translation engine is.
   *
   * A FACTORY RATHER THAN AN INSTANCE, because the provider a cell needs depends
   * on the cell: the chain is per project, a bulk action may override it, and a
   * chain is walked until one engine accepts -- so one run can legitimately talk
   * to two engines. It takes the project
   * document because a provider is built from project-level facts -- the source
   * locale and the model -- and never reads them itself.
   *
   * Constructed lazily and cached per run by {@link runMtWorker}: a project with
   * nothing owed and nothing in flight builds no client at all.
   */
  provider: (
    name: MtProvider,
    project: ProjectDoc,
    keys?: ProjectEngineKeys,
  ) => TranslationProvider;
  /**
   * BYO key (option B): the keys this project brought, decrypted, read once per project per run and
   * handed to {@link MtWorkerDeps.provider} as its third argument. Optional so every fake in the
   * tests that predates BYO keeps compiling and keeps meaning "the deployment's keys only".
   */
  engineKeys?: (projectId: string) => Promise<ProjectEngineKeys>;
  /** Injected because the usage bucket is month-stamped and a test must be able to choose the month. */
  now: () => Date;
}

export function emptyReport(): MtWorkerReport {
  return {
    projects: 0,
    batchesPolled: 0,
    batchesSubmitted: 0,
    cellsSubmitted: 0,
    cellsApplied: 0,
    cellsFailed: 0,
    cellsRetried: 0,
    cellsUnavailable: 0,
    cellsUnroutable: 0,
    projectsRefused: 0,
  };
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/** The model a project translates with; the default is not stored on older documents. */
function modelOf(project: ProjectDoc): MtModel {
  return project.mtModel ?? DEFAULT_MT_MODEL;
}

/**
 * The provider one queue document WAS translated with — the polling half's
 * question, not the submitting half's.
 *
 * Submitting asks {@link chainFor} instead, because a pending cell is offered to
 * an ordered chain and only finds out which engine took it when one accepts. This
 * still answers for a cell that is already `in_flight`, where the engine was
 * pinned beside the job id at submit time, and for a cell written before any of
 * these fields existed.
 *
 * WHEN THE PROJECT'S DEFAULT CHANGES WHILE CELLS ARE ALREADY QUEUED, this is the
 * answer, and it is three lines long:
 *
 * - A cell already `in_flight` carries `provider`, pinned beside its `batchId`
 *   at submit time, and keeps it. A job id belongs to the engine that issued it,
 *   so polling it against anything else is nonsense -- and the provider recorded
 *   on the result is then the engine that actually produced the string.
 * - A `pending` cell has no `provider` yet and nothing has been spent on it, so
 *   it follows whatever is true when it is really submitted: its own
 *   `providerOverride` if the bulk action asked for one, otherwise the project's
 *   current setting.
 * - A cell written before any of these fields existed resolves to the default,
 *   `'claude'`, which is what it already was.
 *
 * The cost of that choice, written down: a pending cell CANNOT be moved to a new
 * provider by asking again, because a re-request collapses onto a cell that is
 * already pending. It moves by the setting changing, or not at all until it
 * finishes.
 *
 * IT NO LONGER READS THE PROJECT DOCUMENT AT ALL. `ProjectDoc.mtProvider` was
 * deleted on 2026-09-11, and with it the only project-level input this had; what
 * is left is the cell's own pinned engine and the pre-field default. A project
 * that still carries the field is refused before this is ever called — see
 * {@link runMtWorker}.
 */
function providerOf(cell: MtQueueDoc): MtProvider {
  return cell.provider ?? cell.providerOverride ?? DEFAULT_MT_PROVIDER;
}

/**
 * The ORDERED CHAIN one pending cell is offered to.
 *
 * A pending cell has nothing spent on it and no engine pinned, so it follows
 * whatever is true when it is really submitted — the same rule the single-valued
 * `providerOf` always had, now returning a list. The precedence and the reason
 * for each level are in `resolveMtProviderChain`.
 */
function chainFor(cell: MtQueueDoc, project: ProjectDoc): readonly MtProvider[] {
  return resolveMtProviderChain({
    override: cell.providerOverride,
    projectChain: project.mtProviderChain,
  });
}

/* -------------------------------------------------------------------------- */
/* Submitting                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * What handing a group to one engine did.
 *
 * `'failed'` means THE CALL THREW and nothing was written — not that the
 * translations were bad. A provider that answered with failures returned results
 * and is `'served'`: its cells have their outcomes, and offering the same work to
 * a second engine would translate what has already been paid for.
 */
type SubmitOutcome = 'served' | 'failed';

/**
 * What walking one group's chain decided.
 *
 * THE TWO NEGATIVE ANSWERS ARE NOT THE SAME ANSWER, and a bare `undefined` could
 * not tell them apart. `unavailable` means every engine wants a credential, and
 * the cells are left exactly as they were so that restoring one drains them.
 * `unroutable` means at least one engine was configured and still none could do
 * the work, so the cells get a terminal state with `reason` written on them —
 * changing the chain is a person's decision and nothing will happen until one
 * makes it. See `docs/mt-providers.md` for the two counters and the two fixes.
 */
type RouteOutcome =
  | {
      readonly engine: TranslationProvider;
      readonly verdict?: undefined;
      readonly reason?: undefined;
    }
  | { readonly engine?: undefined; readonly verdict: 'unavailable'; readonly reason?: undefined }
  | { readonly engine?: undefined; readonly verdict: 'unroutable'; readonly reason: string };

/**
 * One group of cells the chain is walked for: same chain, same target locale,
 * same key type.
 *
 * KEY TYPE IS PART OF THE QUESTION, not a detail. `capabilities` is asked per
 * (engine, source, target, type), and a plural routes past engines a text key of
 * the same locale goes to. A group that mixed the two would have to be routed by
 * the stricter of them, which would send every English string in the project to
 * Claude because one Arabic plural was owed in the same locale.
 *
 * It is a ROUTING unit and not a call: two groups that pick the same engine for
 * the same locale are merged into one {@link SubmitBatch} afterwards, so
 * splitting here costs no extra API job.
 */
interface RouteGroup {
  chain: readonly MtProvider[];
  locale: string;
  type: KeyType;
  requests: TranslationRequest[];
  docIds: string[];
  /**
   * The key DOCUMENT ids these cells belong to, carried beside `docIds`.
   *
   * Not derived from a request's `keyName` and not parsed back out of
   * `${keyId}:${locale}`: both would assume the key's `name` field and its
   * document id are the same string, which is true today and is not something
   * this file should be the one relying on. `markUnroutable` writes to these
   * documents, so it reads the ids the cells actually named.
   */
  keyIds: string[];
  /**
   * Engines already ruled out FOR THIS GROUP, in the order they were, with the
   * reason each one gave.
   *
   * Carried on the group rather than recomputed because a group can be routed
   * more than once -- an engine that accepted the work and then discovered its
   * quota was gone is ruled out and the group goes round again -- and because it
   * is what the "nothing could translate these" log line prints.
   */
  ruledOut: Map<MtProvider, string>;
}

/**
 * One call: everything ONE engine is handed for one locale, whichever routing
 * groups it came from.
 *
 * THE MERGE IS WHY THIS TYPE EXISTS. "One batch is everything owed in Turkish"
 * is a property this worker deliberately has -- a job id on a queue document says
 * something, and a locale whose job goes wrong takes no other locale down with
 * it. Routing per key type without merging would have quietly turned that into
 * two jobs per locale for a project whose engine takes both, doubling the jobs in
 * flight and the polls that chase them. Merging restores it exactly: the split is
 * a question, not a call.
 */
interface SubmitBatch {
  engine: TranslationProvider;
  locale: string;
  /** The routing groups in this call, kept so a fall-through can re-route each on its own chain. */
  parts: RouteGroup[];
  requests: TranslationRequest[];
  docIds: string[];
}

/**
 * Hand every pending cell of one project to the first engine in its chain that
 * can take it.
 *
 * GROUPED BY LOCALE because that is what makes the job describable: one batch is
 * "everything owed in Turkish", so its id on a queue document says something,
 * and a locale whose batch goes wrong takes no other locale down with it. Also by
 * CHAIN and by KEY TYPE, because those are the other two things that decide which
 * engine answers — and a group is the unit the chain is walked for, so everything
 * the walk depends on has to be constant across it.
 */
async function submitProject(
  deps: MtWorkerDeps,
  projectId: string,
  project: ProjectDoc,
  provider: (name: MtProvider) => TranslationProvider,
  report: MtWorkerReport,
): Promise<void> {
  const queue = deps.db.collection('projects').doc(projectId).collection('mtQueue');

  const inFlight = await queue.where('state', '==', 'in_flight').count().get();
  if (inFlight.data().count >= MAX_IN_FLIGHT_CELLS) {
    logger.info('mtWorker: backpressure, not submitting', { projectId });
    return;
  }

  // One `where`, no `orderBy`: an ordered query here would cost a composite
  // index for no benefit, since which pending cell goes first does not matter.
  const pending = await queue.where('state', '==', 'pending').limit(MAX_CELLS_PER_RUN).get();
  if (pending.empty) return;

  await submitCells(
    deps,
    projectId,
    project,
    provider,
    pending.docs.map((doc) => ({ id: doc.id, data: doc.data() as MtQueueDoc })),
    report,
  );
}

/**
 * M4: may a result land on a cell in this status, for this queue document?
 *
 * The pre-M4 rule — a hole, or an outdated cell — widened only by a bulk run's `replace` field.
 * `fillMachine` applies the same permissions when the result is written; this is the early answer
 * that saves the engine call.
 */
function isOwed(status: string | undefined, cell: MtQueueDoc): boolean {
  if (status === 'empty' || status === 'outdated') return true;
  if (status === 'machine') return cell.replace === 'machine' || cell.replace === 'reviewed';
  if (status === 'reviewed') return cell.replace === 'reviewed';
  return false;
}

/**
 * Route and submit a GIVEN set of pending cells.
 *
 * Split out of {@link submitProject} on 2026-11-05 (M4) without changing what it does: the scheduled
 * run hands it whatever `pending` query returned, and a bulk-translate run hands it one batch of its
 * own cells, so both go through exactly one engine path — routing, the chain, validation and the
 * write-back are this code and nothing else.
 */
export async function submitCells(
  deps: MtWorkerDeps,
  projectId: string,
  project: ProjectDoc,
  provider: (name: MtProvider) => TranslationProvider,
  cells: readonly { id: string; data: MtQueueDoc }[],
  report: MtWorkerReport,
): Promise<void> {
  if (cells.length === 0) return;
  const queue = deps.db.collection('projects').doc(projectId).collection('mtQueue');

  // The key documents, read once for the whole run rather than once per cell:
  // 55 locales of one key are 55 cells pointing at the same document.
  const keyIds = [...new Set(cells.map((cell) => cell.data.keyId))];
  const keys = new Map<string, KeyDoc>();
  const keysRef = deps.db.collection('projects').doc(projectId).collection('keys');
  for (const group of chunk(keyIds, KEY_READ_CHUNK)) {
    const snapshots = await deps.db.getAll(...group.map((id) => keysRef.doc(id)));
    for (const snapshot of snapshots) {
      const data = snapshot.data() as KeyDoc | undefined;
      if (data !== undefined) keys.set(snapshot.id, data);
    }
  }

  const groups = new Map<string, RouteGroup>();
  const finishedWithoutWork: {
    id: string;
    error: string;
    locale: string;
  }[] = [];

  for (const cell of cells) {
    const key = keys.get(cell.data.keyId);
    if (key === undefined) {
      // The key was deleted after the cell was queued. Nothing to translate and
      // nothing to retry: `done`, with the reason recorded rather than a silent
      // disappearance.
      finishedWithoutWork.push({
        id: cell.id,
        error: 'key no longer exists',
        locale: cell.data.locale,
      });
      continue;
    }
    const sourceText = key.translations[project.sourceLocale] ?? '';
    if (sourceText.trim() === '') {
      finishedWithoutWork.push({
        id: cell.id,
        error: 'source string is empty',
        locale: cell.data.locale,
      });
      continue;
    }
    const status = key.status[cell.data.locale];
    // The cell may have been filled by a human, or by an earlier run, between
    // being queued and being drained. `fillMachine` would refuse the write later
    // anyway; refusing it here saves the request.
    if (!isOwed(status, cell.data)) {
      finishedWithoutWork.push({
        id: cell.id,
        error: `no longer owed (status ${String(status)})`,
        locale: cell.data.locale,
      });
      continue;
    }

    const chain = chainFor(cell.data, project);
    const groupKey = `${chain.join('>')}\0${cell.data.locale}\0${key.type}`;
    const group = groups.get(groupKey) ?? {
      chain,
      locale: cell.data.locale,
      type: key.type,
      requests: [],
      docIds: [],
      keyIds: [],
      ruledOut: new Map<MtProvider, string>(),
    };
    group.requests.push({
      keyName: key.name,
      targetLocale: cell.data.locale,
      sourceText,
      type: key.type,
      description: key.description,
      // Computed HERE, not inside the provider: the contract says a provider is
      // told what it must preserve. The placeholders are the ones the source
      // actually carries -- the same extraction `placeholdersMatch` validates
      // against afterwards -- and the categories are the TARGET locale's.
      placeholders: extractPlaceholders(sourceText),
      pluralCategories: key.type === 'plural' ? pluralCategories(cell.data.locale) : [],
    });
    group.docIds.push(cell.id);
    group.keyIds.push(cell.data.keyId);
    groups.set(groupKey, group);
  }

  const finishedRuns = emptyRunDeltas();
  for (const group of chunk(finishedWithoutWork, 500)) {
    const batch = deps.db.batch();
    for (const item of group) {
      batch.update(queue.doc(item.id), { state: 'done', error: item.error });
    }
    await batch.commit();
    // M4: nothing to translate any more is a SKIP for the run, not a failure.
    const runIds = await runIdsNow(
      queue,
      group.map((item) => item.id),
      'done',
    );
    for (const item of group) {
      if (runIds.has(item.id))
        tallyRunOutcome(finishedRuns, runIds.get(item.id), item.locale, 'skipped');
    }
  }
  await recordRunProgress(deps.db, projectId, finishedRuns);

  /**
   * ROUTE, MERGE, SUBMIT — and go round again for anything whose engine took
   * itself out of service mid-call.
   *
   * The loop is bounded by the chain: every pass either submits a group or rules
   * one more engine out of it, and an engine that has declared itself
   * unusable cannot be chosen again while it says so. With the default
   * three-engine chain that is at most three passes, and in the ordinary case it
   * is one.
   */
  let routing = [...groups.values()];
  while (routing.length > 0) {
    const batches = new Map<string, SubmitBatch>();
    for (const group of routing) {
      const routed = await routeGroup(projectId, project, provider, group, report);
      if (routed.engine === undefined) {
        // NOTHING IN THE CHAIN COULD TAKE IT. `unavailable` leaves the cells
        // exactly as they were (see `routeGroup`); `unroutable` gives them a
        // terminal state with the reason on them, which is the product owner's
        // third ruling of 2026-09-11 and the thing that makes the cell visible
        // in the panel and re-enterable by "Re-run machine translation".
        if (routed.verdict === 'unroutable') {
          await markUnroutable(deps, projectId, group, routed.reason);
        }
        continue;
      }
      const engine = routed.engine;
      // THE MERGE. Same engine, same locale -> one call, whatever key types it
      // came from. This is what keeps "one batch is everything owed in Turkish"
      // true now that routing asks about text and plurals separately.
      const key = `${engine.name}\0${group.locale}`;
      const batch = batches.get(key) ?? {
        engine,
        locale: group.locale,
        parts: [],
        requests: [],
        docIds: [],
      };
      batch.parts.push(group);
      batch.requests.push(...group.requests);
      batch.docIds.push(...group.docIds);
      batches.set(key, batch);
    }

    routing = [];
    for (const batch of batches.values()) {
      const outcome = supportsBatchLifecycle(batch.engine)
        ? await submitAsJob(deps, projectId, batch.engine, batch, report)
        : await translateInline(deps, projectId, project, batch.engine, batch, report);
      if (outcome === 'served') continue;

      // THE CALL FAILED AND WROTE NOTHING. Whether that means "try again in five
      // minutes" or "this engine is out, give the work to the next one" is
      // decided by ASKING THE ENGINE, never by reading its error message:
      //
      // - it now says it cannot serve the request -> it has taken itself out of
      //   service (a DeepL quota exhausted between one group and the next), so
      //   the group goes round the loop and the next engine in ITS chain gets it,
      //   in this same run, with no `attempts` charged and nothing failed. That
      //   is the instruction for a quota: fall through, do not fail the item.
      // - it still says it can -> the failure was transient. The group is left
      //   alone and the next run tries the same engine again, which is free,
      //   because the cells are still pending and nothing was spent. Falling
      //   through here would pay a second vendor for every hiccup.
      for (const part of batch.parts) {
        const verdict = await providerCapability(batch.engine, queryFor(project, part));
        if (verdict.can) {
          logger.error('mtWorker: engine failed and is still usable, leaving the cells owed', {
            projectId,
            provider: batch.engine.name,
            locale: part.locale,
            keyType: part.type,
            cells: part.docIds.length,
          });
          continue;
        }
        part.ruledOut.set(batch.engine.name, verdict.reason);
        routing.push(part);
      }
    }
  }
}

/** What one routing group is asking every engine in its chain. */
function queryFor(project: ProjectDoc, group: RouteGroup) {
  return {
    sourceLocale: project.sourceLocale,
    targetLocale: group.locale,
    type: group.type,
  };
}

/**
 * Walk one group's chain and return the first engine that can take it, or
 * `undefined` when none can.
 *
 * THE THREE WAYS AN ENGINE IS PASSED OVER are all the same mechanism and none of
 * them reads an error message: it is unconfigured, it says it cannot do this
 * request, or it cannot say at all. `mtChainCandidates` yields them as data with
 * the reason attached — see `packages/shared/src/mt-provider.ts`.
 *
 * ENGINES ALREADY RULED OUT ARE NOT ASKED AGAIN. A group that comes back round
 * after a fall-through carries them on `ruledOut`, which both skips the question
 * and keeps the reason for the log line below.
 */
async function routeGroup(
  projectId: string,
  project: ProjectDoc,
  provider: (name: MtProvider) => TranslationProvider,
  group: RouteGroup,
  report: MtWorkerReport,
): Promise<RouteOutcome> {
  const query = queryFor(project, group);
  const candidates = group.chain
    .filter((name) => !group.ruledOut.has(name))
    .map((name) => provider(name));

  // LAZY: `mtChainCandidates` asks each engine what it supports only when the
  // walk reaches it, so a group Google takes never costs a question to DeepL --
  // and a question can be an HTTPS call to a list-languages endpoint.
  for await (const step of mtChainCandidates(candidates, query)) {
    if (step.usable !== undefined) return { engine: step.usable };
    group.ruledOut.set(step.skipped.provider, step.skipped.reason);
  }

  // NOTHING IN THE CHAIN COULD SERVE THEM.
  //
  // TWO COUNTERS AND TWO DIFFERENT TREATMENTS, because two different things have
  // to be done about it. When every engine in the chain is simply not
  // configured, this is the deployment with machine translation switched off and
  // the answer is a credential; that is `cellsUnavailable`, read off
  // `unavailable` rather than parsed out of the skip reasons. When at least one
  // engine WAS configured and still none could do the work, the answer is a
  // different chain -- an Arabic plural with only character engines available --
  // and that is `cellsUnroutable`.
  //
  // AN UNAVAILABLE CELL STAYS EXACTLY `pending`, with no `attempts` counted and
  // nothing written against its key: not being configured is the deployment's
  // state, and the moment the credential lands the next run takes these cells
  // untouched. AN UNROUTABLE CELL DOES NOT -- it is given a terminal state by
  // the caller (see `markUnroutable`), because "leave it pending" means a cell
  // re-routed, re-asked and re-logged 288 times a day for an answer that is
  // arithmetic, while being invisible in the panel the whole time. That is the
  // silent failure mode the product owner ruled against on 2026-09-11.
  const everyEngineUnconfigured = group.chain
    .map((name) => provider(name))
    .every((engine) => engine.unavailable !== undefined);
  const cells = group.docIds.length;
  // Every engine, with the reason it was passed over, in chain order. This is
  // the only place that says WHY machine translation is doing nothing, and a
  // skip nobody can see is how that goes unnoticed for a week.
  const skipped = group.chain.map(
    (name) => `${name}: ${group.ruledOut.get(name) ?? 'not reached'}`,
  );
  const detail = {
    projectId,
    chain: group.chain.join(' > '),
    locale: group.locale,
    keyType: group.type,
    cells,
    skipped,
  };
  if (everyEngineUnconfigured) {
    report.cellsUnavailable += cells;
    logger.warn('mtWorker: provider unavailable, nothing submitted', detail);
    return { engine: undefined, verdict: 'unavailable' };
  }
  report.cellsUnroutable += cells;
  logger.warn('mtWorker: no engine in the chain can translate these cells', detail);
  return {
    engine: undefined,
    verdict: 'unroutable',
    // The sentence a person reads, on the cell and on the key. It leads with
    // what has to change -- the chain -- and then gives every engine's own
    // words, because which engine to add depends on why each one refused.
    reason: `no engine in ${group.chain.join(' > ')} can machine-translate a ${group.type} key into ${group.locale} — ${skipped.join('; ')}`,
  };
}

/**
 * WHICH RUN EACH CELL BELONGS TO NOW, read after the write that resolved it (2026-11-11).
 *
 * The two paths that resolve a cell outside a transaction used to tell the run named on the
 * snapshot the drain was handed. A bulk-translate run can take a `pending` cell over after that
 * snapshot was read (`EnqueueMtData.runId`), and then the snapshot names no run: the cell was
 * resolved, the run was never told, and it stayed `running` with nothing left to drive. So the run
 * id is read from the document as it stands after the write. `update` keeps a run id written in
 * between, and a cell that is no longer in the state just written was reset by somebody else and
 * is theirs to resolve and count, so it is left out.
 */
async function runIdsNow(
  queue: CollectionReference,
  ids: readonly string[],
  state: MtQueueDoc['state'],
): Promise<Map<string, string | undefined>> {
  const found = new Map<string, string | undefined>();
  for (const group of chunk([...ids], 300)) {
    const snapshots = await queue.firestore.getAll(...group.map((id) => queue.doc(id)));
    for (const snapshot of snapshots) {
      const cell = snapshot.data() as MtQueueDoc | undefined;
      if (cell?.state === state) found.set(snapshot.id, cell.runId);
    }
  }
  return found;
}

/**
 * Give a group of cells the terminal `unroutable` state, and mirror the reason
 * onto their keys so the panel can see it.
 *
 * NO `attempts`, EVER. Nothing was called: no engine was asked to translate, no
 * job was opened, nothing was billed. Charging the retry budget here would break
 * the rule the whole queue rests on -- `attempts > 0` means this cell cost
 * something -- and three runs of a misconfigured chain would burn a cell out.
 * `failed` is refused for the same reason: see {@link MtQueueState}.
 *
 * TWO WRITES PER CELL AND ONLY ONCE. The state is terminal, so the next run does
 * not see these cells at all; this is the write that replaces re-routing them
 * every five minutes forever. The key updates are grouped BY KEY, not by cell:
 * one key owed 30 unroutable locales is one document update carrying 30 entries,
 * not 30 updates.
 *
 * ORDER MATTERS AND IT IS QUEUE FIRST. The queue writes are what end the
 * forever-loop, so they must not be able to fail because of a key document. The
 * key writes are `update` -- never `set` with a merge, which would CREATE a
 * document for a key deleted mid-run and put an empty row in the panel's grid --
 * and a batch of them that throws for that reason is logged and swallowed: the
 * cells are already terminal by then, and a mark on a key nobody has any more is
 * not worth taking the whole scheduled run down for.
 */
async function markUnroutable(
  deps: MtWorkerDeps,
  projectId: string,
  group: RouteGroup,
  reason: string,
): Promise<void> {
  const projectRef = deps.db.collection('projects').doc(projectId);
  const queue = projectRef.collection('mtQueue');
  const keys = projectRef.collection('keys');

  // One update per KEY, not per cell: a group is one locale, so a key owed that
  // locale appears once -- but the set is taken anyway rather than assumed,
  // because a duplicated id in one batch is a write that races itself.
  const keyIds = [...new Set(group.keyIds)];

  for (const ids of chunk(group.docIds, 500)) {
    const batch = deps.db.batch();
    for (const id of ids) {
      batch.update(queue.doc(id), { state: 'unroutable', error: reason });
    }
    await batch.commit();
  }

  // M4: an unroutable cell is a run's FAILED cell — it needs a person ("needs attention").
  const runs = emptyRunDeltas();
  const runIds = await runIdsNow(queue, group.docIds, 'unroutable');
  for (const id of group.docIds) {
    if (runIds.has(id)) tallyRunOutcome(runs, runIds.get(id), group.locale, 'failed');
  }
  await recordRunProgress(deps.db, projectId, runs);

  for (const ids of chunk(keyIds, 500)) {
    const batch = deps.db.batch();
    for (const id of ids) {
      // A dotted key is a FIELD PATH to Firestore, which is what writes one
      // locale's entry without replacing the map. Locale codes are BCP-47 and
      // carry hyphens, never dots, so the path is always two segments.
      batch.update(keys.doc(id), { [`mtUnroutable.${group.locale}`]: reason });
    }
    try {
      await batch.commit();
    } catch (error) {
      logger.error('mtWorker: could not mark keys unroutable', {
        projectId,
        locale: group.locale,
        keys: ids.length,
        error: String(error),
      });
    }
  }
}

/**
 * The job-based path: hand the group over, record the id, and let a LATER run
 * collect it.
 *
 * This is the path Claude takes and the reason `MtQueueDoc.batchId` exists.
 * Nothing waits here.
 */
async function submitAsJob(
  deps: MtWorkerDeps,
  projectId: string,
  engine: TranslationBatchProvider,
  group: SubmitBatch,
  report: MtWorkerReport,
): Promise<SubmitOutcome> {
  const queue = deps.db.collection('projects').doc(projectId).collection('mtQueue');
  let batchId: string;
  try {
    batchId = await engine.submit(group.requests);
  } catch (error) {
    // A whole group failed to submit. The cells stay `pending` and nothing is
    // marked in_flight against a batch that does not exist, which is the state
    // that would strand them forever. Whether the next run tries this engine
    // again or the chain moves past it is the caller's decision, made by asking
    // the engine whether it is still usable.
    logger.error('mtWorker: batch submit failed', {
      projectId,
      locale: group.locale,
      provider: engine.name,
      error: String(error),
    });
    return 'failed';
  }

  for (const ids of chunk(group.docIds, 500)) {
    const batch = deps.db.batch();
    for (const id of ids) {
      batch.update(queue.doc(id), {
        state: 'in_flight',
        batchId,
        // Pinned beside the batch id, because the id means nothing without it.
        provider: engine.name,
        attempts: FieldValue.increment(1),
        error: FieldValue.delete(),
        // The moment the work left for an engine. `requestedAt → startedAt` is the wait, which is
        // the number that had no field before this.
        startedAt: FieldValue.serverTimestamp(),
      });
    }
    await batch.commit();
  }

  report.batchesSubmitted += 1;
  report.cellsSubmitted += group.docIds.length;
  return 'served';
}

/**
 * The one-call path: a provider that can answer now is answered now, in the same
 * run.
 *
 * NO `in_flight` WINDOW, deliberately. There is no job id to poll, so a cell
 * that went `in_flight` here and then lost its run to a crash or a timeout would
 * never be reclaimed by anything -- `pollProject` has nothing to poll it with.
 * Cells therefore stay `pending` until the answer is written, and a run that
 * dies mid-way costs one duplicate call and no stranded work. `attempts` is
 * counted in the same transaction that writes the outcome, so the retry budget
 * still closes the loop.
 *
 * There is no such provider today; the path exists because it is what makes
 * `TranslationProvider.translate` the real contract rather than a decoration,
 * and it is exercised by a fake REST provider in the worker's integration suite.
 */
/**
 * How many characters a call to this engine will be billed for, or zero.
 *
 * Read off `MT_PROVIDER_BILLING` rather than a list of provider names here, so an engine added to
 * the union is priced by the one table that says how it bills — the same table the panel's estimate
 * reads, which is what keeps the figure shown before a run and the balance recorded after it in the
 * same unit.
 */
function charactersSentTo(provider: MtProvider, group: SubmitBatch): number {
  if (MT_PROVIDER_BILLING[provider].kind !== 'characters') return 0;
  return group.requests.reduce((sum, request) => sum + request.sourceText.length, 0);
}

async function translateInline(
  deps: MtWorkerDeps,
  projectId: string,
  project: ProjectDoc,
  engine: TranslationProvider,
  group: SubmitBatch,
  report: MtWorkerReport,
): Promise<SubmitOutcome> {
  /*
   * THE INLINE PATH NEEDS ITS OWN `startedAt`, and this is the reason it is written here rather
   * than folded into the result write below. There is no `in_flight` window on this path — it is
   * deliberate, documented a few lines down — so a Google or DeepL cell goes `pending → done` and
   * has nowhere else to record the moment it left. Without this write the wait before an engine
   * was reached would be unmeasurable on exactly the path that serves most cells.
   *
   * Before the call, so it times the call rather than the write-back, and in its own batch because
   * the results write is a transaction per cell and must not carry a timestamp for work that has
   * already finished by the time it runs.
   */
  const startedAt = FieldValue.serverTimestamp();
  const queue = deps.db.collection(`projects/${projectId}/mtQueue`);
  for (const ids of chunk(group.docIds, 500)) {
    const batch = deps.db.batch();
    for (const id of ids) batch.update(queue.doc(id), { startedAt });
    await batch.commit();
  }

  let results: TranslationResult[];
  try {
    results = await engine.translate(group.requests);
  } catch (error) {
    // Same shape of failure as a batch that would not submit: everything stays
    // pending, nothing is half-written, no `attempts` charged. This is also the
    // path a quota-exhausted DeepL takes, which is why it must write NOTHING --
    // the chain is about to hand the identical group to another engine.
    logger.error('mtWorker: provider translate failed', {
      projectId,
      locale: group.locale,
      provider: engine.name,
      error: String(error),
    });
    return 'failed';
  }

  report.cellsSubmitted += group.docIds.length;
  await applyResults(deps, projectId, project, results, group.docIds, report, {
    from: 'pending',
    countAttempt: 1,
    provider: engine.name,
    // Counted from the REQUESTS, after the call returned and before anything is validated. The
    // throw path above deliberately counts nothing: a call that failed outright is one the chain is
    // about to hand to another engine, and counting it would bill this project twice for one group.
    charactersSent: charactersSentTo(engine.name, group),
  });
  return 'served';
}

/* -------------------------------------------------------------------------- */
/* Writing results back                                                       */
/* -------------------------------------------------------------------------- */

/** What one applied result did, so the caller can count it and update the project. */
type ApplyOutcome = 'applied' | 'failed' | 'retried' | 'skipped';

/**
 * One applied verdict: what it did, and — M4 — which run counter it moves, when the cell belongs to
 * a bulk-translate run and reached an outcome. A retry that will be tried again moves nothing, and
 * neither does a result for a cell another drain already resolved.
 */
interface VerdictOutcome {
  outcome: ApplyOutcome;
  run?: { runId: string; locale: string; counted: RunOutcome };
}

/** How a batch of results is to be written back. */
interface ApplyContext {
  /** The state a cell must be in for a result to be written onto it. */
  readonly from: MtQueueState;
  /**
   * `1` when this write is the first record that the cell was tried, `0` when
   * submitting already counted it. The job-based path counts at submit, because
   * a cell can sit in flight for a day before anyone sees a result.
   */
  readonly countAttempt: 0 | 1;
  /** The engine that produced these results; recorded on the cell and the history entry. */
  readonly provider: MtProvider;
  /**
   * Characters this call SENT to a per-character engine, counted at the call site.
   *
   * SENT, NOT ACCEPTED, and that is the whole point of counting it here rather than inside the
   * result loop. Everything below this line validates what came back and rejects some of it — a
   * placeholder the engine dropped, a plural missing a category its language needs — and the
   * provider billed for that call regardless. The retry bills again. A counter that added up
   * accepted cells would therefore report a balance smaller than the real one, and smallest exactly
   * when a project is churning through retries, which is when the free allowance is closest to
   * running out.
   *
   * Zero for a token-billed engine, where characters are not the unit anybody charges in.
   */
  readonly charactersSent: number;
}

/** A provider's answer, in the vocabulary the queue document is written in. */
/**
 * What `KeyDoc.mtError` says for each rejection, completing the sentence
 * `machine translation for <locale> ...`.
 *
 * A RECORD RATHER THAN THE TERNARY THIS REPLACED. The ternary read
 * `rejection === 'placeholders' ? ... : ...`, so the third rejection would have
 * been reported to a human as "declared the wrong plural categories" — a wrong
 * sentence, pointing at the wrong part of the string, with nothing failing. A
 * `Record<MtRejection, string>` is a compile error the moment a member is added
 * instead.
 */
const REJECTION_REASON: Record<MtRejection, string> = {
  placeholders: 'dropped or invented a placeholder',
  plural_categories: 'declared the wrong plural categories',
  // Named in the words a translator can act on: `#` is the number, and the
  // damage is that the published string never prints it.
  plural_number: 'dropped the # that prints the number',
  // Unreachable from the machine lane by construction -- normalizeIcuQuoting
  // runs first -- and kept because validateTranslation is one gate for three
  // lanes. If this sentence ever appears in an mtError, normalization was
  // skipped, which is worth knowing rather than hiding behind a generic word.
  icu_quoting: "used ' before a brace, which ICU reads as a quote; it must be doubled",
};

function verdictOf(result: TranslationResult): MtVerdict {
  if (result.error === undefined) return { kind: 'translated', text: result.text };
  return {
    kind: result.error.retryable ? 'retry' : 'terminal',
    error: result.error.message,
  };
}

/**
 * Apply one verdict to one cell, inside a transaction over the key and the
 * queue document.
 *
 * EVERY STATUS CHANGE GOES THROUGH `packages/shared/src/status.ts`. `fillMachine`
 * decides whether the string may land at all -- it fills a hole, and refreshes an
 * `outdated` cell only when the caller asks -- and this passes `allowOutdated`
 * from the queue document's own `reason`, which is the cell's state at the moment
 * a person asked for it. There is no ad-hoc status write anywhere in this file.
 *
 * VALIDATION HAPPENS HERE, OUTSIDE THE PROVIDER, and that is the load-bearing
 * placement: an engine that drops `{count}`, declares the wrong plural
 * categories or drops the `#` that prints the number is failed with a reason on
 * the key, whoever it was.
 */
async function applyVerdict(
  tx: Transaction,
  db: Firestore,
  projectId: string,
  queueDocId: string,
  sourceLocale: string,
  verdict: MtVerdict,
  usageFields: Record<string, number>,
  ctx: ApplyContext,
): Promise<VerdictOutcome> {
  const projectRef = db.collection('projects').doc(projectId);
  const queueRef = projectRef.collection('mtQueue').doc(queueDocId);
  const queueSnapshot = await tx.get(queueRef);
  const cell = queueSnapshot.data() as MtQueueDoc | undefined;
  // The document went away, or another run already moved it off the state this
  // result belongs to. Writing anything now would resurrect work somebody else
  // finished.
  if (cell === undefined || cell.state !== ctx.from) return { outcome: 'skipped' };

  /*
   * Recorded on every result, so a translation always says which engine made it — and, since
   * 2026-09-15, WHEN.
   *
   * `finishedAt` closes a hole that made the obvious question unanswerable. The product owner asked
   * for the split between "waiting for the schedule" and "actually translating", and nothing on the
   * MT path recorded it: `requestedAt` was the queue document's only timestamp, the `in_flight`
   * write carried none, and the inline path — which is the one Google and DeepL take — never goes
   * `in_flight` at all, so a cell went `pending → done` with no intermediate observation of any
   * kind. `startedAt` is written where the work begins and this is written where it ends, so the
   * two subtractions that answer the question exist on the document rather than in a log nobody
   * kept.
   */
  const common: Record<string, unknown> = {
    ...usageFields,
    provider: ctx.provider,
    finishedAt: FieldValue.serverTimestamp(),
  };
  if (ctx.countAttempt > 0) common.attempts = FieldValue.increment(ctx.countAttempt);
  const attempts = cell.attempts + ctx.countAttempt;

  // READ BEFORE ANY WRITE: a transaction refuses a read after a write, and every terminal branch
  // below now writes to the key as well as the queue. It used to be read only on the success path,
  // which is why a failure could never be mirrored where the panel can see it.
  const keyRef = projectRef.collection('keys').doc(cell.keyId);
  const keySnapshot = await tx.get(keyRef);
  const key = keySnapshot.data() as KeyDoc | undefined;

  // M4: a bulk run's undo record for this key, read now because reads must precede writes. Only a
  // cell carrying a run id pays for it.
  const runId = cell.runId;
  const previousRef =
    runId === undefined
      ? undefined
      : projectRef
          .collection('translationRuns')
          .doc(runId)
          .collection('previousValues')
          .doc(cell.keyId);
  const previousExists = previousRef === undefined ? false : (await tx.get(previousRef)).exists;

  /** The outcome, plus the run counter it moves when this cell belongs to a run. */
  const counted = (outcome: ApplyOutcome, runOutcome: RunOutcome): VerdictOutcome =>
    runId === undefined
      ? { outcome }
      : { outcome, run: { runId, locale: cell.locale, counted: runOutcome } };

  /**
   * THE FAILURE, MIRRORED ONTO THE KEY — `KeyDoc.mtFailed`, per locale.
   *
   * `firestore.rules` denies clients every read of `mtQueue`, so without this a `failed` cell is a
   * state only the server knows about: the panel shows an empty cell, the Empty filter keeps the
   * key, and nothing says the worker tried and gave up. A dotted field path, so one locale's
   * failure never overwrites another's; skipped when the key is gone, because `update` on a
   * missing document would abort the whole transaction.
   */
  const markFailed = (message: string): void => {
    if (key === undefined) return;
    tx.update(keyRef, { [`mtFailed.${cell.locale}`]: message });
  };

  if (verdict.kind === 'retry') {
    const exhausted = attempts >= MT_MAX_ATTEMPTS;
    const finalError = `${verdict.error} (gave up after ${String(attempts)} attempts)`;
    if (exhausted) markFailed(finalError);
    tx.update(queueRef, {
      ...common,
      state: exhausted ? 'failed' : 'pending',
      error: exhausted ? finalError : verdict.error,
      batchId: FieldValue.delete(),
      // A cell going back to `pending` releases its engine with its job id, so
      // the invariant `providerOf` reads stays exactly true: a pending cell
      // carries no `provider` and follows the project's current setting. A cell
      // that has given up keeps it, because `failed` is a result and a result
      // says which engine produced it.
      provider: exhausted ? ctx.provider : FieldValue.delete(),
    });
    return exhausted ? counted('failed', 'failed') : { outcome: 'retried' };
  }

  if (verdict.kind === 'terminal') {
    markFailed(verdict.error);
    tx.update(queueRef, { ...common, state: 'failed', error: verdict.error });
    return counted('failed', 'failed');
  }

  if (key === undefined) {
    tx.update(queueRef, { ...common, state: 'done', error: 'key no longer exists' });
    return counted('skipped', 'skipped');
  }

  const sourceText = key.translations[sourceLocale] ?? '';

  // NORMALIZE BEFORE VALIDATING, and store what was validated.
  //
  // The product owner's ruling, 2026-09-12: do not reject machine output for
  // apostrophe quoting, repair it. Rejecting leaves the cell empty and the
  // locale falls back to English, while the repair is mechanical and cannot be
  // wrong -- a literal brace is unreachable inside the subset `parseIcuPlural`
  // accepts, so a lone `'` before one is always a mistake. `l'{name}`, which is
  // what a French or Italian translation of a string with a placeholder looks
  // like, becomes `l''{name}` and renders as `l'article`; untouched it throws
  // on the device.
  //
  // `translation` and not `verdict.text` from here down. Validating one string
  // and storing another is the drift this file's own comments keep naming, and
  // it would be invisible: the stored string would be the one that throws.
  const translation = normalizeIcuQuoting(verdict.text);

  const rejection = validateTranslation({
    keyType: key.type,
    targetLocale: cell.locale,
    sourceText,
    translation,
  });
  if (rejection !== undefined) {
    // `KeyDoc.mtError` exists for exactly this: a machine translation rejected by
    // validation, surfaced on the key so a human is told which one needs a hand.
    const message = `machine translation for ${cell.locale} ${REJECTION_REASON[rejection]}`;
    // `mtError` is kept for anything already reading it; `mtFailed` is the per-locale form the
    // panel's Failed filter reads, and one write carries both.
    tx.update(keyRef, { mtError: message, [`mtFailed.${cell.locale}`]: message });
    tx.update(queueRef, { ...common, state: 'failed', error: message });
    return counted('failed', 'failed');
  }

  const next = fillMachine(
    { translations: key.translations, status: key.status },
    {
      locale: cell.locale,
      text: translation,
      // The cell was queued because it was empty or because the source had moved
      // on; only the second gives permission to overwrite an existing string.
      allowOutdated: cell.reason === 'outdated',
      // M4: a bulk run may also redo machine text, and — opted in per run — reviewed text.
      allowMachine: cell.replace === 'machine' || cell.replace === 'reviewed',
      allowReviewed: cell.replace === 'reviewed',
    },
  );
  if (next.status[cell.locale] !== 'machine') {
    // `fillMachine` refused: between submit and result the cell was filled by a
    // person, or the source changed and this translation is of text the key no
    // longer holds. The work is finished either way -- `done`, with the reason --
    // and because the cell is still `empty` or `outdated`, asking again re-queues
    // the same document id and it is translated afresh.
    tx.update(queueRef, { ...common, state: 'done', error: 'superseded before it landed' });
    return counted('skipped', 'skipped');
  }

  tx.update(keyRef, {
    translations: next.translations,
    status: next.status,
    dirty: true,
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: SYSTEM_MT_ACTOR,
    // A key that translated cleanly this time is no longer carrying last time's
    // complaint.
    mtError: FieldValue.delete(),
    // Nor last time's "nobody could route this locale". Cleared for THIS locale
    // only -- the key may still be unroutable in another one, and a whole-map
    // delete would make one Turkish translation hide an Arabic plural nothing
    // can produce. The dotted key is a field path; locale codes carry no dots.
    [`mtUnroutable.${cell.locale}`]: FieldValue.delete(),
    // And not last time's failure in this locale, by the same per-locale rule.
    [`mtFailed.${cell.locale}`]: FieldValue.delete(),
  });

  // One history entry per CELL, unlike the bulk gestures in the panel which
  // write one per key. A machine translation is not one gesture over many
  // locales: each cell arrives on its own, from its own request, with its own
  // before and after, and `machine` is the only `HistoryEventKind` nothing else
  // writes. It carries the provider, so the record of a translation names the
  // engine even after the project's setting has moved on.
  const history: Omit<KeyHistoryDoc, 'at'> = {
    kind: 'machine',
    locale: cell.locale,
    provider: ctx.provider,
    before: key.translations[cell.locale] ?? '',
    // The stored string, not the engine's raw answer. History is what a person
    // reads to understand what happened to a cell, and a record that differs
    // from the document it describes is worse than no record.
    after: translation,
    status: 'machine',
    by: SYSTEM_MT_ACTOR,
  };
  tx.set(keyRef.collection('history').doc(), { ...history, at: FieldValue.serverTimestamp() });

  /*
   * M4: THE UNDO RECORD, in the same transaction as the write it undoes — so a value is recorded
   * exactly when it is replaced, never for a cell that did not land. `written` is what undo checks
   * the cell still holds before putting the old value back; `dirtyBefore` is taken from the run's
   * FIRST write to this key only, because later writes see the flag this run set.
   */
  if (previousRef !== undefined) {
    tx.set(
      previousRef,
      {
        values: { [cell.locale]: key.translations[cell.locale] ?? null },
        statuses: { [cell.locale]: key.status[cell.locale] ?? null },
        written: { [cell.locale]: translation },
        ...(previousExists ? {} : { dirtyBefore: key.dirty }),
      },
      { merge: true },
    );
  }

  tx.update(queueRef, { ...common, state: 'done', error: FieldValue.delete() });
  return counted('applied', 'done');
}

/**
 * Write one group of results back, whichever path produced them.
 *
 * RESULTS ARE KEYED BY `{ keyName, targetLocale }`, NEVER BY POSITION -- a
 * provider returns them in any order it likes, and matching by index would hand
 * one key's translation to another key. That pair is exactly `mtQueueDocId`,
 * which is how a result finds its queue document without the provider ever
 * learning that queue documents exist.
 */
async function applyResults(
  deps: MtWorkerDeps,
  projectId: string,
  project: ProjectDoc,
  results: AsyncIterable<TranslationResult> | readonly TranslationResult[],
  expected: readonly string[],
  report: MtWorkerReport,
  ctx: ApplyContext,
): Promise<void> {
  const owed = new Set(expected);
  const at = deps.now();
  /*
   * The characters are folded in ONCE, up front, rather than per result — they are a property of
   * the call that was made, not of the answers that came back. `addMtUsage` counts a cell per
   * delta, so passing them per result would also multiply the cell count.
   */
  let usage: MtUsageTotals = {
    ...emptyMtUsageTotals(),
    charactersSent: ctx.charactersSent,
    /*
     * And the CELLS with them, on that path only. A per-character engine returns no per-result
     * usage, so the per-delta count below never moves for it and the month would read as characters
     * spent on zero cells. Counted from what was sent, for the same reason the characters are.
     */
    cells: ctx.charactersSent > 0 ? expected.length : 0,
  };
  let applied = 0;
  // M4: outcomes for bulk-translate runs, written once per call after the loop.
  const runs: RunDeltas = emptyRunDeltas();

  const answer = async (
    queueDocId: string,
    verdict: MtVerdict,
    delta: MtUsageDelta | undefined,
  ): Promise<void> => {
    if (delta !== undefined) usage = addMtUsage(usage, delta);
    // Per-cell tokens as well as the running total: the total says what the
    // month cost, these say which cell cost it.
    const usageFields =
      delta === undefined
        ? {}
        : { inputTokens: delta.inputTokens, outputTokens: delta.outputTokens };

    const { outcome, run } = await deps.db.runTransaction((tx) =>
      applyVerdict(
        tx,
        deps.db,
        projectId,
        queueDocId,
        project.sourceLocale,
        verdict,
        usageFields,
        ctx,
      ),
    );
    if (outcome === 'applied') {
      applied += 1;
      report.cellsApplied += 1;
    } else if (outcome === 'failed') report.cellsFailed += 1;
    else if (outcome === 'retried') report.cellsRetried += 1;
    if (run !== undefined) tallyRunOutcome(runs, run.runId, run.locale, run.counted);
  };

  for await (const result of results) {
    const queueDocId = mtQueueDocId(result.keyName, result.targetLocale);
    if (!owed.delete(queueDocId)) {
      // A result whose cell is not owed here any more. Logged rather than
      // silently dropped: it is the signature of a provider answering something
      // it was not asked, or of one job being collected twice, and neither
      // should pass unremarked.
      logger.warn('mtWorker: result matched no owed cell', { projectId, queueDocId });
      continue;
    }
    await answer(queueDocId, verdictOf(result), result.usage);
  }

  // A one-call provider that returned fewer results than requests. The contract
  // says it must not, and a cell left `pending` with no attempt counted would
  // otherwise be retranslated forever, so an absent answer is treated as a
  // retryable failure and the budget closes the loop. The job-based path never
  // reaches this: its cells are `in_flight` and a later run polls them again.
  if (ctx.from === 'pending') {
    for (const queueDocId of owed) {
      await answer(
        queueDocId,
        { kind: 'retry', error: 'provider returned no result for this cell' },
        undefined,
      );
    }
  }

  /*
   * One write per group: the month's counters and, if anything landed, the project's "there is
   * something to publish" flag.
   *
   * THE BUCKET NAMES THE PROVIDER since 2026-09-15, because a per-character engine's spend cannot
   * live in a bucket priced by a Claude model — that mismatch is what made the panel's cost
   * estimate fourteen times too small. `variant` is what varies the rate inside one provider: the
   * model for Claude, and a constant for an engine with one price.
   */
  const provider = ctx.provider ?? DEFAULT_MT_PROVIDER;
  const variant = provider === 'claude' ? modelOf(project) : MT_USAGE_DEFAULT_VARIANT;
  const projectFields: Record<string, unknown> = {};
  if (!isEmptyMtUsage(usage)) {
    Object.assign(projectFields, mtUsageIncrement(mtUsageBucketKey(at, provider, variant), usage));
  }
  if (applied > 0) {
    projectFields.draftDirty = true;
    projectFields.updatedAt = FieldValue.serverTimestamp();
  }
  if (Object.keys(projectFields).length > 0) {
    await deps.db.collection('projects').doc(projectId).set(projectFields, { merge: true });
  }
  // AFTER the project write, so a run that reads `done` finds the draft already marked dirty.
  await recordRunProgress(deps.db, projectId, runs);
}

/**
 * Poll every job this project has open, and drain the ones that have finished.
 *
 * THE PROVIDER IS TAKEN OFF THE CELL, not off the project document. A job id
 * belongs to the engine that issued it, so a project whose `mtProvider` changed
 * while a batch was in flight still polls that batch with the engine that opened
 * it. A cell written before `provider` existed resolves to `'claude'`, which is
 * what it was.
 */
async function pollProject(
  deps: MtWorkerDeps,
  projectId: string,
  project: ProjectDoc,
  provider: (name: MtProvider) => TranslationProvider,
  report: MtWorkerReport,
): Promise<void> {
  const queue = deps.db.collection('projects').doc(projectId).collection('mtQueue');
  // Unlimited on purpose: a partial view of a batch's cells would build a
  // partial result map, and every result it failed to match would be dropped
  // with a warning that looked like a collision. Backpressure bounds this set.
  const inFlight = await queue.where('state', '==', 'in_flight').get();
  if (inFlight.empty) return;

  const jobs = new Map<
    string,
    { provider: MtProvider; queueDocIds: string[]; expected: TranslationRef[] }
  >();
  for (const doc of inFlight.docs) {
    const cell = doc.data() as MtQueueDoc;
    if (cell.batchId === undefined) continue;
    const job = jobs.get(cell.batchId) ?? {
      provider: providerOf(cell),
      queueDocIds: [],
      expected: [],
    };
    job.queueDocIds.push(doc.id);
    // Read off the document's own fields rather than parsed back out of its id:
    // `keyId` is the key's name and `locale` is the target, which is exactly a
    // `TranslationRef`, and a parser would be one more thing to be wrong about.
    job.expected.push({ keyName: cell.keyId, targetLocale: cell.locale });
    jobs.set(cell.batchId, job);
  }

  for (const [batchId, job] of jobs) {
    const engine = provider(job.provider);
    if (engine.unavailable !== undefined) {
      // A job was opened with a credential this deployment no longer has. The
      // cells stay in flight: the results exist at the engine and a later run
      // with the secret restored collects them, while failing them here would
      // throw away work that was already paid for. Checked before the lifecycle
      // test below only so the log line says what is actually wrong -- an
      // unavailable provider offers no lifecycle either.
      report.cellsUnavailable += job.queueDocIds.length;
      logger.error('mtWorker: provider unavailable, an open job cannot be polled', {
        projectId,
        batchId,
        provider: job.provider,
        cells: job.queueDocIds.length,
        reason: engine.unavailable.reason,
      });
      continue;
    }
    if (!supportsBatchLifecycle(engine)) {
      // The provider that opened this job no longer offers a way to collect it.
      // Nothing to do but say so: the cells stay in flight rather than being
      // failed for a configuration problem that is not theirs.
      logger.error('mtWorker: no batch lifecycle to collect an open job', {
        projectId,
        batchId,
        provider: job.provider,
      });
      continue;
    }

    let finished: boolean;
    try {
      finished = await engine.hasFinished(batchId);
    } catch (error) {
      logger.error('mtWorker: batch poll failed', { projectId, batchId, error: String(error) });
      continue;
    }
    if (!finished) continue;

    const results = await engine.collect(batchId, job.expected);
    await applyResults(deps, projectId, project, results, job.queueDocIds, report, {
      from: 'in_flight',
      // Counted when the job was submitted; a cell may sit in flight for a day.
      countAttempt: 0,
      provider: job.provider,
      /*
       * ZERO, AND NOT AN OVERSIGHT. Only a job-based engine reaches this path — Claude today — and
       * Claude bills tokens, which arrive with the results and are counted per cell below. If a
       * per-CHARACTER engine ever grew a job lifecycle, its characters would have to be counted at
       * SUBMIT, not here: this code runs a run later and the requests are no longer in hand.
       */
      charactersSent: 0,
    });
    report.batchesPolled += 1;
  }
}

/* -------------------------------------------------------------------------- */
/* The run                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * One pass over every project: poll what is open, then submit what is owed.
 *
 * Exported separately from the scheduled function so the emulator test can run
 * exactly this with a fake provider, which is the whole of the seam:
 * `functions/test/__integration__/mt-worker.test.ts` proves enqueue -> drain ->
 * write-back end to end against real Firestore and no network at all.
 */
export async function runMtWorker(deps: MtWorkerDeps): Promise<MtWorkerReport> {
  const report = emptyReport();
  // Connector spaces (`mcp-{uid}`) have no machine translation, and there is one per outside user:
  // '.' is the character after '-', so these two ranges are every other workspace.
  const projects = deps.db.collection('projects');
  const [before, after] = await Promise.all([
    projects.where('workspaceId', '<', 'mcp-').get(),
    projects.where('workspaceId', '>=', 'mcp.').get(),
  ]);

  for (const doc of [...before.docs, ...after.docs]) {
    await workProject(deps, doc.id, doc.data() as ProjectDoc, report);
  }

  return report;
}

/**
 * One project's share of a scheduled run: poll, then submit.
 *
 * Split out of {@link runMtWorker} on 2026-11-05 (M4), unchanged, so a test can drive the scheduled
 * continuation of ONE project's bulk-translate run without running the worker over every other
 * suite's project in a shared emulator.
 */
export async function workProject(
  deps: MtWorkerDeps,
  projectId: string,
  project: ProjectDoc,
  report: MtWorkerReport = emptyReport(),
): Promise<MtWorkerReport> {
  report.projects += 1;

  // FAIL LOUDLY RATHER THAN INTERPRET. `ProjectDoc.mtProvider` was deleted on
  // 2026-09-11; a document that still carries it is one this build cannot
  // honour and must not guess at. Ignoring the field would silently offer the
  // project's cells to the whole default chain -- two vendors it never chose,
  // billed -- and honouring it would be the compatibility branch the product
  // owner deleted. So this project is skipped entirely: nothing is polled,
  // nothing is submitted, and every cell stays exactly where it is until a
  // person removes the field. It is counted in `projects` because the run did
  // look at it, and `projectsRefused` is what makes the skip a number rather
  // than only a log line -- the same argument as `cellsUnavailable`.
  const fault = legacyMtProviderFault(project);
  if (fault !== undefined) {
    report.projectsRefused += 1;
    logger.error('mtWorker: project refused, it still carries the removed mtProvider field', {
      projectId,
      reason: fault,
    });
    return report;
  }

  // One instance per engine per project per run: polling and submitting both
  // want it, and building a client twice would open two of everything.
  const provider = await projectProviders(deps, projectId, project);
  await pollProject(deps, projectId, project, provider, report);
  await submitProject(deps, projectId, project, provider, report);
  return report;
}

/**
 * The real dependencies: this project's Firestore, real providers, a real clock.
 *
 * EXTRACTED 2026-09-15 so the enqueue callable drains with EXACTLY what the scheduled run uses.
 * It was inline in the scheduled function, and a second copy in the callable would have been a
 * second place for a credential or the project id to be read differently — which is the class of
 * difference that shows up as "it works from the schedule and not from the button".
 *
 * Resolved per call rather than at module load: `src/index.ts` calls `initializeApp()` after it
 * imports this module, and `getFirestore()` at module scope would run first and throw on a cold
 * start.
 */
export function liveWorkerDeps(): MtWorkerDeps {
  const db = getFirestore();
  return {
    db,
    provider: (name, project, keys) =>
      providerWithProjectKeys(name, project, keys, {
        anthropicApiKey: ANTHROPIC_API_KEY.value(),
        deeplApiKey: DEEPL_API_KEY.value(),
      }),
    engineKeys: (projectId) => readProjectEngineKeys(db, liveKek(), projectId),
    now: () => new Date(),
  };
}

/**
 * The provider for one engine, with the project's own key when it brought one (BYO, option B) and
 * the deployment's otherwise. A project key that exists but cannot be opened makes the engine
 * UNAVAILABLE for this project: it is never silently replaced by the deployment's key, which would
 * bill an account the project did not choose. Exported for its test.
 */
export function providerWithProjectKeys(
  name: MtProvider,
  project: ProjectDoc,
  keys: ProjectEngineKeys | undefined,
  deployment: { anthropicApiKey: string | undefined; deeplApiKey: string | undefined },
): TranslationProvider {
  const own = name === 'claude' || name === 'deepl' ? keys?.[name] : undefined;
  if (own !== undefined && 'unusable' in own) {
    return unavailableProvider(name, BYO_KEY_ENCRYPTION_KEY, own.unusable);
  }
  return translationProviderFor(name, {
    sourceLocale: project.sourceLocale,
    model: modelOf(project),
    anthropicApiKey: name === 'claude' && own !== undefined ? own.key : deployment.anthropicApiKey,
    deeplApiKey: name === 'deepl' && own !== undefined ? own.key : deployment.deeplApiKey,
    // Ambient rather than secret: the Cloud Functions runtime sets it, and reading it here
    // keeps every "what does the environment say" question in one function instead of inside a
    // provider.
    googleProjectId: googleCloudProjectId(),
  });
}

/**
 * One project's providers for one run: the project's own keys are read and decrypted ONCE, then
 * each engine is built at most once. Every path that builds providers (the scheduled run, the drain
 * after enqueue, the bulk-translate run and its estimate) goes through here, so none of them can
 * forget the project's keys.
 */
export async function projectProviders(
  deps: MtWorkerDeps,
  projectId: string,
  project: ProjectDoc,
): Promise<(name: MtProvider) => TranslationProvider> {
  const keys = deps.engineKeys === undefined ? undefined : await deps.engineKeys(projectId);
  const built = new Map<MtProvider, TranslationProvider>();
  return (name: MtProvider): TranslationProvider => {
    const existing = built.get(name);
    if (existing !== undefined) return existing;
    const created = deps.provider(name, project, keys);
    built.set(name, created);
    return created;
  };
}

/**
 * Drain ONE project's queue right now, for as long as the caller's budget allows.
 *
 * WHY THIS EXISTS, and why the scheduled run stays. The queue was built so that editing a source
 * string does not fire 52 immediate requests — a Firestore trigger writes queue documents and a
 * scheduled worker drains them. That reasoning is sound for a TRIGGER and does not hold for a
 * person pressing a button: an explicit request has no reason to wait for a clock, and measured, the
 * clock is most of the wait. `mtWorker` runs `every 5 minutes`, so a cell enqueued one instant after
 * a run waits the full 300 seconds and the average wait is 150 — the same order as the whole
 * latency a bulk translate was reported to have.
 *
 * SO THE QUEUE STAYS THE SINGLE SOURCE OF TRUTH and only the timing changes. This writes no
 * documents of its own: `submitProject` is the same function the scheduled run calls, against the
 * same `pending` cells, with the same per-run cap and the same backpressure. What a caller gets is
 * the work done sooner, not a second code path that could disagree with the first.
 *
 * IT DRAINS WHAT FITS AND LEAVES THE REST, which is the design rather than a fallback. One
 * `submitProject` takes at most `MAX_CELLS_PER_RUN` cells, so a large request needs several passes,
 * and a callable has a wall its caller cannot see past. Rather than risk being killed mid-pass —
 * where cells can be left `in_flight` with an attempt charged and nobody watching — it stops while
 * there is still time on the clock and says how much is left. The scheduled run takes the remainder
 * on its next tick, which is exactly what it is for.
 *
 * THE MARGIN IS NOT A GUESS ABOUT SPEED. It is the time one more pass could take before its writes
 * land, and a pass is bounded by a provider call plus up to `MAX_CELLS_PER_RUN` write-back
 * transactions. Stopping early costs a five-minute wait for the remainder; stopping late costs a
 * killed invocation, which is strictly worse because its outcome is unobservable.
 */
export interface DrainNowResult {
  /** Cells this call handed to an engine. */
  drained: number;
  /** Cells still `pending` when it stopped, which the scheduled run will take. */
  stillPending: number;
  /** True when it stopped because the budget ran low rather than because the queue emptied. */
  stoppedOnBudget: boolean;
}

export async function drainProjectNow(
  deps: MtWorkerDeps,
  projectId: string,
  options: {
    /** When this call must be finished. */
    deadline: Date;
    /** Stop when less than this remains; defaults to one pass's worth of headroom. */
    marginMs?: number;
  },
): Promise<DrainNowResult> {
  const margin = options.marginMs ?? DRAIN_MARGIN_MS;
  const snapshot = await deps.db.collection('projects').doc(projectId).get();
  const project = snapshot.data() as ProjectDoc | undefined;
  const queue = deps.db.collection(`projects/${projectId}/mtQueue`);

  const pendingCount = async (): Promise<number> =>
    (await queue.where('state', '==', 'pending').count().get()).data().count;

  // The same refusal the scheduled run makes, for the same reason: a project still carrying the
  // removed `mtProvider` field is one this build must not guess at. Nothing is drained and nothing
  // is lost — the cells stay pending and the panel already explains the field.
  if (project === undefined || legacyMtProviderFault(project) !== undefined) {
    return { drained: 0, stillPending: await pendingCount(), stoppedOnBudget: false };
  }

  const report = emptyReport();
  const provider = await projectProviders(deps, projectId, project);

  let stoppedOnBudget = false;
  for (;;) {
    if (options.deadline.getTime() - deps.now().getTime() < margin) {
      stoppedOnBudget = true;
      break;
    }
    const before = report.cellsSubmitted;
    await submitProject(deps, projectId, project, provider, report);
    // A pass that submitted nothing means the queue is empty, or backpressure is holding it, or
    // no engine will take what is left. All three are "stop", and none is an error here: the cells
    // that remain are still pending and the scheduled run will look at them again.
    if (report.cellsSubmitted === before) break;
  }

  return { drained: report.cellsSubmitted, stillPending: await pendingCount(), stoppedOnBudget };
}

/**
 * Every five minutes.
 *
 * The cadence is set by the polling half, not the submitting half: a batch is
 * documented to finish within an hour typically and 24 hours at worst, so five
 * minutes is a compromise between how long a translation sits finished-but-not-
 * written-back and how many no-op runs are paid for. It is also short enough
 * that a bulk translate feels like it is progressing.
 *
 * `secrets` is what binds the provider credentials into this function's
 * environment; without it a value is simply absent at runtime. A new provider
 * adds its own secret here and in `MtProviderConfig`, and nothing else in this
 * file.
 *
 * THE SPREAD IS NOT DECORATION. Each `.binding` is empty while its secret has no
 * version in Secret Manager, and an empty spread is what lets this function
 * deploy at all in that state: a bound secret without a version fails `firebase
 * deploy` for the whole codebase, health check included. See `./secrets.ts`,
 * which measures both places firebase-tools enforces that. Both spreads are empty
 * on 2026-09-11.
 *
 * GOOGLE HAS NO SPREAD BECAUSE IT HAS NO SECRET. Cloud Translation v3 does not
 * accept API keys at all; it authenticates with the runtime service account's own
 * Application Default Credentials, so what it needs is an enabled API and an IAM
 * role rather than anything in this array. `DEPLOY.md` carries both.
 */
export const mtWorkerScheduled = onSchedule(
  {
    schedule: 'every 5 minutes',
    secrets: [...ANTHROPIC_API_KEY.binding, ...DEEPL_API_KEY.binding, ...BYO_KEK_SECRET.binding],
    timeoutSeconds: 540,
    // Stated, not inherited -- see the note on `enqueueMachineTranslationCallable`.
    // Measured: an inherited region resolves to `undefined` here and deploys to
    // `us-central1`, away from both Firestore and the bundle bucket.
    region: FUNCTION_REGION,
  },
  async () => {
    const report = await runMtWorker(liveWorkerDeps());
    logger.info('mtWorker', report);
  },
);
