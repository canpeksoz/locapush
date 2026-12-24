import { useEffect, useMemo, useState } from 'react';
import { Plus, Sparkles, X } from 'lucide-react';
import { isRtlLocale } from '@locapush/shared';
import type { KeyRecord } from '@/lib/keys';
import { cn } from '@/lib/utils';
import {
  Button,
  Combobox,
  Dot,
  EmptyState,
  SegmentedControl,
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/ui';
import { cellDot, cellUiStatus, filterByTab, tabCounts, type KeysTab } from '@/v2/data/keys';
import { CellEditorV2 } from './editors';
import { languageName } from './shared';

/** Cards drawn per page; `Show more` adds the next page. */
export const MOBILE_PAGE = 40;

/**
 * Mobile review (MKeys artboard, under 1024px): one language at a time, a card per key with the
 * source and the translation, and two buttons that need no hover — `Edit`, which opens a full
 * screen edit sheet, and `Looks good`, which marks that one cell reviewed.
 *
 * Item 7 (phone gaps): an editor also gets `New key` (the page opens it full screen), a checkbox on
 * every card, a `Select` mode in the header (select all shown, a count, `Done`), and a bulk bar
 * docked to the bottom with Translate and Mark reviewed. Both act on the language on screen.
 */
export function KeysMobile({
  keys,
  sourceLocale,
  targets,
  search,
  canEditLocale,
  defaultLocale,
  isJustTranslated,
  onSave,
  onReviewed,
  canEdit = false,
  onNewKey,
  onTranslate,
  onMarkReviewed,
  bulkPending = false,
  selectionLocked = false,
}: {
  keys: readonly KeyRecord[];
  sourceLocale: string;
  /** Every target locale of the project. */
  targets: readonly string[];
  search: (keys: readonly KeyRecord[]) => KeyRecord[];
  /** Whether this person may edit and review a locale's cells (a viewer: never). */
  canEditLocale: (locale: string) => boolean;
  /** The language shown first; the first target when absent. */
  defaultLocale?: string | undefined;
  /** Cells the last bulk translate filled (M4): a green dot, as the table draws it. */
  isJustTranslated?: ((keyId: string, locale: string) => boolean) | undefined;
  onSave: (record: KeyRecord, locale: string, text: string) => void;
  onReviewed: (record: KeyRecord, locale: string) => void;
  /** Page-level editing (new key, selection, bulk actions); a translator and a viewer: false. */
  canEdit?: boolean;
  onNewKey?: () => void;
  /** Translate the selected keys; "Shown now" on a phone is the one language on screen. */
  onTranslate?: (keyIds: string[], locale: string) => void;
  /** Mark the selected keys reviewed in the language on screen; resolves true when it saved. */
  onMarkReviewed?: (records: KeyRecord[], locale: string) => Promise<boolean>;
  bulkPending?: boolean;
  /** True while the translate result bar is up: it replaces the bulk bar and clears the selection. */
  selectionLocked?: boolean;
}) {
  const [locale, setLocale] = useState(
    defaultLocale !== undefined && targets.includes(defaultLocale)
      ? defaultLocale
      : (targets[0] ?? ''),
  );
  const [tab, setTab] = useState<KeysTab>('review');
  const [shown, setShown] = useState(MOBILE_PAGE);
  const [editing, setEditing] = useState<KeyRecord | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());

  const scope = useMemo(() => [locale], [locale]);
  const searched = useMemo(() => search(keys), [keys, search]);
  const counts = useMemo(
    () => tabCounts(searched, scope, sourceLocale),
    [searched, scope, sourceLocale],
  );
  const rows = useMemo(
    () => filterByTab(searched, tab, scope, sourceLocale),
    [searched, tab, scope, sourceLocale],
  );
  const visible = useMemo(() => rows.slice(0, shown), [rows, shown]);

  // A selection acts on what is on screen (the table's rule): ids that left the view are dropped.
  useEffect(() => {
    setPicked((current) => {
      if (current.size === 0) return current;
      const onScreen = new Set(visible.map((record) => record.id));
      const kept = [...current].filter((id) => onScreen.has(id));
      return kept.length === current.size ? current : new Set(kept);
    });
  }, [visible]);
  // The done bar replaces the bulk bar: the run's keys are no longer selected once it is up.
  useEffect(() => {
    if (selectionLocked) {
      setPicked(new Set());
      setSelecting(false);
    }
  }, [selectionLocked]);

  const selected = visible.filter((record) => picked.has(record.id));
  const allPicked = visible.length > 0 && selected.length === visible.length;
  const selectable = canEdit && !selectionLocked;

  const toggle = (id: string) => {
    setSelecting(true);
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const finishSelecting = () => {
    setPicked(new Set());
    setSelecting(false);
  };

  return (
    <div className="flex flex-col gap-3" data-testid="keys-mobile">
      {selectable ? (
        <div className="flex min-h-10 items-center gap-2">
          {selecting ? (
            <>
              <label className="flex min-h-10 items-center gap-2.5 text-[14px]">
                <input
                  type="checkbox"
                  checked={allPicked}
                  ref={(node) => {
                    if (node !== null) node.indeterminate = !allPicked && selected.length > 0;
                  }}
                  disabled={visible.length === 0}
                  onChange={() => {
                    setPicked(allPicked ? new Set() : new Set(visible.map((record) => record.id)));
                  }}
                  className="accent-primary size-5"
                />
                Select all shown
              </label>
              <span
                className="text-muted-foreground ml-auto text-[13px] tabular-nums"
                aria-live="polite"
              >
                {selected.length.toLocaleString('en-US')} selected
              </span>
              <Button size="lg" onClick={finishSelecting}>
                Done
              </Button>
            </>
          ) : (
            <>
              <Button size="lg" onClick={() => onNewKey?.()}>
                <Plus aria-hidden="true" />
                New key
              </Button>
              <Button
                size="lg"
                variant="ghost"
                className="ml-auto"
                onClick={() => {
                  setSelecting(true);
                }}
              >
                Select
              </Button>
            </>
          )}
        </div>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <p className="text-muted-foreground text-[13px]">
          {counts.review.toLocaleString('en-US')} to review
        </p>
        <Combobox
          aria-label="Language"
          value={locale}
          onValueChange={(next) => {
            setLocale(next);
            setShown(MOBILE_PAGE);
          }}
          options={targets.map((code) => ({ value: code, label: languageName(code), code }))}
          className="w-[150px]"
        />
      </div>
      <SegmentedControl
        aria-label="Status"
        value={tab}
        onValueChange={(next) => {
          setTab(next);
          setShown(MOBILE_PAGE);
        }}
        className="w-full [&>*]:flex-1 [&>*]:justify-center"
        options={[
          { value: 'review', label: 'To review', count: counts.review },
          { value: 'missing', label: 'Missing', count: counts.missing },
          { value: 'all', label: 'All', count: counts.all },
        ]}
      />

      {rows.length === 0 ? (
        <EmptyState
          title={tab === 'review' ? 'Nothing to review' : 'No keys here'}
          description={
            tab === 'review'
              ? `Every ${languageName(locale)} translation shown has been reviewed.`
              : 'Nothing matches this view.'
          }
        />
      ) : (
        <ul className="flex flex-col gap-2.5" aria-label="Keys">
          {visible.map((record) => (
            <MobileCard
              key={record.id}
              record={record}
              selectable={selectable}
              selected={picked.has(record.id)}
              onToggle={() => {
                toggle(record.id);
              }}
              locale={locale}
              sourceLocale={sourceLocale}
              canEdit={canEditLocale(locale)}
              justTranslated={isJustTranslated?.(record.id, locale) ?? false}
              onEdit={() => {
                setEditing(record);
              }}
              onReviewed={() => {
                onReviewed(record, locale);
              }}
            />
          ))}
        </ul>
      )}
      {rows.length > shown ? (
        <Button
          onClick={() => {
            setShown(shown + MOBILE_PAGE);
          }}
        >
          Show more
        </Button>
      ) : null}

      {selectable && selected.length > 0 ? (
        <PhoneBulkBar
          count={selected.length}
          pending={bulkPending}
          onTranslate={() => {
            onTranslate?.(
              selected.map((record) => record.id),
              locale,
            );
          }}
          onMarkReviewed={() => {
            void onMarkReviewed?.(selected, locale).then((saved) => {
              if (saved) finishSelecting();
            });
          }}
          onClear={finishSelecting}
        />
      ) : null}

      <Sheet
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
      >
        {editing === null ? null : (
          <SheetContent width={10_000} className="w-screen" aria-describedby={undefined}>
            <SheetHeader>
              <SheetTitle className="font-mono text-[13px] font-medium">{editing.name}</SheetTitle>
              <SheetDescription>{languageName(locale)}</SheetDescription>
            </SheetHeader>
            <SheetBody className="flex flex-col gap-3">
              <p className="text-muted-foreground text-[14px]">
                {editing.translations[sourceLocale] ?? ''}
              </p>
              <CellEditorV2
                value={editing.translations[locale] ?? ''}
                locale={locale}
                sourceText={editing.translations[sourceLocale] ?? ''}
                type={editing.type}
                size="large"
                commitOnBlur={false}
                onSave={(text) => {
                  onSave(editing, locale, text);
                  setEditing(null);
                }}
                onCancel={() => {
                  setEditing(null);
                }}
              />
            </SheetBody>
            <SheetFooter>
              <p className="text-muted-foreground mr-auto self-center text-[12px]">
                Saving marks it reviewed.
              </p>
            </SheetFooter>
          </SheetContent>
        )}
      </Sheet>
    </div>
  );
}

/**
 * The phone's bulk bar: docked to the bottom of the screen above the home indicator, three buttons
 * at thumb height, no hover anywhere. Same region name as the table's bar.
 */
function PhoneBulkBar({
  count,
  pending,
  onTranslate,
  onMarkReviewed,
  onClear,
}: {
  count: number;
  pending: boolean;
  onTranslate: () => void;
  onMarkReviewed: () => void;
  onClear: () => void;
}) {
  return (
    <div
      role="region"
      aria-label="Bulk actions"
      className="border-primary-tint-strong bg-primary-tint rounded-card sticky bottom-0 z-20 -mx-1 mb-[env(safe-area-inset-bottom)] flex flex-wrap items-center gap-2 border p-2"
    >
      <span className="text-primary-ink min-w-0 flex-1 pl-1 text-[14px] font-medium tabular-nums">
        {count.toLocaleString('en-US')} selected
      </span>
      <Button size="lg" disabled={pending} onClick={onMarkReviewed}>
        Mark reviewed
      </Button>
      <Button size="lg" variant="primary" disabled={pending} onClick={onTranslate}>
        <Sparkles aria-hidden="true" />
        Translate
      </Button>
      <Button size="lg" variant="ghost" icon aria-label="Clear selection" onClick={onClear}>
        <X />
      </Button>
    </div>
  );
}

function MobileCard({
  record,
  selectable,
  selected,
  onToggle,
  locale,
  sourceLocale,
  canEdit,
  justTranslated,
  onEdit,
  onReviewed,
}: {
  record: KeyRecord;
  selectable: boolean;
  selected: boolean;
  onToggle: () => void;
  locale: string;
  sourceLocale: string;
  canEdit: boolean;
  justTranslated: boolean;
  onEdit: () => void;
  onReviewed: () => void;
}) {
  const text = record.translations[locale] ?? '';
  const status = cellUiStatus(record, locale, sourceLocale);
  const dot = cellDot(status);
  const reviewable = status === 'machine' || status === 'outdated';
  return (
    <li
      className={cn(
        'border-border bg-card rounded-card flex flex-col gap-2 border p-3.5',
        // The outline marks it; the card stays on bg-card, where muted text keeps AA.
        selected && 'border-primary ring-primary ring-1',
      )}
    >
      {selectable ? (
        <label className="-my-1.5 flex min-h-8 items-center gap-2.5">
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggle}
            aria-label={`Select ${record.name}`}
            className="accent-primary size-5 flex-none"
          />
          <span className="min-w-0 font-mono text-[12px] break-all">{record.name}</span>
        </label>
      ) : (
        <span className="font-mono text-[12px]">{record.name}</span>
      )}
      <p className="text-muted-foreground text-[14px]">{record.translations[sourceLocale] ?? ''}</p>
      <p
        dir={isRtlLocale(locale) ? 'rtl' : 'ltr'}
        className={cn('flex items-start gap-2 text-[15px]', text === '' && 'text-muted-foreground')}
      >
        {dot === null && justTranslated ? (
          <Dot tone="success" label="Just translated" className="mt-2" data-dot="just-translated" />
        ) : null}
        {dot === null ? null : (
          <Dot
            status={dot === 'source-changed' ? 'outdated' : 'attention'}
            label={dot === 'source-changed' ? 'Source changed' : 'Needs attention'}
            className="mt-2"
          />
        )}
        {text === '' ? (status === 'attention' ? 'Needs attention' : 'Not translated') : text}
      </p>
      {canEdit ? (
        <div className="grid grid-cols-2 gap-2">
          <Button size="lg" onClick={onEdit} aria-label={`Edit ${record.name}`}>
            Edit
          </Button>
          {reviewable ? (
            <Button
              size="lg"
              variant="primary"
              onClick={onReviewed}
              aria-label={`Looks good: ${record.name}`}
            >
              Looks good
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
