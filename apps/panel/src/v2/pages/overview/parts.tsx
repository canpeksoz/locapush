/**
 * Small pieces the five lane-C pages share: the topbar hook stand-in, the page frame, the card,
 * the overflow menu and the "Technical details" disclosure. Presentation only; no data.
 */

import { useState, type ComponentProps, type ReactNode } from 'react';
import { ChevronRight, MoreHorizontal } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { resolveLocale, type MtProvider } from '@locapush/shared';
import { cn } from '@/lib/utils';
import { usePortalContainer } from '@/ui';

/** The shell's topbar hook (lane A), re-exported so the five pages keep one import. */
export { useTopbar } from '@/v2/shell/topbar-context';

/** The scrolling page body every project page sits in. */
export function PageBody({
  children,
  className,
  label,
}: {
  children: ReactNode;
  className?: string;
  /** The page's visible heading text, used as the main landmark's name. */
  label: string;
}) {
  return (
    <section
      aria-label={label}
      className="bg-background text-foreground min-h-0 flex-1 overflow-y-auto"
    >
      <div className={cn('mx-auto w-full max-w-[1200px] px-4 py-5 sm:px-6', className)}>
        {children}
      </div>
    </section>
  );
}

export function Card({
  children,
  className,
  ...props
}: { children: ReactNode; className?: string } & ComponentProps<'section'>) {
  return (
    <section className={cn('border-border bg-card rounded-card border', className)} {...props}>
      {children}
    </section>
  );
}

export function CardHeading({
  children,
  id,
  aside,
}: {
  children: ReactNode;
  id?: string;
  aside?: ReactNode;
}) {
  return (
    <div className="border-border flex items-center justify-between gap-3 border-b px-4 py-3">
      <h2 id={id} className="text-[13px] font-semibold">
        {children}
      </h2>
      {aside}
    </div>
  );
}

/** A collapsed disclosure: the only place infrastructure words may appear (brief 2.4). */
export function TechnicalDetails({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-4">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => !value);
        }}
        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/30 rounded-control inline-flex items-center gap-1 text-[12px] outline-none focus-visible:ring-[3px]"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn('size-3.5 transition-transform', open && 'rotate-90')}
        />
        Technical details
      </button>
      {open ? (
        <div className="border-border bg-muted text-muted-foreground rounded-control mt-2 border p-3 font-mono text-[11.5px] leading-relaxed">
          {children}
        </div>
      ) : null}
    </div>
  );
}

export interface OverflowItem {
  label: string;
  onSelect: () => void;
  destructive?: boolean;
  disabled?: boolean;
}

/** `⋯` with a short menu, portalled into the v2 root so it paints with v2 tokens. */
export function OverflowMenu({ label, items }: { label: string; items: readonly OverflowItem[] }) {
  const container = usePortalContainer();
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={label}
        className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring/30 rounded-control inline-flex size-7 items-center justify-center outline-none focus-visible:ring-[3px]"
      >
        <MoreHorizontal aria-hidden="true" className="size-4" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={container}>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          className="border-border bg-card shadow-menu rounded-card z-50 min-w-[160px] border p-1"
        >
          {items.map((item) => (
            <DropdownMenu.Item
              key={item.label}
              disabled={item.disabled === true}
              onSelect={item.onSelect}
              className={cn(
                'rounded-control data-[highlighted]:bg-accent cursor-default px-2.5 py-1.5 text-[13px] outline-none data-[disabled]:opacity-50',
                item.destructive && 'text-destructive',
              )}
            >
              {item.label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/* ---------------------------------- formatting ---------------------------------- */

export function localeName(code: string): string {
  return resolveLocale(code)?.englishName ?? code;
}

export function formatCount(n: number): string {
  return n.toLocaleString('en-US');
}

export function plural(n: number, one: string, many: string): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

export function percent(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.floor((part / whole) * 100);
}

export const ENGINE_NAMES: Readonly<Record<MtProvider, string>> = {
  google: 'Google',
  deepl: 'DeepL',
  claude: 'Claude',
};

/**
 * Whole CALENDAR days from `date` back from `now`, in the reader's time zone: the 10th seen on the
 * 12th is 2, whatever the hours. Elapsed 24-hour periods read wrongly either way: floored, 41
 * hours is "yesterday"; rounded, 35 hours across two midnights is one day. Home's feed counts with
 * this too, so the two cannot disagree about the same release. Negative for a future date.
 */
export function calendarDaysAgo(date: Date, now: Date): number {
  const from = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  // Rounded, because a daylight-saving change makes a local day 23 or 25 hours long.
  return Math.round((to.getTime() - from.getTime()) / 86_400_000);
}

/** Guideline 7: relative under 7 days, absolute after. `now` is a parameter so tests are fixed. */
export function relativeDate(date: Date | null, now: Date): string {
  if (date === null) return 'Date unknown';
  const days = calendarDaysAgo(date, now);
  if (days >= 0 && days < 7) {
    if (days === 0) return 'today';
    if (days === 1) return 'yesterday';
    return `${String(days)} days ago`;
  }
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}
