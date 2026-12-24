import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
import { STATUS_META, type UiStatus } from './status';

export type DotTone = 'success' | 'warning' | 'danger' | 'primary' | 'faint';

const TONE_CLASS: Record<DotTone, string> = {
  success: 'bg-success-dot',
  warning: 'bg-warning',
  danger: 'bg-destructive',
  primary: 'bg-primary',
  faint: 'bg-faint',
};

export type DotProps = Omit<ComponentProps<'span'>, 'children'> & {
  /**
   * Accessible name. Give one when the dot is the only carrier of meaning (the
   * Keys "source changed" / "needs you" dots); omit it when adjacent text
   * already says it, and the dot is hidden from assistive tech.
   */
  label?: string;
  size?: 6 | 8;
} & ({ status: UiStatus; tone?: never } | { tone: DotTone; status?: never });

/** A small round status marker. Never colour alone: pair it with text or a `label`. */
export function Dot({ status, tone, label, size = 6, className, ...props }: DotProps) {
  const colour = status ? STATUS_META[status].dot : TONE_CLASS[tone ?? 'faint'];
  return (
    <span
      data-slot="dot"
      data-status={status}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn(
        'inline-block shrink-0 rounded-full',
        size === 6 ? 'size-1.5' : 'size-2',
        colour,
        className,
      )}
      {...props}
    />
  );
}

/**
 * The 3px left bar a table cell carries for its status (Main "Translation
 * status": in cells, a bar only). Absolutely positioned: the cell needs
 * `relative`. Decorative; the cell exposes its status as text on hover/focus.
 */
export function StatusBar({
  status,
  className,
  ...props
}: Omit<ComponentProps<'span'>, 'children'> & { status: UiStatus }) {
  return (
    <span
      data-slot="status-bar"
      data-status={status}
      aria-hidden="true"
      className={cn(
        'absolute top-2.5 bottom-2.5 left-0 w-[3px] rounded-r-[3px]',
        STATUS_META[status].dot,
        className,
      )}
      {...props}
    />
  );
}
