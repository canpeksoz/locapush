import type { ReactNode } from 'react';
import { ToggleGroup } from 'radix-ui';
import { cn } from '@/lib/utils';

export interface SegmentedOption<V extends string = string> {
  value: V;
  label: ReactNode;
  /** Optional count after the label, e.g. `To review 12`. */
  count?: number;
  disabled?: boolean;
}

export interface SegmentedControlProps<V extends string = string> {
  options: readonly SegmentedOption<V>[];
  value: V;
  onValueChange: (value: V) => void;
  /** Required: what the group switches ("Status", "View"). */
  'aria-label': string;
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * Guideline row "Segmented control": status tabs (`All / To review / Missing`)
 * and view toggles (`Table / Focus`). One option is always selected: clicking
 * the selected one again does nothing, instead of Radix's default of clearing.
 * Arrow keys move between options (roving focus), Enter/Space select.
 */
export function SegmentedControl<V extends string>({
  options,
  value,
  onValueChange,
  size = 'md',
  className,
  ...aria
}: SegmentedControlProps<V>) {
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(next) => {
        if (next !== '') onValueChange(next as V);
      }}
      aria-label={aria['aria-label']}
      className={cn('bg-subtle rounded-control inline-flex items-center gap-0.5 p-0.5', className)}
    >
      {options.map((option) => (
        <ToggleGroup.Item
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          className={cn(
            'text-subtle-foreground inline-flex items-center gap-1.5 rounded-[5px] px-2.5 font-medium whitespace-nowrap',
            'hover:text-foreground transition-colors duration-150 outline-none',
            'focus-visible:ring-ring/40 focus-visible:ring-2',
            'data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-[0_1px_2px_rgba(24,24,27,0.08)]',
            'disabled:cursor-not-allowed disabled:opacity-50',
            size === 'sm' ? 'h-[22px] text-[12px]' : 'h-[26px] text-[12px]',
          )}
        >
          {option.label}
          {/* A real space so the name reads "To review 12", not "To review12". */}
          {option.count !== undefined && ' '}
          {option.count !== undefined && <span className="tabular-nums">{option.count}</span>}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
