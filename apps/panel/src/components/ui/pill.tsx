import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * The small rounded labels the design uses for state that is not a translation
 * status: unpublished changes, "Up to date", a project's platform, an RTL flag.
 *
 * `dot` exists because the unpublished-changes pill carries one and nothing
 * else does — it is what makes that pill read as live rather than decorative.
 */
export type PillTone = 'neutral' | 'warning' | 'success' | 'info' | 'rtl';

const TONE_CLASSES: Record<PillTone, string> = {
  neutral: 'bg-subtle text-[#7c7c84]',
  warning: 'bg-status-machine text-status-machine-foreground',
  success: 'bg-status-reviewed text-status-reviewed-foreground',
  info: 'bg-platform-badge text-platform-badge-foreground',
  rtl: 'bg-rtl-badge text-rtl-badge-foreground',
};

export function Pill({
  tone = 'neutral',
  dot = false,
  className,
  children,
}: {
  tone?: PillTone;
  dot?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold whitespace-nowrap',
        TONE_CLASSES[tone],
        className,
      )}
    >
      {dot ? (
        <span className="bg-status-machine-dot size-1.5 rounded-full" aria-hidden="true" />
      ) : null}
      {children}
    </span>
  );
}
