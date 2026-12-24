import type { ComponentProps } from 'react';
import { DropdownMenu as MenuPrimitive } from 'radix-ui';
import { cn } from '@/lib/utils';

/**
 * The two menus in the shell: the avatar's (which holds the way out) and the project switcher's.
 *
 * Both are lists of destinations, so items are rendered `asChild` around a router `Link` wherever
 * they navigate — a menu item that is really an anchor keeps middle-click and open-in-new-tab
 * working, which a `div` with an `onSelect` does not.
 */
export const DropdownMenu = MenuPrimitive.Root;
export const DropdownMenuTrigger = MenuPrimitive.Trigger;
export const DropdownMenuItem = MenuPrimitive.Item;

export function DropdownMenuContent({
  className,
  sideOffset = 6,
  align = 'end',
  ...props
}: ComponentProps<typeof MenuPrimitive.Content>) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Content
        sideOffset={sideOffset}
        align={align}
        className={cn(
          'bg-popover border-border z-50 min-w-[200px] overflow-hidden rounded-xl border p-1 shadow-[0_8px_28px_rgba(24,24,27,.14)]',
          className,
        )}
        {...props}
      />
    </MenuPrimitive.Portal>
  );
}

/** The class an item carries; applied here so `asChild` items look the same as plain ones. */
export const dropdownMenuItemClass =
  'flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-[12.5px] outline-none select-none data-[highlighted]:bg-accent';

export function DropdownMenuLabel({
  className,
  ...props
}: ComponentProps<typeof MenuPrimitive.Label>) {
  return (
    <MenuPrimitive.Label
      className={cn(
        'text-subtle-foreground px-2.5 pt-1.5 pb-1 text-[10.5px] font-semibold tracking-[.5px] uppercase',
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuSeparator({
  className,
  ...props
}: ComponentProps<typeof MenuPrimitive.Separator>) {
  return (
    <MenuPrimitive.Separator
      className={cn('bg-border-hairline -mx-1 my-1 h-px', className)}
      {...props}
    />
  );
}
