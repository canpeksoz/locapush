import type { ImportPlan, ImportRowResult, ImportRowType } from '@/lib/import/diff';
import { cn } from '@/lib/utils';

/**
 * How many rows of the file the preview lists, from artboard `2e`.
 *
 * It is a sample, not the file: the `+ N more rows` line under it says so, and
 * the chips above it are the authoritative counts. A file of 5,000 rows must not
 * put 5,000 rows in the DOM here — the keys grid needed a virtualiser to survive
 * that, and a preview is read, not scrolled.
 */
export const PREVIEW_ROW_LIMIT = 5;

const ROW_TYPE_CLASS: Record<ImportRowType, string> = {
  added: 'bg-status-reviewed text-status-reviewed-foreground',
  changed: 'bg-status-machine text-status-machine-foreground',
  skipped: 'bg-status-empty text-status-empty-foreground',
};

const CHIP = 'rounded-full px-2 py-0.5 text-[11.5px] font-semibold';

const LOCALE_GRID = 'grid grid-cols-[56px_1fr_1fr_1fr] items-baseline';

const HEAD_CELL = 'px-3 py-1.5 text-[10.5px] font-semibold tracking-[.5px] uppercase';

/** `tr "İstatistikler"` for a written cell; a skipped one explains itself. */
function rowValueText(row: ImportRowResult): string {
  if (row.type === 'skipped') return row.skipMessage ?? `${row.locale} — skipped`;
  return `${row.locale} “${row.value}”`;
}

/**
 * Step 3: what this file would do, counted by `buildImportPlan` and only
 * rendered here.
 *
 * Nothing on this screen recomputes any of it. The chips, the per-locale table
 * and the row list all read one plan object, which is the same object the Import
 * button hands to `commitImportPlan` — a preview computed separately from the
 * commit is a preview that can lie, and that separation is why `diff.ts` returns
 * `writes` instead of writing them.
 */
export function ImportPreview({
  plan,
  autoRetranslateOutdated,
}: {
  plan: ImportPlan;
  /**
   * The project's own setting, which an import obeys and never overrides
   * (decided 2026-09-10). It decides only what the source row's note is allowed
   * to CLAIM: outdating happens either way, the re-run is the half the flag
   * governs.
   */
  autoRetranslateOutdated: boolean;
}) {
  const shown = plan.rows.slice(0, PREVIEW_ROW_LIMIT);
  const remaining = plan.rows.length - shown.length;
  // Warnings in the tail are counted, because the ⚠ chips promise a number the
  // list itself may not be showing. BOTH kinds count: a cell whose plural lost
  // its `#` is as invisible in the tail as one that lost a placeholder, and a
  // tail line that counted only the older chip would go quiet exactly when the
  // newer rule fires alone.
  const warningsBeyond = plan.rows
    .slice(PREVIEW_ROW_LIMIT)
    .filter((row) => row.placeholderMismatch === true || row.numberMismatch === true).length;

  const describedDescriptions = plan.writes.filter(
    (write) => write.description !== undefined,
  ).length;

  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <h2 className="text-[13px] font-semibold">3 · Preview</h2>
        <span className={cn(CHIP, ROW_TYPE_CLASS.added)}>{plan.totals.added} added</span>
        <span className={cn(CHIP, ROW_TYPE_CLASS.changed)}>{plan.totals.changed} changed</span>
        <span className={cn(CHIP, ROW_TYPE_CLASS.skipped)}>{plan.totals.skipped} skipped</span>
        {plan.totals.placeholderWarnings === 0 ? null : (
          <span className="text-status-machine-foreground text-[11.5px] font-semibold">
            ⚠ {plan.totals.placeholderWarnings} placeholder{' '}
            {plan.totals.placeholderWarnings === 1 ? 'warning' : 'warnings'}
          </span>
        )}
        {/* Not a fourth chip: these cells are already inside `changed`. They
            are the one case where `Keep reviewed` does not keep a reviewed
            translation — the row's own source edit outdated it first — which
            the product owner decided on 2026-09-10 to keep and to surface here,
            so the surprise happens in the preview rather than at commit time. */}
        {/* The `#` rule (2026-09-11), counted beside the placeholder chip rather
            than inside it: both are "structurally suspicious, imports anyway",
            and they are separate numbers because the fix is a different one —
            a name to copy back versus a number to put back — and one cell can
            need both. */}
        {plan.totals.numberWarnings === 0 ? null : (
          <span className="text-status-machine-foreground text-[11.5px] font-semibold">
            ⚠ {plan.totals.numberWarnings} plural number{' '}
            {plan.totals.numberWarnings === 1 ? 'warning' : 'warnings'}
          </span>
        )}
        {plan.totals.overwrittenBySameRowSource === 0 ? null : (
          <span className="text-status-outdated-foreground text-[11.5px] font-semibold">
            {plan.totals.overwrittenBySameRowSource} overwritten (source changed in the same row)
          </span>
        )}
      </div>

      {/* Two things the totals cannot say on their own, both read off the plan's
          writes rather than its rows: `added` covers filling an existing hole and
          creating a key alike, and a description-only change produces a write
          with no row at all. Both gaps are recorded in docs/backlog.md under
          "What the import preview cannot yet say". */}
      {plan.newKeyCount === 0 && describedDescriptions === 0 ? null : (
        <p className="text-muted-foreground mb-2 text-[11.5px]">
          {plan.newKeyCount === 0
            ? null
            : `${String(plan.newKeyCount)} ${plan.newKeyCount === 1 ? 'key is' : 'keys are'} new and will be created. `}
          {describedDescriptions === 0
            ? null
            : `${String(describedDescriptions)} ${describedDescriptions === 1 ? 'key gets' : 'keys get'} a new description from this file.`}
        </p>
      )}

      <div
        role="table"
        aria-label="Changes by locale"
        className="border-border bg-card mb-3.5 overflow-hidden rounded-xl border"
      >
        <div role="rowgroup" className="bg-muted border-border-hairline border-b">
          <div role="row" className={cn(LOCALE_GRID, 'text-subtle-foreground')}>
            <div role="columnheader" className={HEAD_CELL} aria-label="Locale code" />
            <div role="columnheader" className={HEAD_CELL}>
              Locale
            </div>
            <div role="columnheader" className={HEAD_CELL}>
              Added
            </div>
            <div role="columnheader" className={HEAD_CELL}>
              Changed
            </div>
          </div>
        </div>
        <div role="rowgroup">
          {plan.locales.map((summary) => (
            <div
              key={summary.locale}
              role="row"
              className={cn(LOCALE_GRID, 'border-border-hairline border-b last:border-b-0')}
            >
              <div role="cell" className="px-3 py-[7px] font-mono text-[11.5px] font-medium">
                {summary.locale}
              </div>
              <div role="cell" className="px-3 py-[7px] text-[12.5px]">
                {summary.localeName}
                {summary.isSource ? ' — source' : ''}{' '}
                {!summary.isSource || plan.sourceChange.changedKeys === 0 ? null : (
                  <span className="text-status-machine-foreground text-[11px]">
                    {/* The artboard's `54 locales will retranslate`. Only said
                        when the project's setting makes it true; with the
                        setting off the row states the half that still happens —
                        see the consequence sentence under the Import button. */}
                    {autoRetranslateOutdated
                      ? `${String(plan.sourceChange.retranslateLocaleCount)} locales will retranslate`
                      : `${String(plan.sourceChange.retranslateLocaleCount)} locales marked outdated`}
                  </span>
                )}
              </div>
              <div
                role="cell"
                className="text-status-reviewed-foreground px-3 py-[7px] text-[12.5px]"
              >
                {summary.added}
              </div>
              <div
                role="cell"
                className="text-status-machine-foreground px-3 py-[7px] text-[12.5px]"
              >
                {summary.changed}{' '}
                <span className="text-placeholder text-[11.5px]">
                  {/* `skipNote` only ever reports kept-reviewed skips, so a
                      locale skipped for any other reason would otherwise show a
                      count of nothing. Backlog: the plan needs a fuller note. */}
                  {summary.skipNote !== ''
                    ? summary.skipNote
                    : summary.skipped === 0
                      ? ''
                      : `${String(summary.skipped)} skipped`}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="border-border bg-card mb-4 overflow-hidden rounded-xl border">
        {shown.map((row, position) => (
          <div
            key={`${String(row.rowNumber)}:${row.locale}:${String(position)}`}
            className="border-border-hairline border-b last:border-b-0"
          >
            <div className="grid grid-cols-[84px_300px_1fr] items-baseline">
              <div className="px-3 py-2">
                <span
                  className={cn(
                    'rounded-full px-[7px] py-px text-[10px] font-bold tracking-[.4px] uppercase',
                    ROW_TYPE_CLASS[row.type],
                  )}
                >
                  {row.type}
                </span>
              </div>
              <div className="px-3 py-2 font-mono text-[12px] font-medium break-all">
                {row.keyName}
              </div>
              <div
                className={cn(
                  'border-border-hairline border-l px-3 py-2 text-[12.5px]',
                  row.type === 'skipped' ? 'text-placeholder' : 'text-foreground',
                )}
              >
                {/* dir="auto" so an Arabic value reads right-to-left inside a
                    left-to-right row, without this screen having to know which
                    of the project's locales are RTL. */}
                <span dir="auto">{rowValueText(row)}</span>
              </div>
            </div>
            {row.warning === undefined || row.warning === row.skipMessage ? null : (
              <div className="mt-0 mr-3 mb-2 ml-24 flex items-baseline gap-2 rounded-md border border-[#f0e2b8] bg-[#fcf6e4] px-2.5 py-[5px] text-[11.5px] text-[#8a5f00]">
                <span aria-hidden="true">⚠</span>
                <span>{row.warning}</span>
              </div>
            )}
          </div>
        ))}
        {remaining <= 0 ? null : (
          <div className="bg-muted text-placeholder px-3 py-2 text-[11.5px]">
            + {remaining} more {remaining === 1 ? 'row' : 'rows'}
            {warningsBeyond === 0 ? '' : `, including ${String(warningsBeyond)} with a warning`}
          </div>
        )}
      </div>
    </>
  );
}
