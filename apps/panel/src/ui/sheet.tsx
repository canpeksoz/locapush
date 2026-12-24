import type { ComponentProps } from 'react';
import { X } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { cn } from '@/lib/utils';
import { DialogOverlay } from './dialog';
import { usePortalContainer } from './root-context';

/**
 * Guideline row "Side sheet (drawer)": 440px from the right, full height,
 * header / optional tabs / scrolling body / footer. A modal Radix Dialog, so
 * it traps focus, closes on Escape and returns focus like `Dialog` does.
 *
 *   <Sheet open={open} onOpenChange={setOpen}>
 *     <SheetContent>
 *       <SheetHeader>
 *         <SheetTitle>credits.remaining</SheetTitle>
 *         <SheetDescription>Key details</SheetDescription>
 *       </SheetHeader>
 *       <SheetBody>...</SheetBody>
 *       <SheetFooter>...</SheetFooter>
 *     </SheetContent>
 *   </Sheet>
 */
export const Sheet = DialogPrimitive.Root;
export const SheetTrigger = DialogPrimitive.Trigger;
export const SheetClose = DialogPrimitive.Close;

export interface SheetContentProps extends ComponentProps<typeof DialogPrimitive.Content> {
  /** Default 440 (guideline). Clamped to the viewport on phones. */
  width?: number;
}

export function SheetContent({
  className,
  children,
  width = 440,
  style,
  ...props
}: SheetContentProps) {
  const container = usePortalContainer();
  return (
    <DialogPrimitive.Portal container={container}>
      <DialogOverlay />
      <DialogPrimitive.Content
        style={{ width, ...style }}
        className={cn(
          'bg-card text-card-foreground border-border shadow-overlay fixed inset-y-0 right-0 z-50 flex max-w-full flex-col border-l outline-none',
          'data-[state=open]:animate-in data-[state=open]:slide-in-from-right data-[state=closed]:animate-out data-[state=closed]:slide-out-to-right duration-150 ease-out',
          className,
        )}
        {...props}
      >
        {children}
        <DialogPrimitive.Close
          aria-label="Close"
          className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring/30 rounded-control absolute top-3 right-3 inline-flex size-7 items-center justify-center outline-none focus-visible:ring-[3px]"
        >
          <X aria-hidden="true" className="size-4" />
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export function SheetHeader({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('border-border flex flex-col gap-1 border-b px-4 py-3.5 pr-12', className)}
      {...props}
    />
  );
}

export function SheetTitle({ className, ...props }: ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      className={cn('text-[14px] leading-5 font-semibold', className)}
      {...props}
    />
  );
}

export function SheetDescription({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      className={cn('text-muted-foreground text-[12px] leading-4', className)}
      {...props}
    />
  );
}

export function SheetBody({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('min-h-0 flex-1 overflow-y-auto px-4 py-3', className)} {...props} />;
}

export function SheetFooter({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('border-border flex justify-end gap-2 border-t px-4 py-3', className)}
      {...props}
    />
  );
}
