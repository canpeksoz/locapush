import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  createColumnHelper,
  rowSelectionFeature,
  tableFeatures,
  useTable,
  type RowSelectionState,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  coverageBreakdownLabel,
  coveragePercent,
  resolveLocale,
  isRtlLocale,
  type LocaleCoverage,
} from '@locapush/shared';
import { KeysGridRow } from '@/routes/keys/KeysGridRow';
import type { EditorAdvance } from '@/routes/keys/CellEditor';
import { keyRollupStatus, type RollupScope } from '@/routes/keys/filtering';
import {
  ESTIMATED_ROW_HEIGHT_PX,
  ROW_OVERSCAN,
  ROW_PADDING_PX,
  gridTemplateColumns,
  type Density,
} from '@/routes/keys/layout';
import type { KeyRecord } from '@/lib/keys';
import { cn } from '@/lib/utils';

/**
 * Row selection is the only piece of table state the grid keeps; sorting is
 * fixed (the query is ordered by name) and filtering happens before the data
 * reaches the table, because the grid's filters are not per-column predicates —
 * the status filter is a rollup across several columns at once, and the search
 * spans the key, its description and every visible locale.
 */
const features = tableFeatures({ rowSelectionFeature });
const helper = createColumnHelper<typeof features, KeyRecord>();

/** Column ids double as the cell addresses the keyboard navigation walks. */
const SELECT_COLUMN = 'select';
const KEY_COLUMN = 'key';
function cellColumnId(locale: string): string {
  return `cell:${locale}`;
}

export interface CellCommit {
  keyId: string;
  locale: string;
  text: string;
  state: KeyRecord;
}

export function KeysGrid({
  rows,
  totalKeys,
  sourceLocale,
  targets,
  coverage,
  density,
  onCommit,
  rowSelection,
  onRowSelectionChange,
  openKeyId,
  onOpenKey,
  newKeyRow,
}: {
  rows: readonly KeyRecord[];
  /** Every key of the project, so the footer can say `N shown · M total`. */
  totalKeys: number;
  sourceLocale: string;
  targets: readonly string[];
  coverage: Record<string, LocaleCoverage>;
  density: Density;
  onCommit: (commit: CellCommit) => void;
  /**
   * Selection is owned by the screen, not by the table.
   *
   * The bulk bar sits between the toolbar and the grid and its actions write to
   * Firestore, so the selection has to be readable above this component. The
   * table still drives it — `toggleAllRowsSelected` covers exactly the rows the
   * grid was handed, which are the FILTERED rows, and that is what makes
   * select-all mean "everything I can see".
   */
  rowSelection: RowSelectionState;
  onRowSelectionChange: (
    updater: RowSelectionState | ((old: RowSelectionState) => RowSelectionState),
  ) => void;
  /** The key the drawer is showing, or null. */
  openKeyId: string | null;
  onOpenKey: (keyId: string) => void;
  /** The new-key row, rendered under the column header as `2b` has it. */
  newKeyRow?: ReactNode;
}) {
  const data = useMemo(() => [...rows], [rows]);
  const editableLocales = useMemo(() => [sourceLocale, ...targets], [sourceLocale, targets]);

  const columns = useMemo(
    () =>
      helper.columns([
        helper.display({ id: SELECT_COLUMN, header: 'Select' }),
        helper.accessor('name', { id: KEY_COLUMN, header: 'Key' }),
        ...editableLocales.map((locale) =>
          helper.accessor((row: KeyRecord) => row.translations[locale] ?? '', {
            id: cellColumnId(locale),
            header: locale,
          }),
        ),
      ]),
    [editableLocales],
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
    estimateSize: () => ESTIMATED_ROW_HEIGHT_PX,
    getItemKey: (index) => tableRows[index]?.id ?? index,
    overscan: ROW_OVERSCAN,
  });

  const [editing, setEditing] = useState<{ rowId: string; locale: string } | null>(null);
  const [pendingFocus, setPendingFocus] = useState<{ rowId: string; locale: string } | null>(null);

  // A cell the virtualiser has not painted yet cannot be focused, so the move is
  // recorded, the row scrolled into range, and the focus applied once the row
  // exists. This runs on every render while a move is pending and clears itself
  // the moment it lands.
  const virtualItems = virtualizer.getVirtualItems();
  useEffect(() => {
    if (pendingFocus === null) return;
    const selector = `[data-cell="${pendingFocus.rowId}::${pendingFocus.locale}"]`;
    const node = scrollRef.current?.querySelector<HTMLElement>(selector);
    if (node === null || node === undefined) return;
    node.focus();
    setPendingFocus(null);
  }, [pendingFocus, virtualItems]);

  const step = useCallback(
    (
      rowId: string,
      locale: string,
      deltaLocale: number,
      deltaRow: number,
    ): { rowId: string; locale: string; rowIndex: number } | null => {
      if (tableRows.length === 0) return null;
      const rowIndex = tableRows.findIndex((entry) => entry.id === rowId);
      const localeIndex = editableLocales.indexOf(locale);
      if (rowIndex === -1 || localeIndex === -1) return null;

      let nextLocaleIndex = localeIndex + deltaLocale;
      let nextRowIndex = rowIndex + deltaRow;
      // Walking off the end of a row continues on the next one, and off the end
      // of the grid wraps — the design's `⇥ next cell` never dead-ends.
      if (nextLocaleIndex >= editableLocales.length) {
        nextLocaleIndex = 0;
        nextRowIndex += 1;
      } else if (nextLocaleIndex < 0) {
        nextLocaleIndex = editableLocales.length - 1;
        nextRowIndex -= 1;
      }
      const wrappedRow = (nextRowIndex + tableRows.length) % tableRows.length;
      const nextRow = tableRows[wrappedRow];
      const nextLocale = editableLocales[nextLocaleIndex];
      if (nextRow === undefined || nextLocale === undefined) return null;
      return { rowId: nextRow.id, locale: nextLocale, rowIndex: wrappedRow };
    },
    [editableLocales, tableRows],
  );

  const scope: RollupScope = { sourceLocale, visibleLocales: targets };
  const paddingPx = ROW_PADDING_PX[density];
  const template = gridTemplateColumns(targets.length);
  const headers = table.getHeaderGroups()[0]?.headers ?? [];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        role="grid"
        aria-label="Translation keys"
        aria-rowcount={rows.length + 1}
        className="min-h-[240px] flex-1 overflow-auto"
      >
        <div role="rowgroup" className="bg-muted border-border-rule sticky top-0 z-10 border-b">
          <div
            role="row"
            className="text-subtle-foreground grid text-[10.5px] font-semibold tracking-[.5px] uppercase"
            style={{ gridTemplateColumns: template }}
          >
            {headers.map((header) => (
              <GridColumnHeader
                key={header.id}
                columnId={header.column.id}
                sourceLocale={sourceLocale}
                coverage={coverage}
                allSelected={table.getIsAllRowsSelected()}
                someSelected={table.getIsSomeRowsSelected()}
                onToggleAll={() => {
                  table.toggleAllRowsSelected();
                }}
              />
            ))}
          </div>
        </div>

        {newKeyRow}

        <div
          role="rowgroup"
          className="relative"
          style={{ height: `${String(virtualizer.getTotalSize())}px` }}
        >
          {virtualItems.map((item) => {
            const tableRow = tableRows[item.index];
            if (tableRow === undefined) return null;
            const record = tableRow.original;
            const rollup = keyRollupStatus(record, scope);
            const isSelected = tableRow.getIsSelected();
            return (
              <div
                key={tableRow.id}
                role="row"
                aria-rowindex={item.index + 2}
                data-index={item.index}
                data-status={rollup}
                ref={virtualizer.measureElement}
                className={cn(
                  'border-border-hairline absolute top-0 left-0 grid w-full items-stretch border-b',
                  isSelected
                    ? 'bg-row-selected'
                    : rollup === 'outdated'
                      ? 'bg-status-outdated'
                      : 'bg-card',
                )}
                style={{
                  gridTemplateColumns: template,
                  transform: `translateY(${String(item.start)}px)`,
                }}
              >
                <KeysGridRow
                  row={record}
                  sourceLocale={sourceLocale}
                  targets={targets}
                  selected={isSelected}
                  onToggleSelected={() => {
                    tableRow.toggleSelected();
                  }}
                  opened={openKeyId === record.id}
                  onOpen={() => {
                    onOpenKey(record.id);
                  }}
                  paddingPx={paddingPx}
                  editing={editing?.rowId === tableRow.id ? editing.locale : null}
                  onStartEdit={(locale) => {
                    setEditing({ rowId: tableRow.id, locale });
                  }}
                  onSave={(locale, text) => {
                    setEditing(null);
                    setPendingFocus({ rowId: tableRow.id, locale });
                    onCommit({ keyId: record.id, locale, text, state: record });
                  }}
                  onCancel={() => {
                    setEditing(null);
                    setPendingFocus({
                      rowId: tableRow.id,
                      locale: editing?.locale ?? sourceLocale,
                    });
                  }}
                  onAdvance={(locale, text, direction: EditorAdvance) => {
                    onCommit({ keyId: record.id, locale, text, state: record });
                    const next = step(tableRow.id, locale, direction, 0);
                    if (next === null) {
                      setEditing(null);
                      return;
                    }
                    virtualizer.scrollToIndex(next.rowIndex);
                    setEditing({ rowId: next.rowId, locale: next.locale });
                  }}
                  onNavigate={(locale, deltaLocale, deltaRow) => {
                    const next = step(tableRow.id, locale, deltaLocale, deltaRow);
                    if (next === null) return;
                    virtualizer.scrollToIndex(next.rowIndex);
                    setPendingFocus({ rowId: next.rowId, locale: next.locale });
                  }}
                />
              </div>
            );
          })}
        </div>
      </div>

      <GridFooter shown={rows.length} total={totalKeys} />
    </div>
  );
}

function GridColumnHeader({
  columnId,
  sourceLocale,
  coverage,
  allSelected,
  someSelected,
  onToggleAll,
}: {
  columnId: string;
  sourceLocale: string;
  coverage: Record<string, LocaleCoverage>;
  allSelected: boolean;
  someSelected: boolean;
  onToggleAll: () => void;
}) {
  if (columnId === SELECT_COLUMN) {
    return (
      <div role="columnheader" className="py-[7px] pr-0 pl-4">
        <input
          type="checkbox"
          checked={allSelected}
          ref={(node) => {
            if (node !== null) node.indeterminate = !allSelected && someSelected;
          }}
          onChange={onToggleAll}
          aria-label="Select all keys shown"
          className="accent-primary focus-visible:ring-primary/40 size-[13px] focus-visible:ring-2"
        />
      </div>
    );
  }

  if (columnId === KEY_COLUMN) {
    return (
      <div role="columnheader" className="px-3 py-[7px]">
        Key
      </div>
    );
  }

  const locale = columnId.slice('cell:'.length);
  const info = resolveLocale(locale);
  const name = info?.englishName ?? locale;

  if (locale === sourceLocale) {
    return (
      <div role="columnheader" className="border-border-hairline border-l px-3 py-[7px]">
        {name} <span className="tracking-normal text-[#aeaeb5] normal-case">· source</span>
      </div>
    );
  }

  const localeCoverage = coverage[locale];
  const rtl = isRtlLocale(locale);
  return (
    <div
      role="columnheader"
      className="border-border-hairline border-l px-3 py-[7px]"
      dir={rtl ? 'rtl' : undefined}
      // Hovering the header explains the percentage it already shows, and changes nothing about
      // what it shows: the tooltip splits the same coverage number into what a human approved and
      // what has gone stale. A locale the loaded keys say nothing about gets no tooltip rather
      // than a made-up one.
      title={localeCoverage === undefined ? undefined : coverageBreakdownLabel(localeCoverage)}
    >
      {/* The header text stays left-to-right even for an RTL column: it names
          the locale in English and quotes its BCP 47 code. */}
      <span dir="ltr">
        {name} · {locale}{' '}
        <span className="tracking-normal text-[#aeaeb5] normal-case">
          {localeCoverage === undefined ? '' : `· ${String(coveragePercent(localeCoverage))}%`}
          {rtl ? ' · RTL' : ''}
        </span>
      </span>
    </div>
  );
}

function GridFooter({ shown, total }: { shown: number; total: number }) {
  return (
    <div className="bg-muted text-faint flex flex-wrap items-center gap-3.5 px-4 py-[7px] text-[11.5px]">
      <span>
        <b className="font-semibold text-[#3e3e45]">{shown.toLocaleString('en-US')}</b> keys shown ·{' '}
        {total.toLocaleString('en-US')} total
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="bg-status-outdated border-status-outdated-border size-[7px] rounded-[2px] border"
        />
        outdated — source changed after review
      </span>
      <div className="flex-1" />
      <span className="text-placeholder font-mono text-[10.5px] font-medium">
        N new key · ⇥ next cell · ↵ save · ⌘K search
      </span>
    </div>
  );
}
