import type { ComponentProps, KeyboardEvent, ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface FilterChipProps extends Omit<ComponentProps<'span'>, 'children'> {
  /** The facet, dimmed: "Status", "Tag". */
  field: string;
  /** The chosen value: "Auto translated", "onboarding". */
  value: ReactNode;
  /** Text form of `value` for the remove button's name, when `value` is not a string. */
  valueText?: string;
  onRemove: () => void;
}

/**
 * Guideline row "Filter bar": `Status Auto translated ×`. The × is a real
 * button named "Remove filter Status: Auto translated"; Backspace or Delete on
 * it removes too, which is what a keyboard user expects from a token.
 */
export function FilterChip({
  field,
  value,
  valueText,
  onRemove,
  className,
  ...props
}: FilterChipProps) {
  const name = `${field}: ${valueText ?? (typeof value === 'string' ? value : '')}`.trim();
  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault();
      onRemove();
    }
  }
  return (
    <span
      data-slot="filter-chip"
      className={cn(
        'border-border-strong bg-card text-foreground rounded-control inline-flex h-[26px] items-center gap-1 border pr-1 pl-2 text-[12px]',
        className,
      )}
      {...props}
    >
      <span className="text-muted-foreground">{field}</span>
      <span className="font-medium">{value}</span>
      <button
        type="button"
        aria-label={`Remove filter ${name}`}
        onClick={onRemove}
        onKeyDown={handleKeyDown}
        className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring/40 inline-flex size-[18px] items-center justify-center rounded-[4px] outline-none focus-visible:ring-2"
      >
        <X aria-hidden="true" className="size-3" strokeWidth={2} />
      </button>
    </span>
  );
}

/** The dashed `+ Add filter` button that ends a filter bar. */
export function AddFilterButton({
  className,
  children = 'Add filter',
  type = 'button',
  ...props
}: ComponentProps<'button'>) {
  return (
    <button
      data-slot="add-filter"
      type={type}
      className={cn(
        'border-border-strong text-muted-foreground hover:text-foreground hover:bg-accent rounded-control inline-flex h-[26px] items-center gap-1 border border-dashed px-2 text-[12px] font-medium',
        'focus-visible:border-primary focus-visible:ring-ring/30 outline-none focus-visible:ring-[3px]',
        className,
      )}
      {...props}
    >
      <Plus aria-hidden="true" className="size-3" />
      {children}
    </button>
  );
}
