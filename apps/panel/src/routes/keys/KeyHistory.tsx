import { SYSTEM_MT_ACTOR, resolveLocale, type LocapushTimestamp } from '@locapush/shared';
import type { HistoryEntry } from '@/lib/keys';

/**
 * The dot colours from the design's own data script: green for review, primary
 * blue for a human edit, amber for machine translation, grey for the key's
 * beginning.
 */
const DOT_CLASSES: Record<HistoryEntry['kind'], string> = {
  reviewed: 'bg-[#2e9e5b]',
  edited: 'bg-primary',
  machine: 'bg-status-machine-dot',
  created: 'bg-[#b9b9c0]',
  imported: 'bg-[#b9b9c0]',
};

export function historyDotClass(kind: HistoryEntry['kind']): string {
  return DOT_CLASSES[kind];
}

/** Who did it, in the second person where that is true and by uid where it is not. */
function actorOf(by: string, uid: string): string {
  if (by === uid) return 'you';
  if (by === SYSTEM_MT_ACTOR) return 'machine translation';
  return by === '' ? 'someone' : by;
}

function quote(entry: HistoryEntry): string {
  if (entry.before === '' || entry.after === '') return '';
  return ` — "${entry.after}" for "${entry.before}"`;
}

/**
 * One sentence per entry, derived from `kind`.
 *
 * The history document carries no prose — `docs/design-conflict-report.md` C3
 * added `kind` precisely so the sentence is computed here rather than stored, and
 * made `locale` optional because "key created" belongs to no locale. So an entry
 * without a locale says it has none instead of being handed the source locale,
 * which would read as a claim about a translation that never happened.
 */
export function historySentence(
  entry: HistoryEntry,
  uid: string,
  /** How an engine's write is named. Both UIs say "Auto translated" (2026-11-09). */
  machineLabel = 'Auto translated',
): string {
  const actor = actorOf(entry.by, uid);
  const language =
    entry.locale === undefined ? null : (resolveLocale(entry.locale)?.englishName ?? entry.locale);

  switch (entry.kind) {
    case 'created':
      return `Key created by ${actor}`;
    case 'imported':
      if (language !== null) return `Imported into ${language} from a file by ${actor}`;
      // A locale-less import on an EXISTING key is the multi-locale case, and it carries the
      // number of locales it wrote — see `KeyHistoryDoc.localeCount`. An entry with NO count is
      // one this lane only ever writes for a creation, and is also how an entry from before the
      // field existed arrives, so both keep the sentence this drawer has always printed rather
      // than being handed a count that was never recorded.
      if (entry.localeCount === undefined) return 'Key created by a file import';
      // A count of zero is a real import: one that changed the description and no translation.
      // It says who and how, and claims nothing about locales, because it touched none.
      return entry.localeCount === 0
        ? `Imported from a file by ${actor}`
        : `Imported from a file by ${actor}, across ${String(entry.localeCount)} ${
            entry.localeCount === 1 ? 'locale' : 'locales'
          }`;
    case 'machine':
      if (language === null) return `${machineLabel}, with no locale recorded`;
      // A machine translation over a non-empty cell replaced one the source had
      // outgrown, which is the design's "(source changed)".
      return entry.before === ''
        ? `${machineLabel} into ${language}`
        : `${machineLabel} into ${language} (source changed)`;
    case 'reviewed':
      return language === null
        ? `Marked reviewed by ${actor}, across the whole key`
        : `Marked ${language} reviewed by ${actor}`;
    case 'edited':
      return language === null
        ? `Edited by ${actor}, with no locale recorded${quote(entry)}`
        : `Edited in ${language} by ${actor}${quote(entry)}`;
  }
}

const WHEN_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** A `serverTimestamp()` has not resolved on the write that made it, so it can be absent. */
export function historyWhen(at: LocapushTimestamp | undefined): string {
  if (at === undefined) return 'just now';
  return WHEN_FORMAT.format(new Date(at.seconds * 1000));
}

export function KeyHistory({
  entries,
  uid,
  pending,
  error,
}: {
  entries: readonly HistoryEntry[];
  uid: string;
  pending: boolean;
  error: Error | null;
}) {
  return (
    <section aria-label="History">
      <h3 className="text-subtle-foreground mb-1.5 text-[10.5px] font-semibold tracking-[.5px] uppercase">
        History
      </h3>
      {error !== null ? (
        <p className="text-destructive text-xs" role="alert">
          Could not load this key&rsquo;s history: {error.message}
        </p>
      ) : pending ? (
        <p className="text-faint text-xs">Loading history…</p>
      ) : entries.length === 0 ? (
        <p className="text-faint text-xs">Nothing has happened to this key yet.</p>
      ) : (
        <ul className="flex flex-col">
          {entries.map((entry) => (
            <li
              key={entry.id}
              className="border-border-hairline flex items-baseline gap-2.5 border-b py-1.5 last:border-b-0"
            >
              <span
                aria-hidden="true"
                className={`relative top-px size-[7px] shrink-0 rounded-full ${historyDotClass(entry.kind)}`}
              />
              <span className="flex-1 text-xs text-[#3e3e45]">{historySentence(entry, uid)}</span>
              <span className="text-placeholder font-mono text-[10.5px] whitespace-nowrap">
                {historyWhen(entry.at)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
