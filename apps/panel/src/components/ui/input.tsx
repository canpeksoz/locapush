import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/**
 * The single-line field the design uses everywhere: a 6px box on the off-white surface with the
 * `--input` rule, and the focus ring the primary colour paints at 1.5px plus a soft halo.
 */
export function Input({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      className={cn(
        'border-input bg-muted placeholder:text-placeholder w-full rounded-md border px-2.5 py-1.5 text-[12.5px] outline-none',
        'focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-[rgba(76,91,212,.14)] focus-visible:outline-none',
        className,
      )}
      {...props}
    />
  );
}
