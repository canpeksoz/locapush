/**
 * How a project presents itself: its square, its initial, its version label and its one-line
 * summary.
 *
 * Everything here is a pure function of data the panel already has. That is deliberate for the
 * colour and the initial in particular: the design gives every project a coloured square, and no
 * field anywhere stores one (see the conflict report, C2). Deriving both from the name means a
 * project looks the same in the list, in the switcher and in the shell header without a single
 * extra byte of state — and it means the two lanes cannot disagree about what colour a project is.
 */

import type { ProjectDoc, ProjectPlatform } from '@locapush/shared';
import { resolveLocale, NEVER_PUBLISHED_VERSION } from '@locapush/shared';

/** A project square: ink on a tint, both taken from the design's own palette. */
export interface ProjectAccent {
  foreground: string;
  background: string;
}

/**
 * The three squares the design draws, in the order it draws them.
 *
 * These are literal hexes rather than theme tokens because they are not roles the rest of the
 * panel shares — only a project square is ever painted in them, and `index.css` holds tokens for
 * roles. `#4C5BD4`/`#EEF0FB` happens to equal primary/primary-tint; the other two exist nowhere
 * else.
 */
export const PROJECT_ACCENTS: readonly ProjectAccent[] = [
  { foreground: '#4C5BD4', background: '#EEF0FB' },
  { foreground: '#2E7D46', background: '#F0F6F1' },
  { foreground: '#9A6A00', background: '#F7F1EA' },
];

/**
 * A stable colour for a name.
 *
 * The hash only has to be deterministic and evenly spread over three buckets, so it is the
 * simplest thing that is both: sum the code points. It must never depend on anything but the
 * name — not on the project's position in the list, not on its id — or the same project would
 * change colour between screens.
 */
export function projectAccent(name: string): ProjectAccent {
  let sum = 0;
  for (const char of name) {
    sum = (sum + char.codePointAt(0)!) % 100003;
  }
  return PROJECT_ACCENTS[sum % PROJECT_ACCENTS.length]!;
}

/** The letter inside the square: the first character that carries any meaning, uppercased. */
export function projectInitial(name: string): string {
  const match = /\p{L}|\p{N}/u.exec(name);
  return (match?.[0] ?? '?').toUpperCase();
}

/** Platform labels are product names, so they are spelled the way their owners spell them. */
const PLATFORM_LABELS: Record<ProjectPlatform, string> = {
  flutter: 'Flutter',
  ios: 'iOS',
  android: 'Android',
  react_native: 'React Native',
};

export function platformLabel(platform: ProjectPlatform): string {
  return PLATFORM_LABELS[platform];
}

/** Every platform, in the order the new-project dialog offers them. */
export const PROJECT_PLATFORMS: readonly ProjectPlatform[] = [
  'flutter',
  'ios',
  'android',
  'react_native',
];

/**
 * A release version is ONE monotonic integer, displayed `v15` (conflict report A1). Never a
 * two-part `v2.14`, whatever the prototype's mock data shows: the SDK only applies a manifest whose
 * version is greater than the cached one, and that comparison is over a single number.
 */
export function formatVersion(publishedVersion: number): string {
  return publishedVersion === NEVER_PUBLISHED_VERSION ? '—' : `v${String(publishedVersion)}`;
}

/** Counts are grouped, as the design's `1,284 keys` is. */
export function formatCount(value: number): string {
  return value.toLocaleString('en-US');
}

/** `Sep 2`, the design's short form. The UI is English-only, so the locale is pinned. */
export function formatShortDate(date: Date): string {
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/**
 * The line under the version.
 *
 * A never-published project says so. A published one names the date when we know it — and we may
 * not: the date lives on the release document, not on the project, so a project whose release
 * document is unreadable or missing still has to render something honest rather than a made-up
 * date.
 */
export function publishedLine(publishedVersion: number, publishedAt: Date | null): string {
  if (publishedVersion === NEVER_PUBLISHED_VERSION) return 'never published';
  return publishedAt === null ? 'published' : `published ${formatShortDate(publishedAt)}`;
}

/** `55 locales · 1,284 keys · English source` — targets, keys, and the source locale by name. */
export function projectSummary(
  project: Pick<ProjectDoc, 'locales' | 'keyCount' | 'sourceLocale'>,
): string {
  const source = resolveLocale(project.sourceLocale);
  const sourceName = source?.englishName ?? project.sourceLocale;
  return `${String(project.locales.length)} locales · ${formatCount(project.keyCount)} keys · ${sourceName} source`;
}

/**
 * `3 projects · over-the-air publishing enabled`, with the noun agreeing with the number.
 *
 * `null` means the count is not known yet: the projects query has not answered, or answered with
 * an error. The subtitle then drops the count and keeps the rest, rather than rendering
 * `0 projects` — a number that would be true only because nothing has loaded, and which reads to
 * the person waiting on a slow list as "you have no projects". Dropping just the count also keeps
 * the line's height, so the heading does not jump when the real number arrives.
 */
export function projectsSubtitle(count: number | null): string {
  if (count === null) return 'over-the-air publishing enabled';
  const noun = count === 1 ? 'project' : 'projects';
  return `${String(count)} ${noun} · over-the-air publishing enabled`;
}

/** `23 unpublished changes` — one per KEY touched since the last publish, not per cell edit. */
export function unpublishedChangesLabel(count: number): string {
  const noun = count === 1 ? 'change' : 'changes';
  return `${String(count)} unpublished ${noun}`;
}

/**
 * The two letters in the avatar.
 *
 * A Google display name gives the initials of the first and last word; without one, the email's
 * first two letters are the only thing left that identifies the account. Both are uppercased so
 * the circle reads as a monogram rather than as text.
 */
export function userInitials(displayName: string | null, email: string | null): string {
  const words = (displayName ?? '')
    .trim()
    .split(/\s+/)
    .filter((word) => word !== '');
  if (words.length >= 2) {
    return `${words[0]!.slice(0, 1)}${words[words.length - 1]!.slice(0, 1)}`.toUpperCase();
  }
  if (words.length === 1) {
    return words[0]!.slice(0, 2).toUpperCase();
  }
  const local = (email ?? '').split('@')[0] ?? '';
  return local.slice(0, 2).toUpperCase() || '?';
}
