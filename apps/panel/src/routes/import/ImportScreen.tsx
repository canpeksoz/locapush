import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { resolveLocale, type ImportConflictRule, type ImportedStatus } from '@locapush/shared';
import { useAuth } from '@/auth/auth-context';
import { useProject } from '@/project/project-context';
import { db, functions } from '@/lib/firebase';
import { useKeys, type KeyRecord } from '@/lib/keys';
import { useImportCommit, type ImportCommitResult } from '@/lib/import/commit';
import { describeEnqueueFailure, useEnqueueMachineTranslation } from '@/lib/mt';
import { buildImportPlan, type ImportPlan } from '@/lib/import/diff';
import {
  proposeMappingForGrid,
  validateMapping,
  type ImportProject,
  type MappingEntry,
  type MappingTarget,
} from '@/lib/import/mapping';
import { DropZone } from '@/routes/import/DropZone';
import { ImportPreview } from '@/routes/import/ImportPreview';
import { MappingTable } from '@/routes/import/MappingTable';
import { RulesCard } from '@/routes/import/RulesCard';
import { withTarget } from '@/routes/import/mapping-state';
import { readImportFile, type LoadedImportFile } from '@/routes/import/read-file';

/** A stable empty array, so a pending key query does not re-run every memo. */
const NO_KEYS: readonly KeyRecord[] = [];

/** The design's defaults, both from the conflict report's B3. */
const DEFAULT_CONFLICT_RULE: ImportConflictRule = 'keep_reviewed';
const DEFAULT_IMPORTED_STATUS: ImportedStatus = 'reviewed';

const STEP = 'mb-2 text-[13px] font-semibold';

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/**
 * What a header row turned out to be, in the artboard's words.
 *
 * Read off the PROPOSED mapping rather than by asking the locale registry a
 * second time: `proposeMapping` is what decides whether a header is a locale,
 * and a sentence about the file that disagreed with the table under it would be
 * worse than no sentence.
 */
function headerNoteFor(proposed: readonly MappingEntry[]): string | null {
  if (proposed.length === 0) return null;
  return proposed.some((entry) => entry.target.kind === 'locale')
    ? null
    : 'headers are not locale codes — map them below';
}

/**
 * The sentence under the Import button.
 *
 * An import OBEYS `autoRetranslateOutdated` and never overrides it — the
 * product owner's decision of 2026-09-10, taken over the alternative of asking
 * with a checkbox — because the setting exists so that an edit never silently
 * costs tokens (`DEFAULT_AUTO_RETRANSLATE_OUTDATED` in
 * `packages/shared/src/firestore.ts`), and an import is the largest batch of
 * ordinary source edits there is. So there is nothing here for the screen to
 * decide and nothing to offer: it states which of the two things is happening
 * and, when the re-run is off, points at the switch that turns it on.
 *
 * The artboard's own line — "will re-run machine translation in the other 55
 * locales" — was corrected in the same decision and is now true only with the
 * setting on. Outdating happens either way: that is `applyImport`'s rule 3 and
 * no setting turns it off.
 */
function ConsequenceNote({
  plan,
  sourceLocale,
  autoRetranslateOutdated,
  projectId,
}: {
  plan: ImportPlan;
  sourceLocale: string;
  autoRetranslateOutdated: boolean;
  projectId: string;
}) {
  const changed = plan.sourceChange.changedKeys;
  if (changed === 0) return null;

  if (autoRetranslateOutdated) {
    const sourceName = resolveLocale(sourceLocale)?.englishName ?? sourceLocale;
    const subject = `${String(changed)} changed ${sourceName} source ${changed === 1 ? 'string' : 'strings'}`;
    const locales = plan.sourceChange.retranslateLocaleCount;
    return (
      <>{`${subject} will re-run machine translation in the other ${String(locales)} locales.`}</>
    );
  }

  // Cells, not locales: the sentence counts translations, and a file that
  // changes a source string but supplies every one of its targets leaves none
  // outdated — in which case there is no consequence to state.
  const outdated = plan.sourceChange.outdatedCells;
  if (outdated === 0) return null;

  return (
    <>
      {plural(outdated, 'translation', 'translations')} will be marked outdated. Automatic
      re-translation is off — turn it on in{' '}
      <Link
        to={`/p/${projectId}/settings`}
        className="text-primary-ink underline underline-offset-2"
      >
        Settings
      </Link>
      .
    </>
  );
}

/**
 * The Import tab: artboard `2e`, end to end.
 *
 * The whole screen is one chain and every link is somebody else's code.
 * `read-file` turns the dropped file into a grid, `proposeMappingForGrid` fills
 * step 1, `validateMapping` decides whether there is anything to preview,
 * `buildImportPlan` computes step 3, and `useImportCommit` writes exactly the
 * plan step 3 rendered. This file holds the state between those calls and no
 * import rules of its own — the four rules live in `@locapush/shared` and are applied
 * once, in `diff.ts`.
 */
export function ImportScreen() {
  const { projectId, project } = useProject();
  const { user } = useAuth();
  const uid = user?.uid ?? '';

  const keysQuery = useKeys(db, projectId);
  const keys = keysQuery.data ?? NO_KEYS;

  const [file, setFile] = useState<LoadedImportFile | null>(null);
  const [mapping, setMapping] = useState<readonly MappingEntry[]>([]);
  const [headerNote, setHeaderNote] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [conflictRule, setConflictRule] = useState<ImportConflictRule>(DEFAULT_CONFLICT_RULE);
  const [importedStatus, setImportedStatus] = useState<ImportedStatus>(DEFAULT_IMPORTED_STATUS);

  const importProject = useMemo<ImportProject>(
    () => ({ sourceLocale: project.sourceLocale, locales: project.locales }),
    [project.locales, project.sourceLocale],
  );

  // The import's OWN enqueue, separate from the bulk bar's on the keys screen:
  // this one reports into the commit report, and a shared mutation instance
  // would make one narrate the other's call.
  const enqueue = useEnqueueMachineTranslation(functions, { projectId });

  const commit = useImportCommit(db, {
    projectId,
    project: importProject,
    uid,
    // The project's own setting, read off the project document and passed
    // through — an import obeys it and never overrides it (decided 2026-09-10).
    // `commitImportPlan` takes it as a required input with no default precisely
    // so this screen cannot quietly decide it; see the consequence note above.
    autoRetranslateOutdated: project.autoRetranslateOutdated,
    // Item 5a: the commit records the import's history entry through `recordImport`.
    functions,
  });

  const problems = useMemo(
    () => (file === null ? [] : validateMapping(mapping, importProject)),
    [file, mapping, importProject],
  );

  /**
   * The preview, and the object the Import button commits.
   *
   * Built only when the mapping validates. `buildImportPlan` returns an empty
   * plan for a mapping with no key column, and an empty plan rendered as
   * "0 added, 0 changed" reads as "this file changes nothing" — which is a claim
   * about the file, not about the mapping.
   */
  const plan = useMemo(() => {
    if (file === null || problems.length > 0 || keysQuery.data === undefined) return null;
    return buildImportPlan({
      rows: file.grid.rows,
      ...(file.grid.statuses === undefined ? {} : { statuses: file.grid.statuses }),
      mapping,
      project: importProject,
      existingKeys: keys,
      conflictRule,
      importedStatus,
    });
  }, [file, problems, keysQuery.data, mapping, importProject, keys, conflictRule, importedStatus]);

  const onFile = (picked: File) => {
    setReading(true);
    setReadError(null);
    setFile(null);
    setMapping([]);
    setHeaderNote(null);
    commit.reset();
    readImportFile(picked).then(
      (loaded) => {
        const proposed = proposeMappingForGrid(loaded.grid);
        setFile(loaded);
        setMapping(proposed);
        setHeaderNote(headerNoteFor(proposed));
        setReading(false);
      },
      (cause: unknown) => {
        setReading(false);
        // XLSX is read through a dynamically imported library, so this catches a
        // failed chunk load as well as a malformed file.
        setReadError(cause instanceof Error ? cause.message : String(cause));
      },
    );
  };

  const onMappingChange = (index: number, target: MappingTarget) => {
    setMapping((current) => withTarget(current, index, target));
    commit.reset();
  };

  const result = commit.data ?? null;
  // The enqueue's failure is the import screen's to show, and it is NOT the
  // import's failure: the keys were written. A refusal here means the
  // translations are owed and nobody has been told, which is worth its own
  // sentence rather than a silent nothing.
  const enqueueError = enqueue.error === null ? null : describeEnqueueFailure(enqueue.error);
  // A completed import has already been written; the plan on screen was built
  // against the key set from BEFORE it. Offering the button again would re-apply
  // it against a project that has moved, so the screen asks for a new file
  // instead. A partial import keeps its button: retrying is the fix for it.
  const done = result !== null && result.complete;

  const changeCount = plan === null ? 0 : plan.totals.added + plan.totals.changed;
  const writeCount = plan === null ? 0 : plan.writes.length;

  return (
    <section className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[880px] px-6 pt-8 pb-12">
        <h1 className="text-[17px] font-semibold">Import strings</h1>
        <p className="text-muted-foreground mt-1 mb-[18px] text-[12.5px]">
          Drop JSON, ARB, CSV, XLSX or XLIFF. Nothing is written until you confirm.
        </p>

        <DropZone
          file={file}
          headerNote={headerNote}
          busy={reading}
          error={readError}
          onFile={onFile}
        />

        {file === null ? null : (
          <>
            <h2 className={STEP}>1 · Map columns</h2>
            <MappingTable
              mapping={mapping}
              project={importProject}
              problems={problems}
              onChange={onMappingChange}
            />

            <h2 className={STEP}>2 · Rules</h2>
            <RulesCard
              conflictRule={conflictRule}
              importedStatus={importedStatus}
              onConflictRule={(rule) => {
                setConflictRule(rule);
                commit.reset();
              }}
              onImportedStatus={(status) => {
                setImportedStatus(status);
                commit.reset();
              }}
            />

            {problems.length > 0 ? (
              <div className="border-border bg-card mb-4 rounded-xl border px-4 py-3">
                <h2 className={STEP}>3 · Preview</h2>
                <p className="text-muted-foreground mb-2 text-[12px]">
                  Finish mapping the columns to see what this file would change.
                </p>
                <ul className="text-destructive list-disc pl-4 text-[12px]">
                  {problems.map((problem) => (
                    <li key={`${problem.code}:${problem.locale ?? ''}`}>{problem.message}</li>
                  ))}
                </ul>
              </div>
            ) : keysQuery.isPending ? (
              <p className="text-muted-foreground mb-4 text-[12px]">
                Reading this project's keys, so the preview can compare against them…
              </p>
            ) : keysQuery.error !== null ? (
              <p className="text-destructive mb-4 text-[12px]" role="alert">
                Could not read this project's keys, so nothing can be previewed:{' '}
                {keysQuery.error.message}
              </p>
            ) : plan === null ? null : (
              <>
                <ImportPreview
                  plan={plan}
                  autoRetranslateOutdated={project.autoRetranslateOutdated}
                />

                <div className="flex flex-wrap items-center gap-3">
                  {done ? (
                    <p className="text-muted-foreground text-[12px]">
                      This file has been imported. Choose another file to import again.
                    </p>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={writeCount === 0 || commit.isPending}
                        aria-busy={commit.isPending}
                        onClick={() => {
                          commit.mutate(
                            {
                              plan,
                              ...(file === null
                                ? {}
                                : { file: { fileName: file.fileName, format: file.format } }),
                            },
                            {
                              // THE HALF THAT WAS MISSING. `commitImportPlan`
                              // computes `machineTranslation.cellList` and
                              // writes nothing to `mtQueue` -- it cannot, the
                              // rules deny every client write to it -- so until
                              // this call existed the screen printed a count of
                              // translations it had queued and queued none. It
                              // runs on SUCCESS of the commit and over the cells
                              // the commit says actually landed, because
                              // translating a key whose write failed would
                              // machine-translate a source string that is not
                              // stored.
                              //
                              // A partial import still enqueues: `cellList` is
                              // built from the keys that committed, so the cells
                              // in it are real work owed on documents that
                              // exist.
                              onSuccess: (outcome) => {
                                const cells = outcome.machineTranslation.cellList;
                                if (cells.length > 0) enqueue.mutate({ cells });
                              },
                            },
                          );
                        }}
                        className="bg-primary hover:bg-primary-hover cursor-pointer rounded-md px-[18px] py-2 text-[13px] font-semibold text-white disabled:cursor-default disabled:opacity-50"
                      >
                        {commit.isPending
                          ? 'Importing…'
                          : changeCount > 0
                            ? `Import ${plural(changeCount, 'change', 'changes')}`
                            : // A description-only file writes real documents and
                              // moves neither `added` nor `changed`; the button has
                              // to name what it will actually do. Backlog: "A
                              // description-only change is invisible in the totals".
                              `Import ${plural(writeCount, 'description change', 'description changes')}`}
                      </button>
                      <span className="text-muted-foreground text-[12px]">
                        {writeCount === 0 ? (
                          'Nothing in this file changes anything in the project.'
                        ) : (
                          <ConsequenceNote
                            plan={plan}
                            sourceLocale={project.sourceLocale}
                            autoRetranslateOutdated={project.autoRetranslateOutdated}
                            projectId={projectId}
                          />
                        )}
                      </span>
                    </>
                  )}
                </div>

                {commit.error === null ? null : (
                  <p className="text-destructive mt-3 text-[12px]" role="alert">
                    That import did not run: {commit.error.message}
                  </p>
                )}

                {result === null ? null : (
                  <CommitReport
                    result={result}
                    enqueueError={enqueueError}
                    enqueuePending={enqueue.isPending}
                  />
                )}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/**
 * What actually landed.
 *
 * `commitImportPlan` RESOLVES on a partial import rather than throwing, so a
 * resolved mutation is not success — `complete` is. This panel is built around
 * that: the same numbers are printed either way, and only the heading and the
 * live-region role change.
 */
function CommitReport({
  result,
  enqueueError,
  enqueuePending,
}: {
  result: ImportCommitResult;
  /** A refusal from the enqueue that followed the commit, already worded. */
  enqueueError: string | null;
  enqueuePending: boolean;
}) {
  const written = result.created + result.updated;
  const machine = result.machineTranslation;

  return (
    <div
      role={result.complete ? 'status' : 'alert'}
      className={
        result.complete
          ? 'bg-status-reviewed text-status-reviewed-foreground mt-3 rounded-lg px-3 py-2 text-[12px]'
          : 'border-destructive-border bg-destructive-tint text-destructive mt-3 rounded-lg border px-3 py-2 text-[12px]'
      }
    >
      <p className="font-semibold">
        {result.complete
          ? `Imported ${String(written)} ${written === 1 ? 'key' : 'keys'} — ${String(result.created)} created, ${String(result.updated)} updated.`
          : `The import did not finish. ${String(written)} of ${String(written + result.conflicts.length + result.notAttempted.length)} keys were written.`}
      </p>

      {result.failure === undefined ? null : (
        <p className="mt-1">
          Batch {result.failure.chunkIndex + 1} of {result.chunkCount} did not commit:{' '}
          {result.failure.message} Those {result.failure.keyNames.length} keys may or may not have
          landed, and {result.notAttempted.length} more were never attempted.
        </p>
      )}

      {result.conflicts.length === 0 ? null : (
        <p className="mt-1">
          {result.conflicts.length} {result.conflicts.length === 1 ? 'key' : 'keys'} changed in the
          project while this preview was on screen and were skipped:{' '}
          {result.conflicts
            .map(
              (conflict) =>
                `${conflict.keyName} (${conflict.reason === 'created_elsewhere' ? 'now exists' : 'no longer exists'})`,
            )
            .join(', ')}
          . Import the file again to apply them.
        </p>
      )}

      {/* This used to read "waiting", which was true of the payload and false of
          the world: `commitImportPlan` computes the cells and writes nothing to
          `mtQueue` -- the rules deny every client write to it -- so nothing was
          waiting for anything. The commit now hands that list to
          `enqueueMachineTranslation`, so the sentence can say what happened, and
          it reports the enqueue's own failure separately: the import succeeded
          either way, and rolling the two together would make a queue refusal
          look like lost keys. */}
      {machine.cells === 0 ? null : (
        <p className="mt-1">
          {enqueuePending
            ? `Queueing ${plural(machine.cells, 'cell', 'cells')} for auto translation…`
            : enqueueError === null
              ? `${plural(machine.cells, 'cell', 'cells')} in ${plural(machine.locales, 'locale', 'locales')} ${machine.cells === 1 ? 'is' : 'are'} queued for auto translation. It starts on the next scheduled run.`
              : enqueueError}
        </p>
      )}
      {/* The held-back count is why `commitImportPlan` reports it at all: with
          `autoRetranslateOutdated` off, the cells this import outdated are NOT
          queued, and a screen that stayed silent about them would be making the
          same promise the consequence sentence refuses to make. */}
      {machine.outdatedCellsHeldBack === 0 ? null : (
        <p className="mt-1">
          {plural(machine.outdatedCellsHeldBack, 'cell', 'cells')} this import made outdated{' '}
          {machine.outdatedCellsHeldBack === 1 ? 'is' : 'are'} not waiting for a re-run: this
          project has automatic re-translation off.
        </p>
      )}
    </div>
  );
}
