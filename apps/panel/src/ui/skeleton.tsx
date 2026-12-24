import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/** One placeholder bar. Decorative; wrap groups in `SkeletonGroup` so the wait is announced. */
export function Skeleton({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      data-slot="skeleton"
      aria-hidden="true"
      className={cn('bg-subtle block h-2.5 rounded-full motion-safe:animate-pulse', className)}
      {...props}
    />
  );
}

export interface SkeletonGroupProps extends ComponentProps<'div'> {
  /**
   * What is loading, for screen readers only ("Loading keys"). Never shown:
   * the guideline replaces every visible "Loading..." with skeletons.
   */
  label: string;
}

/** A busy region that announces `label` politely and hides its bars from assistive tech. */
export function SkeletonGroup({ label, className, children, ...props }: SkeletonGroupProps) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-live="polite"
      className={cn('relative', className)}
      {...props}
    >
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}

const WIDTHS = ['70%', '90%', '80%', '55%', '75%', '85%', '60%', '72%', '65%'];

export interface SkeletonTableProps extends Omit<SkeletonGroupProps, 'children'> {
  rows?: number;
  /** Text columns after the leading checkbox square. */
  columns?: number;
}

/** Table-row skeleton from the Main artboard: a 14px square, then text bars. */
export function SkeletonTable({ rows = 5, columns = 3, className, ...props }: SkeletonTableProps) {
  return (
    <SkeletonGroup
      className={cn('border-border bg-card rounded-card overflow-hidden border', className)}
      {...props}
    >
      {Array.from({ length: rows }, (_, row) => (
        <div
          key={row}
          className="border-border grid items-center gap-4 border-b px-4 py-3.5 last:border-b-0"
          style={{ gridTemplateColumns: `24px repeat(${columns}, minmax(0, 1fr))` }}
        >
          <Skeleton className="size-3.5 rounded-[4px]" />
          {Array.from({ length: columns }, (_, col) => (
            <Skeleton key={col} style={{ width: WIDTHS[(row * columns + col) % WIDTHS.length] }} />
          ))}
        </div>
      ))}
    </SkeletonGroup>
  );
}
