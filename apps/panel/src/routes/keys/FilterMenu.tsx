import { Popover } from '@/routes/keys/Popover';
import { cn } from '@/lib/utils';

/**
 * The `Tag ▾` and `Namespace ▾` menus.
 *
 * The options are the values the loaded keys actually carry, not a stored list:
 * a tag exists because a key wears it, so a menu built from anything else could
 * offer a filter that matches nothing.
 */
export function FilterMenu({
  label,
  options,
  value,
  anyLabel,
  onChange,
}: {
  /** `Tag` or `Namespace`; the trigger reads `Tag ▾` until something is chosen. */
  label: string;
  options: readonly string[];
  value: string | null;
  anyLabel: string;
  onChange: (value: string | null) => void;
}) {
  return (
    <Popover
      title={`Filter by ${label.toLowerCase()}`}
      width="220px"
      label={
        <span>
          {value === null ? label : `${label}: ${value}`}{' '}
          <span className="text-placeholder" aria-hidden="true">
            ▾
          </span>
        </span>
      }
    >
      {(close) => (
        <div role="listbox" aria-label={`${label} filter`} className="max-h-64 overflow-y-auto">
          <FilterOption
            selected={value === null}
            onSelect={() => {
              onChange(null);
              close();
            }}
          >
            {anyLabel}
          </FilterOption>
          {options.map((option) => (
            <FilterOption
              key={option}
              selected={value === option}
              onSelect={() => {
                onChange(option);
                close();
              }}
            >
              {option}
            </FilterOption>
          ))}
          {options.length === 0 ? (
            <p className="text-subtle-foreground px-2 py-1.5 text-xs">
              No {label.toLowerCase()} on any loaded key.
            </p>
          ) : null}
        </div>
      )}
    </Popover>
  );
}

function FilterOption({
  selected,
  onSelect,
  children,
}: {
  selected: boolean;
  onSelect: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      onClick={onSelect}
      className={cn(
        'hover:bg-accent focus-visible:bg-accent flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs focus-visible:outline-none',
        selected && 'bg-primary-tint text-primary-ink font-semibold',
      )}
    >
      <span className="truncate">{children}</span>
      {selected ? <span aria-hidden="true">✓</span> : null}
    </button>
  );
}
