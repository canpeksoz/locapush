import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { ProgressBar } from './progress';

export const UPGRADE_THRESHOLD = 0.8;

export interface UsageMeterProps extends Omit<ComponentProps<'div'>, 'children'> {
  /** "Keys", "Auto translation characters", "OTA requests". */
  label: string;
  /** Current usage; `null` when the number is not measured (shows "Not tracked yet"). */
  value: number | null;
  /** Plan limit; `null` for unlimited or not yet priced (no bar, no upgrade). */
  limit: number | null;
  /** Number formatter; defaults to `Intl.NumberFormat('en')`. */
  format?: (n: number) => string;
  /** The Upgrade affordance shown at 80%+ (a link or button). Omit to never show one. */
  upgrade?: ReactNode;
}

const defaultFormat = (n: number) => new Intl.NumberFormat('en').format(n);

/**
 * Guideline row "Usage meter": label, value / limit, bar, and an "Upgrade"
 * link from 80% on. Limits nudge, never block: nothing here disables anything.
 */
export function UsageMeter({
  label,
  value,
  limit,
  format = defaultFormat,
  upgrade,
  className,
  ...props
}: UsageMeterProps) {
  const ratio = value !== null && limit !== null && limit > 0 ? value / limit : null;
  const nearLimit = ratio !== null && ratio >= UPGRADE_THRESHOLD;
  return (
    <div
      data-slot="usage-meter"
      data-near-limit={nearLimit || undefined}
      className={cn('flex flex-col gap-1.5', className)}
      {...props}
    >
      <div className="flex items-baseline justify-between gap-3 text-[13px]">
        <span className="font-medium">{label}</span>
        {value === null ? (
          <span className="text-muted-foreground">Not tracked yet</span>
        ) : (
          <span className="text-muted-foreground tabular-nums">
            <span className="text-foreground">{format(value)}</span>
            {limit !== null && ` / ${format(limit)}`}
          </span>
        )}
      </div>
      {ratio !== null && (
        <ProgressBar
          value={ratio * 100}
          label={`${label} used`}
          tone={ratio >= 1 ? 'danger' : nearLimit ? 'warning' : 'primary'}
        />
      )}
      {nearLimit && upgrade != null && <div className="text-[12px]">{upgrade}</div>}
    </div>
  );
}
