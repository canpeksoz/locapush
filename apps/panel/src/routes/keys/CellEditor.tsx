import { useRef, useState } from 'react';
import { editorKeyAction } from '@/routes/keys/cell-editor-keys';
import { cn } from '@/lib/utils';

/** Which way `⇥` moves; shift-tab walks back through the same reading order. */
export type EditorAdvance = 1 | -1;

/**
 * The inline editor: a textarea filling the cell, the design's focus ring on the
 * wrapper, and the hint strip inside the cell rather than floating over it.
 *
 * Blur commits. The design only promises `↵ save · esc cancel · ⇥ next cell`,
 * but clicking straight into another cell is the fourth thing people do, and
 * silently discarding what they typed is the one outcome nothing can undo.
 * Committing text that has not changed writes nothing (`planCellEdit` reports
 * `changed: false`), so a stray blur costs a comparison and no round trip.
 */
export function CellEditor({
  value,
  rtl,
  onSave,
  onCancel,
  onAdvance,
}: {
  value: string;
  rtl: boolean;
  onSave: (text: string) => void;
  onCancel: () => void;
  onAdvance: (text: string, direction: EditorAdvance) => void;
}) {
  const [draft, setDraft] = useState(value);
  // Set by whichever explicit key handler ran, so the blur that follows it does
  // not commit the same edit a second time.
  const settled = useRef(false);

  return (
    <div className="border-primary bg-card overflow-hidden rounded-md border-[1.5px] shadow-[0_0_0_3px_rgba(76,91,212,0.14)]">
      <textarea
        rows={2}
        autoFocus
        dir={rtl ? 'rtl' : 'ltr'}
        value={draft}
        aria-label="Translation"
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onKeyDown={(event) => {
          const action = editorKeyAction(event);
          if (action === null) return;
          event.preventDefault();
          settled.current = true;
          if (action.kind === 'save') onSave(draft);
          else if (action.kind === 'cancel') onCancel();
          else onAdvance(draft, action.direction);
        }}
        onBlur={() => {
          if (settled.current) return;
          settled.current = true;
          onSave(draft);
        }}
        className={cn(
          'text-foreground bg-card block w-full resize-none border-none px-[9px] py-1.5 text-[13px] leading-[1.45] outline-none',
          rtl && 'font-arabic text-right leading-[1.5]',
        )}
      />
      <div
        dir="ltr"
        className="border-t border-t-[#eff1fa] bg-[#fafbfe] px-[9px] pt-[3px] pb-[5px] font-mono text-[10.5px] font-medium text-[#8f96c6]"
      >
        <span className="mr-2.5">↵ save</span>
        <span className="mr-2.5">esc cancel</span>
        <span>⇥ next cell</span>
      </div>
    </div>
  );
}
