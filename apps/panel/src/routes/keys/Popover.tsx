import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * The toolbar's dropdown shell: the trigger, the panel, and the three ways out.
 *
 * Hand-rolled rather than taken from Radix on purpose. The three menus in this
 * toolbar are small, they all need the same close-on-Escape / close-on-outside
 * behaviour, and a portalled popover brings jsdom problems (pointer capture,
 * `pointer-events: none` on the body) that would have to be worked around in
 * every test that touches a filter. Nothing here is a re-implementation of a
 * component the panel already owns.
 */
export function Popover({
  label,
  title,
  align = 'start',
  width,
  children,
}: {
  /** The trigger's visible content. */
  label: ReactNode;
  /** The accessible name, since the trigger's label is abbreviated. */
  title: string;
  align?: 'start' | 'end';
  width: string;
  /** Rendered only while open, so the panel's inputs mount focused and empty. */
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return undefined;

    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current?.contains(event.target as Node) !== true) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      triggerRef.current?.focus();
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? panelId : undefined}
        // The visible label is abbreviated (`Tag ▾`, `tr, ar · 2 of 55 ▾`), so
        // the accessible name has to say what the control is, not what it shows.
        aria-label={title}
        title={title}
        onClick={() => {
          setOpen((current) => !current);
        }}
        className="border-input bg-card text-foreground hover:bg-accent focus-visible:border-primary focus-visible:ring-primary/15 cursor-pointer rounded-md border px-2.5 py-[5px] text-xs whitespace-nowrap focus-visible:ring-[3px] focus-visible:outline-none"
      >
        {label}
      </button>
      {open ? (
        <div
          id={panelId}
          role="dialog"
          aria-label={title}
          className={cn(
            'border-border bg-popover absolute top-[calc(100%+4px)] z-20 rounded-lg border p-1 shadow-[0_6px_20px_rgba(0,0,0,.10)]',
            align === 'end' ? 'right-0' : 'left-0',
          )}
          style={{ width }}
        >
          {children(close)}
        </div>
      ) : null}
    </div>
  );
}
