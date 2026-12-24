import { useState, type ReactNode } from 'react';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { KeyFilters } from '@/routes/keys/filtering';
import {
  DEFAULT_EXPORT_FORMAT,
  EXPORT_FORMATS,
  downloadBlob,
  translationTemplate,
  exportColumnLocales,
  exportFileName,
  exportableKeys,
  exportTranslations,
  formatInfo,
  localeCodeList,
  localeNameList,
  orderLocales,
  templateFileName,
  type ExportFormat,
} from '@/lib/export';
import type { KeyRecord } from '@/lib/keys';
import { cn } from '@/lib/utils';

/** The design draws two scopes and nothing between them. */
type ExportScope = 'view' | 'project';

/** The caption above each group, as `2d` sets Format and Scope. */
const CAPTION_CLASS =
  'text-subtle-foreground mb-1.5 block text-[10.5px] font-semibold tracking-[.5px] uppercase';

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
}

/**
 * What the current view is narrowed by, in the design's words — `outdated filter`.
 *
 * Every active facet is named, not just the status chip, because the scope card
 * is the only place this dialog can tell someone that the file they are about to
 * download is 17 keys rather than 1,284 *for a reason*. An unnamed narrowing is
 * how a translator ends up with a third of the project and no idea why.
 */
export function describeFilters(filters: KeyFilters): string | null {
  const parts: string[] = [];
  if (filters.status !== 'all') parts.push(`${filters.status} filter`);
  const search = filters.search.trim();
  if (search !== '') parts.push(`search “${search}”`);
  if (filters.tag !== null) parts.push(`tag ${filters.tag}`);
  if (filters.namespace !== null) parts.push(`namespace ${filters.namespace}`);
  // Named like every other facet, and for the sentence above: an export taken
  // with this on holds ONLY the keys machine translation could not route, which
  // is a very small and very unrepresentative slice of a project to hand to a
  // translator without saying so.
  if (filters.unroutable) parts.push('needs attention filter');
  if (filters.unrenderable) parts.push("won't render filter");
  return parts.length === 0 ? null : parts.join(' · ');
}

/**
 * The export dialog of `2d`: four formats, two scopes, two columns, one template
 * link.
 *
 * Every number on the two scope cards is counted off the props this dialog was
 * handed — the rows the grid is showing and the keys the project has loaded — so
 * the choice is made against the real file. `17 keys` that turned out to be 1,284
 * would be worse than no number at all, and it is the only thing distinguishing
 * the two scopes for someone who has just filtered the grid.
 *
 * The dialog holds no format logic and no writer: it picks the arguments and
 * `lib/export` produces the bytes. That is what keeps the four formats testable
 * on their content rather than through this component.
 */
export function ExportDialog({
  open,
  onOpenChange,
  projectName,
  sourceLocale,
  filters,
  viewKeys,
  viewLocales,
  projectKeys,
  projectLocales,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectName: string;
  sourceLocale: string;
  /** What the grid is filtered by, for the `Current view` card's own words. */
  filters: KeyFilters;
  /** The rows on screen — the filtered set, not every loaded key. */
  viewKeys: readonly KeyRecord[];
  /** The target locales with a column on screen; the source column is implied. */
  viewLocales: readonly string[];
  projectKeys: readonly KeyRecord[];
  /** Every target locale of the project, as the project document stores them. */
  projectLocales: readonly string[];
}) {
  const [format, setFormat] = useState<ExportFormat>(DEFAULT_EXPORT_FORMAT);
  const [scope, setScope] = useState<ExportScope>('view');
  const [includeDescription, setIncludeDescription] = useState(true);
  const [includeStatus, setIncludeStatus] = useState(true);
  // Item 3: off by default, and only offered when the project holds a deprecated key at all.
  const [includeDeprecated, setIncludeDeprecated] = useState(false);
  const [busy, setBusy] = useState<'export' | 'template' | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Both scopes put the source column first, and `Whole project` puts the rest in
  // registry order: a project stores its locales in the order they were added,
  // which would otherwise scatter the columns of the same file differently every
  // time a locale is added.
  const viewColumns = exportColumnLocales(sourceLocale, viewLocales);
  const projectColumns = exportColumnLocales(sourceLocale, orderLocales(projectLocales));

  const columns = scope === 'view' ? viewColumns : projectColumns;
  // The cards count what the file will hold, so the deprecated choice moves both numbers.
  const viewExported = exportableKeys(viewKeys, includeDeprecated);
  const projectExported = exportableKeys(projectKeys, includeDeprecated);
  const keys = scope === 'view' ? viewExported : projectExported;
  const deprecatedCount = projectKeys.length - exportableKeys(projectKeys, false).length;
  const narrowing = describeFilters(filters);

  /**
   * Run one of the two downloads.
   *
   * The dialog stays open afterwards and says what it saved. A download leaves
   * nothing behind in the page — no toast, no row, no navigation — so a closed
   * dialog is indistinguishable from a click that did nothing, and someone who
   * cannot see the browser's download shelf has no way to tell.
   */
  const deliver = (kind: 'export' | 'template') => {
    setBusy(kind);
    setSaved(null);
    setError(null);
    const fileName =
      kind === 'export'
        ? exportFileName(projectName, format)
        : templateFileName(projectName, format);
    const blob =
      kind === 'export'
        ? exportTranslations(format, {
            keys,
            sourceLocale,
            locales: columns,
            includeDescription,
            includeStatus,
            includeDeprecated,
            projectName,
          })
        : translationTemplate(format, { sourceLocale, locales: columns, includeDescription });
    blob.then(
      (file) => {
        downloadBlob(file, fileName);
        setBusy(null);
        setSaved(fileName);
      },
      (cause: unknown) => {
        setBusy(null);
        // XLSX and the two zips are built by a dynamically imported library, so
        // this catches a failed chunk load as well as a writer throwing.
        setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Export translations</DialogTitle>
        </DialogHeader>

        <DialogBody>
          <fieldset>
            <legend className={CAPTION_CLASS}>Format</legend>
            <div className="grid grid-cols-2 gap-1.5">
              {EXPORT_FORMATS.map((info) => (
                <OptionCard
                  key={info.format}
                  name="export-format"
                  selected={format === info.format}
                  onSelect={() => {
                    setFormat(info.format);
                    setSaved(null);
                  }}
                >
                  <span>
                    <span className="block text-[12.5px] font-semibold">{info.label}</span>
                    <span className="text-faint block text-[11px]">{info.description}</span>
                  </span>
                </OptionCard>
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend className={CAPTION_CLASS}>Scope</legend>
            <div className="flex flex-col gap-1.5">
              <OptionCard
                name="export-scope"
                selected={scope === 'view'}
                onSelect={() => {
                  setScope('view');
                  setSaved(null);
                }}
                title={localeNameList(viewColumns)}
              >
                <span className="text-[12.5px]">
                  <b className="font-semibold">Current view</b>
                  {' — '}
                  {narrowing === null ? '' : `${narrowing} · `}
                  {localeCodeList(viewColumns)} {'·'} {plural(viewExported.length, 'key', 'keys')}
                </span>
              </OptionCard>
              <OptionCard
                name="export-scope"
                selected={scope === 'project'}
                onSelect={() => {
                  setScope('project');
                  setSaved(null);
                }}
                title={localeNameList(projectColumns)}
              >
                <span className="text-[12.5px]">
                  <b className="font-semibold">Whole project</b>
                  {' — '}
                  {plural(projectExported.length, 'key', 'keys')} {'·'} all{' '}
                  {/* Targets, not columns: `55 locales` means the same thing here as it
                      does on the project card and in Settings — see the conflict
                      report's C5. The source column is in the file either way, and the
                      title attribute spells out every column by name. */}
                  {plural(projectLocales.length, 'locale', 'locales')}
                </span>
              </OptionCard>
            </div>
          </fieldset>

          <div className="flex gap-[18px]">
            <ColumnToggle
              label="Description column"
              checked={includeDescription}
              onChange={(next) => {
                setIncludeDescription(next);
                setSaved(null);
              }}
            />
            <ColumnToggle
              label="Status column"
              checked={includeStatus}
              onChange={(next) => {
                setIncludeStatus(next);
                setSaved(null);
              }}
            />
            {deprecatedCount === 0 ? null : (
              <ColumnToggle
                label="Include deprecated"
                checked={includeDeprecated}
                onChange={(next) => {
                  setIncludeDeprecated(next);
                  setSaved(null);
                }}
              />
            )}
          </div>

          {/* Mounted whether or not it has anything to say: a live region that
              appears together with its text is not reliably announced. */}
          <div role="status" className="empty:hidden">
            {saved === null ? null : (
              <p className="text-muted-foreground text-[12px]">Saved {saved} to your downloads.</p>
            )}
          </div>
          {error === null ? null : (
            <p role="alert" className="text-destructive text-[12px]">
              That export did not finish: {error}
            </p>
          )}
        </DialogBody>

        <DialogFooter>
          {/* A button, not a link: it produces a file rather than going anywhere,
              and the design's anchor would need a href it does not have. */}
          <button
            type="button"
            onClick={() => {
              deliver('template');
            }}
            disabled={busy !== null}
            className="text-primary-ink cursor-pointer rounded-md text-[12px] font-medium underline-offset-4 hover:underline disabled:opacity-50"
          >
            {busy === 'template' ? 'Preparing template…' : 'Download template'}
          </button>
          <div className="flex-1" />
          <button
            type="button"
            onClick={() => {
              onOpenChange(false);
            }}
            className="border-input bg-card text-foreground hover:bg-accent cursor-pointer rounded-md border px-3.5 py-1.5 text-[12.5px] font-medium"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              deliver('export');
            }}
            disabled={busy !== null}
            aria-busy={busy === 'export'}
            className="bg-primary hover:bg-primary-hover text-primary-foreground cursor-pointer rounded-md px-3.5 py-1.5 text-[12.5px] font-semibold disabled:opacity-50"
          >
            {busy === 'export' ? 'Exporting…' : `Export ${formatInfo(format).label}`}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * One card of a radio group.
 *
 * The radio is a real `<input type="radio">` inside the `<label>`, so the whole
 * card is a click target, the group is arrow-navigable, and the card's text is
 * the control's accessible name — none of which a styled `<div>` with an
 * `aria-checked` would have given for free.
 */
function OptionCard({
  name,
  selected,
  onSelect,
  title,
  children,
}: {
  name: string;
  selected: boolean;
  onSelect: () => void;
  title?: string;
  children: ReactNode;
}) {
  return (
    <label
      title={title}
      className={cn(
        // The border keeps its 1.5px on both states; the design's 1px unselected
        // card would move every other card by half a pixel on each click.
        'flex cursor-pointer items-center gap-[9px] rounded-[7px] border-[1.5px] px-[11px] py-2',
        selected ? 'border-primary bg-row-selected' : 'border-border',
      )}
    >
      <input
        type="radio"
        name={name}
        checked={selected}
        onChange={onSelect}
        className="accent-primary focus-visible:ring-primary/40 size-[14px] shrink-0 focus-visible:ring-2"
      />
      {children}
    </label>
  );
}

function ColumnToggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-[7px] text-[12.5px]">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
        className="accent-primary focus-visible:ring-primary/40 size-[13px] focus-visible:ring-2"
      />
      {label}
    </label>
  );
}
