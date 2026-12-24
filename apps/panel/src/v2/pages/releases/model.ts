/**
 * Pure logic for the Releases page: the word-level diff, the published text a pending change
 * replaces, and the sentence that explains a disabled Publish button.
 */

import { NEVER_PUBLISHED_VERSION } from '@locapush/shared';
import type { HistoryEntry } from '@/lib/keys';

export type DiffPart = { kind: 'same' | 'removed' | 'added'; text: string };

/** Words and the whitespace between them, so joining the parts gives the text back exactly. */
function tokens(text: string): string[] {
  return text.split(/(\s+)/).filter((token) => token !== '');
}

/**
 * A word-level diff (guideline 5, "Diff view"): longest common subsequence over words, with
 * adjacent parts of the same kind merged. Joining the `same` + `removed` parts gives `before`;
 * joining `same` + `added` gives `after`.
 */
export function wordDiff(before: string, after: string): DiffPart[] {
  const a = tokens(before);
  const b = tokens(after);
  // LCS table, (a.length + 1) x (b.length + 1). Strings in a release review are short.
  const table: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i]![j] =
        a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const parts: DiffPart[] = [];
  const push = (kind: DiffPart['kind'], text: string) => {
    const last = parts[parts.length - 1];
    if (last !== undefined && last.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push('same', a[i]!);
      i += 1;
      j += 1;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      push('removed', a[i]!);
      i += 1;
    } else {
      push('added', b[j]!);
      j += 1;
    }
  }
  while (i < a.length) push('removed', a[i++]!);
  while (j < b.length) push('added', b[j++]!);
  return parts;
}

/** What the panel can tell about the live text a pending key replaces. */
export type PublishedText =
  | { kind: 'new' }
  | { kind: 'changed'; before: string }
  /** The source text did not change since the publish (a translation did), or history is short. */
  | { kind: 'unknown' };

/**
 * When the CONTENT that is live was published, or `null` when the history cannot say.
 *
 * For an ordinary release that is the release's own date. A rollback is different: v3 "rollback to
 * v1" went live today, but what apps hold is v1's content, so "what changed since the publish" is
 * measured from v1. Measured from v3's date, a key created after v1 (and so absent from the live
 * bundle) had no `created` entry in the window and was listed as "Changed" (production,
 * 2026-11-11). A rollback to a rollback is followed to the release that first shipped the content.
 */
export function liveContentPublishedAt(
  releases:
    | readonly { version: number; publishedAt: Date | null; rolledBackTo: number | null }[]
    | undefined,
  publishedVersion: number,
): Date | null {
  let version = publishedVersion;
  // Each step goes to a strictly older version, so this ends; the guard is for a corrupt document.
  for (let hops = 0; hops <= (releases?.length ?? 0); hops += 1) {
    const release = releases?.find((candidate) => candidate.version === version);
    if (release === undefined) return null;
    if (release.rolledBackTo === null || release.rolledBackTo >= version) {
      return release.publishedAt;
    }
    version = release.rolledBackTo;
  }
  return null;
}

/**
 * Languages a release shipped, the way Overview and Settings count them: without the source
 * language. `ReleaseRecord.locales` lists every locale file, source first.
 */
export function releaseTargetCount(locales: readonly string[], sourceLocale: string): number {
  return locales.filter((locale) => locale !== sourceLocale).length;
}

/**
 * Whether a history entry is the key coming into existence: the New key dialog writes `created`,
 * and an import that CREATED the key writes `imported` with no `localeCount` (the count is present
 * only when the key already existed: `KeyHistoryDoc.localeCount`, and the drawer reads it the same
 * way, "Key created by a file import").
 */
function isCreation(entry: HistoryEntry): boolean {
  return entry.kind === 'created' || (entry.kind === 'imported' && entry.localeCount === undefined);
}

/**
 * From a key's recent history (newest first), the source text that was live at the last publish.
 *
 * `publishedAt` is when the live CONTENT was published ({@link liveContentPublishedAt}). Every
 * edit records `before` and `after`, so the OLDEST source-locale entry after `publishedAt`
 * holds the published text in its `before`. A creation after the publish (by the dialog or by an
 * import) means the key is new. A key whose source never moved since then — only a translation changed — reads `unknown`,
 * and so does a key whose history is longer than the capped read: the page then shows the current
 * text without a diff rather than guessing one.
 */
export function publishedSourceText(
  history: readonly HistoryEntry[],
  sourceLocale: string,
  publishedAt: Date | null,
  neverPublished: boolean,
): PublishedText {
  if (neverPublished) return { kind: 'new' };
  if (publishedAt === null) return { kind: 'unknown' };
  const since = publishedAt.getTime() / 1000;
  const after = history.filter((entry) => entry.at !== undefined && entry.at.seconds >= since);
  if (after.some(isCreation)) return { kind: 'new' };
  const sourceEdits = after.filter(
    (entry) => entry.locale === sourceLocale && entry.kind !== 'reviewed',
  );
  const oldest = sourceEdits[sourceEdits.length - 1];
  if (oldest === undefined) return { kind: 'unknown' };
  return { kind: 'changed', before: oldest.before };
}

export interface PublishState {
  /** Keys are still being read. */
  counting: boolean;
  keyCount: number;
  unpublishedCount: number;
  publishedVersion: number;
  busy: boolean;
  /** Whether my workspace role may publish (and so roll back). Read while `roleLoading`. */
  canPublish: boolean;
  roleLoading: boolean;
}

/** The topbar's disabled Publish says the same sentence (`shell/Topbar.tsx`). */
export const ROLE_CANNOT_PUBLISH = "Your role can't publish. Ask an admin or developer.";

/**
 * Why Publish is disabled, or `null` when it is enabled. Guideline: "Disabled publish explains
 * why". The role comes first, then the old Publish screen's `canPublish` rule, unchanged; the
 * server's own role check and "nothing changed" guard still stand behind both.
 */
export function publishBlockReason(state: PublishState): string | null {
  if (state.busy) return 'A release is being published.';
  if (state.counting || state.roleLoading) return 'Counting changes…';
  // Product ruling 2026-11-11: a role that cannot publish is not offered the button. Before, a
  // Translator could open the sheet and only the server refused.
  if (!state.canPublish) return ROLE_CANNOT_PUBLISH;
  if (state.keyCount === 0) return 'Add a key before you publish.';
  const neverPublished = state.publishedVersion === NEVER_PUBLISHED_VERSION;
  if (!neverPublished && state.unpublishedCount === 0) {
    return `No changes since v${String(state.publishedVersion)}.`;
  }
  return null;
}

/**
 * The rollback dialog's sentence about the versions between the one restored and the live one:
 * "v3 stays in history.", "v7 and v8 stay in history.", "v2, v3 and v4 stay in history.". Empty
 * when there is none. It starts with a space because it follows another sentence.
 */
export function stayInHistory(versions: readonly string[]): string {
  if (versions.length === 0) return '';
  if (versions.length === 1) return ` ${versions[0]!} stays in history.`;
  const head = versions.slice(0, -1).join(', ');
  return ` ${head} and ${versions[versions.length - 1]!} stay in history.`;
}
