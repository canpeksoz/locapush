import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check, ChevronDown, Search as SearchIcon } from 'lucide-react';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { cn } from '@/lib/utils';
import { usePortalContainer } from './root-context';

export interface ComboboxOption {
  value: string;
  /** Human name, e.g. "Arabic". */
  label: string;
  /** Short mono code drawn before the label, e.g. "ar". Locale comboboxes set it. */
  code?: string;
  /** Small outlined tag after the label, e.g. "RTL". */
  badge?: string;
  /** Extra words that match the search but are not shown. */
  keywords?: readonly string[];
  disabled?: boolean;
}

export interface ComboboxProps {
  options: readonly ComboboxOption[];
  value: string | null;
  onValueChange: (value: string) => void;
  /** Trigger text when nothing is selected. */
  placeholder?: string;
  searchPlaceholder?: string;
  /** Shown when the search matches nothing. */
  emptyText?: string;
  /** Name of the field. Use this or `aria-labelledby` (pointing at a visible label). */
  'aria-label'?: string;
  'aria-labelledby'?: string;
  id?: string;
  disabled?: boolean;
  invalid?: boolean;
  className?: string;
  /** Override how an option row renders (rare). */
  renderOption?: (option: ComboboxOption) => ReactNode;
}

function matches(option: ComboboxOption, query: string): boolean {
  if (query === '') return true;
  const needle = query.toLowerCase();
  return [option.label, option.value, option.code ?? '', ...(option.keywords ?? [])].some((text) =>
    text.toLowerCase().includes(needle),
  );
}

/** Code or value starting with the query ranks first, so typing `ar` puts `ar` above `Bulgarian`. */
function rank(option: ComboboxOption, query: string): number {
  const needle = query.toLowerCase();
  if ((option.code ?? option.value).toLowerCase().startsWith(needle)) return 0;
  if (option.label.toLowerCase().startsWith(needle)) return 1;
  return 2;
}

/**
 * Select with search (guideline "Select / Combobox"; replaces every native
 * `<select>`). The trigger opens a popover with a search field and a listbox.
 * Typing filters, arrows move, Enter picks, Escape closes; focus goes back to
 * the trigger either way. Built on the Radix Popover the repo already ships,
 * with WAI-ARIA combobox/listbox semantics, rather than adding cmdk.
 */
export function Combobox({
  options,
  value,
  onValueChange,
  placeholder = 'Select',
  searchPlaceholder = 'Search',
  emptyText = 'No matches',
  id,
  disabled,
  invalid,
  className,
  renderOption,
  ...aria
}: ComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const container = usePortalContainer();
  const baseId = useId();
  const listId = `${baseId}-list`;
  const nameId = `${baseId}-name`;
  const valueId = `${baseId}-value`;

  const selected = options.find((option) => option.value === value) ?? null;
  const visible = useMemo(
    () =>
      options
        .filter((option) => matches(option, query))
        .map((option, index) => ({ option, index }))
        .sort((a, b) => rank(a.option, query) - rank(b.option, query) || a.index - b.index)
        .map(({ option }) => option),
    [options, query],
  );
  const active = visible[Math.min(activeIndex, visible.length - 1)] ?? null;
  // Index-based ids: an option value may contain spaces, which an IDREF cannot.
  const optionId = (option: ComboboxOption) => `${baseId}-opt-${options.indexOf(option)}`;

  function openWith(nextOpen: boolean) {
    setOpen(nextOpen);
    if (nextOpen) {
      setQuery('');
      const selectedIndex = options.findIndex((option) => option.value === value);
      setActiveIndex(Math.max(selectedIndex, 0));
    }
  }

  function choose(option: ComboboxOption) {
    if (option.disabled) return;
    onValueChange(option.value);
    setOpen(false);
  }

  function move(delta: number) {
    if (visible.length === 0) return;
    const current = Math.min(activeIndex, visible.length - 1);
    const next = (current + delta + visible.length) % visible.length;
    setActiveIndex(next);
    const target = visible[next];
    if (target) document.getElementById(optionId(target))?.scrollIntoView?.({ block: 'nearest' });
  }

  function handleSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        move(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        move(-1);
        break;
      case 'Home':
        event.preventDefault();
        setActiveIndex(0);
        break;
      case 'End':
        event.preventDefault();
        setActiveIndex(Math.max(visible.length - 1, 0));
        break;
      case 'Enter':
        event.preventDefault();
        if (active) choose(active);
        break;
      case 'Tab':
        // Tab leaves the popup the way it would leave a native select.
        setOpen(false);
        break;
    }
  }

  // The field's own name, without the value: names the popup and the listbox.
  const fieldNameId = aria['aria-labelledby'] ?? (aria['aria-label'] ? nameId : undefined);
  const labelledBy = [aria['aria-labelledby'] ?? (aria['aria-label'] ? nameId : null), valueId]
    .filter(Boolean)
    .join(' ');

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={openWith}>
      {aria['aria-label'] && (
        <span id={nameId} hidden>
          {aria['aria-label']}
        </span>
      )}
      <PopoverPrimitive.Trigger
        id={id}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-labelledby={labelledBy}
        aria-invalid={invalid || undefined}
        onKeyDown={(event) => {
          if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !open) {
            event.preventDefault();
            openWith(true);
          }
        }}
        className={cn(
          'border-border-strong bg-card text-foreground rounded-control flex h-8 w-full items-center justify-between gap-2 border px-2.5 text-left text-[13px]',
          'focus-visible:border-primary focus-visible:ring-ring/30 transition-[border-color,box-shadow] duration-150 outline-none focus-visible:ring-[3px]',
          'data-[state=open]:border-primary aria-invalid:border-destructive',
          'disabled:bg-muted disabled:text-muted-foreground disabled:cursor-not-allowed',
          className,
        )}
      >
        <span id={valueId} className="flex min-w-0 items-center gap-2 truncate">
          {selected ? (
            <>
              {selected.code && (
                <span className="text-muted-foreground font-mono text-[12px]">{selected.code}</span>
              )}
              {/* A real space, so the name reads "en English", not "enEnglish". */}{' '}
              <span className="truncate">{selected.label}</span>
            </>
          ) : (
            <span className="text-muted-foreground">{placeholder}</span>
          )}
        </span>
        <ChevronDown aria-hidden="true" className="text-muted-foreground size-4 shrink-0" />
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal container={container}>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={4}
          aria-labelledby={fieldNameId}
          aria-label={fieldNameId ? undefined : placeholder}
          className={cn(
            'border-border bg-popover text-popover-foreground shadow-menu rounded-card z-50 w-[max(var(--radix-popover-trigger-width),220px)] overflow-hidden border',
            'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 duration-150',
          )}
        >
          <div className="border-border flex items-center gap-2 border-b px-2.5 py-2">
            <SearchIcon aria-hidden="true" className="text-muted-foreground size-4 shrink-0" />
            <input
              role="combobox"
              aria-expanded="true"
              aria-controls={visible.length > 0 ? listId : undefined}
              aria-autocomplete="list"
              aria-activedescendant={active ? optionId(active) : undefined}
              aria-label={searchPlaceholder}
              placeholder={searchPlaceholder}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={handleSearchKeyDown}
              className="text-foreground placeholder:text-placeholder min-w-0 flex-1 bg-transparent text-[13px] outline-none focus-visible:outline-none"
            />
          </div>
          <div className="max-h-64 overflow-y-auto p-1">
            {visible.length === 0 ? (
              <div
                role="status"
                className="text-muted-foreground px-2 py-6 text-center text-[13px]"
              >
                {emptyText}
              </div>
            ) : (
              <ul
                id={listId}
                role="listbox"
                aria-labelledby={fieldNameId}
                aria-label={fieldNameId ? undefined : placeholder}
              >
                {visible.map((option) => {
                  const isSelected = option.value === value;
                  const isActive = active?.value === option.value;
                  return (
                    <li
                      key={option.value}
                      id={optionId(option)}
                      role="option"
                      aria-selected={isSelected}
                      aria-disabled={option.disabled || undefined}
                      data-active={isActive || undefined}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseMove={() => setActiveIndex(visible.indexOf(option))}
                      onClick={() => choose(option)}
                      className={cn(
                        'rounded-control flex cursor-default items-center gap-2 px-2 py-1.5 text-[13px]',
                        'data-[active]:bg-primary-tint aria-disabled:text-muted-foreground aria-disabled:cursor-not-allowed',
                      )}
                    >
                      {renderOption ? (
                        renderOption(option)
                      ) : (
                        <>
                          {option.code !== undefined && (
                            <span className="text-muted-foreground w-11 shrink-0 font-mono text-[12px]">
                              {option.code}
                            </span>
                          )}{' '}
                          <span className="min-w-0 flex-1 truncate">{option.label}</span>
                          {option.badge && ' '}
                          {option.badge && (
                            <span className="border-border-strong text-muted-foreground rounded-[4px] border px-[5px] text-[11px]">
                              {option.badge}
                            </span>
                          )}
                        </>
                      )}
                      <Check
                        aria-hidden="true"
                        className={cn('text-primary size-4 shrink-0', !isSelected && 'invisible')}
                      />
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
