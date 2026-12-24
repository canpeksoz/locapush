/**
 * Which locale columns an export gets, and in what order.
 *
 * `Current view` exports the columns on screen, in the order the grid shows
 * them. `Whole project` exports all 55, and their order has to come from
 * somewhere: `project.locales` is stored in whatever order locales were added,
 * which would put column 40 next to column 3 for no reason a translator could
 * see. The shared registry is already ordered by English name with the source
 * locale first, so ordering by it gives a stable, readable column order — and
 * the same file twice for the same project.
 */

import { LOCALES, resolveLocale, isRtlLocale } from '@locapush/shared';

const REGISTRY_ORDER = new Map(LOCALES.map((locale, index) => [locale.code, index]));

/**
 * Registry order, with any code the registry does not know kept at the end in
 * the order given.
 *
 * An unknown code is not dropped. It is in the project document, so it has
 * translations, and silently omitting its column would lose them.
 */
export function orderLocales(codes: readonly string[]): string[] {
  const unknown = Number.MAX_SAFE_INTEGER;
  return [...codes]
    .map((code, index) => ({ code, index }))
    .sort((a, b) => {
      const left = REGISTRY_ORDER.get(a.code) ?? unknown;
      const right = REGISTRY_ORDER.get(b.code) ?? unknown;
      return left - right || a.index - b.index;
    })
    .map((entry) => entry.code);
}

/** `en, tr, ar` — the codes, as the design's scope card prints them. */
export function localeCodeList(codes: readonly string[]): string {
  return codes.join(', ');
}

/**
 * `English, Turkish, Arabic (RTL)` — the same list spelled out, for the title
 * attribute, because three codes are not self-explanatory to everyone who opens
 * this dialog.
 */
export function localeNameList(codes: readonly string[]): string {
  return codes
    .map((code) => {
      const name = resolveLocale(code)?.englishName ?? code;
      return isRtlLocale(code) ? `${name} (RTL)` : name;
    })
    .join(', ');
}
