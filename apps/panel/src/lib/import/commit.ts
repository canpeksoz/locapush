/**
 * The other half of the import: taking the plan `buildImportPlan` produced and
 * making it true in Firestore.
 *
 * The preview is data. Nothing in `diff.ts` touches the network, and nothing
 * here re-decides anything it decided — this module reads `ImportPlan.writes`
 * and `ImportPlan.rows` and turns them into documents. A commit that recomputed
 * the plan would be a second implementation of the four import rules, and the
 * preview could then lie about what the button does.
 *
 * Three things about this path are worth reading before the code.
 *
 * 1. IT IS NOT ONE TRANSACTION, AND IT DOES NOT PRETEND TO BE. Firestore commits
 *    at most 500 writes per batch and the perf fixture for this feature is 5,000
 *    keys, which is 21 batches. Batch 7 of 21 failing leaves batches 1-6 applied.
 *    The alternative — one `runTransaction` per key, the way `writeCreateKey`
 *    does it for a single key from the new-key row — is not available at this
 *    size: every one of those transactions also increments `keyCount` on the ONE
 *    project document, and Firestore sustains roughly one write per second to a
 *    single document. 5,000 serialised transactions against one document is not
 *    a slow import, it is a failed one. So this chunks, and reports what landed:
 *    see {@link ImportCommitResult}.
 *
 * 2. IT WRITES NOTHING TO `mtQueue`. `firestore.rules` denies every client write
 *    to that collection — measured against the emulator in
 *    `src/lib/__integration__/mt-queue.test.ts`, a member's create comes back
 *    403 — because the queue is the server's. So machine translation is PLANNED
 *    here and returned as the payload M3's callable will receive, exactly as
 *    `planMachineTranslation` does for the bulk bar. It is planned over the keys
 *    that actually committed, not the ones that were merely intended: queueing a
 *    translation for a key whose write never landed would translate stale text.
 *
 * 3. A NEW KEY IS WRITTEN WITH `set`, NOT WITH A CREATE-IF-ABSENT TRANSACTION.
 *    The document id is the key name, so `set` on a name somebody else claimed
 *    since the preview was built would replace their key wholesale. The Web
 *    SDK's `WriteBatch` has no `create`, so the guarantee cannot be had inside a
 *    batch at all. What replaces it is a single re-read of the key set
 *    immediately before the first batch: a "new" key that now exists, and an
 *    "existing" key that has since been deleted, are both dropped and reported
 *    as conflicts rather than written. That closes the window from minutes (how
 *    long a preview sits on screen) to the milliseconds between the read and the
 *    batch, and it turns what would otherwise be a whole-batch abort — an
 *    `update` on a deleted document fails the entire commit — into one named row
 *    the user can act on.
 */

import { useMutation, useQueryClient, type UseMutationResult } from '@tanstack/react-query';
import {
  collection,
  doc,
  increment,
  serverTimestamp,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import {
  inferKeyType,
  resolveMtProviderChain,
  type KeyDoc,
  type KeyHistoryDoc,
  type Placeholder,
  type TranslationStatus,
} from '@locapush/shared';
import {
  MAX_BATCH_WRITES,
  fetchKeys,
  keysQueryKey,
  mergePlaceholders,
  placeholdersFromSource,
  planMachineTranslation,
  type EnqueueResult,
  type KeyRecord,
} from '@/lib/keys';
import type { Functions } from 'firebase/functions';
import type { ImportKeyWrite, ImportPlan, ImportRowResult } from '@/lib/import/diff';
import {
  importHistoryInput,
  importHistoryQueryKey,
  recordImportHistory,
  type ImportFileInfo,
} from '@/lib/import/history';
import type { ImportProject } from '@/lib/import/mapping';

/**
 * Every touched key costs two writes: the key document and its `history` entry.
 *
 * One entry per KEY, never one per locale — the same rule `writeMarkReviewed`
 * follows and for the same reason: an import that touched 55 locales of one key
 * would otherwise bury that key's trail under 55 rows of the same event.
 */
export const WRITES_PER_KEY = 2;

/**
 * Every chunk also spends one write on the project document.
 *
 * It rides in the chunk rather than in a final batch of its own so that a
 * partial import leaves `keyCount` and `draftDirty` agreeing with what was
 * actually written. A trailing project write would be skipped entirely by a
 * failure, leaving a project holding new keys while still claiming the old
 * count — which is the denormalisation's one job. `writeDeleteKeys` puts its
 * `increment(-n)` in each batch for the same reason.
 */
export const PROJECT_WRITES_PER_CHUNK = 1;

/** 249: the most keys whose writes plus the project write still fit in one batch. */
export const KEYS_PER_CHUNK = Math.floor(
  (MAX_BATCH_WRITES - PROJECT_WRITES_PER_CHUNK) / WRITES_PER_KEY,
);

/**
 * The plan's writes, cut into batch-sized groups in plan order.
 *
 * Exported and generic so the arithmetic can be measured directly rather than
 * inferred from how many times a mocked `commit` happened to be called.
 */
export function chunkImportWrites<T>(
  writes: readonly T[],
  keysPerChunk: number = KEYS_PER_CHUNK,
): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < writes.length; index += keysPerChunk) {
    chunks.push(writes.slice(index, index + keysPerChunk));
  }
  return chunks;
}

/** Why one planned key was dropped between the preview and the commit. */
export type ImportConflictReason =
  /** The plan would create it; the project now holds a key under that id. */
  | 'created_elsewhere'
  /** The plan would update it; the key is no longer in the project. */
  | 'deleted_elsewhere';

export interface ImportCommitConflict {
  keyName: string;
  reason: ImportConflictReason;
}

/** Which chunk failed, and what the user has to do about it. */
export interface ImportCommitFailure {
  /** 0-based index of the chunk whose `commit()` rejected. */
  chunkIndex: number;
  /**
   * The keys in that chunk.
   *
   * A rejected batch normally applies nothing — a batch is atomic — but a
   * network failure can reject locally after the server accepted the write, so
   * these are the keys whose outcome is genuinely unknown. Every chunk after
   * this one was never attempted; those keys are in {@link
   * ImportCommitResult.notAttempted}.
   */
  keyNames: string[];
  message: string;
}

export interface ImportCommitResult {
  /**
   * True only when every planned key was written: no conflict, no failed chunk.
   *
   * `commitImportPlan` RESOLVES on a chunk failure rather than throwing, because
   * throwing would discard the report of what did land. A caller that treats a
   * resolved promise as success is wrong; check this field.
   */
  complete: boolean;
  chunkCount: number;
  /** Chunks whose `commit()` resolved. */
  committedChunks: number;
  /** Keys created, counted over committed chunks only. */
  created: number;
  /** Existing keys updated, counted over committed chunks only. */
  updated: number;
  /** What `keyCount` on the project document actually moved by. */
  keyCountDelta: number;
  conflicts: ImportCommitConflict[];
  failure?: ImportCommitFailure;
  /** Keys in chunks after the failed one. Nothing was attempted for these. */
  notAttempted: string[];
  /**
   * The machine translation this import earned, as a payload — NOT as writes.
   * See the module comment, point 2.
   */
  machineTranslation: ImportMachineTranslation;
}

export interface ImportMachineTranslation extends EnqueueResult {
  cellList: readonly { keyId: string; locale: string; reason: 'empty' | 'outdated' }[];
  /**
   * Cells this import invalidated that were NOT queued because the project has
   * `autoRetranslateOutdated` off.
   *
   * Reported rather than silently dropped: the import preview's own sentence
   * promises a re-run, so the UI has to be able to say that the re-run is off.
   */
  outdatedCellsHeldBack: number;
}

export interface CommitImportPlanInput {
  projectId: string;
  /** The plan exactly as the preview rendered it. */
  plan: ImportPlan;
  /** The project's source locale, which decides which cells machine translation owes. */
  project: ImportProject;
  /** The uid every key and every history entry is attributed to. */
  uid: string;
  /**
   * `ProjectDoc.autoRetranslateOutdated`, passed in rather than defaulted.
   *
   * There is no safe default: `false` silently drops the re-run the preview
   * promised, `true` silently spends tokens on 55 locales. The caller reads the
   * project document, so the caller states it.
   */
  autoRetranslateOutdated: boolean;
}

/** The locales an import actually wrote for each key, in file order, deduped. */
function writtenLocalesByKey(rows: readonly ImportRowResult[]): Map<string, string[]> {
  const byKey = new Map<string, string[]>();
  for (const row of rows) {
    if (row.type === 'skipped') continue;
    const locales = byKey.get(row.keyName) ?? [];
    if (!locales.includes(row.locale)) locales.push(row.locale);
    byKey.set(row.keyName, locales);
  }
  return byKey;
}

/**
 * Whether this write changes anything the published bundle carries.
 *
 * A row appears in `ImportPlan.rows` as `added` or `changed` for every cell that was actually
 * written, and as `skipped` for every cell that was not, so the locales `writtenLocalesByKey`
 * collects ARE the translations this import changed. A write with none of them is the
 * description-only case `buildImportPlan` produces (backlog: "a description-only change is
 * invisible in the totals" -- it moves neither `added` nor `changed` and still produces a write).
 *
 * A new key counts whatever its locales did: the key itself is content the bundle does not have.
 */
function changesTranslations(write: ImportKeyWrite, writtenLocales: readonly string[]): boolean {
  return write.isNew || writtenLocales.length > 0;
}

/**
 * The status a key-level import entry records.
 *
 * A new key mirrors what `writeCreateKey` writes for its `created` entry:
 * `source`, because the fact being recorded is that the key now has a source
 * string. For an existing key it is the status the import asserted over the
 * cells it wrote, read back off the resulting state rather than taken as a
 * parameter — the state is what `applyImport` decided, and a second copy of
 * `importedStatus` travelling alongside it could disagree with it.
 */
function historyStatusFor(
  write: ImportKeyWrite,
  sourceLocale: string,
  writtenLocales: readonly string[],
): TranslationStatus {
  if (write.isNew) return 'source';
  for (const locale of writtenLocales) {
    if (locale === sourceLocale) continue;
    const status = write.state.status[locale];
    if (status !== undefined) return status;
  }
  return 'source';
}

/**
 * The key as it stands after this import, in the shape the grid and the shared
 * modules take.
 *
 * Built so machine translation can be planned by the SAME `planMachineTranslation`
 * the bulk bar uses, rather than by a second walk over the status maps here.
 */
function committedKeyRecord(
  write: ImportKeyWrite,
  uid: string,
  sourceLocale: string,
  writtenLocales: readonly string[],
  placeholders: Placeholder[],
): KeyRecord {
  return {
    id: write.keyId ?? write.keyName,
    name: write.keyName,
    namespace: write.namespace,
    description: write.description ?? '',
    tags: [],
    // The same two decisions the batch above wrote, not a second opinion about them: an existing
    // key keeps the type it already had, which this record does not carry a change to.
    type: write.isNew ? inferKeyType(write.state.translations[sourceLocale] ?? '') : 'text',
    placeholders,
    translations: write.state.translations,
    status: write.state.status,
    dirty: changesTranslations(write, writtenLocales),
    updatedBy: uid,
  };
}

/**
 * The placeholders a write leaves on its key (item 5a), or `undefined` when the field is not
 * touched.
 *
 * A new key declares what its source interpolates, exactly as `writeCreateKey` does
 * (`placeholdersFromSource`): until item 5a an import stored `[]`, so an imported `{name}` was
 * shown by the drawer but held by no document. An existing key whose source this import changed
 * keeps every declaration and gains the names the new source added (`mergePlaceholders`); written
 * only when that adds something, so a re-import of the same file moves nothing. An existing key
 * whose source did not change is left alone: this import decided nothing about it.
 *
 * A plural's argument (`{count, plural, ...}`) is a placeholder named `count`, typed `string`,
 * the same default the drawer gives it; `extractPlaceholders` never reports the CLDR keywords or
 * anything inside the branches other than a nested `{name}`.
 */
export function importedPlaceholders(
  write: ImportKeyWrite,
  sourceLocale: string,
  declared: readonly Placeholder[] | undefined,
): Placeholder[] | undefined {
  const source = write.state.translations[sourceLocale] ?? '';
  if (write.isNew) return placeholdersFromSource(source);
  if (!write.sourceChanged) return undefined;
  const before = declared ?? [];
  const after = mergePlaceholders(before, source);
  return after.length === before.length ? undefined : after;
}

/**
 * Drop the planned writes the project has moved out from under, and say which.
 *
 * Exported so the reconciliation is testable on its own: it is the whole of the
 * create-if-absent guarantee this path can offer (module comment, point 3), and
 * a silent version of it would be indistinguishable from a broken one.
 */
export function reconcileImportWrites(
  writes: readonly ImportKeyWrite[],
  existing: readonly Pick<KeyRecord, 'id' | 'name'>[],
): { applicable: ImportKeyWrite[]; conflicts: ImportCommitConflict[] } {
  const ids = new Set(existing.map((key) => key.id));
  const names = new Set(existing.map((key) => key.name));

  const applicable: ImportKeyWrite[] = [];
  const conflicts: ImportCommitConflict[] = [];

  for (const write of writes) {
    if (write.isNew) {
      // The document id of a new key IS its name, so either collision means the
      // `set` would land on somebody else's document.
      if (ids.has(write.keyName) || names.has(write.keyName)) {
        conflicts.push({ keyName: write.keyName, reason: 'created_elsewhere' });
        continue;
      }
    } else if (write.keyId === undefined || !ids.has(write.keyId)) {
      // An `update` on a missing document rejects the WHOLE batch, taking 248
      // innocent keys with it. Dropping it costs one key; keeping it costs 249.
      conflicts.push({ keyName: write.keyName, reason: 'deleted_elsewhere' });
      continue;
    }
    applicable.push(write);
  }

  return { applicable, conflicts };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Apply an import plan.
 *
 * Resolves on a partial import. Read {@link ImportCommitResult.complete} — the
 * promise resolving means the run finished, not that everything landed.
 */
export async function commitImportPlan(
  db: Firestore,
  input: CommitImportPlanInput,
): Promise<ImportCommitResult> {
  const { projectId, plan, project, uid } = input;

  // Re-read rather than trust the key set the preview was built from. That set
  // is as old as the preview on screen, and this is the only thing standing in
  // for the create-if-absent transaction a batch cannot do.
  const current = plan.writes.length === 0 ? [] : await fetchKeys(db, projectId);
  const { applicable, conflicts } = reconcileImportWrites(plan.writes, current);
  // The declarations as they stand NOW, read by the same pre-flight, so a placeholder somebody
  // declared while the preview sat on screen is kept rather than overwritten.
  const declaredById = new Map(current.map((key) => [key.id, key.placeholders]));
  const placeholdersOf = (write: ImportKeyWrite): Placeholder[] | undefined =>
    importedPlaceholders(
      write,
      project.sourceLocale,
      write.keyId === undefined ? undefined : declaredById.get(write.keyId),
    );

  const chunks = chunkImportWrites(applicable);
  const written: ImportKeyWrite[] = [];
  const locales = writtenLocalesByKey(plan.rows);

  let committedChunks = 0;
  let created = 0;
  let updated = 0;
  let failure: ImportCommitFailure | undefined;

  for (const [chunkIndex, group] of chunks.entries()) {
    const batch = writeBatch(db);
    const at = serverTimestamp();
    let newInChunk = 0;
    let publishableInChunk = 0;

    // The try opens HERE, around the building of the batch and not only around
    // its commit, and that is deliberate. `doc(db, ..., 'keys', name)` throws
    // synchronously on a name Firestore will not take as a document id, so with
    // a narrower try this function -- whose entire contract is "resolve with a
    // report, check `complete`" -- could throw instead. It cannot happen from
    // the panel, because `buildImportPlan` puts every name through
    // `isValidKeyName` and that grammar admits no slash and no doubled
    // separator; but `commitImportPlan` is exported, and a caller with a
    // hand-built plan is exactly who would be least served by an exception from
    // a function documented not to raise one. Reporting it as a chunk failure
    // also stops this module's error handling from silently depending on
    // another module's validation.
    try {
      for (const write of group) {
        const keyRef = doc(db, 'projects', projectId, 'keys', write.keyId ?? write.keyName);
        const writtenLocales = locales.get(write.keyName) ?? [];
        const placeholders = placeholdersOf(write);
        // A8: a description never reaches the bundle, so a write that changes only a description
        // is not an unpublished change and must not be counted as one.
        const publishable = changesTranslations(write, writtenLocales);
        if (publishable) publishableInChunk += 1;

        if (write.isNew) {
          newInChunk += 1;
          // The same document `writeCreateKey` builds, field for field -- `tags` is the default a
          // new key gets there, `placeholders` come from the source the same way (item 5a; this
          // stored `[]` until then), and `type` is inferred from the
          // source string by the SAME shared function that path calls, because a plural detected
          // in one lane and not the other is the state that produces confusing bug reports
          // (backlog, A4).
          const document: Omit<KeyDoc, 'sourceUpdatedAt' | 'updatedAt'> = {
            name: write.keyName,
            namespace: write.namespace,
            description: write.description ?? '',
            tags: [],
            type: inferKeyType(write.state.translations[project.sourceLocale] ?? ''),
            placeholders: placeholders ?? [],
            translations: write.state.translations,
            status: write.state.status,
            dirty: true,
            updatedBy: uid,
          };
          batch.set(keyRef, { ...document, sourceUpdatedAt: at, updatedAt: at });
        } else {
          batch.update(keyRef, {
            translations: write.state.translations,
            status: write.state.status,
            // Rule 2: a blank description cell means "no value". The plan only
            // sets the field when the file supplied one, so an absent description
            // leaves the stored one alone rather than clearing it.
            ...(write.description === undefined ? {} : { description: write.description }),
            ...(placeholders === undefined ? {} : { placeholders }),
            // `dirty` is the unit of the panel's "23 unpublished changes" -- a `count()` over
            // `dirty == true` that only a publish clears -- so a description-only row would
            // otherwise put this key into a count no publish has anything to take it out for.
            ...(publishable ? { dirty: true } : {}),
            updatedAt: at,
            updatedBy: uid,
            // Only a changed source string moves the yardstick the outdated
            // statuses are measured against — the same condition `writeCellEdit`
            // uses, and `applyImport` is what decided it.
            ...(write.sourceChanged ? { sourceUpdatedAt: at } : {}),
          });
        }

        const history: Omit<KeyHistoryDoc, 'at'> = {
          kind: 'imported',
          // The number the drawer's sentence names -- "Imported from a file by you, across 3
          // locales" -- and only for a key that already existed, because a creation's sentence
          // names no locales and its absence is what tells the two apart (A3, and the field's own
          // doc comment). `0` is written and meant: an import can change a description alone.
          ...(write.isNew ? {} : { localeCount: writtenLocales.length }),
          // A locale only when this import wrote exactly one, and only for a key
          // that already existed: a creation belongs to no locale (design-conflict
          // report C3 — "Key created via ARB import"), and a multi-locale edit
          // named after one of its locales would be a claim about the others.
          ...(!write.isNew && writtenLocales.length === 1 && writtenLocales[0] !== undefined
            ? { locale: writtenLocales[0] }
            : {}),
          before: '',
          // Mirrors `writeCreateKey`: the string the key came into existence with.
          after: write.isNew ? (write.state.translations[project.sourceLocale] ?? '') : '',
          status: historyStatusFor(write, project.sourceLocale, writtenLocales),
          by: uid,
        };
        batch.set(doc(collection(keyRef, 'history')), { ...history, at });
      }

      // `increment` rather than a computed total, and present even when this chunk
      // created nothing: two people importing at once must not each write the
      // count they happened to read, and a uniform per-chunk cost is what makes
      // KEYS_PER_CHUNK a single number rather than a per-chunk calculation.
      batch.update(doc(db, 'projects', projectId), {
        keyCount: increment(newInChunk),
        // Set by the chunk, not by the import: one chunk can hold both a key whose translations
        // changed and a key whose description alone did, and it is the first kind that makes the
        // draft differ from the published bundle. A chunk of nothing but description changes
        // leaves the flag as it found it.
        ...(publishableInChunk > 0 ? { draftDirty: true } : {}),
        updatedAt: at,
      });

      await batch.commit();
    } catch (error) {
      failure = {
        chunkIndex,
        keyNames: group.map((write) => write.keyName),
        message: messageOf(error),
      };
      break;
    }

    committedChunks += 1;
    created += newInChunk;
    updated += group.length - newInChunk;
    written.push(...group);
  }

  // Stopping at the first failure is deliberate: carrying on would spread an
  // outage across more keys and leave a report with holes in the middle, which
  // is far harder to re-import from than a clean prefix.
  const attempted = failure === undefined ? chunks.length : failure.chunkIndex + 1;
  const notAttempted = chunks
    .slice(attempted)
    .flat()
    .map((write) => write.keyName);

  const records = written.map((write) =>
    committedKeyRecord(
      write,
      uid,
      project.sourceLocale,
      locales.get(write.keyName) ?? [],
      placeholdersOf(write) ??
        (write.keyId === undefined ? [] : (declaredById.get(write.keyId) ?? [])),
    ),
  );
  // The same chain the worker will walk, resolved with the same function, so
  // the plan this import produces is a statement about the engines that will
  // really be asked rather than about a default nobody set.
  const chain = resolveMtProviderChain({ projectChain: project.mtProviderChain });
  const queued = planMachineTranslation({
    projectId,
    keys: records,
    sourceLocale: project.sourceLocale,
    chain,
    includeOutdated: input.autoRetranslateOutdated,
  });
  const withOutdated = input.autoRetranslateOutdated
    ? queued
    : planMachineTranslation({
        projectId,
        keys: records,
        sourceLocale: project.sourceLocale,
        chain,
        includeOutdated: true,
      });

  return {
    complete: failure === undefined && conflicts.length === 0,
    chunkCount: chunks.length,
    committedChunks,
    created,
    updated,
    keyCountDelta: created,
    conflicts,
    ...(failure === undefined ? {} : { failure }),
    notAttempted,
    machineTranslation: {
      cells: queued.cells,
      keys: queued.keys,
      locales: queued.locales,
      cellList: queued.cellList,
      outdatedCellsHeldBack: withOutdated.cells - queued.cells,
    },
  };
}

/**
 * The project-document query keys, declared inline for the same reason
 * `lib/keys.ts` declares them inline: `project/ProjectShell.tsx` owns them as
 * literals. An import moves `keyCount` and `draftDirty`, so the shell's header
 * would otherwise keep showing the numbers from before the import.
 */
function projectQueryKeys(projectId: string): readonly unknown[][] {
  return [
    ['project', projectId],
    ['unpublished-count', projectId],
  ];
}

export interface ImportCommitContext {
  projectId: string;
  project: ImportProject;
  uid: string;
  autoRetranslateOutdated: boolean;
  /**
   * Item 5a: where `recordImport` is called once the commit lands. Absent = no history is
   * recorded (a caller that has no Functions instance, e.g. a test of the commit alone).
   */
  functions?: Functions;
}

export interface ImportCommitVariables {
  plan: ImportPlan;
  /** Item 5a: the file the plan came from; the history entry names it. */
  file?: ImportFileInfo;
}

/**
 * Whether the import was written to the project's history (item 5a).
 *
 * `not_recorded`: nothing landed (the first chunk failed), or no file / no Functions was given.
 * `failed`: the import landed but `recordImport` refused or could not be reached -- for a project
 * outside a workspace that is the expected answer. Never a reason to report the import as failed:
 * the keys are written either way.
 */
export type ImportHistoryOutcome = 'recorded' | 'failed' | 'not_recorded';

export interface ImportRunResult extends ImportCommitResult {
  history: ImportHistoryOutcome;
}

async function recordHistory(
  context: ImportCommitContext,
  variables: ImportCommitVariables,
  result: ImportCommitResult,
): Promise<ImportHistoryOutcome> {
  if (context.functions === undefined || variables.file === undefined) return 'not_recorded';
  if (result.committedChunks === 0) return 'not_recorded';
  try {
    await recordImportHistory(
      context.functions,
      importHistoryInput(context.projectId, variables.file, variables.plan, result),
    );
    return 'recorded';
  } catch {
    return 'failed';
  }
}

/**
 * The Import button's mutation.
 *
 * `onSuccess` fires on a PARTIAL import too — see {@link ImportCommitResult.complete}.
 * The caches are invalidated either way, because a partial import still changed
 * the grid and the header's counts.
 */
export function useImportCommit(
  db: Firestore,
  context: ImportCommitContext,
): UseMutationResult<ImportRunResult, Error, ImportCommitVariables> {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (variables: ImportCommitVariables): Promise<ImportRunResult> => {
      const result = await commitImportPlan(db, {
        projectId: context.projectId,
        plan: variables.plan,
        project: context.project,
        uid: context.uid,
        autoRetranslateOutdated: context.autoRetranslateOutdated,
      });
      return { ...result, history: await recordHistory(context, variables, result) };
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: importHistoryQueryKey(context.projectId) });
      void queryClient.invalidateQueries({ queryKey: keysQueryKey(context.projectId) });
      for (const key of projectQueryKeys(context.projectId)) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    },
  });
}
