import type { ComponentProps, ReactNode } from 'react';
import { cva } from 'class-variance-authority';
import { cn } from '@/lib/utils';
import { Dot, type DotTone } from './dot';
import { STATUS_META, type UiStatus } from './status';

export type PillTone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger';

const pillVariants = cva(
  'inline-flex h-5 items-center gap-1.5 px-2 text-[12px] leading-4 font-medium whitespace-nowrap',
  {
    variants: {
      tone: {
        neutral: 'bg-subtle text-foreground',
        primary: 'bg-primary-tint text-primary-ink',
        success: 'bg-success-tint text-success-foreground',
        warning: 'bg-warning-tint text-warning-foreground',
        danger: 'bg-destructive-tint text-destructive',
      },
      /** `soft` = tinted fill; `outline` = border only (platform badge); `dashed` = "Coming soon". */
      appearance: {
        soft: '',
        outline: 'border-border text-foreground border bg-transparent',
        dashed: 'border-border-strong text-muted-foreground border border-dashed bg-transparent',
      },
      shape: { rounded: 'rounded-control', round: 'rounded-full' },
    },
    defaultVariants: { tone: 'neutral', appearance: 'soft', shape: 'rounded' },
  },
);

export interface PillProps extends ComponentProps<'span'> {
  tone?: PillTone;
  appearance?: 'soft' | 'outline' | 'dashed';
  shape?: 'rounded' | 'round';
  /** Leading dot colour. */
  dot?: DotTone;
  /** Leading icon (16px lucide), e.g. a platform mark. */
  icon?: ReactNode;
}

/** Guideline row "Pill / Badge": neutral, primary, success, warning, danger; platform badge. */
export function Pill({
  tone = 'neutral',
  appearance = 'soft',
  shape = 'rounded',
  dot,
  icon,
  className,
  children,
  ...props
}: PillProps) {
  return (
    <span
      data-slot="pill"
      data-tone={tone}
      className={cn(
        pillVariants({ tone, appearance, shape }),
        "[&_svg:not([class*='size-'])]:size-3.5",
        className,
      )}
      {...props}
    >
      {dot && <Dot tone={dot} />}
      {icon}
      {children}
    </span>
  );
}

export type ReleaseState = 'live' | 'pending' | 'draft';

/**
 * The release status pill from the topbar: `● Live v8` (green dot, outlined),
 * `● 12 changes pending` (amber, tinted), `● Draft` (grey, outlined).
 */
export function ReleasePill({
  state,
  children,
  className,
  ...props
}: Omit<PillProps, 'tone' | 'appearance' | 'shape' | 'dot'> & { state: ReleaseState }) {
  const look = {
    live: { tone: 'neutral', appearance: 'outline', dot: 'success' },
    pending: { tone: 'warning', appearance: 'soft', dot: 'warning' },
    draft: { tone: 'neutral', appearance: 'outline', dot: 'faint' },
  } as const satisfies Record<
    ReleaseState,
    { tone: PillTone; appearance: PillProps['appearance']; dot: DotTone }
  >;
  return (
    <Pill
      shape="round"
      {...look[state]}
      data-state={state}
      className={cn(state === 'draft' && 'text-muted-foreground', className)}
      {...props}
    >
      {children}
    </Pill>
  );
}

/**
 * A status as a labelled chip, for filter chips and legends ONLY (never in
 * every cell): dot + label on the status tint.
 */
export function StatusPill({
  status,
  className,
  ...props
}: Omit<ComponentProps<'span'>, 'children'> & { status: UiStatus }) {
  const meta = STATUS_META[status];
  return (
    <span
      data-slot="status-pill"
      data-status={status}
      className={cn(
        'inline-flex h-5 items-center gap-1.5 rounded-full px-2 text-[11px] font-medium whitespace-nowrap',
        meta.tint,
        meta.text,
        className,
      )}
      {...props}
    >
      <Dot status={status} />
      {meta.label}
    </span>
  );
}
