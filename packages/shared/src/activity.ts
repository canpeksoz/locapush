/**
 * The activity feed's vocabulary and the import history's shape, shared by the server that writes
 * them (`functions/src/workspaces/activity.ts`, `functions/src/workspaces/imports.ts`) and the panel
 * that reads them (Home's feed, the Import & Export page's "Recent imports").
 *
 * ONE SENTENCE BUILDER. The server stores `payload.summary` built by {@link activitySummary}; Home
 * prints it, and falls back to the same function for an entry whose summary is missing, so a type
 * the feed knows can never render as its raw identifier.
 */

import type { LocapushTimestamp } from './firestore';
import { resolveLocale } from './locales';
import type { WorkspaceRole } from './workspaces';

export type ActivityType =
  | 'release.published'
  | 'release.rolled_back'
  | 'translation_run.done'
  /** Item 5a: an import was committed and recorded by `recordImport`. */
  | 'import.committed'
  /** Item 5a: `setMemberRole` moved a member's role or a translator's languages. */
  | 'member.role_changed'
  /** Item 5a: `removeMember` removed somebody else. */
  | 'member.removed'
  /** Item 5a: `removeMember` called on yourself. */
  | 'member.left'
  /** Item 5a: `createInvite` invited an address. */
  | 'member.invited'
  /** Item 5a: `acceptInvites` created a membership (never for an existing member). */
  | 'member.joined'
  /** Company domains (2026-11-09): `registerCompany` registered a company's email domain. */
  | 'company.registered'
  /** Company domains (2026-11-09): `removeCompany` removed one. */
  | 'company.removed';

export const ACTIVITY_TYPES: readonly ActivityType[] = [
  'release.published',
  'release.rolled_back',
  'translation_run.done',
  'import.committed',
  'member.role_changed',
  'member.removed',
  'member.left',
  'member.invited',
  'member.joined',
  'company.registered',
  'company.removed',
];

export function isActivityType(value: unknown): value is ActivityType {
  return typeof value === 'string' && (ACTIVITY_TYPES as readonly string[]).includes(value);
}

/** The formats an import can arrive in, as `lib/import/parse.ts` detects them. */
export const IMPORT_FILE_FORMATS = ['json', 'arb', 'csv', 'xlsx', 'xliff'] as const;
export type ImportFileFormat = (typeof IMPORT_FILE_FORMATS)[number];

export function isImportFileFormat(value: unknown): value is ImportFileFormat {
  return typeof value === 'string' && (IMPORT_FILE_FORMATS as readonly string[]).includes(value);
}

/**
 * `projects/{projectId}/imports/{id}` — one committed import. Written by the `recordImport`
 * callable only (the rules make the collection read-only for clients); read by every workspace
 * role of the project's workspace.
 *
 * The counts are KEYS, not cells: `added` keys the import created, `updated` existing keys it
 * changed, `unchanged` existing keys the file named and the import left alone. `locales` are the
 * languages it wrote, in file order. `complete` is false when the import stopped part way.
 */
export interface ImportHistoryDoc {
  /** The uid that ran the import (the callable's caller, never a client-supplied field). */
  by: string;
  /** The short name Home and the history list print, from the membership's address. */
  byName: string;
  at: LocapushTimestamp;
  fileName: string;
  format: ImportFileFormat;
  added: number;
  updated: number;
  unchanged: number;
  locales: string[];
  complete: boolean;
}

/**
 * A short name for the feed, from a membership's address: the first part of the local part,
 * capitalised (`ece.k@locapush.com` → `Ece`). Membership documents store the address, not a display
 * name, so this is the only name there is to print.
 */
export function actorNameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? '';
  const first = local.split(/[._+-]+/).find((part) => part !== '') ?? '';
  return first === '' ? '' : first.charAt(0).toUpperCase() + first.slice(1);
}

/**
 * The name a feed row prints for whoever did it. A membership stores an address and no display
 * name, so the stored name is {@link actorNameFromEmail}'s (`cempekoz@…` → `Cempekoz`). The one
 * display name the panel does know is the signed-in person's own, so their own entries use it;
 * everyone else's keep the stored name.
 */
export function actorDisplayName(
  storedName: string,
  actor: string,
  viewer: { uid: string; displayName?: string | null } | null | undefined,
): string {
  const own = (viewer?.displayName ?? '').trim();
  return viewer != null && actor !== '' && actor === viewer.uid && own !== '' ? own : storedName;
}

const ROLE_WORDS: Record<WorkspaceRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  developer: 'Developer',
  translator: 'Translator',
  viewer: 'Viewer',
};

function roleWord(value: unknown): string {
  return typeof value === 'string' && value in ROLE_WORDS
    ? ROLE_WORDS[value as WorkspaceRole]
    : 'a new role';
}

function count(value: number): string {
  return value.toLocaleString('en-US');
}

function plural(value: number, one: string, many: string): string {
  return `${count(value)} ${value === 1 ? one : many}`;
}

function languageName(code: string): string {
  return resolveLocale(code)?.englishName ?? code;
}

/**
 * What an import changed, the way the ImportExport artboard's history rows say it:
 * `+12 new, 40 updated`, `38 Turkish updated` (one language written, nothing created),
 * `+544 new`. An import that changed no key says `No changes`.
 */
export function importChangeSummary(entry: {
  added: number;
  updated: number;
  unchanged?: number;
  locales: readonly string[];
}): string {
  const parts: string[] = [];
  if (entry.added > 0) parts.push(`+${count(entry.added)} new`);
  if (entry.updated > 0) {
    const only = entry.locales.length === 1 && entry.added === 0 ? entry.locales[0] : undefined;
    parts.push(
      only === undefined
        ? `${count(entry.updated)} updated`
        : `${count(entry.updated)} ${languageName(only)} updated`,
    );
  }
  return parts.length === 0 ? 'No changes' : parts.join(', ');
}

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * The sentence after the actor's name on Home's row ("Cem published Cobalt v9", the Home
 * artboard's own wording). `details` is the entry's payload.
 */
export function activitySummary(
  type: ActivityType,
  projectName: string,
  details: Readonly<Record<string, unknown>>,
): string {
  switch (type) {
    case 'release.published':
      return `published ${projectName} v${String(details.version)}`;
    case 'release.rolled_back':
      return `rolled ${projectName} back to v${String(details.rolledBackTo)}`;
    case 'translation_run.done':
      return `auto translated ${plural(number(details.done), 'string', 'strings')} in ${projectName}`;
    case 'import.committed': {
      const changes = importChangeSummary({
        added: number(details.added),
        updated: number(details.updated),
        locales: Array.isArray(details.locales)
          ? details.locales.filter((code): code is string => typeof code === 'string')
          : [],
      });
      return `imported ${text(details.fileName, 'a file')} into ${projectName} (${changes})`;
    }
    case 'member.role_changed':
      return details.fromRole === details.toRole
        ? `changed ${text(details.memberName, 'a member')}’s languages`
        : `changed ${text(details.memberName, 'a member')}’s role to ${roleWord(details.toRole)}`;
    case 'member.removed':
      return `removed ${text(details.memberName, 'a member')} from the workspace`;
    case 'member.left':
      return 'left the workspace';
    case 'member.invited':
      return `invited ${text(details.memberName, 'someone')} as ${roleWord(details.role)}`;
    case 'member.joined':
      return `joined the workspace as ${roleWord(details.role)}`;
    case 'company.registered':
      return `registered ${text(details.companyName, 'a company')} (${text(details.domain, 'a domain')})`;
    case 'company.removed':
      return `removed ${text(details.companyName, 'a company')} (${text(details.domain, 'a domain')})`;
  }
}
