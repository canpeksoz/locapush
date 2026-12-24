import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createColumnHelper,
  rowSelectionFeature,
  tableFeatures,
  useTable,
  type RowSelectionState,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { coveragePercent, isRtlLocale, type LocaleCoverage } from '@locapush/shared';
import type { KeyRecord } from '@/lib/keys';
import { cn } from '@/lib/utils';
import { Dot, Kbd, Pill } from '@/ui';
import { attentionReason, cellDot, cellUiStatus } from '@/v2/data/keys';
import { CellEditorV2 } from './editors';
import { humanReason } from './translate/plan';
import { keyCountLabel, languageName } from './shared';

/**
 * The KeysSimple table: TanStack Table for row selection, TanStack Virtual for the rows (Cobalt is
 * 544 keys × 52 locales; only the rows in view are in the DOM), a sticky header, a 30px checkbox
 * column, zebra rows, hover and a selection tint. The keyboard walk is the old grid's: every cell
 * is a tab stop, arrows move, Enter edits, and inside the editor Tab saves and moves on.
 */

export type Density = 'compact' | 'comfortable';

export const ROW_PADDING: Record<Density, number> = { compact: 8, comfortable: 14 };

/** Measured rows grow with wrapped text; this is only the first guess. */
const ESTIMATED_ROW_HEIGHT = 56;
const OVERSCAN = 8;

const features = tableFeatures({ rowSelectionFeature });
const helper = createColumnHelper<typeof features, KeyRecord>();

export function tableTemplate(targetCount: number): string {
  return `30px minmax(180px,1.1fr) minmax(180px,1fr)${
    targetCount > 0 ? ` repeat(${String(targetCount)}, minmax(160px,1fr))` : ''
  }`;
}

export interface CellCommit {
  keyId: string;
  locale: string;
  text: string;
  state: KeyRecord;
}

export interface KeysTableProps {
  rows: readonly KeyRecord[];
  sourceLocale: string;
  targets: readonly string[];
  coverage: Record<string, LocaleCoverage>;
  density: Density;
  rowSelection: RowSelectionState;
  onRowSelectionChange: (
    updater: RowSelectionState | ((old: RowSelectionState) => RowSelectionState),
  ) => void;
  onCommit: (commit: CellCommit) => void;
  onOpenKey: (keyId: string) => void;
  onTranslateCell: (keyId: string, locale: string) => void;
  /** False for a viewer or a translator: no Translate link on an empty cell. */
  canEdit: boolean;
  /**
   * Whether this locale's cells open an editor (lane G): a translator writes their own locales
   * and never the source. Defaults to {@link KeysTableProps.canEdit} for every locale.
   */
  canEditLocale?: (locale: string) => boolean;
  totalKeys: number;
  /** Cells the last bulk translate filled (M4): a green dot until reviewed or navigated away. */
  isJustTranslated?: (keyId: string, locale: string) => boolean;
  /** Scroll this key's row into view (a `?key=` deep link); a new `nonce` asks again. */
  reveal?: KeyReveal | null;
}

export interface KeyReveal {
  keyId: string;
  nonce: number;
}

export function KeysTable({
  rows,
  sourceLocale,
  targets,
  coverage,
  density,
  rowSelection,
  onRowSelectionChange,
  onCommit,
  onOpenKey,
  onTranslateCell,
  canEdit,
  totalKeys,
  isJustTranslated,
  reveal = null,
  canEditLocale,
}: KeysTableProps) {
  const writable = useCallback(
    (locale: string) => (canEditLocale === undefined ? canEdit : canEditLocale(locale)),
    [canEdit, canEditLocale],
  );
  const data = useMemo(() => [...rows], [rows]);
  const editable = useMemo(() => [sourceLocale, ...targets], [sourceLocale, targets]);

  const columns = useMemo(
    () =>
      helper.columns([
        helper.display({ id: 'select', header: 'Select' }),
        helper.accessor('name', { id: 'key', header: 'Key' }),
        ...editable.map((locale) =>
          helper.accessor((row: KeyRecord) => row.translations[locale] ?? '', {
            id: `cell:${locale}`,
            header: locale,
          }),
        ),
      ]),
    [editable],
  );

  const table = useTable({
    features,
    columns,
    data,
    getRowId: (row) => row.id,
    state: { rowSelection },
    onRowSelectionChange,
  });

  const tableRows = table.getRowModel().rows;
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    getItemKey: (index) => tableRows[index]?.id ?? index,
    overscan: OVERSCAN,
  });
  const virtualItems = virtualizer.getVirtualItems();

  // One scroll per reveal: rows arriving later (a listener update) must not yank the view back.
  const revealed = useRef<number | null>(null);
  useEffect(() => {
    if (reveal === null || revealed.current === reveal.nonce) return;
    const index = tableRows.findIndex((row) => row.id === reveal.keyId);
    if (index === -1) return;
    revealed.current = reveal.nonce;
    virtualizer.scrollToIndex(index, { align: 'center' });
  }, [reveal, tableRows, virtualizer]);

  const [editing, setEditing] = useState<{ rowId: string; locale: string } | null>(null);
  const [pendingFocus, setPendingFocus] = useState<{ rowId: string; locale: string } | null>(null);

  // A cell the virtualiser has not painted yet cannot be focused: record the move, scroll the row
  // into range, and focus once it exists.
  useEffect(() => {
    if (pendingFocus === null) return;
    const node = scrollRef.current?.querySelector<HTMLElement>(
      // Key ids are dotted names and locale codes: nothing in them needs escaping in a quoted value.
      `[data-cell="${pendingFocus.rowId}::${pendingFocus.locale}"]`,
    );
    if (node === null || node === undefined) return;
    node.focus();
    setPendingFocus(null);
  }, [pendingFocus, virtualItems]);

  const step = useCallback(
    (rowId: string, locale: string, deltaLocale: number, deltaRow: number) => {
      if (tableRows.length === 0) return null;
      const rowIndex = tableRows.findIndex((entry) => entry.id === rowId);
      const localeIndex = editable.indexOf(locale);
      if (rowIndex === -1 || localeIndex === -1) return null;
      let nextLocale = localeIndex + deltaLocale;
      let nextRow = rowIndex + deltaRow;
      if (nextLocale >= editable.length) {
        nextLocale = 0;
        nextRow += 1;
      } else if (nextLocale < 0) {
        nextLocale = editable.length - 1;
        nextRow -= 1;
      }
      const wrapped = (nextRow + tableRows.length) % tableRows.length;
      const row = tableRows[wrapped];
      const nextLocaleCode = editable[nextLocale];
      if (row === undefined || nextLocaleCode === undefined) return null;
      return { rowId: row.id, locale: nextLocaleCode, rowIndex: wrapped };
    },
    [editable, tableRows],
  );

  const template = tableTemplate(targets.length);
  const padding = ROW_PADDING[density];

  return (
    <div className="border-border bg-card rounded-card flex min-h-0 flex-1 flex-col overflow-hidden border">
      <div
        ref={scrollRef}
        role="grid"
        aria-label="Translation keys"
        aria-rowcount={rows.length + 1}
        aria-colcount={editable.length + 2}
        className="min-h-[240px] flex-1 overflow-auto"
      >
        <div role="rowgroup" className="bg-card border-border sticky top-0 z-10 border-b">
          <div
            role="row"
            className="text-muted-foreground grid text-[12px] font-medium"
            style={{ gridTemplateColumns: template }}
          >
            <div role="columnheader" className="flex items-center pl-3">
              <input
                type="checkbox"
                checked={table.getIsAllRowsSelected()}
                ref={(node) => {
                  if (node !== null) {
                    node.indeterminate =
                      !table.getIsAllRowsSelected() && table.getIsSomeRowsSelected();
                  }
                }}
                onChange={() => {
                  table.toggleAllRowsSelected();
                }}
                aria-label="Select all keys shown"
                className="accent-primary size-[13px]"
              />
            </div>
            <div role="columnheader" className="px-3 py-2.5">
              Key
            </div>
            <div role="columnheader" className="px-3 py-2.5">
              {languageName(sourceLocale)}
            </div>
            {targets.map((locale) => {
              const localeCoverage = coverage[locale];
              return (
                <div key={locale} role="columnheader" className="px-3 py-2.5">
                  <span className="text-foreground">{languageName(locale)}</span>
                  {localeCoverage === undefined ? null : (
                    <span className="text-muted-foreground ml-1 tabular-nums">
                      {coveragePercent(localeCoverage)}%
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div
          role="rowgroup"
          className="relative"
          style={{ height: `${String(virtualizer.getTotalSize())}px` }}
        >
          {virtualItems.map((item) => {
            const tableRow = tableRows[item.index];
            if (tableRow === undefined) return null;
            const record = tableRow.original;
            const selected = tableRow.getIsSelected();
            const editingLocale = editing?.rowId === tableRow.id ? editing.locale : null;
            return (
              <div
                key={tableRow.id}
                role="row"
                aria-rowindex={item.index + 2}
                aria-selected={selected}
                data-index={item.index}
                data-key={record.name}
                ref={virtualizer.measureElement}
                className={cn(
                  'group/row border-border-hairline absolute top-0 left-0 grid w-full border-b',
                  selected
                    ? 'bg-primary-tint'
                    : item.index % 2 === 1
                      ? 'bg-zebra hover:bg-accent'
                      : 'bg-card hover:bg-accent',
                )}
                style={{
                  gridTemplateColumns: template,
                  transform: `translateY(${String(item.start)}px)`,
                }}
              >
                <div role="gridcell" className="pl-3" style={{ paddingTop: padding + 2 }}>
                  <input
                    type="checkbox"
                    checked={selected}
                    onChange={() => {
                      tableRow.toggleSelected();
                    }}
                    aria-label={`Select ${record.name}`}
                    className="accent-primary size-[13px]"
                  />
                </div>
                <div
                  role="gridcell"
                  className="min-w-0 px-3"
                  style={{ paddingTop: padding, paddingBottom: padding }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onOpenKey(record.id);
                    }}
                    aria-label={`Open ${record.name}`}
                    className="text-foreground hover:text-primary-ink focus-visible:ring-ring/40 rounded-[3px] text-left font-mono text-[12.5px] break-all outline-none focus-visible:ring-2"
                  >
                    <KeyName name={record.name} />
                  </button>
                  {record.deprecated === true ? (
                    <Pill className="mt-1 ml-0 h-[18px] text-[11px]">Deprecated</Pill>
                  ) : null}
                </div>
                {editable.map((locale) => (
                  <TableCell
                    key={locale}
                    record={record}
                    locale={locale}
                    sourceLocale={sourceLocale}
                    padding={padding}
                    canEdit={writable(locale)}
                    canTranslate={canEdit}
                    justTranslated={isJustTranslated?.(record.id, locale) ?? false}
                    editing={editingLocale === locale}
                    onStartEdit={() => {
                      setEditing({ rowId: tableRow.id, locale });
                    }}
                    onSave={(text) => {
                      setEditing(null);
                      setPendingFocus({ rowId: tableRow.id, locale });
                      onCommit({ keyId: record.id, locale, text, state: record });
                    }}
                    onCancel={() => {
                      setEditing(null);
                      setPendingFocus({ rowId: tableRow.id, locale });
                    }}
                    onAdvance={(text, direction) => {
                      onCommit({ keyId: record.id, locale, text, state: record });
                      // Tab walks to the next cell this person may write, skipping the rest.
                      let next = step(tableRow.id, locale, direction, 0);
                      for (
                        let hops = 0;
                        next !== null && !writable(next.locale) && hops < editable.length;
                        hops += 1
                      ) {
                        next = step(next.rowId, next.locale, direction, 0);
                      }
                      if (next === null || !writable(next.locale)) {
                        setEditing(null);
                        return;
                      }
                      virtualizer.scrollToIndex(next.rowIndex);
                      setEditing({ rowId: next.rowId, locale: next.locale });
                    }}
                    onNavigate={(deltaLocale, deltaRow) => {
                      const next = step(tableRow.id, locale, deltaLocale, deltaRow);
                      if (next === null) return;
                      virtualizer.scrollToIndex(next.rowIndex);
                      setPendingFocus({ rowId: next.rowId, locale: next.locale });
                    }}
                    onTranslate={() => {
                      onTranslateCell(record.id, locale);
                    }}
                  />
                ))}
              </div>
            );
          })}
        </div>
      </div>
      <footer className="border-border text-muted-foreground flex flex-wrap items-center gap-4 border-t px-4 py-2 text-[12px]">
        <span>{keyCountLabel(rows.length, totalKeys)}</span>
        <span className="flex-1" />
        <span className="inline-flex items-center gap-1.5">
          <Dot status="outdated" /> Source changed
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Dot status="attention" /> Needs you
        </span>
        <span className="hidden items-center gap-1 md:inline-flex">
          Press <Kbd>?</Kbd> for shortcuts
        </span>
      </footer>
    </div>
  );
}

/** `auth.keep_it.body`: the namespace path quiet, the leaf in full ink, as KeysSimple draws it. */
function KeyName({ name }: { name: string }) {
  const cut = name.lastIndexOf('.');
  if (cut === -1) return <>{name}</>;
  return (
    <>
      <span className="text-muted-foreground">{name.slice(0, cut + 1)}</span>
      {name.slice(cut + 1)}
    </>
  );
}

function TableCell({
  record,
  locale,
  sourceLocale,
  padding,
  canEdit,
  canTranslate,
  justTranslated,
  editing,
  onStartEdit,
  onSave,
  onCancel,
  onAdvance,
  onNavigate,
  onTranslate,
}: {
  record: KeyRecord;
  locale: string;
  sourceLocale: string;
  padding: number;
  canEdit: boolean;
  canTranslate: boolean;
  justTranslated: boolean;
  editing: boolean;
  onStartEdit: () => void;
  onSave: (text: string) => void;
  onCancel: () => void;
  onAdvance: (text: string, direction: 1 | -1) => void;
  onNavigate: (deltaLocale: number, deltaRow: number) => void;
  onTranslate: () => void;
}) {
  const text = record.translations[locale] ?? '';
  const status = cellUiStatus(record, locale, sourceLocale);
  const dot = cellDot(status);
  const rtl = isRtlLocale(locale);
  const address = `${record.id}::${locale}`;

  if (editing) {
    return (
      <div role="gridcell" data-cell={address} className="p-1">
        <CellEditorV2
          value={text}
          locale={locale}
          sourceText={record.translations[sourceLocale] ?? ''}
          type={record.type}
          onSave={onSave}
          onCancel={onCancel}
          onAdvance={onAdvance}
        />
      </div>
    );
  }

  // The worker's stored reason is written for developers ("no engine in google > deepl can …"),
  // so the tooltip shows it in product words, as the Needs attention list does (Item 4 follow-up).
  const stored = status === 'attention' ? attentionReason(record, locale) : null;
  const reason =
    stored === null
      ? null
      : humanReason(record.mtFailed?.[locale] !== undefined ? 'failed' : 'no-engine', stored);
  const isSource = locale === sourceLocale;
  const label = `${languageName(locale)}: ${text === '' ? 'not translated' : text}`;

  return (
    <div
      role="gridcell"
      data-cell={address}
      data-status={status}
      tabIndex={0}
      aria-label={
        dot === null
          ? justTranslated
            ? `${label}. Just translated`
            : label
          : `${label}. ${dot === 'source-changed' ? 'Source changed' : 'Needs attention'}`
      }
      data-just-translated={justTranslated ? 'true' : undefined}
      dir={rtl ? 'rtl' : 'ltr'}
      onDoubleClick={canEdit ? onStartEdit : undefined}
      onClick={(event) => {
        // A click on the cell's own text edits; a click on its Translate link does not.
        if (!canEdit || (event.target as HTMLElement).closest('button') !== null) return;
        onStartEdit();
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if ((event.key === 'Enter' || event.key === ' ') && canEdit) {
          event.preventDefault();
          onStartEdit();
          return;
        }
        const moves: Record<string, [number, number]> = {
          ArrowRight: [1, 0],
          ArrowLeft: [-1, 0],
          ArrowDown: [0, 1],
          ArrowUp: [0, -1],
        };
        const move = moves[event.key];
        if (move === undefined) return;
        event.preventDefault();
        onNavigate(move[0], move[1]);
      }}
      title={reason ?? undefined}
      className={cn(
        'group/cell focus-visible:ring-ring/40 relative flex min-w-0 items-start gap-1.5 px-3 text-[13px] leading-[1.45] outline-none focus-visible:ring-2 focus-visible:ring-inset',
        canEdit && 'cursor-text',
        isSource ? 'text-muted-foreground' : 'text-foreground',
        rtl && 'text-right',
      )}
      style={{ paddingTop: padding, paddingBottom: padding }}
    >
      {dot === null && justTranslated ? (
        <Dot tone="success" className="mt-[7px]" data-dot="just-translated" />
      ) : null}
      {dot === null ? null : (
        <Dot
          status={dot === 'source-changed' ? 'outdated' : 'attention'}
          className="mt-[7px]"
          data-dot={dot}
        />
      )}
      {text === '' ? (
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {status === 'attention' ? (
            <span className="text-destructive">Needs attention</span>
          ) : (
            <span className="text-faint" aria-hidden="true">
              —
            </span>
          )}
          {canTranslate && !isSource ? (
            <button
              type="button"
              onClick={onTranslate}
              className={cn(
                'text-primary-ink focus-visible:ring-ring/40 rounded-[3px] text-[12px] font-medium outline-none hover:underline focus-visible:ring-2',
                // Hover-only on a pointer; a keyboard reaches it by focus, which reveals it.
                'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100',
              )}
            >
              Translate
            </button>
          ) : null}
        </span>
      ) : (
        <span
          className={cn(
            'min-w-0 flex-1 break-words whitespace-pre-wrap',
            justTranslated && dot === null && 'bg-success-tint rounded-[3px]',
          )}
        >
          {text}
        </span>
      )}
    </div>
  );
}
