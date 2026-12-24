import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/**
 * Shared field chrome (guideline "Input, Textarea, Search"): border-strong,
 * 6px radius, focus = primary border + 3px ring at 30%, invalid = destructive.
 */
export const fieldClasses = cn(
  'w-full min-w-0 rounded-control border border-border-strong bg-card text-foreground',
  'placeholder:text-placeholder outline-none transition-[border-color,box-shadow] duration-150',
  'focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-ring/30',
  'aria-invalid:border-destructive aria-invalid:focus-visible:ring-destructive/30',
  'disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground',
);

export interface InputProps extends ComponentProps<'input'> {
  /** JetBrains Mono at 13px, for keys, project ids and locale codes. */
  mono?: boolean;
}

/** A 32px single-line text field. Label it with a `<label>` or `aria-label`. */
export function Input({ mono = false, className, type = 'text', ...props }: InputProps) {
  return (
    <input
      data-slot="input"
      type={type}
      className={cn(
        fieldClasses,
        'h-8 px-2.5',
        mono ? 'font-mono text-[13px]' : 'text-[14px]',
        className,
      )}
      {...props}
    />
  );
}

export interface TextareaProps extends ComponentProps<'textarea'> {
  mono?: boolean;
}

/** Multi-line field; grows with content where the browser supports `field-sizing`. */
export function Textarea({ mono = false, className, rows = 3, ...props }: TextareaProps) {
  return (
    <textarea
      data-slot="textarea"
      rows={rows}
      className={cn(
        fieldClasses,
        'field-sizing-content min-h-16 px-2.5 py-1.5 leading-5',
        mono ? 'font-mono text-[13px]' : 'text-[14px]',
        className,
      )}
      {...props}
    />
  );
}
