import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Search as SearchIcon } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle, Kbd } from '@/ui';
import { cn } from '@/lib/utils';
import {
  matches,
  usePaletteSources,
  type PaletteContext,
  type PaletteItem,
} from './palette-registry';
import { useReturnFocus } from './use-return-focus';

export interface PaletteGroup {
  title: string;
  items: readonly PaletteItem[];
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Pages, Projects and Actions, built by the shell for where the user is. */
  groups: readonly PaletteGroup[];
  navigate: (to: string) => void;
  /** Opens the shortcuts sheet (the footer's `? shortcuts`). */
  onShowShortcuts: () => void;
}

/** The board lists Keys first, then the shell's groups. */
const GROUP_ORDER = ['Keys', 'Pages', 'Projects', 'Actions'];

/** Results from the registered sources for one query; stale answers are dropped. */
function useSourceResults(query: string): PaletteGroup[] {
  const sources = usePaletteSources();
  const trimmed = query.trim();
  // Keyed by the query and sources they answer, so a stale answer is never shown.
  const [results, setResults] = useState<{
    query: string;
    sources: readonly unknown[];
    groups: PaletteGroup[];
  } | null>(null);
  useEffect(() => {
    if (trimmed === '' || sources.length === 0) return;
    let live = true;
    void Promise.all(
      sources.map(async (source): Promise<PaletteGroup> => {
        try {
          const items = await source.search(trimmed);
          return {
            title: source.group,
            items: items.map((item) => ({ ...item, id: `${source.id}:${item.id}` })),
          };
        } catch {
          return { title: source.group, items: [] };
        }
      }),
    ).then((groups) => {
      if (live) setResults({ query: trimmed, sources, groups });
    });
    return () => {
      live = false;
    };
  }, [trimmed, sources]);
  if (trimmed === '' || results === null) return [];
  return results.query === trimmed && results.sources === sources ? results.groups : [];
}

/** Merge groups of the same title and order them as the board does. */
function orderGroups(groups: readonly PaletteGroup[]): PaletteGroup[] {
  const byTitle = new Map<string, PaletteItem[]>();
  for (const group of groups) {
    if (group.items.length === 0) continue;
    byTitle.set(group.title, [...(byTitle.get(group.title) ?? []), ...group.items]);
  }
  const rank = (title: string) => {
    const index = GROUP_ORDER.indexOf(title);
    return index === -1 ? GROUP_ORDER.length : index;
  };
  return [...byTitle.entries()]
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([title, items]) => ({ title, items }));
}

/**
 * ⌘K (Palette artboard, PDF p37-38): one search field over Keys, Pages, Projects and Actions.
 * WAI-ARIA combobox over a grouped listbox, the same pattern as `@/ui` Combobox: focus stays in
 * the field, arrows move the active option, Enter runs it, ⌘Enter runs its alternate, Esc closes
 * and focus returns to where it was.
 */
export function CommandPalette({
  open,
  onOpenChange,
  groups,
  navigate,
  onShowShortcuts,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const onCloseAutoFocus = useReturnFocus(open);
  // Every opening starts empty, however the palette was closed (Esc, a result, ⌘K again).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery('');
      setActive(0);
    }
  }
  const sourceGroups = useSourceResults(open ? query : '');

  const visible = useMemo(() => {
    const local = groups.map((group) => ({
      title: group.title,
      items: group.items.filter((item) => matches(item, query)),
    }));
    return orderGroups([...sourceGroups, ...local]);
  }, [groups, query, sourceGroups]);
  const flat = useMemo(() => visible.flatMap((group) => group.items), [visible]);
  /** Where each group starts in `flat`, for the option ids. */
  const offsets = useMemo(
    () =>
      visible.reduce<number[]>(
        (starts, _group, i) => [
          ...starts,
          i === 0 ? 0 : starts[i - 1]! + visible[i - 1]!.items.length,
        ],
        [],
      ),
    [visible],
  );
  const activeIndex = Math.min(active, Math.max(0, flat.length - 1));
  const activeItem = flat[activeIndex];
  const optionId = (index: number) => `${listId}-option-${index}`;

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex]);

  const context: PaletteContext = {
    navigate: (to) => {
      onOpenChange(false);
      navigate(to);
    },
    close: () => onOpenChange(false),
  };

  const run = (item: PaletteItem | undefined, alt: boolean) => {
    if (item === undefined) return;
    (alt && item.performAlt ? item.performAlt : item.perform)(context);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive(flat.length === 0 ? 0 : (activeIndex + 1) % flat.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(flat.length === 0 ? 0 : (activeIndex - 1 + flat.length) % flat.length);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActive(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActive(Math.max(0, flat.length - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(activeItem, event.metaKey || event.ctrlKey);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={onCloseAutoFocus}
        className="top-[12vh] w-[560px] translate-y-0 gap-0 overflow-hidden p-0"
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <DialogDescription className="sr-only">
          Search keys, pages, projects and actions.
        </DialogDescription>
        <div className="border-border flex items-center gap-3 border-b px-4 py-3">
          <SearchIcon aria-hidden="true" className="text-muted-foreground size-4" />
          <input
            role="combobox"
            aria-label="Search keys, pages, projects and actions"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeItem ? optionId(activeIndex) : undefined}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="Search keys, pages, projects and actions"
            className="placeholder:text-placeholder min-w-0 flex-1 bg-transparent text-[15px] outline-none"
          />
          <Kbd>esc</Kbd>
        </div>
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label="Results"
          className="max-h-[360px] overflow-y-auto p-1.5"
        >
          {flat.length === 0 && (
            <p className="text-muted-foreground m-0 px-3 py-6 text-center text-[13px]">
              Nothing matches. Try a key name or a page.
            </p>
          )}
          {visible.map((group, groupIndex) => {
            const headingId = `${listId}-${group.title}`;
            return (
              <div key={group.title} role="group" aria-labelledby={headingId}>
                <div id={headingId} className="text-muted-foreground px-2.5 pt-2 pb-1 text-[12px]">
                  {group.title}
                </div>
                {group.items.map((item, position) => {
                  const itemIndex = (offsets[groupIndex] ?? 0) + position;
                  const selected = itemIndex === activeIndex;
                  return (
                    <div
                      key={item.id}
                      id={optionId(itemIndex)}
                      data-index={itemIndex}
                      role="option"
                      aria-selected={selected}
                      onMouseMove={() => setActive(itemIndex)}
                      onClick={(event) => run(item, event.metaKey || event.ctrlKey)}
                      className={cn(
                        'rounded-control flex cursor-pointer items-center gap-3 px-2.5 py-2 text-[13px]',
                        selected && 'bg-primary-tint',
                      )}
                    >
                      <span className={cn('min-w-0 flex-1 truncate', item.mono && 'font-mono')}>
                        {item.prefix && <span className="text-faint">{item.prefix}</span>}
                        {item.label}
                      </span>
                      {item.meta && (
                        <span className="text-muted-foreground max-w-[45%] truncate text-[12px]">
                          {item.meta}
                        </span>
                      )}
                      {item.kbd && <Kbd aria-hidden="true">{item.kbd}</Kbd>}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        <div className="border-border text-muted-foreground flex items-center gap-4 border-t px-4 py-2.5 text-[12px]">
          <span>↑↓ move</span>
          <span>↵ open</span>
          <span>⌘↵ open in focus mode</span>
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => {
              onOpenChange(false);
              onShowShortcuts();
            }}
            className="hover:text-foreground rounded-control focus-visible:ring-ring/30 outline-none focus-visible:ring-[3px]"
          >
            ? shortcuts
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
