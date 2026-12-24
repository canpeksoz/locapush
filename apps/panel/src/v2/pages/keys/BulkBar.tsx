import { useEffect, useState } from 'react';
import { MoreHorizontal, Sparkles, X } from 'lucide-react';
import { Button } from '@/ui';
import { isTypingTarget } from '../../palette/shortcuts';
import { Menu, MenuContent, MenuItem, MenuTrigger } from './menu';

/**
 * The bulk bar (KeysSimple with a selection): Mark reviewed, Translate, Add tag, `⋯`, clear. Its
 * actions are the old bulk bar's writes (`useBulkKeyAction`); delete is gone from it, because the
 * redesign never hard-deletes from the editor — `⋯` deprecates instead.
 */
export function BulkBar({
  count,
  pending,
  outcome,
  failure,
  onMarkReviewed,
  onTranslate,
  onAddTag,
  onDeprecate,
  onClear,
}: {
  count: number;
  pending: boolean;
  outcome: string | null;
  failure: string | null;
  onMarkReviewed: () => void;
  onTranslate: () => void;
  onAddTag: (tag: string) => void;
  onDeprecate: () => void;
  onClear: () => void;
}) {
  const [tagDraft, setTagDraft] = useState<string | null>(null);

  /*
   * `T` translates the selection: brief section 8 lists `T` among the new shortcuts, and the
   * design's Translate artboard puts the `T` key cap on this bar's Translate button. Left alone
   * while typing (a checkbox is not typing), inside an open dialog or menu (the translate modal,
   * the key sheet, `⋯`), with a modifier, or while a bulk write is pending. The bar exists only on
   * the desktop table with a selection and an editor role, so the key does too.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || pending) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== 't' && event.key !== 'T') return;
      if (isTypingTarget(event.target)) return;
      if (
        event.target instanceof Element &&
        event.target.closest('[role="dialog"], [role="menu"]') !== null
      ) {
        return;
      }
      event.preventDefault();
      onTranslate();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onTranslate, pending]);

  return (
    <div
      role="region"
      aria-label="Bulk actions"
      className="border-primary-tint-strong bg-primary-tint rounded-card flex flex-wrap items-center gap-2 border px-3 py-1.5"
    >
      <span className="text-primary-ink text-[13px] font-medium tabular-nums">
        {count.toLocaleString('en-US')} selected
      </span>
      <span className="flex-1" />
      <Button size="sm" disabled={pending} onClick={onMarkReviewed}>
        Mark reviewed
      </Button>
      <Button size="sm" disabled={pending} onClick={onTranslate} aria-keyshortcuts="T" kbd="T">
        <Sparkles aria-hidden="true" />
        Translate
      </Button>
      {tagDraft === null ? (
        <Button
          size="sm"
          disabled={pending}
          onClick={() => {
            setTagDraft('');
          }}
        >
          Add tag
        </Button>
      ) : (
        <form
          className="flex items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            const tag = tagDraft.trim();
            if (tag !== '') onAddTag(tag);
            setTagDraft(null);
          }}
        >
          <input
            autoFocus
            value={tagDraft}
            aria-label="Tag to add"
            placeholder="Tag"
            onChange={(event) => {
              setTagDraft(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setTagDraft(null);
              }
            }}
            className="border-border-strong bg-card rounded-control h-7 w-28 border px-2 text-[12px] outline-none"
          />
          <Button size="sm" type="submit" variant="primary">
            Add
          </Button>
        </form>
      )}
      <Menu>
        <MenuTrigger asChild>
          <Button size="sm" icon aria-label="More bulk actions" disabled={pending}>
            <MoreHorizontal />
          </Button>
        </MenuTrigger>
        <MenuContent>
          <MenuItem onSelect={onDeprecate}>Deprecate {count === 1 ? 'key' : 'keys'}</MenuItem>
        </MenuContent>
      </Menu>
      <Button size="sm" variant="ghost" icon aria-label="Clear selection" onClick={onClear}>
        <X />
      </Button>
      <p
        aria-live="polite"
        className={
          failure === null
            ? 'text-muted-foreground w-full text-[12px]'
            : 'text-destructive w-full text-[12px]'
        }
        role={failure === null ? undefined : 'alert'}
        hidden={outcome === null && failure === null}
      >
        {failure ?? outcome}
      </p>
    </div>
  );
}
