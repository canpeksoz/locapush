import type { ComponentProps, ReactNode } from 'react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { cn } from '@/lib/utils';
import { usePortalContainer } from '@/ui/root-context';

/**
 * The modal the design draws in `2d`: a 480px white card on a dark scrim, a title row with a
 * close cross, a padded body, and a footer strip that is a shade off-white.
 *
 * Radix supplies the parts nothing visual can fake — the focus trap, the escape key, the
 * `aria-modal` wiring and the scroll lock — so this file is only geometry and colour.
 *
 * INSIDE A v2 PAGE (the Keys page opens the old Export dialog) it portals into the v2 root, as
 * every v2 overlay does (DECISIONS M1 #9), so it paints with the v2 tokens and follows the theme;
 * before the product rulings 2026-11-09 #3 it went to `document.body` and stayed white in dark mode. In
 * the old UI there is no v2 root, so it still goes to `document.body`, and `bg-card` is the old
 * palette's #ffffff: the old UI draws exactly what it drew.
 */
export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export function DialogContent({
  className,
  children,
  ...props
}: ComponentProps<typeof DialogPrimitive.Content>) {
  const container = usePortalContainer();
  return (
    <DialogPrimitive.Portal container={container}>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-[rgba(24,24,27,.28)]" />
      <DialogPrimitive.Content
        className={cn(
          'bg-card text-foreground fixed top-1/2 left-1/2 z-50 flex max-h-[88vh] w-[480px] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl shadow-[0_16px_48px_rgba(24,24,27,.24)]',
          className,
        )}
        {...props}
      >
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export function DialogHeader({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center justify-between px-5 pt-4">
      {children}
      <DialogPrimitive.Close
        aria-label="Close"
        className="text-placeholder hover:text-foreground rounded-md text-sm leading-none"
      >
        ✕
      </DialogPrimitive.Close>
    </div>
  );
}

export function DialogTitle({ className, ...props }: ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title className={cn('text-[14.5px] font-semibold', className)} {...props} />
  );
}

export function DialogDescription({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      className={cn('text-muted-foreground text-[12px] leading-relaxed', className)}
      {...props}
    />
  );
}

export function DialogBody({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn('flex flex-col gap-4 overflow-y-auto px-5 py-3.5', className)}>
      {children}
    </div>
  );
}

export function DialogFooter({ children }: { children: ReactNode }) {
  // The old UI keeps its literal rule colour; inside a v2 root the line follows the theme.
  const inV2 = usePortalContainer() !== undefined;
  return (
    <div
      className={cn(
        'bg-muted flex items-center gap-2 border-t px-5 py-3',
        inV2 ? 'border-border-hairline' : 'border-[#EFEFF1]',
      )}
    >
      {children}
    </div>
  );
}

/** The small uppercase caption above each group of controls, as `2d` labels Format and Scope. */
export function FieldLabel({
  className,
  children,
  ...props
}: ComponentProps<'label'> & { children: ReactNode }) {
  return (
    <label
      className={cn(
        'text-subtle-foreground mb-1.5 block text-[10.5px] font-semibold tracking-[.5px] uppercase',
        className,
      )}
      {...props}
    >
      {children}
    </label>
  );
}
