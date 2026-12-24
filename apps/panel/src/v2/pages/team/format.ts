/** Small pure formatters for the Team page. Dates follow the guideline: relative under 7 days. */

import type { WorkspaceRole } from '@locapush/shared';
import { calendarDaysAgo } from '../overview/parts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "Now", "5 minutes ago", "2 hours ago", "Yesterday", "3 days ago", then "Oct 24" / "Oct 24, 2025". */
export function relativeTime(at: Date | null, now: Date): string {
  if (at === null) return '—';
  const diff = now.getTime() - at.getTime();
  if (diff < MINUTE) return 'Now';
  if (diff < HOUR) {
    const minutes = Math.floor(diff / MINUTE);
    return minutes === 1 ? '1 minute ago' : `${String(minutes)} minutes ago`;
  }
  if (diff < DAY) {
    const hours = Math.floor(diff / HOUR);
    return hours === 1 ? '1 hour ago' : `${String(hours)} hours ago`;
  }
  // Calendar days, the way Home and Releases count them: 41 hours across two midnights is 2 days.
  const days = calendarDaysAgo(at, now);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${String(days)} days ago`;
  const sameYear = at.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(at);
}

/** Two letters for the avatar: from the name when there is one, else from the address. */
export function initials(email: string, name?: string | null): string {
  const source = (name ?? '').trim();
  if (source !== '') {
    const words = source.split(/\s+/).filter(Boolean);
    const first = words[0] ?? '';
    const last = words.at(-1) ?? '';
    const letters = words.length > 1 ? `${first.charAt(0)}${last.charAt(0)}` : source.slice(0, 2);
    return letters.toUpperCase();
  }
  const local = email.split('@')[0] ?? '';
  const parts = local.split(/[._-]+/).filter(Boolean);
  const letters =
    parts.length > 1
      ? `${(parts[0] ?? '').charAt(0)}${(parts[1] ?? '').charAt(0)}`
      : local.slice(0, 2);
  return (letters || '?').toUpperCase();
}

const ROLE_LABELS: Record<WorkspaceRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  developer: 'Developer',
  translator: 'Translator',
  viewer: 'Viewer',
};

export function roleLabel(role: WorkspaceRole): string {
  return ROLE_LABELS[role];
}

/** The Team artboard's "What roles can do" copy, verbatim. */
export const ROLE_DESCRIPTIONS: readonly { role: WorkspaceRole; text: string }[] = [
  { role: 'owner', text: 'Everything, including billing and deleting the workspace.' },
  { role: 'admin', text: 'Manage people, projects and settings.' },
  { role: 'developer', text: 'Edit keys, import, publish, manage API keys.' },
  { role: 'translator', text: 'Edit and review their languages only. Free.' },
  { role: 'viewer', text: 'See everything, change nothing. Free.' },
];

/** Split a pasted list of addresses on commas, semicolons, spaces and newlines; dedupe, lowercase. */
export function parseEmails(text: string): string[] {
  const out: string[] = [];
  for (const piece of text.split(/[\s,;]+/)) {
    const email = piece.trim().toLowerCase();
    if (email !== '' && !out.includes(email)) out.push(email);
  }
  return out;
}

/** Deliberately loose: the server is the authority. Catches a missing `@` or domain. */
export function looksLikeEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}
