/**
 * M4 bulk translate: estimate, run, stop and undo — everything below the callable boundary.
 *
 * THE ENGINE PATH IS THE EXISTING ONE, NOT A COPY. A run is a set of ordinary `mtQueue` documents
 * carrying `runId` (written by the same `enqueueMachineTranslation` the panel's translate button
 * uses), and each batch of 50 is handed to the worker's own `submitCells` — so routing, the
 * provider chain, placeholder validation, `fillMachine`, the history entry, `mtFailed` marks and the
 * usage counters are the code that already runs in production. What this file adds is the scope
 * rule, the run document, the 50-cell cadence, Stop and Undo.
 *
 * CONTINUATION IS THE QUEUE. Every cell is written to `mtQueue` before the first batch runs, so when
 * the callable's time budget runs out the remainder is simply `pending` work, and the scheduled
 * `mtWorker` (every five minutes) takes it exactly as it takes any other pending cell. The worker
 * reports each resolved cell back to the run (`runs/progress.ts`), which is what moves the run to
 * `done` whichever drain finished it. No second scheduler, no re-enqueue chain.
 *
 * Free of `firebase-functions` apart from what the worker imports, so the emulator suite runs this
 * file directly.
 */

import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import {
  TRANSLATION_RUN_BATCH_SIZE,
  TRANSLATION_RUN_UNDO_WINDOW_MS,
  engineKeyTypeCapability,
  isMtProvider,
  isTranslationRunMode,
  isValidKeyName,
  mtQueueDocId,
  planTranslationCells,
  replacePermission,
  resolveMtProviderChain,
  type EstimateTranslationResult,
  type KeyDoc,
  type KeyHistoryDoc,
  type MtProvider,
  type MtQueueDoc,
  type PlannableKey,
  type ProjectDoc,
  type RunBulkTranslationResult,
  type StopTranslationRunResult,
  type TranslationPlan,
  type TranslationRunDoc,
  type TranslationRunLocaleProgress,
  type TranslationRunMode,
  type TranslationRunPreviousDoc,
  type TranslationRunScope,
  type TranslationStatus,
  type UndoTranslationRunResult,
} from '@locapush/shared';
import { enqueueMachineTranslation } from '../mt/enqueue';
import { emptyReport, projectProviders, submitCells, type MtWorkerDeps } from '../mt/worker';
import { RunError } from './errors';
import { emptyRunDeltas, recordRunProgress, runIsComplete, tallyRunOutcome } from './progress';

/** A selection larger than this is refused; "every key" is sent as no `keyIds` at all. */
const MAX_KEY_IDS = 5_000;

/** `getAll` is variadic; reads are chunked. */
const READ_CHUNK = 300;

/** Firestore's per-batch write limit. */
const MAX_BATCH_WRITES = 500;

/** A client-chosen run id: a Firestore auto id, or anything as tame. */
const RUN_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** What a run or an estimate was asked, validated. */
export interface RunScopeInput {
  projectId: string;
  locales: readonly string[] | 'all';
  mode: TranslationRunMode;
  overwriteReviewed: boolean;
  engineOverride?: MtProvider;
  keyIds?: readonly string[];
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/* -------------------------------------------------------------------------- */
/* Parsing (after the membership gate)                                        */
/* -------------------------------------------------------------------------- */

/** Validate a scope payload. Called only after the caller has been authorized. */
export function parseRunScope(projectId: string, data: unknown): RunScopeInput {
  const body = (data ?? {}) as Record<string, unknown>;
  const { locales, mode, overwriteReviewed, engineOverride, keyIds } = body;

  let parsedLocales: readonly string[] | 'all';
  if (locales === 'all') parsedLocales = 'all';
  else if (Array.isArray(locales) && locales.every((l) => typeof l === 'string' && l !== '')) {
    if (locales.length === 0) {
      throw new RunError('invalid-argument', 'no-locales', 'Choose at least one language.');
    }
    parsedLocales = [...new Set(locales as string[])];
  } else {
    throw new RunError(
      'invalid-argument',
      'bad-locales',
      'locales must be "all" or a list of locale codes.',
    );
  }

  if (!isTranslationRunMode(mode)) {
    throw new RunError(
      'invalid-argument',
      'bad-mode',
      'mode must be one of missing, missingAndAuto, everything.',
    );
  }
  if (overwriteReviewed !== undefined && typeof overwriteReviewed !== 'boolean') {
    throw new RunError(
      'invalid-argument',
      'bad-overwrite',
      'overwriteReviewed must be true or false.',
    );
  }
  if (engineOverride !== undefined && !isMtProvider(engineOverride)) {
    throw new RunError('invalid-argument', 'bad-engine', 'engineOverride is not a known engine.');
  }

  let parsedKeys: readonly string[] | undefined;
  if (keyIds !== undefined) {
    if (!Array.isArray(keyIds) || keyIds.length === 0) {
      throw new RunError('invalid-argument', 'bad-keys', 'keyIds must be a non-empty list.');
    }
    if (keyIds.length > MAX_KEY_IDS) {
      throw new RunError(
        'invalid-argument',
        'too-many-keys',
        `A selection may hold at most ${String(MAX_KEY_IDS)} keys; send no keyIds for all keys.`,
      );
    }
    for (const id of keyIds as unknown[]) {
      if (typeof id !== 'string' || !isValidKeyName(id)) {
        throw new RunError('invalid-argument', 'bad-keys', `Not a valid key name: ${String(id)}`);
      }
    }
    parsedKeys = [...new Set(keyIds as string[])];
  }

  return {
    projectId,
    locales: parsedLocales,
    mode,
    // Only meaningful in `everything`; normalised so the stored scope says what was applied.
    overwriteReviewed: mode === 'everything' && overwriteReviewed === true,
    ...(engineOverride === undefined ? {} : { engineOverride }),
    ...(parsedKeys === undefined ? {} : { keyIds: parsedKeys }),
  };
}

/** The run id the client chose, if any. */
export function parseRunId(data: unknown, field = 'runId'): string | undefined {
  const value = (data as Record<string, unknown> | null)?.[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !RUN_ID_PATTERN.test(value)) {
    throw new RunError('invalid-argument', 'bad-run-id', `${field} is not a valid document id.`);
  }
  return value;
}

/** A required run id (stop, undo). */
export function requireRunId(data: unknown): string {
  const value = parseRunId(data);
  if (value === undefined)
    throw new RunError('invalid-argument', 'bad-run-id', 'runId is required.');
  return value;
}

/* -------------------------------------------------------------------------- */
/* Planning                                                                   */
/* -------------------------------------------------------------------------- */

interface ResolvedScope {
  project: ProjectDoc;
  locales: string[];
  keys: PlannableKey[];
  chain: readonly MtProvider[];
}

async function readProject(db: Firestore, projectId: string): Promise<ProjectDoc> {
  const snapshot = await db.doc(`projects/${projectId}`).get();
  const project = snapshot.data() as ProjectDoc | undefined;
  if (project === undefined)
    throw new RunError('not-found', 'project-not-found', 'No such project.');
  return project;
}

function toPlannable(id: string, data: KeyDoc): PlannableKey {
  return { id, type: data.type, translations: data.translations, status: data.status };
}

async function resolveScope(deps: MtWorkerDeps, input: RunScopeInput): Promise<ResolvedScope> {
  const project = await readProject(deps.db, input.projectId);
  const targets = project.locales.filter((locale) => locale !== project.sourceLocale);
  let locales: string[];
  if (input.locales === 'all') locales = targets;
  else {
    const unknown = input.locales.filter((locale) => !targets.includes(locale));
    if (unknown.length > 0) {
      throw new RunError(
        'invalid-argument',
        'unknown-locales',
        `This project does not translate into ${unknown.join(', ')}.`,
      );
    }
    locales = [...input.locales];
  }

  const keysRef = deps.db.collection(`projects/${input.projectId}/keys`);
  const keys: PlannableKey[] = [];
  /*
   * Item 3 (ruling): a DEPRECATED key is never bulk translated, whether the run names it in
   * `keyIds` or covers the whole project. It still ships in the bundle; it just costs no engine
   * characters. Filtered in memory, because `where('deprecated', '!=', true)` would also drop
   * every key that has no `deprecated` field at all, which is nearly all of them.
   */
  if (input.keyIds === undefined) {
    const snapshot = await keysRef.get();
    for (const doc of snapshot.docs) {
      const data = doc.data() as KeyDoc;
      if (data.deprecated !== true) keys.push(toPlannable(doc.id, data));
    }
  } else {
    for (const ids of chunk(input.keyIds, READ_CHUNK)) {
      const snapshots = await deps.db.getAll(...ids.map((id) => keysRef.doc(id)));
      for (const snapshot of snapshots) {
        const data = snapshot.data() as KeyDoc | undefined;
        // A key deleted since the selection was made has nothing to translate.
        if (data !== undefined && data.deprecated !== true) {
          keys.push(toPlannable(snapshot.id, data));
        }
      }
    }
  }

  const chain = resolveMtProviderChain({
    override: input.engineOverride,
    projectChain: project.mtProviderChain,
  });
  return { project, locales, keys, chain };
}

/** Engines in the chain that this deployment can actually use. */
async function configuredEngines(
  deps: MtWorkerDeps,
  projectId: string,
  project: ProjectDoc,
  chain: readonly MtProvider[],
): Promise<MtProvider[]> {
  // Through `projectProviders`, so a project's own key (BYO) counts as configured here too.
  const provider = await projectProviders(deps, projectId, project);
  return chain.filter((name) => provider(name).unavailable === undefined);
}

/**
 * Can a CONFIGURED engine in the chain write a plural into this locale?
 *
 * Arithmetic from the shared key-type rule (`engineKeyTypeCapability`) plus the credential check —
 * no network. A text engine that is configured cannot write plurals; Claude can, when its key is set.
 */
function pluralCapability(
  project: ProjectDoc,
  configured: readonly MtProvider[],
): (locale: string) => boolean {
  return (locale) =>
    configured.some(
      (name) =>
        engineKeyTypeCapability(name, {
          sourceLocale: project.sourceLocale,
          targetLocale: locale,
          type: 'plural',
        }).can,
    );
}

function plan(
  scope: ResolvedScope,
  configured: readonly MtProvider[],
  mode: TranslationRunMode,
  overwriteReviewed: boolean,
): TranslationPlan {
  return planTranslationCells({
    keys: scope.keys,
    sourceLocale: scope.project.sourceLocale,
    locales: scope.locales,
    mode,
    overwriteReviewed,
    pluralCapable: pluralCapability(scope.project, configured),
  });
}

/** `estimateTranslation`: the exact numbers the modal shows. Reads only. */
export async function estimateTranslation(
  deps: MtWorkerDeps,
  input: RunScopeInput,
): Promise<EstimateTranslationResult> {
  const scope = await resolveScope(deps, input);
  const configured = await configuredEngines(deps, input.projectId, scope.project, scope.chain);
  const main = plan(scope, configured, input.mode, input.overwriteReviewed);
  const missing = plan(scope, configured, 'missing', false);
  const missingAndAuto = plan(scope, configured, 'missingAndAuto', false);
  const everything = plan(scope, configured, 'everything', true);
  return {
    locales: scope.locales,
    cells: main.cells.length,
    characters: main.characters,
    skippedPlural: main.skippedPlural.length,
    pluralKeys: main.pluralKeys,
    reviewedCells: main.reviewedCells,
    perLocale: main.perLocale,
    byMode: {
      missing: missing.cells.length,
      missingAndAuto: missingAndAuto.cells.length,
      everything: everything.cells.length,
      everythingReviewed: everything.reviewedCells,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Running                                                                    */
/* -------------------------------------------------------------------------- */

function runRef(db: Firestore, projectId: string, runId: string) {
  return db.doc(`projects/${projectId}/translationRuns/${runId}`);
}

export interface StartRunInput extends RunScopeInput {
  uid: string;
  runId?: string;
}

/**
 * Create the run document and put every cell of it on the queue. Returns the run id.
 *
 * ORDER: run document first (status `queued`, every counter it can already know), then the queue
 * documents, then `running`. A run whose queue write dies is left `queued` with nothing on the
 * queue rather than counting cells nobody will ever resolve.
 */
export async function startRun(deps: MtWorkerDeps, input: StartRunInput): Promise<string> {
  const scope = await resolveScope(deps, input);
  const configured = await configuredEngines(deps, input.projectId, scope.project, scope.chain);
  const planned = plan(scope, configured, input.mode, input.overwriteReviewed);

  if (planned.cells.length > 0 && configured.length === 0) {
    throw new RunError(
      'failed-precondition',
      'no-engine',
      'No translation engine is connected for this project, so nothing can be translated yet.',
    );
  }

  const queue = deps.db.collection(`projects/${input.projectId}/mtQueue`);

  // Cells already out at an engine belong to another request and cannot be taken over; they are
  // counted as skipped up front. (`enqueueMachineTranslation` re-checks and reports any that went
  // in flight in between, below.)
  const inFlight = new Set<string>();
  for (const cells of chunk(planned.cells, READ_CHUNK)) {
    const snapshots = await deps.db.getAll(
      ...cells.map((cell) => queue.doc(mtQueueDocId(cell.keyId, cell.locale))),
    );
    for (const snapshot of snapshots) {
      if ((snapshot.data() as MtQueueDoc | undefined)?.state === 'in_flight')
        inFlight.add(snapshot.id);
    }
  }
  const toSend = planned.cells.filter(
    (cell) => !inFlight.has(mtQueueDocId(cell.keyId, cell.locale)),
  );

  const perLocale: Record<string, TranslationRunLocaleProgress> = {};
  for (const [locale, total] of Object.entries(planned.perLocale)) {
    perLocale[locale] = { total, done: 0, skipped: 0, failed: 0 };
  }
  for (const cell of [
    ...planned.skippedPlural,
    ...planned.cells.filter((c) => inFlight.has(mtQueueDocId(c.keyId, c.locale))),
  ]) {
    const entry = perLocale[cell.locale];
    if (entry !== undefined) entry.skipped += 1;
  }

  const scopeDoc: TranslationRunScope = {
    locales: scope.locales,
    mode: input.mode,
    overwriteReviewed: input.overwriteReviewed,
    ...(input.engineOverride === undefined ? {} : { engineOverride: input.engineOverride }),
    ...(input.keyIds === undefined ? {} : { keyIds: [...input.keyIds] }),
  };
  const now = Timestamp.fromDate(deps.now());
  const total = planned.cells.length + planned.skippedPlural.length;
  const skipped = planned.skippedPlural.length + inFlight.size;
  const run: TranslationRunDoc = {
    status: 'queued',
    createdBy: input.uid,
    createdAt: now,
    updatedAt: now,
    scope: scopeDoc,
    total,
    done: 0,
    skipped,
    failed: 0,
    skippedPlural: planned.skippedPlural.length,
    batches: 0,
    perLocale,
    publishedVersionAtStart: scope.project.publishedVersion,
    characters: toSend.reduce((sum, cell) => sum + cell.characters, 0),
  };

  const ref =
    input.runId === undefined
      ? deps.db.collection(`projects/${input.projectId}/translationRuns`).doc()
      : runRef(deps.db, input.projectId, input.runId);
  try {
    await ref.create(run);
  } catch (error) {
    // gRPC ALREADY_EXISTS is 6.
    if ((error as { code?: unknown }).code === 6) {
      throw new RunError('already-exists', 'run-id-taken', 'A run with this id already exists.');
    }
    throw error;
  }
  const runId = ref.id;

  try {
    if (toSend.length > 0) {
      const replace = replacePermission(input.mode, input.overwriteReviewed);
      const enqueued = await enqueueMachineTranslation(deps.db, {
        projectId: input.projectId,
        runId,
        ...(input.engineOverride === undefined ? {} : { provider: input.engineOverride }),
        cells: toSend.map((cell) => ({
          keyId: cell.keyId,
          locale: cell.locale,
          // `outdated` is what lets the worker replace existing text at all; `replace` says how far.
          reason: cell.status === 'empty' ? 'empty' : 'outdated',
          ...(replace === undefined ? {} : { replace }),
        })),
      });
      const raced = emptyRunDeltas();
      for (const id of enqueued.collapsedIds ?? []) {
        const cell = toSend.find((c) => mtQueueDocId(c.keyId, c.locale) === id);
        if (cell !== undefined) tallyRunOutcome(raced, runId, cell.locale, 'skipped');
      }
      await recordRunProgress(deps.db, input.projectId, raced);
    }

    await deps.db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data() as TranslationRunDoc;
      if (current.status !== 'queued') return;
      const finished = runIsComplete(current);
      tx.update(ref, {
        status: finished ? 'done' : 'running',
        updatedAt: FieldValue.serverTimestamp(),
        ...(finished ? { finishedAt: FieldValue.serverTimestamp() } : {}),
      });
    });
  } catch (error) {
    await ref.update({
      status: 'failed',
      error: 'The run could not be queued.',
      finishedAt: FieldValue.serverTimestamp(),
    });
    throw error;
  }
  return runId;
}

export interface DriveOptions {
  /** When the caller must be finished. */
  deadline: Date;
  /** Stop starting batches when less than this remains. */
  marginMs: number;
  /** Test seam: called after each batch has been written back and counted. */
  onBatch?: (batch: number) => Promise<void> | void;
}

/**
 * Process a run's pending cells, 50 at a time, locale by locale, until it is finished, stopped, or
 * the time budget is spent — whatever is left is ordinary pending work for the scheduled worker.
 *
 * LOCALE BY LOCALE because a batch then goes to one engine in one call (the worker groups by
 * locale); in document-id order a 50-cell batch would be one key's fifty locales and fifty calls.
 *
 * A BATCH THAT MOVES NOTHING ENDS THAT LOCALE: an engine failure that leaves cells `pending`
 * (transient, or every engine unconfigured) must not spin here. The scheduled worker retries them.
 */
export async function driveRun(
  deps: MtWorkerDeps,
  projectId: string,
  runId: string,
  options: DriveOptions,
): Promise<void> {
  const project = await readProject(deps.db, projectId);
  const ref = runRef(deps.db, projectId, runId);
  const queue = deps.db.collection(`projects/${projectId}/mtQueue`);
  const provider = await projectProviders(deps, projectId, project);
  const report = emptyReport();
  let batches = 0;

  const initial = (await ref.get()).data() as TranslationRunDoc | undefined;
  if (initial === undefined) return;

  for (const locale of initial.scope.locales) {
    for (;;) {
      if (options.deadline.getTime() - deps.now().getTime() < options.marginMs) return;
      // Stop is read BETWEEN batches: a batch already sent finishes, nothing after it starts.
      const run = (await ref.get()).data() as TranslationRunDoc | undefined;
      if (run?.status !== 'running') return;

      // Three equality filters and no `orderBy`: served by merging single-field indexes, so no
      // composite index has to exist in production for this to work.
      const pending = await queue
        .where('runId', '==', runId)
        .where('locale', '==', locale)
        .where('state', '==', 'pending')
        .limit(TRANSLATION_RUN_BATCH_SIZE)
        .get();
      if (pending.empty) break;

      const cells = pending.docs.map((doc) => ({ id: doc.id, data: doc.data() as MtQueueDoc }));
      await submitCells(deps, projectId, project, provider, cells, report);

      batches += 1;
      await ref.update({
        batches: FieldValue.increment(1),
        updatedAt: FieldValue.serverTimestamp(),
      });
      await options.onBatch?.(batches);

      const after = await deps.db.getAll(...cells.map((cell) => queue.doc(cell.id)));
      const moved = after.some(
        (snapshot) => (snapshot.data() as MtQueueDoc | undefined)?.state !== 'pending',
      );
      if (!moved) break;
    }
  }
}

/** Read a run as the callable answers it. */
export async function runSummary(
  db: Firestore,
  projectId: string,
  runId: string,
): Promise<RunBulkTranslationResult> {
  const run = (await runRef(db, projectId, runId).get()).data() as TranslationRunDoc | undefined;
  if (run === undefined)
    throw new RunError('not-found', 'run-not-found', 'No such translation run.');
  return {
    runId,
    status: run.status,
    total: run.total,
    done: run.done,
    skipped: run.skipped,
    failed: run.failed,
  };
}

/** `runBulkTranslation`: start, then drive as far as the budget allows. */
export async function runBulkTranslation(
  deps: MtWorkerDeps,
  input: StartRunInput,
  options: DriveOptions,
): Promise<RunBulkTranslationResult> {
  const runId = await startRun(deps, input);
  try {
    await driveRun(deps, input.projectId, runId, options);
  } catch (error) {
    // The cells are on the queue and the scheduled worker will finish them; a failed DRIVE is not
    // a failed run, exactly as a failed drain is not a failed enqueue in `enqueue.ts`.
    logger.error('runBulkTranslation: drive failed, the scheduled worker continues', {
      projectId: input.projectId,
      runId,
      error: String(error),
    });
  }
  return runSummary(deps.db, input.projectId, runId);
}

/* -------------------------------------------------------------------------- */
/* Stop                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Stop a run: nothing not yet answered is translated, everything already written stays.
 *
 * The run is marked first (the drive loop reads it between batches), then every cell of the run
 * still `pending` or `in_flight` is withdrawn — set `done` with `error: 'run stopped'` — so neither
 * the drive loop, the enqueue drain nor the scheduled worker submits it, and a result that arrives
 * for an in-flight one finds its cell no longer in flight and is dropped (`applyVerdict`). Paid-for
 * in-flight results are therefore discarded; Stop means stop.
 */
export async function stopRun(
  deps: MtWorkerDeps,
  input: { projectId: string; runId: string; uid: string },
): Promise<StopTranslationRunResult> {
  const ref = runRef(deps.db, input.projectId, input.runId);
  const stopped = await deps.db.runTransaction(async (tx) => {
    const run = (await tx.get(ref)).data() as TranslationRunDoc | undefined;
    if (run === undefined) {
      throw new RunError('not-found', 'run-not-found', 'No such translation run.');
    }
    if (run.status !== 'running' && run.status !== 'queued') return { stopped: false, run };
    tx.update(ref, {
      status: 'stopped',
      stoppedBy: input.uid,
      finishedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { stopped: true, run };
  });
  if (!stopped.stopped) {
    return { stopped: false, status: stopped.run.status, cancelled: stopped.run.cancelled ?? 0 };
  }

  const queue = deps.db.collection(`projects/${input.projectId}/mtQueue`);
  let cancelled = 0;
  for (const state of ['pending', 'in_flight'] as const) {
    const snapshot = await queue
      .where('runId', '==', input.runId)
      .where('state', '==', state)
      .get();
    for (const docs of chunk(snapshot.docs, MAX_BATCH_WRITES)) {
      const batch = deps.db.batch();
      for (const doc of docs) {
        batch.update(doc.ref, {
          state: 'done',
          error: 'run stopped',
          finishedAt: FieldValue.serverTimestamp(),
        });
      }
      await batch.commit();
      cancelled += docs.length;
    }
  }
  await ref.update({ cancelled });
  return { stopped: true, status: 'stopped', cancelled };
}

/* -------------------------------------------------------------------------- */
/* Undo                                                                       */
/* -------------------------------------------------------------------------- */

function millisOf(timestamp: { seconds: number; nanoseconds: number }): number {
  return timestamp.seconds * 1000 + Math.floor(timestamp.nanoseconds / 1e6);
}

/**
 * Put back what a run replaced — within ten minutes of the run's start, and only if nothing has
 * been published since.
 *
 * A CELL IS RESTORED ONLY WHILE IT STILL HOLDS EXACTLY WHAT THE RUN WROTE, as a machine
 * translation. A cell a person edited or reviewed after the run is theirs now and is left alone
 * (`kept`); undo never overwrites human work any more than the run did.
 *
 * The run is claimed (`undoneAt`) before any key is touched, so two undo presses cannot both
 * restore. `dirty` goes back to what it was when no cell of the key is left changed by the run, and
 * the project's `draftDirty` is read back from the keys, the way publish restates it.
 */
export async function undoRun(
  deps: MtWorkerDeps,
  input: { projectId: string; runId: string; uid: string },
): Promise<UndoTranslationRunResult> {
  const ref = runRef(deps.db, input.projectId, input.runId);
  const projectRef = deps.db.doc(`projects/${input.projectId}`);
  const nowMs = deps.now().getTime();

  await deps.db.runTransaction(async (tx) => {
    const [runSnap, projectSnap] = await Promise.all([tx.get(ref), tx.get(projectRef)]);
    const run = runSnap.data() as TranslationRunDoc | undefined;
    if (run === undefined) {
      throw new RunError('not-found', 'run-not-found', 'This translation run no longer exists.');
    }
    if (run.undoneAt !== undefined) {
      throw new RunError(
        'failed-precondition',
        'already-undone',
        'This translation was already undone.',
      );
    }
    if (run.status === 'running' || run.status === 'queued') {
      throw new RunError(
        'failed-precondition',
        'run-in-progress',
        'This translation is still running. Stop it first, then undo.',
      );
    }
    if (nowMs - millisOf(run.createdAt) >= TRANSLATION_RUN_UNDO_WINDOW_MS) {
      throw new RunError(
        'failed-precondition',
        'undo-window-expired',
        'Undo is only available for 10 minutes after a translation. Edit the cells directly instead.',
      );
    }
    const project = projectSnap.data() as ProjectDoc | undefined;
    if (project !== undefined && project.publishedVersion !== run.publishedVersionAtStart) {
      throw new RunError(
        'failed-precondition',
        'published-since',
        `Can't undo: v${String(project.publishedVersion)} was published after this translation.`,
      );
    }
    tx.update(ref, {
      undoneAt: Timestamp.fromMillis(nowMs),
      undoneBy: input.uid,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });

  const keysRef = deps.db.collection(`projects/${input.projectId}/keys`);
  const previous = await ref.collection('previousValues').get();
  let restored = 0;
  let kept = 0;

  for (const doc of previous.docs) {
    const record = doc.data() as TranslationRunPreviousDoc;
    const keyRef = keysRef.doc(doc.id);
    const outcome = await deps.db.runTransaction(async (tx) => {
      const key = (await tx.get(keyRef)).data() as KeyDoc | undefined;
      const written = Object.entries(record.written);
      if (key === undefined) return { restored: 0, kept: written.length };
      const translations = { ...key.translations };
      const status: Record<string, TranslationStatus> = { ...key.status };
      const history: Omit<KeyHistoryDoc, 'at'>[] = [];
      let back = 0;
      for (const [locale, text] of written) {
        if (key.translations[locale] !== text || key.status[locale] !== 'machine') continue;
        const before = record.values[locale] ?? '';
        const beforeStatus = record.statuses[locale] ?? 'empty';
        translations[locale] = before;
        status[locale] = beforeStatus;
        history.push({
          kind: 'edited',
          locale,
          before: text,
          after: before,
          status: beforeStatus,
          by: input.uid,
        });
        back += 1;
      }
      if (back === 0) return { restored: 0, kept: written.length };
      const everyCellBack = back === written.length;
      tx.update(keyRef, {
        translations,
        status,
        dirty: everyCellBack ? (record.dirtyBefore ?? true) : true,
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: input.uid,
      });
      for (const entry of history) {
        tx.set(keyRef.collection('history').doc(), { ...entry, at: FieldValue.serverTimestamp() });
      }
      return { restored: back, kept: written.length - back };
    });
    restored += outcome.restored;
    kept += outcome.kept;
  }

  const dirty = await keysRef.where('dirty', '==', true).count().get();
  await projectRef.update({ draftDirty: dirty.data().count > 0 });
  await ref.update({ undo: { restored, kept } });
  return { restored, kept };
}
