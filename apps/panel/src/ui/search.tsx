import { useRef, type ComponentProps, type KeyboardEvent } from 'react';
import { Search as SearchIcon, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Kbd } from './kbd';

export interface SearchProps extends Omit<ComponentProps<'input'>, 'type' | 'onChange' | 'value'> {
  value: string;
  onValueChange: (value: string) => void;
  /** Required: the field has no visible label. */
  'aria-label': string;
  /** Shortcut hint drawn at the right edge while the field is empty, e.g. `/` or `⌘ K`. */
  shortcut?: string;
}

/**
 * Search field: magnifier, input, shortcut hint, and a clear button once there
 * is text. Escape clears a non-empty field; on an empty one it lets the event
 * through so a surrounding sheet or dialog can close.
 */
export function Search({
  value,
  onValueChange,
  shortcut,
  className,
  onKeyDown,
  placeholder = 'Search',
  ...props
}: SearchProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.key === 'Escape' && value !== '') {
      event.preventDefault();
      event.stopPropagation();
      onValueChange('');
    }
  }

  return (
    <div
      data-slot="search"
      className={cn(
        'border-border-strong bg-card text-muted-foreground rounded-control flex h-8 items-center gap-2 border pr-1.5 pl-2.5',
        'focus-within:border-primary focus-within:ring-ring/30 transition-[border-color,box-shadow] duration-150 focus-within:ring-[3px]',
        className,
      )}
    >
      <SearchIcon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.5} />
      <input
        ref={inputRef}
        type="search"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        className="text-foreground placeholder:text-placeholder h-full min-w-0 flex-1 bg-transparent text-[13px] outline-none focus-visible:outline-none [&::-webkit-search-cancel-button]:appearance-none"
        {...props}
      />
      {value !== '' ? (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            onValueChange('');
            inputRef.current?.focus();
          }}
          className="hover:bg-accent hover:text-foreground focus-visible:ring-ring/30 inline-flex size-5 items-center justify-center rounded-[4px] outline-none focus-visible:ring-2"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      ) : shortcut ? (
        <Kbd aria-hidden="true">{shortcut}</Kbd>
      ) : null}
    </div>
  );
}
