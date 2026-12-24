import { useMemo } from 'react';
import {
  PLURAL_CATEGORY_ORDER,
  buildIcuPlural,
  categoriesMissingNumber,
  extractPlaceholders,
  resolveLocale,
  categoriesShowingNumber,
  isRtlLocale,
  parseIcuPlural,
  pluralCategories,
  brokenIcuQuoting,
  validatePluralCategories,
  type PluralCategory,
} from '@locapush/shared';
import { cn } from '@/lib/utils';

/** The argument a plural switches on when neither the target nor the source names one. */
const FALLBACK_ARGUMENT = 'count';

function languageName(locale: string): string {
  return resolveLocale(locale)?.englishName ?? locale;
}

/**
 * The plural editor of `1c`: all six CLDR slots, every time.
 *
 * Showing only the categories a locale uses was the build document's rule and it
 * lost — see `docs/design-conflict-report.md` B8. Six slots with the unused ones
 * dashed and named ("Not used in Turkish") teaches the shape of the data; three
 * slots leave a translator wondering whether the tool or the language is missing
 * the other three. `pluralCategories` decides which are which; this file never
 * hardcodes a language's forms.
 *
 * The stored string is read and written only through `parseIcuPlural` and
 * `buildIcuPlural`. A string outside the supported subset is shown raw and said
 * to be raw, because rewriting a plural nobody here understands would destroy the
 * one copy of it.
 */
export function PluralEditor({
  locale,
  sourceLocale,
  sourceText,
  value,
  onChange,
}: {
  /** The target locale the drawer is showing. */
  locale: string;
  sourceLocale: string;
  /** The source locale's string, printed underneath as the artboard has it. */
  sourceText: string;
  /** The stored ICU string for `locale`, or '' when the cell is a hole. */
  value: string;
  onChange: (icu: string) => void;
}) {
  const allowed = useMemo(() => pluralCategories(locale), [locale]);
  const parsed = useMemo(() => parseIcuPlural(value), [value]);
  const parsedSource = useMemo(() => parseIcuPlural(sourceText), [sourceText]);

  /** Non-empty and unparsable: real data in a shape this editor must not touch. */
  const unsupported = value.trim() !== '' && parsed === undefined;

  const argumentName =
    parsed?.argumentName ??
    parsedSource?.argumentName ??
    extractPlaceholders(sourceText)[0] ??
    FALLBACK_ARGUMENT;

  const forms = parsed?.categories ?? {};
  const validation = validatePluralCategories(locale, value);
  const missing = validation.ok ? [] : validation.missing;
  const rtl = isRtlLocale(locale);

  /**
   * The forms that drop the `#` their source counterpart carries — the number the plural
   * exists to print.
   *
   * THE SAME FUNCTION THE MACHINE-TRANSLATION GATE REJECTS ON. `validateTranslation` in
   * `functions/src/mt/request.ts` calls `categoriesMissingNumber` too, and so does the import
   * preview, because the product owner's rule (2026-09-11) is explicitly not only for machine
   * output: "The rule applies to human edits and imports too." One implementation means a
   * hand-typed form the drawer stays quiet about cannot be one the worker would have refused.
   *
   * It WARNS, it does not block. The drawer already treats a plural missing a whole form that
   * way, a person editing here is looking at the string a machine's reviewer never sees, and
   * the rule has a legitimate exception a human owns: Arabic `zero` is exactly none, and
   * "لا توجد عناصر" needs no numeral. Machine output has no such judgement behind it, which is
   * why the same finding is terminal there and advisory here.
   */
  const missingNumber = categoriesMissingNumber(locale, sourceText, value);
  const sourceNumberCategories = categoriesShowingNumber(sourceText);

  /**
   * Forms whose apostrophes stop the string rendering at all (2026-09-12).
   *
   * UNLIKE THE `#` RULE ABOVE, THIS HAS NO LEGITIMATE HUMAN EXCEPTION, which is why it reads as
   * an error rather than as advice. A lone `'` before `{` or `}` opens an ICU quote, and a
   * literal brace is unreachable inside the subset this editor can even open — `parseIcuPlural`
   * refuses `'{'` — so nobody can have meant it. What it costs is measured: `MessageFormat`
   * throws on `l'{name}` and the SDK falls back to the source locale, so the form does not
   * publish wrongly, it does not publish at all.
   *
   * The machine lane REPAIRS this instead of reporting it (`normalizeIcuQuoting`, called by the
   * worker), because there no intent is possible either and an empty cell is worse than a
   * doubled apostrophe. Here a person typed it, so they are told and they fix it.
   */
  const brokenQuoting = PLURAL_CATEGORY_ORDER.filter(
    (category) =>
      forms[category] !== undefined &&
      brokenIcuQuoting(`{${argumentName}, plural, ${category}{${forms[category]}}}`),
  );

  const write = (category: PluralCategory, text: string) => {
    const next: Partial<Record<PluralCategory, string>> = {};
    for (const key of allowed) {
      const candidate = key === category ? text : (forms[key] ?? '');
      // An empty slot is left OUT of the string rather than written as `one{}`,
      // so `validatePluralCategories` reports it as missing instead of the
      // document claiming a form it does not have.
      if (candidate !== '') next[key] = candidate;
    }
    onChange(Object.keys(next).length === 0 ? '' : buildIcuPlural(argumentName, next));
  };

  return (
    <section aria-label={`Plural forms — ${languageName(locale)}`}>
      <h3 className="text-subtle-foreground mb-1.5 text-[10.5px] font-semibold tracking-[.5px] uppercase">
        Plural forms — {languageName(locale)}
      </h3>

      {unsupported ? (
        <div className="border-status-outdated-border bg-status-outdated rounded-md border p-2.5">
          <p className="text-status-outdated-foreground text-[11.5px] leading-[1.5]">
            This string is not the one-argument ICU plural this editor understands, so it is shown
            as stored and left alone. Editing it here would rewrite it; edit it in the grid instead.
          </p>
          <pre
            dir={rtl ? 'rtl' : 'ltr'}
            className="bg-card border-border mt-2 overflow-x-auto rounded-md border p-2 font-mono text-[11.5px] whitespace-pre-wrap"
          >
            {value}
          </pre>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {PLURAL_CATEGORY_ORDER.map((category) => {
            const usable = allowed.includes(category);
            return (
              <div key={category} className="grid grid-cols-[52px_1fr] items-center gap-2">
                <span
                  className={cn(
                    'font-mono text-[11px] font-medium',
                    usable ? 'text-muted-foreground' : 'text-[#c2c2c8]',
                  )}
                >
                  {category}
                </span>
                {usable ? (
                  <input
                    type="text"
                    dir={rtl ? 'rtl' : 'ltr'}
                    value={forms[category] ?? ''}
                    aria-label={`${category} form in ${languageName(locale)}`}
                    aria-invalid={
                      missing.includes(category) || missingNumber.includes(category)
                        ? true
                        : undefined
                    }
                    onChange={(event) => {
                      write(category, event.target.value);
                    }}
                    className={cn(
                      'bg-card focus-visible:border-primary w-full rounded-md border px-2.5 py-1.5 text-[12.5px] outline-none',
                      missing.includes(category)
                        ? 'border-destructive-border'
                        : missingNumber.includes(category)
                          ? 'border-status-outdated-border'
                          : 'border-border',
                      rtl && 'font-arabic',
                    )}
                  />
                ) : (
                  <input
                    type="text"
                    disabled
                    readOnly
                    value={`Not used in ${languageName(locale)}`}
                    aria-label={`${category} form in ${languageName(locale)}`}
                    className="border-border-hairline bg-muted w-full rounded-md border border-dashed px-2.5 py-1.5 text-xs text-[#b9b9c0]"
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      <p className="text-faint mt-1.5 text-[11px]">
        {languageName(sourceLocale)} source: <em>&ldquo;{sourceText}&rdquo;</em>
        {parsedSource === undefined
          ? null
          : ` · ${PLURAL_CATEGORY_ORDER.filter(
              (category) => parsedSource.categories[category] !== undefined,
            ).join(', ')}`}
      </p>

      {missing.length === 0 || unsupported ? null : (
        <p role="alert" className="text-destructive mt-1.5 text-[11.5px]">
          {languageName(locale)} needs a form for {missing.join(', ')}. Until it does, the app falls
          back to the source string for those counts.
        </p>
      )}

      {/*
        The `#` rule, in the one place a human edits a plural form. It is separate from the
        missing-form alert above and never overlaps it: a category the translation does not
        declare is a missing FORM, and `categoriesMissingNumber` deliberately says nothing about
        one. Both are `role="alert"`, both are advisory, and neither disables Save.
      */}
      {missingNumber.length === 0 || unsupported ? null : (
        <p role="alert" className="text-status-outdated-foreground mt-1.5 text-[11.5px]">
          # is where the number appears. {languageName(sourceLocale)} shows it in{' '}
          {sourceNumberCategories.join(', ')}; {missingNumber.join(', ')} here{' '}
          {missingNumber.length === 1 ? 'does' : 'do'} not, so{' '}
          {missingNumber.length === 1 ? 'that form' : 'those forms'} will publish without the count.
        </p>
      )}
      {brokenQuoting.length === 0 || unsupported ? null : (
        <p role="alert" className="text-destructive mt-1.5 text-[11.5px]">
          ICU reads a &lsquo; before {'{'} or {'}'} as a quote, so{' '}
          {brokenQuoting.length === 1 ? 'this form does' : 'these forms do'} not render at all and
          the app shows the source string instead: {brokenQuoting.join(', ')}. Double the apostrophe
          &mdash; <code>l&apos;&apos;{'{name}'}</code>, not <code>l&apos;{'{name}'}</code>.
        </p>
      )}
    </section>
  );
}
