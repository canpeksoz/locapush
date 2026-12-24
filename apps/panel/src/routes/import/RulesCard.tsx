import type { ImportConflictRule, ImportedStatus } from '@locapush/shared';
import { cn } from '@/lib/utils';

/**
 * The three conflict rules, in the artboard's order, each with the sentence
 * that says what it does.
 *
 * `Keep reviewed`'s line is quoted from the design (conflict report B3). The
 * other two were drafted here against what `applyImport` actually does and then
 * approved by the product owner on 2026-09-10, who rewrote `Fill empty only`'s:
 * "Everything already translated is kept" is his line for the same fact the
 * draft spelled out as machine, outdated and reviewed — the rule skips anything
 * whose status is not `empty`, not only reviewed ones.
 */
const CONFLICT_RULES: readonly { value: ImportConflictRule; label: string; note: string }[] = [
  {
    value: 'file_wins',
    label: 'File wins',
    note: 'Every mapped cell in the file is written, including over reviewed translations.',
  },
  {
    value: 'keep_reviewed',
    label: 'Keep reviewed',
    note: 'Reviewed translations are kept; machine and empty are overwritten.',
  },
  {
    value: 'fill_empty_only',
    label: 'Fill empty only',
    note: 'Only empty cells are filled. Everything already translated is kept.',
  },
];

/** Both imported statuses, with the artboard's dot colour for each. */
const IMPORTED_STATUSES: readonly {
  value: ImportedStatus;
  label: string;
  note: string;
  dot: string;
}[] = [
  {
    value: 'reviewed',
    label: 'Reviewed',
    note: 'These files came from human translators.',
    dot: 'bg-[#2e9e5b]',
  },
  {
    value: 'machine',
    label: 'Auto translated',
    note: 'Imported strings still need a reviewer to read them.',
    dot: 'bg-status-machine-dot',
  },
];

const CAPTION = 'mb-1.5 block text-[11px] font-semibold text-subtle-foreground';

const NOTE = 'mt-[5px] text-[11px] text-faint';

/**
 * Step 2: the two decisions an import makes before it is previewed.
 *
 * Both defaults are the design's (B3) and neither is inferred from the file: a
 * file whose columns look reviewed is still just a file, and the person who
 * received it is the only one who knows whether a human wrote it.
 */
export function RulesCard({
  conflictRule,
  importedStatus,
  onConflictRule,
  onImportedStatus,
}: {
  conflictRule: ImportConflictRule;
  importedStatus: ImportedStatus;
  onConflictRule: (rule: ImportConflictRule) => void;
  onImportedStatus: (status: ImportedStatus) => void;
}) {
  const status = IMPORTED_STATUSES.find((entry) => entry.value === importedStatus);

  return (
    <div className="border-border bg-card mb-5 flex flex-wrap items-start gap-8 rounded-xl border px-4 py-3.5">
      <fieldset>
        <legend className={CAPTION}>When a translation already exists</legend>
        {/* Real radios inside their labels, as the export dialog's cards are:
            the group is then arrow-navigable and each segment's own text is its
            accessible name, neither of which a styled div would give. */}
        <div className="border-input inline-flex overflow-hidden rounded-md border">
          {CONFLICT_RULES.map((rule) => (
            <label
              key={rule.value}
              className={cn(
                'cursor-pointer border-l border-l-[#e9e9ec] px-3 py-[5px] text-[12px] first:border-l-0',
                rule.value === conflictRule
                  ? 'bg-primary font-semibold text-white'
                  : 'text-subtle-foreground hover:bg-accent',
              )}
            >
              <input
                type="radio"
                name="import-conflict-rule"
                className="sr-only"
                checked={rule.value === conflictRule}
                onChange={() => {
                  onConflictRule(rule.value);
                }}
              />
              {rule.label}
            </label>
          ))}
        </div>
        <p className={NOTE}>{CONFLICT_RULES.find((rule) => rule.value === conflictRule)?.note}</p>
      </fieldset>

      <div>
        <label className={CAPTION} htmlFor="import-status">
          Status for imported translations
        </label>
        <span className="border-input bg-card inline-flex items-center gap-2 rounded-md border px-2 py-[3px]">
          <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-full', status?.dot)} />
          <select
            id="import-status"
            value={importedStatus}
            onChange={(event) => {
              onImportedStatus(event.target.value === 'machine' ? 'machine' : 'reviewed');
            }}
            className="cursor-pointer bg-transparent text-[12px] outline-none"
          >
            {IMPORTED_STATUSES.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </select>
        </span>
        <p className={NOTE}>{status?.note}</p>
      </div>
    </div>
  );
}
