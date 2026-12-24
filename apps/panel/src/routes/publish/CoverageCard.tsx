import { useMemo } from 'react';
import {
  coverageByLocale,
  resolveLocale,
  fullyTranslatedLocales,
  lowestCoverage,
  type KeyState,
} from '@locapush/shared';

/**
 * How many rows the "Lowest coverage" list shows.
 *
 * Four, as `1e` draws it. The list is a prompt, not a report: it exists so the
 * person about to publish can see which locales will fall back to the source
 * string, and a list of all 55 would be the coverage column of the Keys grid
 * printed sideways.
 */
export const LOWEST_COVERAGE_LIMIT = 4;

/**
 * The progress track's grey.
 *
 * A literal rather than a token, for the reason `project-identity.ts` gives for
 * the project accents: `index.css` holds tokens for ROLES the panel shares, and
 * nothing else in the product is a progress track. `#EFEFF2` is the design's own
 * value and sits between `--subtle` and `--secondary`; rounding it to either
 * would be adjusting the design to the token list.
 */
const TRACK = '#EFEFF2';

/** Integer percent, and 0 rather than NaN for a project with no target locales. */
function share(part: number, total: number): number {
  return total === 0 ? 0 : Math.round((part / total) * 100);
}

/**
 * The publish sidebar's coverage card: `1e`'s content in `2f`'s layout.
 *
 * THIS IS DECISION B7, and it is the one place the older design pass wins. `1e`
 * has both a _Locale coverage_ headline and a _Lowest coverage_ list with
 * per-locale bars; `2f` kept the headline and dropped the list. The build
 * document requires the list, so `1e`'s sidebar content goes into `2f`'s layout.
 *
 * COVERAGE IS COMPUTED LIVE, from the keys this screen already holds, and never
 * read off `ReleaseDoc.coverage`. That stored snapshot exists for the two
 * screens that never load keys — the projects list and a release row — and is
 * what coverage WAS at publish time. On this screen it would answer the wrong
 * question: the number beside the Publish button has to describe the draft that
 * is about to ship, not the release it is replacing.
 *
 * The bars are `aria-hidden`: each one duplicates a percentage that is already
 * printed beside it as text, and the headline bar restates
 * `41 of 55 locales fully translated`. A progressbar role here would make a
 * screen reader announce every number twice.
 */
export function CoverageCard({
  keys,
  sourceLocale,
  locales,
}: {
  keys: readonly KeyState[];
  sourceLocale: string;
  /** The project's TARGET locales; the source locale is the yardstick, not one of them. */
  locales: readonly string[];
}) {
  const byLocale = useMemo(
    () => coverageByLocale(keys, { sourceLocale, locales }),
    [keys, locales, sourceLocale],
  );
  const complete = useMemo(() => fullyTranslatedLocales(byLocale), [byLocale]);
  const lowest = useMemo(() => lowestCoverage(byLocale, LOWEST_COVERAGE_LIMIT), [byLocale]);

  const total = locales.length;
  const fullyTranslated = complete.length;

  return (
    <section
      aria-labelledby="coverage-heading"
      className="border-border bg-card rounded-xl border p-[18px]"
    >
      <h2 id="coverage-heading" className="mb-3 text-[13px] font-semibold">
        Locale coverage
      </h2>
      <p className="mb-2 flex items-baseline gap-1.5">
        <span className="text-[24px] leading-none font-bold">{fullyTranslated}</span>
        {/* "TARGET locales", because the release sentence above this card counts locale FILES and
            includes the source, so the two numbers differ by one and neither used to say why. See
            `describeReleaseOutcome`. */}
        <span className="text-muted-foreground text-[13px]">
          of {total} target {total === 1 ? 'locale' : 'locales'} fully translated
        </span>
      </p>
      <div
        aria-hidden="true"
        className="h-2 overflow-hidden rounded-full"
        style={{ background: TRACK }}
      >
        <div
          className="bg-primary h-full rounded-full"
          style={{ width: `${String(share(fullyTranslated, total))}%` }}
        />
      </div>

      {lowest.length === 0 ? (
        // Not an empty list with a heading over it: "Lowest coverage" followed by
        // nothing reads as a list that failed to load. `lowestCoverage` excludes
        // anything at 100%, so an empty result means there is no lowest.
        <p className="text-muted-foreground mt-4 text-[12px]">
          {total === 0
            ? 'This project has no target locales yet.'
            : 'Every locale is fully translated — nothing will fall back to the source string.'}
        </p>
      ) : (
        <>
          <h3 className="text-subtle-foreground mt-4 mb-2 text-[10.5px] font-semibold tracking-[.5px] uppercase">
            Lowest coverage
          </h3>
          <ul className="list-none p-0">
            {lowest.map((entry) => (
              <li key={entry.locale} className="flex items-center gap-2.5 py-1">
                <span className="w-6 font-mono text-[11px] font-medium">{entry.locale}</span>
                <span className="text-muted-foreground flex-1 truncate text-[12px]">
                  {resolveLocale(entry.locale)?.englishName ?? entry.locale}
                </span>
                <span
                  aria-hidden="true"
                  className="h-[5px] w-[90px] overflow-hidden rounded-full"
                  style={{ background: TRACK }}
                >
                  <span
                    className="bg-status-machine-dot block h-full rounded-full"
                    style={{ width: `${String(entry.percent)}%` }}
                  />
                </span>
                <span className="text-placeholder w-8 text-right font-mono text-[11px]">
                  {entry.percent}%
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
