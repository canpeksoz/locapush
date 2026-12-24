import type { ComponentProps, ReactNode } from 'react';
import { DropdownMenu } from 'radix-ui';
import { cn } from '@/lib/utils';
import { usePortalContainer } from '@/ui';

/**
 * The Keys page's overflow menus (`⋯`, the column picker, the bulk bar's `⋯`, the key sheet's
 * `⋯`), on the Radix dropdown the repo already ships, portalled into the v2 root so they paint with
 * v2 tokens. `@/ui` has no menu component yet; this stays local to the Keys pages until it does.
 */

export const Menu = DropdownMenu.Root;
export const MenuTrigger = DropdownMenu.Trigger;

export function MenuContent({
  className,
  children,
  align = 'end',
  ...props
}: ComponentProps<typeof DropdownMenu.Content>) {
  const container = usePortalContainer();
  return (
    <DropdownMenu.Portal container={container}>
      <DropdownMenu.Content
        align={align}
        sideOffset={4}
        className={cn(
          'bg-popover text-popover-foreground border-border shadow-menu rounded-card z-50 min-w-[180px] border p-1 text-[13px]',
          className,
        )}
        {...props}
      >
        {children}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  );
}

const itemClass =
  'flex h-8 cursor-default items-center gap-2 rounded-[5px] px-2 outline-none select-none data-[highlighted]:bg-accent data-[disabled]:text-muted-foreground data-[disabled]:cursor-not-allowed';

export function MenuItem({ className, ...props }: ComponentProps<typeof DropdownMenu.Item>) {
  return <DropdownMenu.Item className={cn(itemClass, className)} {...props} />;
}

export function MenuCheckboxItem({
  className,
  children,
  ...props
}: ComponentProps<typeof DropdownMenu.CheckboxItem>) {
  return (
    <DropdownMenu.CheckboxItem className={cn(itemClass, 'pl-1.5', className)} {...props}>
      <span
        aria-hidden="true"
        className="border-border-strong data-[state=checked]:bg-primary data-[state=checked]:border-primary flex size-3.5 items-center justify-center rounded-[3px] border"
      >
        <DropdownMenu.ItemIndicator className="text-primary-foreground text-[10px] leading-none">
          ✓
        </DropdownMenu.ItemIndicator>
      </span>
      {children}
    </DropdownMenu.CheckboxItem>
  );
}

export function MenuRadioGroup(props: ComponentProps<typeof DropdownMenu.RadioGroup>) {
  return <DropdownMenu.RadioGroup {...props} />;
}

export function MenuRadioItem({
  className,
  children,
  ...props
}: ComponentProps<typeof DropdownMenu.RadioItem>) {
  return (
    <DropdownMenu.RadioItem className={cn(itemClass, className)} {...props}>
      <span aria-hidden="true" className="flex w-3 justify-center">
        <DropdownMenu.ItemIndicator>•</DropdownMenu.ItemIndicator>
      </span>
      {children}
    </DropdownMenu.RadioItem>
  );
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return (
    <DropdownMenu.Label className="text-muted-foreground px-2 pt-1.5 pb-1 text-[11.5px] font-medium">
      {children}
    </DropdownMenu.Label>
  );
}

export function MenuSeparator() {
  return <DropdownMenu.Separator className="bg-border my-1 h-px" />;
}
