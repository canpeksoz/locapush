import type { TranslationStatus } from '@locapush/shared';
import { cn } from '@/lib/utils';

/**
 * The chip that labels one translation cell.
 *
 * The five statuses are the whole vocabulary of the product, so their colours
 * are fixed by the design and each pair carries meaning: amber for a machine
 * translation nobody has read, blue for one the source has outgrown, green for
 * reviewed, grey for a hole, and a cool slate for the source itself.
 */
const STATUS_CLASSES: Record<TranslationStatus, string> = {
  source: 'bg-status-source text-status-source-foreground',
  empty: 'bg-status-empty text-status-empty-foreground',
  machine: 'bg-status-machine text-status-machine-foreground',
  reviewed: 'bg-status-reviewed text-status-reviewed-foreground',
  outdated: 'bg-status-outdated text-status-outdated-foreground',
};

export function StatusChip({
  status,
  className,
}: {
  status: TranslationStatus;
  className?: string;
}) {
  return (
    <span
      // dir="ltr" because a status chip sits inside right-to-left cells too, and
      // "machine" must not be reordered by the surrounding direction.
      dir="ltr"
      className={cn(
        'inline-block rounded-full px-1.5 py-px text-[10px] font-semibold',
        STATUS_CLASSES[status],
        className,
      )}
    >
      {status}
    </span>
  );
}
