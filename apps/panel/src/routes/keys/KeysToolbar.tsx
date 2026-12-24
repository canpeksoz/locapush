import { type RefObject } from 'react';
import type { TranslationStatus } from '@locapush/shared';
import { Button } from '@/components/ui/button';
import { FilterMenu } from '@/routes/keys/FilterMenu';
import { LocaleColumnPicker } from '@/routes/keys/LocaleColumnPicker';
import {
  TARGET_STATUS_FILTERS,
  type KeyFilters,
  type StatusFilter,
  type TargetStatusFilter,
} from '@/routes/keys/filtering';
import { cn } from '@/lib/utils';

/** The count colours the design gives each segment: the label's hue, lightened. */
const SEGMENT_CLASSES: Record<TargetStatusFilter, { label: string; count: string }> = {
  empty: { label: 'text-subtle-foreground', count: 'text-placeholder' },
  machine: { label: 'text-status-machine-foreground', count: 'text-[#c69b4a]' },
  outdated: { label: 'text-status-outdated-foreground', count: 'text-[#7fa6d4]' },
  reviewed: { label: 'text-status-reviewed-foreground', count: 'text-[#6bae85]' },
};

const SEGMENT_LABELS: Record<TargetStatusFilter, string> = {
  empty: 'Empty',
  machine: 'Auto translated',
  outdated: 'Outdated',
  reviewed: 'Reviewed',
};

export function KeysToolbar({
  filters,
  onFiltersChange,
  counts,
  unroutableKeys,
  unrenderableKeys,
  unroutableReasons,
  failedKeys,
  failedReasons,
  tags,
  namespaces,
  targetLocales,
  visibleLocales,
  onVisibleLocalesChange,
  searchRef,
  onNewKey,
  onExport,
}: {
  filters: KeyFilters;
  onFiltersChange: (filters: KeyFilters) => void;
  /** Keys per bucket, from `rollupCounts` over the visible target locales. */
  counts: Record<TranslationStatus, number>;
  /**
   * Keys holding a cell the worker could not route, counted over every LOADED
   * key rather than the filtered set.
   *
   * Over all of them on purpose: this button is how somebody finds out that
   * machine translation has work it can never do, and a count that hid behind
   * the current search would only be found by someone already looking for it.
   */
  unroutableKeys: number;
  /** Keys carrying a string that will not render. Derived, never stored. */
  unrenderableKeys: number;
  /** The distinct reasons on those keys; the button's title says them. */
  unroutableReasons: readonly string[];
  /**
   * Keys holding a cell whose last machine translation failed, over every LOADED key — the same
   * scope as `unroutableKeys`, for the same reason.
   */
  failedKeys: number;
  /** The distinct failure reasons on those keys; the button's title says them. */
  failedReasons: readonly string[];
  tags: readonly string[];
  namespaces: readonly string[];
  targetLocales: readonly string[];
  visibleLocales: readonly string[];
  onVisibleLocalesChange: (locales: string[]) => void;
  searchRef: RefObject<HTMLInputElement | null>;
  /** Opens the new-key row; the `N` shortcut does the same thing. */
  onNewKey: () => void;
  /** Opens the export dialog; the screen owns it, because it owns the numbers. */
  onExport: () => void;
}) {
  // The four buckets are every key in the filtered set, counted once each, so
  // their sum is what `All` means. Reading it off the same object the segments
  // read keeps the two from ever disagreeing.
  const total = TARGET_STATUS_FILTERS.reduce((sum, status) => sum + counts[status], 0);

  const setStatus = (status: StatusFilter) => {
    onFiltersChange({ ...filters, status });
  };

  return (
    <div className="border-border-rule bg-card flex flex-wrap items-center gap-2 border-b px-4 py-2">
      <div className="border-input bg-muted focus-within:border-primary focus-within:ring-primary/15 flex w-[280px] items-center gap-[7px] rounded-md border px-2.5 py-[5px] focus-within:ring-[3px]">
        <span className="text-placeholder text-xs" aria-hidden="true">
          ⌕
        </span>
        <input
          ref={searchRef}
          type="search"
          value={filters.search}
          onChange={(event) => {
            onFiltersChange({ ...filters, search: event.target.value });
          }}
          aria-label="Search keys and translations"
          placeholder="Search keys and translations"
          className="placeholder:text-placeholder min-w-0 flex-1 bg-transparent text-[12.5px] outline-none"
        />
        <kbd className="text-placeholder bg-subtle rounded-[4px] px-[5px] py-px font-mono text-[10px] font-medium">
          ⌘K
        </kbd>
      </div>

      <Button
        size="sm"
        onClick={onNewKey}
        title="Add a key by hand (N)"
        className="gap-[7px] px-[11px] text-[12.5px]"
      >
        + New key
        <kbd className="rounded-[4px] bg-white/20 px-[5px] py-px font-mono text-[10px] font-medium">
          N
        </kbd>
      </Button>

      <div
        role="group"
        aria-label="Filter by status"
        className="border-input flex overflow-hidden rounded-md border"
      >
        <SegmentButton
          selected={filters.status === 'all'}
          onSelect={() => {
            setStatus('all');
          }}
          label="All"
        />
        {TARGET_STATUS_FILTERS.map((status) => (
          <SegmentButton
            key={status}
            selected={filters.status === status}
            onSelect={() => {
              setStatus(status);
            }}
            label={SEGMENT_LABELS[status]}
            count={counts[status]}
            classes={SEGMENT_CLASSES[status]}
            bordered
          />
        ))}
      </div>

      {/*
        SHOWN ONLY WHEN THERE IS SOMETHING TO SHOW, or while it is switched on so
        that turning it off is always possible. A filter permanently reading
        `Unroutable 0` is noise on every screen in the product; this button
        appearing at all IS the alarm, which is the point of the product owner's
        third ruling — an unroutable cell must not be invisible.
      */}
      {unroutableKeys > 0 || filters.unroutable ? (
        <button
          type="button"
          aria-pressed={filters.unroutable}
          onClick={() => {
            onFiltersChange({ ...filters, unroutable: !filters.unroutable });
          }}
          title={
            unroutableReasons.length === 0
              ? 'No loaded key has a cell auto translation could not handle.'
              : `Auto translation could not handle these cells and has stopped trying. ${unroutableReasons.join(' ')}`
          }
          className={cn(
            'border-input cursor-pointer rounded-md border px-2.5 py-[5px] text-xs',
            filters.unroutable
              ? 'bg-secondary text-foreground font-semibold'
              : 'text-status-outdated-foreground',
          )}
        >
          Needs attention
          <span className="ml-1 font-mono text-[10.5px] font-medium">
            {unroutableKeys.toLocaleString('en-US')}
          </span>
        </button>
      ) : null}

      {/*
        THE THIRD WAY A CELL STAYS EMPTY AFTER A TRANSLATE, and until 2026-11-04 the only one with
        no button: an engine was asked and the answer failed — retries ran out, a placeholder came
        back mangled, validation refused the string. Re-running from this filter sends exactly
        these cells again, outdated ones included.
      */}
      {failedKeys > 0 || filters.failed ? (
        <button
          type="button"
          aria-pressed={filters.failed}
          onClick={() => {
            onFiltersChange({ ...filters, failed: !filters.failed });
          }}
          title={
            failedReasons.length === 0
              ? 'No loaded key has a cell whose auto translation failed.'
              : `Auto translation was tried on these cells and failed. Re-run to try again. ${failedReasons.join(' · ')}`
          }
          className={cn(
            'border-input cursor-pointer rounded-md border px-2.5 py-[5px] text-xs',
            filters.failed ? 'bg-secondary text-foreground font-semibold' : 'text-destructive',
          )}
        >
          Failed
          <span className="ml-1 font-mono text-[10.5px] font-medium">
            {failedKeys.toLocaleString('en-US')}
          </span>
        </button>
      ) : null}

      {/*
        The same shape, for a different failure. `Unroutable` means no engine could
        WRITE the string; `Won't render` means the string exists and the device
        cannot READ it. Both are invisible without a button, and this one is the
        only way back to a cell an import warned about: the import preview's
        warning lives in the plan and is gone the moment the dialog closes
        (`commit.ts` persists nothing about it), and a warning nobody can find
        again is a warning nobody acts on.

        It needs no stored field. The text is the evidence, the panel holds every
        key of the project already, and `brokenIcuQuoting` is a pure function of
        the string -- so unlike `mtUnroutable`, which exists because the browser
        cannot read `mtQueue`, this is derived and cannot go stale.
      */}
      {unrenderableKeys > 0 || filters.unrenderable ? (
        <button
          type="button"
          aria-pressed={filters.unrenderable}
          onClick={() => {
            onFiltersChange({ ...filters, unrenderable: !filters.unrenderable });
          }}
          title={
            "ICU reads a ' before { or } as opening a quote, so these strings do not render at " +
            'all and the app falls back to another locale. Double the apostrophe.'
          }
          className={cn(
            'border-input cursor-pointer rounded-md border px-2.5 py-[5px] text-xs',
            filters.unrenderable
              ? 'bg-secondary text-foreground font-semibold'
              : 'text-destructive',
          )}
        >
          Won&rsquo;t render
          <span className="ml-1 font-mono text-[10.5px] font-medium">
            {unrenderableKeys.toLocaleString('en-US')}
          </span>
        </button>
      ) : null}

      <FilterMenu
        label="Tag"
        anyLabel="Any tag"
        options={tags}
        value={filters.tag}
        onChange={(tag) => {
          onFiltersChange({ ...filters, tag });
        }}
      />
      <FilterMenu
        label="Namespace"
        anyLabel="Any namespace"
        options={namespaces}
        value={filters.namespace}
        onChange={(namespace) => {
          onFiltersChange({ ...filters, namespace });
        }}
      />

      <div className="flex-1" />

      <Button
        variant="outline"
        size="sm"
        onClick={onExport}
        title="Export the keys on screen, or the whole project, as XLSX, CSV, JSON, ARB or XLIFF"
        className="text-xs"
      >
        Export
      </Button>

      <LocaleColumnPicker
        targetLocales={targetLocales}
        visibleLocales={visibleLocales}
        onChange={onVisibleLocalesChange}
      />

      <span className="sr-only" aria-live="polite">
        {`${String(total)} keys match the current filters.`}
      </span>
    </div>
  );
}

function SegmentButton({
  selected,
  onSelect,
  label,
  count,
  classes,
  bordered = false,
}: {
  selected: boolean;
  onSelect: () => void;
  label: string;
  count?: number;
  classes?: { label: string; count: string };
  bordered?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        'focus-visible:ring-primary/40 cursor-pointer px-2.5 py-[5px] text-xs focus-visible:ring-2 focus-visible:outline-none',
        bordered && 'border-border-rule border-l',
        selected ? 'bg-secondary text-foreground font-semibold' : classes?.label,
        !selected && classes === undefined && 'text-foreground',
      )}
    >
      {label}
      {count === undefined ? null : (
        <span
          className={cn(
            'ml-1 font-mono text-[10.5px] font-medium',
            selected ? 'text-muted-foreground' : classes?.count,
          )}
        >
          {count.toLocaleString('en-US')}
        </span>
      )}
    </button>
  );
}
