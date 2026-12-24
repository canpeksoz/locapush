import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export type ProgressTone = 'primary' | 'warning' | 'success' | 'danger';

const BAR_TONE: Record<ProgressTone, string> = {
  primary: 'bg-primary',
  warning: 'bg-warning',
  success: 'bg-success-dot',
  danger: 'bg-destructive',
};
const RING_TONE: Record<ProgressTone, string> = {
  primary: 'stroke-primary',
  warning: 'stroke-warning',
  success: 'stroke-success-dot',
  danger: 'stroke-destructive',
};

function clamp(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

export interface ProgressBarProps extends Omit<ComponentProps<'div'>, 'children'> {
  /** 0 to 100. Out-of-range and NaN are clamped. */
  value: number;
  /** Accessible name, e.g. "Turkish translated". */
  label: string;
  tone?: ProgressTone;
  /** Draw the label and percentage above the bar (Main "Progress"). */
  showLabel?: boolean;
}

/** Guideline row "Progress", bar: thin 4px track, rounded. */
export function ProgressBar({
  value,
  label,
  tone = 'primary',
  showLabel = false,
  className,
  ...props
}: ProgressBarProps) {
  const pct = Math.round(clamp(value));
  const bar = (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      className={cn('bg-subtle h-1 w-full overflow-hidden rounded-full', !showLabel && className)}
      {...(showLabel ? {} : props)}
    >
      <div
        className={cn('h-full rounded-full transition-[width] duration-150', BAR_TONE[tone])}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
  if (!showLabel) return bar;
  return (
    <div className={cn('flex flex-col gap-1.5', className)} {...props}>
      <div className="flex justify-between text-[12px]" aria-hidden="true">
        <span>{label}</span>
        <span className="text-muted-foreground tabular-nums">{pct}%</span>
      </div>
      {bar}
    </div>
  );
}

export interface ProgressRingProps extends Omit<ComponentProps<'svg'>, 'children'> {
  value: number;
  /** Accessible name, e.g. "72 percent translated". */
  label: string;
  /** 24 (cards) or 40 (overview, with the number inside). */
  size?: 24 | 40;
  tone?: ProgressTone;
  /** Number in the middle; default on for 40, off for 24. */
  showValue?: boolean;
}

const RADIUS = 15;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** Guideline row "Progress", ring: 24px and 40px, from the Main artboard SVG. */
export function ProgressRing({
  value,
  label,
  size = 24,
  tone = 'primary',
  showValue,
  className,
  ...props
}: ProgressRingProps) {
  const pct = Math.round(clamp(value));
  const stroke = size === 24 ? 5 : 3.5;
  const withValue = showValue ?? size === 40;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      className={cn('shrink-0', className)}
      {...props}
    >
      <circle
        cx="18"
        cy="18"
        r={RADIUS}
        fill="none"
        strokeWidth={stroke}
        className="stroke-subtle"
      />
      <circle
        cx="18"
        cy="18"
        r={RADIUS}
        fill="none"
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={`${(pct / 100) * CIRCUMFERENCE} ${CIRCUMFERENCE}`}
        transform="rotate(-90 18 18)"
        className={RING_TONE[tone]}
      />
      {withValue && (
        <text
          x="18"
          y="21.5"
          textAnchor="middle"
          fontSize="9"
          fontWeight="600"
          className="fill-foreground"
          aria-hidden="true"
        >
          {pct}
        </text>
      )}
    </svg>
  );
}
