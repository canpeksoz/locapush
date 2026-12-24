import { useId, useState } from 'react';
import { isRtlLocale, resolveLocale, searchLocales, type LocaleInfo } from '@locapush/shared';
import { FieldLabel } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Pill } from '@/components/ui/pill';

/** More than this and the list stops being a list; the answer is to keep typing. */
const MAX_RESULTS = 8;

/**
 * A row in the result list.
 *
 * `synthesised` is true for the one candidate that came from {@link resolveLocale} rather than the
 * registry. It is carried on the row instead of recomputed in the render, because "is this code in
 * `LOCALES`" and "did this row come from the typed query" are different questions and only the
 * second one is what the badge is about.
 */
type Result = { locale: LocaleInfo; synthesised: boolean };

/**
 * The searchable locale field the design asks for in two places — the source-locale picker and
 * "Add locale — search by name or code…".
 *
 * `searchLocales` from `@locapush/shared` does the matching, so the panel searches code, English name
 * and native name exactly the way every other surface will. Results only appear once something has
 * been typed: an empty query matches all 60-odd locales, and a wall of them under an empty field is
 * not a picker.
 *
 * REGIONAL VARIANTS ARE TYPED, NOT BROWSED. `searchLocales` filters `LOCALES`, so before this
 * change `es-MX`, `pt-PT` and `fr-CA` could not be found or added at all — and this component is
 * the only "add a target locale" control in the panel, so the registry's omissions were a hard
 * ceiling on the product. `resolveLocale` (see its doc comment for what it takes to accept a code)
 * lifts that ceiling, but it describes an open set: every registered language crossed with every
 * real region. An open set cannot be listed, so it is only ever reached by typing the code —
 * `es` still returns the registry's Spanish entries and nothing else, and the synthesised row
 * appears only for a query that resolves whole.
 *
 * It is offered FIRST because when it exists the query was a complete tag, which is a more exact
 * answer than any substring match, and it is marked so the reader understands they are adding a
 * regional variant rather than that the list had been hiding one.
 */
export function LocaleSearch({
  label,
  placeholder = 'Search by name or code…',
  exclude = [],
  onPick,
}: {
  label: string;
  placeholder?: string;
  /** Codes that must not be offered at all, e.g. locales already chosen as targets. */
  exclude?: readonly string[];
  onPick: (locale: LocaleInfo) => void;
}) {
  const [query, setQuery] = useState('');
  const inputId = useId();

  const registry: Result[] = searchLocales(query).map((locale) => ({
    locale,
    synthesised: false,
  }));

  /*
   * `resolveLocale` returns the registry entry for a registered code, so the dedupe below is what
   * keeps `en` or `pt-BR` from appearing twice — the synthesised row is only ever the codes the
   * registry does not carry. `exclude` is checked against the CANONICAL code `resolveLocale`
   * returns, not against what was typed, so `es-mx` is recognised as an already-chosen `es-MX`.
   */
  const resolved = query.trim() === '' ? undefined : resolveLocale(query);
  const extra: Result[] =
    resolved !== undefined && !registry.some((result) => result.locale.code === resolved.code)
      ? [{ locale: resolved, synthesised: true }]
      : [];

  const matches = [...extra, ...registry].filter((result) => !exclude.includes(result.locale.code));
  const shown = matches.slice(0, MAX_RESULTS);
  const hidden = matches.length - shown.length;

  return (
    <div>
      <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
      <Input
        id={inputId}
        type="search"
        autoComplete="off"
        value={query}
        placeholder={placeholder}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
      />
      {query.trim() !== '' && (
        <ul className="border-border mt-1.5 max-h-52 overflow-y-auto rounded-md border">
          {shown.length === 0 && (
            <li className="text-muted-foreground px-2.5 py-2 text-[12px]">
              No locale matches “{query}”.
            </li>
          )}
          {shown.map(({ locale, synthesised }) => (
            <li key={locale.code} className="border-border-hairline border-b last:border-b-0">
              <button
                type="button"
                className="hover:bg-accent flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[12.5px]"
                onClick={() => {
                  onPick(locale);
                  setQuery('');
                }}
              >
                <span className="font-medium">{locale.englishName}</span>
                <span className="text-muted-foreground font-mono text-[11.5px]">{locale.code}</span>
                <span className="text-faint truncate text-[11.5px]">{locale.nativeName}</span>
                <span className="ml-auto flex items-center gap-1.5">
                  {synthesised && (
                    <Pill tone="neutral" className="text-[10px]">
                      Regional variant
                    </Pill>
                  )}
                  {isRtlLocale(locale.code) && (
                    <Pill tone="rtl" className="text-[10px]">
                      RTL
                    </Pill>
                  )}
                </span>
              </button>
            </li>
          ))}
          {hidden > 0 && (
            <li className="text-faint px-2.5 py-1.5 text-[11.5px]">
              + {hidden} more — keep typing to narrow it down
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
