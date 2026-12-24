import {
  mappingLabel,
  mappingOptions,
  type ImportProject,
  type MappingBadge,
  type MappingEntry,
  type MappingProblem,
  type MappingTarget,
} from '@/lib/import/mapping';
import { targetFromKey, targetKey } from '@/routes/import/mapping-state';
import { cn } from '@/lib/utils';

/** The artboard's three badge colours, on the panel's own status tokens. */
const BADGE_CLASS: Record<MappingBadge, string> = {
  auto: 'bg-status-reviewed text-status-reviewed-foreground',
  mapped: 'bg-status-outdated text-status-outdated-foreground',
  ignored: 'bg-status-empty text-status-empty-foreground',
};

const GRID = 'grid grid-cols-[160px_1fr_220px_90px] items-center';

const HEAD_CELL = 'px-3 py-1.5 text-[10.5px] font-semibold tracking-[.5px] uppercase';

/**
 * Step 1: one row per column of the file, and a `Maps to` the user can change.
 *
 * The options come from `mappingOptions(project)`, so the dropdown offers this
 * project's locales and nothing else — the list is not assembled here and the
 * labels (`en — source`, `tr — Turkish`) are `mappingLabel`'s words.
 *
 * A column named by `validateMapping` is tinted. That is the only link between
 * the problems list and the table, and it exists because "more than one column
 * is mapped to tr" is unactionable if you cannot see which two.
 */
export function MappingTable({
  mapping,
  project,
  problems,
  onChange,
}: {
  mapping: readonly MappingEntry[];
  project: ImportProject;
  problems: readonly MappingProblem[];
  onChange: (index: number, target: MappingTarget) => void;
}) {
  const options = mappingOptions(project);
  const flagged = new Set(problems.flatMap((problem) => problem.columns));

  return (
    <div
      role="table"
      aria-label="Column mapping"
      className="border-border bg-card mb-5 overflow-hidden rounded-xl border"
    >
      <div role="rowgroup" className="bg-muted border-border-hairline border-b">
        <div role="row" className={cn(GRID, 'text-subtle-foreground')}>
          <div role="columnheader" className={HEAD_CELL}>
            File header
          </div>
          <div role="columnheader" className={HEAD_CELL}>
            Sample value
          </div>
          <div role="columnheader" className={HEAD_CELL}>
            Maps to
          </div>
          {/* The badge column is unlabelled in the artboard; the badge repeats
              what `Maps to` already says, so naming it would only add noise for
              a screen reader that has just read the select. */}
          <div role="columnheader" className={HEAD_CELL} aria-label="Mapping state" />
        </div>
      </div>

      <div role="rowgroup">
        {mapping.map((entry) => (
          <div
            key={entry.index}
            role="row"
            className={cn(
              GRID,
              'border-border-hairline border-b last:border-b-0',
              flagged.has(entry.index) && 'bg-destructive-tint',
            )}
          >
            <div role="cell" className="px-3 py-[7px] font-mono text-[12px] font-medium">
              {entry.header === '' ? (
                <span className="text-placeholder italic">(no header)</span>
              ) : (
                entry.header
              )}
            </div>
            <div role="cell" className="text-muted-foreground truncate px-3 py-[7px] text-[12px]">
              {/* dir="auto" and not the project's RTL list: this is a cell out of
                  a file whose locale is exactly what the user is still choosing. */}
              <span dir="auto">{entry.sampleValue}</span>
            </div>
            <div role="cell" className="px-3 py-[5px]">
              <select
                aria-label={`Maps to for column ${String(entry.index + 1)}, ${entry.header}`}
                value={targetKey(entry.target)}
                onChange={(event) => {
                  onChange(entry.index, targetFromKey(event.target.value));
                }}
                className="border-input bg-card focus-visible:border-ring w-full cursor-pointer rounded-md border px-2.5 py-1 text-[12px]"
              >
                {/* A locale the file names but the project does not have is a
                    real target of `proposeMapping` — `validateMapping` reports
                    it rather than silently ignoring the column — so it has to be
                    selectable here too, or the select would show a value that is
                    not in its own list and browsers would silently re-point it. */}
                {options.some(
                  (option) => targetKey(option.target) === targetKey(entry.target),
                ) ? null : (
                  <option value={targetKey(entry.target)}>
                    {mappingLabel(entry.target, project)}
                  </option>
                )}
                {options.map((option) => (
                  <option key={targetKey(option.target)} value={targetKey(option.target)}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div role="cell" className="px-3 py-[7px]">
              <span
                className={cn(
                  'rounded-full px-[7px] py-px text-[10px] font-semibold',
                  BADGE_CLASS[entry.badge],
                )}
              >
                {entry.badge}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
