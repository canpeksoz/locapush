import type { ComponentProps, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface EmptyStateProps extends Omit<ComponentProps<'div'>, 'title'> {
  icon?: LucideIcon;
  /** One line: "No strings yet". */
  title: ReactNode;
  /** One line (max two sentences): "Bring your app's text in, or start by hand." */
  description?: ReactNode;
  /** One to three buttons; the first is usually primary. */
  actions?: ReactNode;
  /** Heading level for the title, to fit the page outline. Default 2. */
  headingLevel?: 2 | 3 | 4;
  /** Drop the card border, e.g. inside a table body. */
  bare?: boolean;
}

/** Guideline row "Empty state": icon tile, title, one line of body, 1 to 3 actions. */
export function EmptyState({
  icon: Icon,
  title,
  description,
  actions,
  headingLevel = 2,
  bare = false,
  className,
  ...props
}: EmptyStateProps) {
  const Heading = `h${headingLevel}` as const;
  return (
    <div
      data-slot="empty-state"
      className={cn(
        'flex flex-col items-center gap-3 px-6 py-8 text-center',
        !bare && 'border-border bg-card rounded-card border',
        className,
      )}
      {...props}
    >
      {Icon && (
        <span className="bg-primary-tint text-primary rounded-card flex size-10 items-center justify-center">
          <Icon aria-hidden="true" className="size-5" strokeWidth={1.5} />
        </span>
      )}
      <Heading className="m-0 text-[16px] leading-6 font-semibold">{title}</Heading>
      {description != null && (
        <p className="text-muted-foreground m-0 text-[13px]">{description}</p>
      )}
      {actions != null && <div className="flex flex-wrap justify-center gap-2">{actions}</div>}
    </div>
  );
}
