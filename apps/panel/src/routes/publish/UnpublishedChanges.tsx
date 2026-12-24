import { useMemo } from 'react';
import { rollupStatus, shipsString } from '@locapush/shared';
import { StatusChip } from '@/components/ui/status-chip';
import { formatCount } from '@/project/project-identity';
import type { KeyRecord } from '@/lib/keys';

/** As many rows as `2f` draws before its `+ N more changes` line. */
export const VISIBLE_CHANGE_ROWS = 8;

/**
 * How many target locales this key will actually SHIP a string for.
 *
 * THE NUMERATOR AND THE DENOMINATOR ARE DRAWN FROM ONE ARRAY, and that is why
 * `locales` is an argument rather than something read off the key. This counted
 * the key's OWN `status` map through `statusCounts` and printed the total beside
 * `locales.length` -- two different sets, so a locale the key carried but the
 * project no longer lists counted towards a denominator it was not in, and a
 * locale the project lists but the key never grew was missing from both.
 *
 * It also answered a different question from the publisher's. `statusCounts`
 * reads statuses and nothing else; the publisher reads `translations` too, and a
 * blank string under a `reviewed` status ships nothing. Measured 2026-09-15 over
 * all 428 key documents of the live project, the two answers AGREE on every key
 * -- no live document carries a shape they disagree about -- so nothing on
 * screen was ever wrong. What is closed here is the risk that the next such
 * document makes the row promise a locale the publish omits: the count is now
 * `shipsString` from `@locapush/shared`, the same function `bundle-build.ts` filters
 * a locale file with.
 */
function shippingLocaleCount(
  key: KeyRecord,
  locales: readonly string[],
  sourceLocale: string,
): number {
  return locales.filter((locale) => shipsString(key, locale, sourceLocale)).length;
}

/**
 * The keys waiting to be published, from `2f`'s "Changes since v14" list.
 *
 * WHAT THIS LIST IS, AND WHERE IT DEPARTS FROM THE ARTBOARD. `2f` badges each
 * row `added` / `changed` / `removed`. The panel cannot compute that split, and
 * the reason is structural rather than a shortcut: the only record of what the
 * published version contains is the locale files in Storage, and the only thing
 * Firestore holds is `KeyDoc.dirty` — one boolean per key meaning "this key's
 * content differs from the published bundle". A dirty key that exists now is
 * either new since the release or changed since it, and nothing short of
 * downloading and diffing the bundle can say which; a REMOVED key has no
 * document left to put a row on at all. Inventing the badge would be asserting
 * a fact this screen cannot check, so the badge column carries the key's
 * rolled-up translation status instead — the same chip, the same vocabulary and
 * the same rollup rule the Keys grid uses (conflict report A5). The real
 * added/changed/removed counts are measured server-side during the publish and
 * come back on the release, which is where the history row then shows them.
 *
 * THE COUNT IS THE HEADER'S COUNT. The header pill runs a Firestore `count()`
 * aggregate over `dirty == true` (decision A3); this list counts the same flag
 * over the keys the screen has already loaded in full for coverage. Same
 * predicate, same unit — KEYS touched, not cell edits — so the two agree, and
 * counting in memory here avoids a second read of a number the screen is
 * already holding the inputs for.
 */
export function UnpublishedChanges({
  keys,
  sourceLocale,
  locales,
}: {
  keys: readonly KeyRecord[];
  sourceLocale: string;
  /** The project's target locales, which is what "of N locales" is measured against. */
  locales: readonly string[];
}) {
  const dirty = useMemo(
    () => keys.filter((key) => key.dirty).sort((a, b) => a.name.localeCompare(b.name)),
    [keys],
  );

  const shown = dirty.slice(0, VISIBLE_CHANGE_ROWS);
  const hidden = dirty.length - shown.length;

  return (
    <div className="border-border bg-card overflow-hidden rounded-xl border">
      <ul className="list-none p-0">
        {shown.map((key) => (
          <li
            key={key.id}
            className="border-border-hairline grid grid-cols-[84px_1fr_auto] items-baseline border-b last:border-b-0"
          >
            <span className="px-3 py-2">
              <StatusChip status={rollupStatus(key, { sourceLocale, visibleLocales: locales })} />
            </span>
            <span className="px-3 py-2 font-mono text-[12px] font-medium break-all">
              {key.name}
            </span>
            <span className="text-placeholder px-3 py-2 text-[11.5px] whitespace-nowrap">
              {shippingLocaleCount(key, locales, sourceLocale)} of {locales.length} locales
            </span>
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <p className="bg-muted text-placeholder border-border-hairline border-t px-3 py-2 text-[11.5px]">
          + {formatCount(hidden)} more
        </p>
      )}
    </div>
  );
}
