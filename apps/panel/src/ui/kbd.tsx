import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export interface KbdProps extends ComponentProps<'kbd'> {
  /** `onPrimary` sits inside a primary button (translucent white on indigo). */
  tone?: 'default' | 'onPrimary';
}

/** A keyboard shortcut hint: `N`, `/`, `⌘ K`, `esc`. Mono 11px, 18px line. */
export function Kbd({ tone = 'default', className, ...props }: KbdProps) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[4px] px-[5px] font-mono text-[11px] leading-[18px] font-medium',
        tone === 'default' && 'border-border bg-muted text-muted-foreground border',
        tone === 'onPrimary' && 'bg-white/20 text-current',
        className,
      )}
      {...props}
    />
  );
}
