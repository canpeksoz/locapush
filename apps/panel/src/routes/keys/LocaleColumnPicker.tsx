import { useMemo, useState } from 'react';
import { findLocale, isRtlLocale, resolveLocale, searchLocales } from '@locapush/shared';
import { Popover } from '@/routes/keys/Popover';
import { MAX_VISIBLE_LOCALES } from '@/routes/keys/layout';
import { cn } from '@/lib/utils';

/**
 * The column picker: `tr, ar · 2 of 55 ▾`.
 *
 * One or two locales, never none and never all 55. That is not a cosmetic
 * limit — a key's chip status is the worst status across the VISIBLE targets and
 * the coverage percentages are per visible column, so the visible set is what
 * the grid's numbers mean. Zero visible targets would leave every key reading
 * `empty` (correctly, and uselessly), and 55 would leave a row 1,400px wide.
 *
 * Choosing a third locale therefore replaces the older of the two rather than
 * being refused: the click always does the thing it looks like it does, and the
 * locale that leaves is the one the editor stopped looking at first.
 */
export function LocaleColumnPicker({
  targetLocales,
  visibleLocales,
  onChange,
}: {
  /** Every target locale of the project, in the order the project stores them. */
  targetLocales: readonly string[];
  visibleLocales: readonly string[];
  onChange: (locales: string[]) => void;
}) {
  const [query, setQuery] = useState('');

  const matches = useMemo(() => {
    const allowed = new Set(targetLocales);
    return searchLocales(query)
      .filter((info) => allowed.has(info.code))
      .map((info) => info.code)
      .concat(
        /*
         * A project may carry a code `searchLocales` cannot reach, and it still has to be pickable.
         *
         * `findLocale` is the right question HERE and `resolveLocale` is not, which is the one
         * place in this change where that is true: the test is "did the branch above already
         * produce this code", and that branch is `searchLocales`, which searches the registry. A
         * regional variant like `es-MX` is absent from the registry, so it lands here — and it is
         * matched on its NAME as well as its code now that `resolveLocale` can give it one, which
         * is what makes typing `mexican` find it rather than only `es-MX`.
         */
        targetLocales.filter((code) => {
          if (findLocale(code) !== undefined) return false;
          const needle = query.trim().toLowerCase();
          if (needle === '') return true;
          const info = resolveLocale(code);
          return (
            code.toLowerCase().includes(needle) ||
            (info?.englishName.toLowerCase().includes(needle) ?? false) ||
            (info?.nativeName.toLowerCase().includes(needle) ?? false)
          );
        }),
      );
  }, [query, targetLocales]);

  const toggle = (code: string) => {
    if (visibleLocales.includes(code)) {
      if (visibleLocales.length === 1) return;
      onChange(visibleLocales.filter((entry) => entry !== code));
      return;
    }
    if (visibleLocales.length < MAX_VISIBLE_LOCALES) {
      onChange([...visibleLocales, code]);
      return;
    }
    onChange([...visibleLocales.slice(1), code]);
  };

  const summary = `${visibleLocales.length} of ${String(targetLocales.length)}`;

  return (
    <Popover
      align="end"
      width="288px"
      title={`Locale columns: ${visibleLocales.join(', ')}, ${summary} chosen`}
      label={
        <span>
          <b className="font-semibold">{visibleLocales.join(', ')}</b>{' '}
          <span className="text-placeholder">· {summary} ▾</span>
        </span>
      }
    >
      {() => (
        <div>
          <input
            type="search"
            autoFocus
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
            aria-label="Search target locales"
            placeholder="Search by name or code…"
            className="border-input bg-muted focus-visible:border-primary focus-visible:ring-primary/15 mb-1 w-full rounded-md border px-2 py-1.5 text-xs focus-visible:ring-[3px] focus-visible:outline-none"
          />
          <p className="text-subtle-foreground px-2 pt-0.5 pb-1.5 text-[11px]">
            One or two columns. Choosing a third replaces the older one.
          </p>
          <div
            role="listbox"
            aria-multiselectable="true"
            aria-label="Locale columns"
            className="max-h-64 overflow-y-auto"
          >
            {matches.map((code) => {
              const info = findLocale(code);
              const selected = visibleLocales.includes(code);
              const isLastSelected = selected && visibleLocales.length === 1;
              return (
                <button
                  key={code}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  disabled={isLastSelected}
                  title={isLastSelected ? 'At least one locale column stays on screen.' : undefined}
                  onClick={() => {
                    toggle(code);
                  }}
                  className={cn(
                    'hover:bg-accent focus-visible:bg-accent flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs focus-visible:outline-none disabled:cursor-default disabled:opacity-70',
                    selected && 'bg-primary-tint',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'border-input flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border text-[9px] leading-none',
                      selected && 'border-primary bg-primary text-primary-foreground',
                    )}
                  >
                    {selected ? '✓' : ''}
                  </span>
                  <span className="font-mono text-[11px]">{code}</span>
                  <span className="truncate">{info?.englishName ?? code}</span>
                  {isRtlLocale(code) ? (
                    <span className="bg-rtl-badge text-rtl-badge-foreground ml-auto rounded-full px-1.5 text-[9px] font-semibold">
                      RTL
                    </span>
                  ) : null}
                </button>
              );
            })}
            {matches.length === 0 ? (
              <p className="text-subtle-foreground px-2 py-2 text-xs">No target locale matches.</p>
            ) : null}
          </div>
        </div>
      )}
    </Popover>
  );
}
