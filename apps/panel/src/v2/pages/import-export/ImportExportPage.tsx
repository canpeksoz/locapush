import { useMemo, useState, type DragEvent } from 'react';
import { Check, Upload } from 'lucide-react';
import {
  actorDisplayName,
  importChangeSummary,
  type ImportConflictRule,
  type ImportedStatus,
  type ProjectDoc,
} from '@locapush/shared';
import {
  Button,
  Combobox,
  EmptyState,
  SegmentedControl,
  Skeleton,
  SkeletonGroup,
  type ComboboxOption,
} from '@/ui';
import { cn } from '@/lib/utils';
import { isDeprecatedKey, type KeyRecord } from '@/lib/keys';
import { buildImportPlan, type ImportPlan, type ImportRowResult } from '@/lib/import/diff';
import type { ParseNote } from '@/lib/import/parse';
import { XLIFF_READ_ERRORS } from '@/lib/import/xliff';
import {
  mappingOptions,
  proposeMappingForGrid,
  validateMapping,
  type ImportProject,
  type MappingEntry,
} from '@/lib/import/mapping';
import {
  DEFAULT_EXPORT_FORMAT,
  EXPORT_FORMATS,
  downloadBlob,
  exportFileName,
  exportTranslations,
  type ExportFormat,
} from '@/lib/export';
import {
  ACCEPTED_EXTENSIONS,
  readImportFile,
  type LoadedImportFile,
} from '@/routes/import/read-file';
import { targetFromKey, targetKey, withTarget } from '@/routes/import/mapping-state';
import type { ImportHistoryItem } from '@/lib/import/history';
import {
  useCurrentUser,
  useImportHistory,
  useImportRun,
  useProjectDoc,
  useProjectId,
  useProjectKeys,
} from '@/v2/data/project';
import {
  Card,
  CardHeading,
  PageBody,
  formatCount,
  localeName,
  plural,
  relativeDate,
  useTopbar,
} from '../overview/parts';

const NO_KEYS: readonly KeyRecord[] = [];

type Step = 'upload' | 'review' | 'confirm';
const STEPS: readonly { id: Step; label: string }[] = [
  { id: 'upload', label: 'Upload' },
  { id: 'review', label: 'Review' },
  { id: 'confirm', label: 'Confirm' },
];

type RowFilter = 'all' | 'added' | 'changed' | 'conflicts';

/** A row the file wanted to change but the conflict rule kept as it is. */
export function isConflict(row: ImportRowResult): boolean {
  return row.skipReason === 'kept_reviewed' || row.skipReason === 'not_empty';
}

/** The rows the Review step lists: everything that changes, plus the conflicts. */
export function reviewRows(plan: ImportPlan, filter: RowFilter): ImportRowResult[] {
  return plan.rows.filter((row) => {
    if (filter === 'added') return row.type === 'added';
    if (filter === 'changed') return row.type === 'changed';
    if (filter === 'conflicts') return isConflict(row);
    return row.type !== 'skipped' || isConflict(row);
  });
}

export default function ImportExportPage() {
  useTopbar({ title: 'Import & Export' });
  const projectId = useProjectId();
  const projectQuery = useProjectDoc(projectId);
  const keysQuery = useProjectKeys(projectId);

  if (projectQuery.error !== null || keysQuery.error !== null) {
    return (
      <PageBody label="Import & Export">
        <EmptyState
          title="This project could not be opened"
          description="Reload the page."
          role="alert"
        />
      </PageBody>
    );
  }
  if (projectQuery.data === undefined || keysQuery.data === undefined) {
    return (
      <PageBody label="Import & Export">
        <SkeletonGroup label="Reading this project's keys">
          <Skeleton className="h-[240px] w-full" />
        </SkeletonGroup>
      </PageBody>
    );
  }
  return (
    <PageBody label="Import & Export">
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[1fr_300px]">
        <ImportFlow
          projectId={projectId}
          project={projectQuery.data}
          keys={keysQuery.data ?? NO_KEYS}
        />
        <div className="flex flex-col gap-4">
          <ExportCard project={projectQuery.data} keys={keysQuery.data ?? NO_KEYS} />
          <RecentImports projectId={projectId} />
        </div>
      </div>
    </PageBody>
  );
}

/* ------------------------------------------------------------------ import */

function Stepper({ step }: { step: Step }) {
  const at = STEPS.findIndex((entry) => entry.id === step);
  return (
    <ol aria-label="Import steps" className="flex flex-wrap items-center gap-2 text-[13px]">
      <li className="font-semibold">Import</li>
      {STEPS.map((entry, index) => (
        <li
          key={entry.id}
          aria-current={index === at ? 'step' : undefined}
          className={cn(
            'flex items-center gap-1.5',
            index > at ? 'text-muted-foreground' : 'text-foreground',
            index === at && 'font-medium',
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              'flex size-5 items-center justify-center rounded-full border text-[11px]',
              index < at
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border-strong',
            )}
          >
            {index < at ? <Check className="size-3" /> : index + 1}
          </span>
          {entry.label}
        </li>
      ))}
    </ol>
  );
}

const CONFLICT_RULES: readonly { value: ImportConflictRule; label: string }[] = [
  { value: 'keep_reviewed', label: 'Keep reviewed' },
  { value: 'file_wins', label: 'Use file' },
  { value: 'fill_empty_only', label: 'Only fill empty' },
];

const IMPORTED_STATUSES: readonly { value: ImportedStatus; label: string }[] = [
  { value: 'reviewed', label: 'Reviewed' },
  { value: 'machine', label: 'Auto translated' },
];

function ImportFlow({
  projectId,
  project,
  keys,
}: {
  projectId: string;
  project: ProjectDoc;
  keys: readonly KeyRecord[];
}) {
  const importRun = useImportRun(projectId, project);
  const [step, setStep] = useState<Step>('upload');
  const [file, setFile] = useState<LoadedImportFile | null>(null);
  const [mapping, setMapping] = useState<readonly MappingEntry[]>([]);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [conflictRule, setConflictRule] = useState<ImportConflictRule>('keep_reviewed');
  const [importedStatus, setImportedStatus] = useState<ImportedStatus>('reviewed');
  const [filter, setFilter] = useState<RowFilter>('all');
  const [translate, setTranslate] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [submitted, setSubmitted] = useState<ImportPlan | null>(null);

  const importProject = useMemo<ImportProject>(
    () => ({ sourceLocale: project.sourceLocale, locales: project.locales }),
    [project.locales, project.sourceLocale],
  );
  const problems = useMemo(
    () => (file === null ? [] : validateMapping(mapping, importProject, 'v2')),
    [file, mapping, importProject],
  );
  const plan = useMemo(
    () =>
      file === null || problems.length > 0
        ? null
        : buildImportPlan({
            rows: file.grid.rows,
            ...(file.grid.statuses === undefined ? {} : { statuses: file.grid.statuses }),
            mapping,
            project: importProject,
            existingKeys: keys,
            conflictRule,
            importedStatus,
          }),
    [file, problems, mapping, importProject, keys, conflictRule, importedStatus],
  );

  const onFile = (picked: File) => {
    setReading(true);
    setReadError(null);
    importRun.reset();
    readImportFile(picked).then(
      (loaded) => {
        setFile(loaded);
        setMapping(proposeMappingForGrid(loaded.grid));
        setReading(false);
        setStep('upload');
      },
      (error: unknown) => {
        setReading(false);
        // A damaged XLIFF file is named as one: "Use … XLIFF" would tell the person to send the
        // very format they just sent.
        const message = error instanceof Error ? error.message : '';
        setReadError(
          XLIFF_READ_ERRORS.includes(message)
            ? message
            : 'This file could not be read. Use JSON, ARB, CSV, XLSX or XLIFF.',
        );
      },
    );
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    const dropped = event.dataTransfer.files[0];
    if (dropped !== undefined) onFile(dropped);
  };

  const result = importRun.result;
  // A finished import: its keys arrive, the plan re-diffs to nothing, and the confirm step would
  // ask "Import 0 changes?". It shows the outcome and the way to another file instead.
  const done = result !== null && result.complete;
  const resultLine =
    result === null ? null : (
      <p
        role={result.complete ? 'status' : 'alert'}
        className={cn(
          'rounded-card px-3 py-2 text-[13px]',
          result.complete
            ? 'bg-success-tint text-success-foreground'
            : 'bg-destructive-tint text-destructive',
        )}
      >
        {result.complete
          ? `Imported: ${plural(result.created, 'key', 'keys')} added, ${formatCount(result.updated)} updated.`
          : `The import stopped part way: ${formatCount(result.created + result.updated)} keys were written. Import the file again to finish.`}
      </p>
    );
  const translateErrorLine =
    importRun.translateError === null ? null : (
      <p role="alert" className="text-destructive text-[13px]">
        {importRun.translateError}
      </p>
    );
  // While the import runs, its own keys stream in and the live plan re-diffs towards nothing: the
  // confirm card read "Import 0 changes? 0 new keys" beside "Importing…". It shows what was sent.
  const shown = importRun.isPending && submitted !== null ? submitted : plan;
  const changeCount = shown === null ? 0 : shown.totals.added + shown.totals.changed;
  const conflicts = shown === null ? 0 : shown.rows.filter(isConflict).length;

  return (
    <div className="flex flex-col gap-3">
      <Stepper step={step} />
      <Card>
        {step === 'upload' ? (
          <div className="flex flex-col gap-4 p-4">
            <label
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => {
                setDragging(false);
              }}
              onDrop={onDrop}
              className={cn(
                'border-border-strong rounded-card flex cursor-pointer flex-col items-center gap-2 border border-dashed px-4 py-8 text-center',
                dragging && 'border-primary bg-primary-tint',
              )}
            >
              <Upload aria-hidden="true" className="text-muted-foreground size-5" />
              <span className="text-[13px] font-medium">
                {file === null ? 'Drop a file or choose one' : 'Replace file'}
              </span>
              <span className="text-muted-foreground text-[12px]">
                JSON, ARB, CSV, XLSX or XLIFF
              </span>
              <input
                type="file"
                accept={ACCEPTED_EXTENSIONS}
                aria-label="Choose a file to import"
                className="sr-only"
                onChange={(event) => {
                  const picked = event.target.files?.[0];
                  if (picked !== undefined) onFile(picked);
                  event.target.value = '';
                }}
              />
            </label>
            {reading ? (
              <SkeletonGroup label="Reading the file">
                <Skeleton className="h-6 w-1/2" />
              </SkeletonGroup>
            ) : null}
            {readError === null ? null : (
              <p role="alert" className="text-destructive text-[13px]">
                {readError}
              </p>
            )}
            {file === null ? null : (
              <>
                <p className="text-[13px]">
                  <span className="font-mono">{file.fileName}</span>{' '}
                  <span className="text-muted-foreground">
                    · {plural(Math.max(file.grid.rows.length - 1, 0), 'row', 'rows')}
                  </span>
                </p>
                <ReadNotes notes={file.notes} />
                <MappingEditor
                  mapping={mapping}
                  project={importProject}
                  onChange={(index, value) => {
                    setMapping((current) => withTarget(current, index, targetFromKey(value)));
                  }}
                />
                {problems.length === 0 ? null : (
                  <ul className="text-destructive list-disc pl-5 text-[13px]" role="alert">
                    {problems.map((problem) => (
                      <li key={`${problem.code}:${problem.locale ?? ''}`}>{problem.message}</li>
                    ))}
                  </ul>
                )}
              </>
            )}
            <div className="flex justify-end">
              <Button
                variant="primary"
                disabled={plan === null}
                onClick={() => {
                  setStep('review');
                }}
              >
                Review changes
              </Button>
            </div>
          </div>
        ) : plan === null || file === null ? null : step === 'review' ? (
          <div className="flex flex-col">
            <div className="border-border flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
              <p className="text-[13px]">
                <span className="font-mono">{file.fileName}</span>{' '}
                <span className="text-muted-foreground">
                  · {plural(plan.newKeyCount, 'new key', 'new keys')}
                </span>
              </p>
              <div className="flex items-center gap-2 text-[12px]">
                <span aria-hidden="true" className="text-muted-foreground">
                  When text differs
                </span>
                <SegmentedControl
                  size="sm"
                  aria-label="When text differs"
                  options={CONFLICT_RULES}
                  value={conflictRule}
                  onValueChange={setConflictRule}
                />
              </div>
            </div>
            <div
              className={cn('px-4 pt-3', plan.writes.length === 0 && conflicts === 0 && 'hidden')}
            >
              <SegmentedControl
                size="sm"
                aria-label="Show"
                options={[
                  { value: 'all', label: 'All changes', count: changeCount },
                  { value: 'added', label: 'New', count: plan.totals.added },
                  { value: 'changed', label: 'Updated', count: plan.totals.changed },
                  { value: 'conflicts', label: 'Conflicts', count: conflicts },
                ]}
                value={filter}
                onValueChange={setFilter}
              />
            </div>
            {plan.writes.length === 0 ? (
              <NothingToImport plan={plan} conflicts={conflicts} />
            ) : null}
            {plan.writes.length === 0 && conflicts === 0 ? null : (
              <ReviewTable rows={reviewRows(plan, filter)} keys={keys} />
            )}
            <div className="border-border flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3">
              <Button
                onClick={() => {
                  setStep('upload');
                }}
              >
                Back
              </Button>
              {plan.writes.length === 0 ? (
                <Button
                  variant="primary"
                  onClick={() => {
                    setFile(null);
                    setMapping([]);
                    setStep('upload');
                  }}
                >
                  Choose another file
                </Button>
              ) : (
                <Button
                  variant="primary"
                  onClick={() => {
                    setStep('confirm');
                  }}
                >
                  Continue
                </Button>
              )}
            </div>
          </div>
        ) : done ? (
          <div className="flex flex-col gap-4 p-4">
            {resultLine}
            {translateErrorLine}
            <div className="flex justify-end">
              <Button
                onClick={() => {
                  importRun.reset();
                  setFile(null);
                  setMapping([]);
                  setStep('upload');
                }}
              >
                Import another file
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4 p-4">
            <h2 className="text-[15px] font-semibold">
              Import {plural(changeCount, 'change', 'changes')}?
            </h2>
            <ul className="text-[13px]">
              <li>{plural((shown ?? plan).newKeyCount, 'new key', 'new keys')}</li>
              <li>{plural((shown ?? plan).totals.changed, 'updated string', 'updated strings')}</li>
              {conflicts === 0 ? null : (
                <li>{plural(conflicts, 'conflict', 'conflicts')} kept as they are</li>
              )}
            </ul>
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <span aria-hidden="true" className="text-muted-foreground">
                Mark imported text as
              </span>
              <SegmentedControl
                size="sm"
                aria-label="Mark imported text as"
                options={IMPORTED_STATUSES}
                value={importedStatus}
                onValueChange={setImportedStatus}
              />
            </div>
            <label className="flex items-center gap-2 text-[13px]">
              <input
                type="checkbox"
                checked={translate}
                onChange={(event) => {
                  setTranslate(event.target.checked);
                }}
              />
              Auto translate new strings
            </label>
            {resultLine}
            {translateErrorLine}
            {importRun.error === null ? null : (
              <p role="alert" className="text-destructive text-[13px]">
                The import did not run, so nothing changed. Try again.
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button
                onClick={() => {
                  setStep('review');
                }}
              >
                Back
              </Button>
              <Button
                variant="primary"
                disabled={importRun.isPending}
                aria-busy={importRun.isPending}
                onClick={() => {
                  setSubmitted(plan);
                  importRun.run(plan, {
                    translate,
                    file: { fileName: file.fileName, format: file.format },
                  });
                }}
              >
                {importRun.isPending
                  ? 'Importing…'
                  : `Import ${plural(changeCount, 'change', 'changes')}`}
              </Button>
            </div>
          </div>
        )}
      </Card>
      <p className="text-muted-foreground text-[12px]">
        Imports never delete keys. Keys missing from the file stay as they are.
      </p>
    </div>
  );
}

function MappingEditor({
  mapping,
  project,
  onChange,
}: {
  mapping: readonly MappingEntry[];
  project: ImportProject;
  onChange: (index: number, value: string) => void;
}) {
  const options = useMemo<ComboboxOption[]>(
    () =>
      mappingOptions(project).map((option) => ({
        value: targetKey(option.target),
        label: option.label,
      })),
    [project],
  );
  return (
    <div className="flex flex-col gap-2">
      <h2 className="text-[13px] font-semibold">Columns</h2>
      <ul className="flex flex-col gap-1.5">
        {mapping.map((entry) => (
          <li
            key={entry.index}
            className="grid grid-cols-[1fr_220px] items-center gap-3 text-[13px]"
          >
            <span className="min-w-0 truncate">
              <span className="font-mono">
                {entry.header === '' ? `Column ${String(entry.index + 1)}` : entry.header}
              </span>
              {entry.sampleValue === '' ? null : (
                <span className="text-muted-foreground"> · {entry.sampleValue}</span>
              )}
            </span>
            <Combobox
              aria-label={`Column ${entry.header === '' ? String(entry.index + 1) : entry.header} maps to`}
              options={options}
              value={targetKey(entry.target)}
              onValueChange={(value) => {
                onChange(entry.index, value);
              }}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

function changeLabel(row: ImportRowResult): { text: string; className: string } {
  if (isConflict(row)) return { text: 'Conflict', className: 'text-destructive' };
  if (row.type === 'added') return { text: 'New', className: 'text-success-foreground' };
  return { text: 'Updated', className: 'text-primary-ink' };
}

/**
 * 2026-11-18: a file that changes nothing reached Review as "0 new keys", four zero counts and
 * "Nothing here.", which read as a broken upload. It now says the file was read and why nothing
 * would change, and offers the next step instead of a disabled Continue.
 */
function NothingToImport({ plan, conflicts }: { plan: ImportPlan; conflicts: number }) {
  const unchanged = plan.rows.filter((row) => row.skipReason === 'unchanged').length;
  return (
    <div role="status" className="flex flex-col gap-1 px-4 py-6 text-center text-[13px]">
      <p className="font-medium">
        Nothing to import. This project already has everything in this file.
      </p>
      <p className="text-muted-foreground">
        {conflicts > 0
          ? `${plural(conflicts, 'string differs', 'strings differ')}, but a person reviewed ${conflicts === 1 ? 'it' : 'them'} and “Keep reviewed” keeps ${conflicts === 1 ? 'it' : 'them'}. Choose “Use file” to replace ${conflicts === 1 ? 'it' : 'them'}.`
          : `${plural(unchanged, 'string matches', 'strings match')} what is stored. No key would change.`}
      </p>
    </div>
  );
}

function ReviewTable({
  rows,
  keys,
}: {
  rows: readonly ImportRowResult[];
  keys: readonly KeyRecord[];
}) {
  const byName = useMemo(() => new Map(keys.map((key) => [key.name, key])), [keys]);
  if (rows.length === 0) {
    return <p className="text-muted-foreground px-4 py-6 text-center text-[13px]">Nothing here.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[620px] text-[13px]">
        <thead>
          <tr className="text-muted-foreground border-border border-b text-left text-[12px]">
            <th scope="col" className="px-4 py-2 font-medium">
              Key
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              Change
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              Language
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              Now
            </th>
            <th scope="col" className="px-4 py-2 font-medium">
              In file
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 200).map((row) => {
            const label = changeLabel(row);
            const now = byName.get(row.keyName)?.translations[row.locale] ?? '';
            return (
              <tr
                key={`${String(row.rowNumber)}:${row.locale}`}
                className="border-border even:bg-zebra border-b align-top last:border-b-0"
              >
                <td className="px-4 py-2 font-mono text-[12.5px] break-all">{row.keyName}</td>
                <td className={cn('px-4 py-2', label.className)}>{label.text}</td>
                <td className="px-4 py-2">{localeName(row.locale)}</td>
                <td className="text-muted-foreground px-4 py-2">{now === '' ? '—' : now}</td>
                <td className="px-4 py-2">{row.value}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length > 200 ? (
        <p className="text-muted-foreground px-4 py-2 text-[12px]">
          Showing 200 of {formatCount(rows.length)}. Everything listed is imported.
        </p>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ history */

/** "+12 new, 40 updated", plus the one fact a partial import must not hide. */
export function importHistoryWhat(item: ImportHistoryItem): string {
  const what = importChangeSummary(item);
  return item.complete ? what : `${what}, stopped part way`;
}

/** The ImportExport artboard's "Recent imports": file, who, what changed, when. */
function RecentImports({ projectId, now = new Date() }: { projectId: string; now?: Date }) {
  const history = useImportHistory(projectId);
  const me = useCurrentUser();
  return (
    <Card aria-labelledby="recent-imports-heading">
      <CardHeading id="recent-imports-heading">Recent imports</CardHeading>
      {history.error !== null ? (
        <p role="alert" className="text-destructive px-4 py-3 text-[12px]">
          Recent imports could not be read. Reload the page.
        </p>
      ) : history.data === undefined ? (
        <SkeletonGroup label="Reading recent imports" className="flex flex-col gap-2 px-4 py-3">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
        </SkeletonGroup>
      ) : history.data.length === 0 ? (
        <p className="text-muted-foreground px-4 py-3 text-[12px]">No imports yet.</p>
      ) : (
        <ol aria-label="Recent imports">
          {history.data.map((item) => (
            <li
              key={item.id}
              className="border-border-hairline flex flex-col gap-0.5 border-b px-4 py-2.5 text-[13px] last:border-b-0"
            >
              <span className="min-w-0 break-all">
                <span className="font-mono">{item.fileName}</span>{' '}
                <span className="text-muted-foreground">
                  by {actorDisplayName(item.byName, item.by, me) || 'a teammate'}
                </span>
              </span>
              <span className="text-muted-foreground text-[12px]">
                {importHistoryWhat(item)} · {relativeDate(item.at, now)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

/**
 * What reading the file left out, counted (XLIFF only, so far). A string refused for its
 * placeholder tags is never imported half-way, so the person has to be told it is missing.
 */
function ReadNotes({ notes }: { notes: readonly ParseNote[] }) {
  const refused = notes.filter((note) => note.kind === 'refused-inline-code').length;
  const duplicates = notes.filter((note) => note.kind === 'duplicate-key').length;
  if (refused === 0 && duplicates === 0) return null;
  return (
    <ul className="text-warning-foreground list-disc pl-5 text-[13px]">
      {refused === 0 ? null : (
        <li>
          {`${plural(refused, 'string was', 'strings were')} not read: the file marks ${refused === 1 ? 'its' : 'their'} placeholders with tags that can’t be kept. Add ${refused === 1 ? 'it' : 'them'} by hand.`}
        </li>
      )}
      {duplicates === 0 ? null : (
        <li>
          {`${plural(duplicates, 'key appears', 'keys appear')} twice with different text. The first text is used.`}
        </li>
      )}
    </ul>
  );
}

/* ------------------------------------------------------------------ export */

const ALL_LANGUAGES = '__all__';

function ExportCard({ project, keys }: { project: ProjectDoc; keys: readonly KeyRecord[] }) {
  const [format, setFormat] = useState<ExportFormat>(DEFAULT_EXPORT_FORMAT);
  const [language, setLanguage] = useState<string>(ALL_LANGUAGES);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Item 3: deprecated keys stay out of the file unless asked for; offered only when there are any.
  const [includeDeprecated, setIncludeDeprecated] = useState(false);
  const deprecatedCount = useMemo(() => keys.filter(isDeprecatedKey).length, [keys]);
  const targets = project.locales.filter((locale) => locale !== project.sourceLocale);
  const languageOptions: ComboboxOption[] = [
    { value: ALL_LANGUAGES, label: `All ${String(targets.length + 1)} languages` },
    ...targets.map((locale) => ({ value: locale, label: localeName(locale), code: locale })),
  ];

  const download = () => {
    setBusy(true);
    setError(null);
    const locales =
      language === ALL_LANGUAGES
        ? [project.sourceLocale, ...targets]
        : [project.sourceLocale, language];
    exportTranslations(format, {
      keys,
      sourceLocale: project.sourceLocale,
      locales,
      includeDescription: true,
      includeStatus: false,
      includeDeprecated,
      projectName: project.name,
    }).then(
      (blob) => {
        downloadBlob(blob, exportFileName(project.name, format));
        setBusy(false);
      },
      () => {
        setBusy(false);
        setError('The file could not be made. Try again.');
      },
    );
  };

  return (
    <Card aria-labelledby="export-heading" className="flex flex-col gap-3 p-4">
      <h2 id="export-heading" className="text-[13px] font-semibold">
        Export
      </h2>
      <div role="radiogroup" aria-label="Format" className="grid grid-cols-2 gap-2">
        {EXPORT_FORMATS.map((info) => (
          <button
            key={info.format}
            type="button"
            role="radio"
            aria-checked={format === info.format}
            onClick={() => {
              setFormat(info.format);
            }}
            className={cn(
              'rounded-control focus-visible:ring-ring/30 flex flex-col items-center border px-2 py-2 text-[13px] font-medium outline-none focus-visible:ring-[3px]',
              format === info.format
                ? 'border-primary bg-primary-tint'
                : 'border-border-strong bg-card',
            )}
          >
            {info.label}
            <span
              className={cn(
                'font-mono text-[11px] font-normal',
                format === info.format ? 'text-primary-ink' : 'text-muted-foreground',
              )}
            >
              .{info.extension}
            </span>
          </button>
        ))}
      </div>
      <div className="flex flex-col gap-1.5">
        <span id="export-languages" className="text-[12px] font-medium">
          Languages
        </span>
        <Combobox
          aria-labelledby="export-languages"
          options={languageOptions}
          value={language}
          onValueChange={setLanguage}
        />
      </div>
      {deprecatedCount === 0 ? null : (
        <label className="flex items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={includeDeprecated}
            onChange={(event) => {
              setIncludeDeprecated(event.target.checked);
            }}
          />
          Include deprecated
        </label>
      )}
      <Button onClick={download} disabled={busy || keys.length === 0} aria-busy={busy}>
        {busy
          ? 'Preparing…'
          : `Download .${EXPORT_FORMATS.find((info) => info.format === format)?.extension ?? ''}`}
      </Button>
      {keys.length === 0 ? (
        <p className="text-muted-foreground text-[12px]">Add keys to export them.</p>
      ) : null}
      {error === null ? null : (
        <p role="alert" className="text-destructive text-[12px]">
          {error}
        </p>
      )}
    </Card>
  );
}
