import { isRtlLocale, type TranslationStatus } from '@locapush/shared';
import { Pill } from '@/components/ui/pill';
import { StatusChip } from '@/components/ui/status-chip';
import { CellEditor, type EditorAdvance } from '@/routes/keys/CellEditor';
import type { KeyRecord } from '@/lib/keys';
import { cn } from '@/lib/utils';

/**
 * The design's em-dash placeholder. It is the one grey in the palette with no
 * token behind it, because it labels an absence rather than text — see the
 * token list in `docs/design-conflict-report.md` B14.
 */
const EMPTY_TEXT_COLOR = 'text-[#C2C2C8]';

export interface CellAddress {
  rowId: string;
  locale: string;
}

export function KeysGridRow({
  row,
  sourceLocale,
  targets,
  selected,
  onToggleSelected,
  opened,
  onOpen,
  paddingPx,
  editing,
  onStartEdit,
  onSave,
  onCancel,
  onAdvance,
  onNavigate,
}: {
  row: KeyRecord;
  sourceLocale: string;
  targets: readonly string[];
  selected: boolean;
  onToggleSelected: () => void;
  /** True while the drawer is showing this key. */
  opened: boolean;
  onOpen: () => void;
  paddingPx: number;
  /** The locale being edited on THIS row, or null. */
  editing: string | null;
  onStartEdit: (locale: string) => void;
  onSave: (locale: string, text: string) => void;
  onCancel: () => void;
  onAdvance: (locale: string, text: string, direction: EditorAdvance) => void;
  onNavigate: (locale: string, deltaLocale: number, deltaRow: number) => void;
}) {
  const padding = `${String(paddingPx)}px`;

  return (
    <>
      <div role="gridcell" className="pl-4" style={{ paddingTop: padding }}>
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggleSelected}
          aria-label={`Select ${row.name}`}
          className="accent-primary focus-visible:ring-primary/40 size-[13px] focus-visible:ring-2"
        />
      </div>

      <div
        role="gridcell"
        // Sticky so the key name survives a horizontal scroll; `bg-inherit`
        // rather than a colour of its own, because the row already decides
        // whether it is white, selected or outdated.
        className="sticky left-0 z-[1] bg-inherit px-3"
        style={{ paddingTop: padding, paddingBottom: padding }}
      >
        {/* The key cell is what opens the drawer, so it is a real button: the
            design's affordance is a click on the name, and a click target that
            the keyboard cannot reach would put the drawer out of reach with it. */}
        <button
          type="button"
          onClick={onOpen}
          aria-expanded={opened}
          className={cn(
            'hover:text-primary-ink cursor-pointer text-left font-mono text-[12.5px] font-medium break-all text-[#2b2b31] focus-visible:underline focus-visible:outline-none',
            opened && 'text-primary-ink',
          )}
        >
          {row.name}
        </button>
        <div className="mt-[3px] flex items-center gap-1.5">
          {row.description === '' ? null : (
            <span className="text-faint text-[11.5px]">{row.description}</span>
          )}
          {row.tags.map((tag) => (
            <Pill key={tag} className="text-muted-foreground px-1.5 py-0 text-[10px]">
              {tag}
            </Pill>
          ))}
        </div>
      </div>

      <TranslationCell
        rowId={row.id}
        locale={sourceLocale}
        text={row.translations[sourceLocale] ?? ''}
        status="source"
        paddingPx={paddingPx}
        editing={editing === sourceLocale}
        onStartEdit={onStartEdit}
        onSave={onSave}
        onCancel={onCancel}
        onAdvance={onAdvance}
        onNavigate={onNavigate}
      />

      {targets.map((locale) => (
        <TranslationCell
          key={locale}
          rowId={row.id}
          locale={locale}
          text={row.translations[locale] ?? ''}
          status={row.status[locale] ?? 'empty'}
          paddingPx={paddingPx}
          editing={editing === locale}
          onStartEdit={onStartEdit}
          onSave={onSave}
          onCancel={onCancel}
          onAdvance={onAdvance}
          onNavigate={onNavigate}
        />
      ))}
    </>
  );
}

function TranslationCell({
  rowId,
  locale,
  text,
  status,
  paddingPx,
  editing,
  onStartEdit,
  onSave,
  onCancel,
  onAdvance,
  onNavigate,
}: {
  rowId: string;
  locale: string;
  text: string;
  status: TranslationStatus;
  paddingPx: number;
  editing: boolean;
  onStartEdit: (locale: string) => void;
  onSave: (locale: string, text: string) => void;
  onCancel: () => void;
  onAdvance: (locale: string, text: string, direction: EditorAdvance) => void;
  onNavigate: (locale: string, deltaLocale: number, deltaRow: number) => void;
}) {
  const rtl = isRtlLocale(locale);
  const padding = `${String(paddingPx)}px`;

  if (editing) {
    return (
      <div
        role="gridcell"
        data-cell={`${rowId}::${locale}`}
        className="border-border-hairline border-l p-[3px]"
      >
        <CellEditor
          value={text}
          rtl={rtl}
          onSave={(next) => {
            onSave(locale, next);
          }}
          onCancel={onCancel}
          onAdvance={(next, direction) => {
            onAdvance(locale, next, direction);
          }}
        />
      </div>
    );
  }

  return (
    <div
      role="gridcell"
      data-cell={`${rowId}::${locale}`}
      // Every editable cell is in the tab order, so `⇥ next cell` is literally
      // true rather than a shortcut the grid has to emulate.
      tabIndex={0}
      dir={rtl ? 'rtl' : 'ltr'}
      onClick={() => {
        onStartEdit(locale);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onStartEdit(locale);
          return;
        }
        // Reading order, not visual order: in an RTL cell the arrow keys still
        // move between COLUMNS the way the columns are laid out.
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          onNavigate(locale, 1, 0);
          return;
        }
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          onNavigate(locale, -1, 0);
          return;
        }
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          onNavigate(locale, 0, 1);
          return;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          onNavigate(locale, 0, -1);
        }
      }}
      className={cn(
        'border-border-hairline focus-visible:border-primary focus-visible:ring-primary/15 flex cursor-text items-start justify-between gap-2 border-l px-3 hover:bg-[#f8f9fd] focus-visible:ring-[3px] focus-visible:outline-none',
        rtl && 'text-right',
      )}
      style={{ paddingTop: padding, paddingBottom: padding }}
    >
      {text === '' ? (
        <span className={cn('flex-1 text-[13px] leading-[1.45]', EMPTY_TEXT_COLOR)}>—</span>
      ) : (
        <span
          className={cn('flex-1 text-[13px] leading-[1.45]', rtl && 'font-arabic leading-[1.5]')}
        >
          {text}
        </span>
      )}
      <StatusChip status={status} className="mt-0.5 shrink-0" />
    </div>
  );
}
