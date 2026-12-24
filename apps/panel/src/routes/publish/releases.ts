/**
 * The release history: `projects/{projectId}/releases`, read into the panel and
 * ordered here.
 *
 * ONE-SHOT, LIKE `lib/projects.ts` AND UNLIKE `lib/keys.ts`. A release document
 * is written by a Cloud Function at the end of a publish and never changes
 * again, so there is nothing for a listener to follow: the only event that adds
 * a row is a publish or a rollback, and both of those go through this screen's
 * own mutations, which invalidate this query when they land.
 *
 * NO `orderBy`, NO `limit`, NO `where`. The house rule in `docs/ARCHITECTURE.md` is that a
 * collection the panel loads whole is read with at most a single `where` and
 * sorted in memory, because an `orderBy` beside a `where` costs a composite
 * index the emulator does not enforce — green locally, broken in production.
 * There is no `where` here at all, so an `orderBy` would be index-free today;
 * it is still done in memory so that adding a filter later cannot quietly turn
 * into a deploy dependency. The cost is bounded by what a release document is:
 * a version, a date, a note, a key count, a locale list and a coverage snapshot,
 * one per publish.
 *
 * Every function takes the database as its first argument, for the reason
 * `lib/keys.ts`'s header sets out: the singleton lives in `lib/firebase.ts` and
 * the screen hands it over, so nothing here drags `import.meta.env` into the
 * module graph of a test.
 */

import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { collection, getDocs, type Firestore } from 'firebase/firestore';
import { z } from 'zod';
import type { ReleaseDiff } from '@locapush/shared';

/** One row of the release history, in the shape the screen renders. */
export interface ReleaseRecord {
  /** The document id: the zero-padded version, e.g. `000014`. */
  id: string;
  version: number;
  /** `null` when the stored timestamp is missing or malformed — never a guessed date. */
  publishedAt: Date | null;
  publishedBy: string;
  keyCount: number;
  /** Every locale the release shipped, source locale first, as the bundle held them. */
  locales: string[];
  diff: ReleaseDiff;
  /** The optional "What changed?" note (conflict report A2); `null` when none was typed. */
  note: string | null;
  /** The version this release restored, when it was published by a rollback. */
  rolledBackTo: number | null;
}

const timestampSchema = z
  .object({ seconds: z.number(), nanoseconds: z.number().catch(0) })
  .nullable()
  .catch(null);

const diffSchema = z
  .object({
    added: z.number().catch(0),
    changed: z.number().catch(0),
    removed: z.number().catch(0),
  })
  .catch({ added: 0, changed: 0, removed: 0 });

/**
 * `.catch()` on every field, for the reason `lib/projects.ts` gives: a release
 * written before a field existed must still render. A history that throws on one
 * old document shows nothing at all, and the one thing this screen must never
 * lose is the list of versions somebody might need to roll back to.
 */
const releaseDocSchema = z.object({
  version: z.number().catch(0),
  publishedAt: timestampSchema,
  publishedBy: z.string().catch(''),
  keyCount: z.number().catch(0),
  locales: z.array(z.string()).catch([]),
  diff: diffSchema,
  note: z.string().nullish().catch(null),
  rolledBackTo: z.number().nullish().catch(null),
});

/**
 * A document to a row.
 *
 * THE VERSION FALLS BACK TO THE DOCUMENT ID, which is not defensive decoration:
 * `releaseDocId` makes the id the zero-padded version, so the id is the second
 * record of the same number, and a row whose version read `v0` would offer a
 * rollback the callable must refuse (`toVersion` has to be a whole number of at
 * least 1). Between the two, the id is the one Firestore orders by.
 */
export function toReleaseRecord(id: string, data: unknown): ReleaseRecord {
  const parsed = releaseDocSchema.parse(data ?? {});
  const fromId = Number.parseInt(id, 10);
  const version = parsed.version > 0 ? parsed.version : Number.isNaN(fromId) ? 0 : fromId;
  const note = parsed.note ?? null;
  return {
    id,
    version,
    publishedAt: parsed.publishedAt === null ? null : new Date(parsed.publishedAt.seconds * 1000),
    publishedBy: parsed.publishedBy,
    keyCount: parsed.keyCount,
    locales: parsed.locales,
    diff: parsed.diff,
    note: note === null || note.trim() === '' ? null : note,
    rolledBackTo: parsed.rolledBackTo ?? null,
  };
}

/** One cache entry per project; both mutations on this screen invalidate it by this key. */
export function releasesQueryKey(projectId: string): readonly unknown[] {
  return ['releases', projectId];
}

/** Every release of a project, newest first. */
export async function fetchReleases(db: Firestore, projectId: string): Promise<ReleaseRecord[]> {
  const snapshot = await getDocs(collection(db, 'projects', projectId, 'releases'));
  return snapshot.docs
    .map((release) => toReleaseRecord(release.id, release.data()))
    .sort((a, b) => b.version - a.version);
}

export function useReleases(
  db: Firestore,
  projectId: string,
): UseQueryResult<ReleaseRecord[], Error> {
  return useQuery({
    queryKey: releasesQueryKey(projectId),
    queryFn: () => fetchReleases(db, projectId),
    enabled: projectId !== '',
  });
}

/**
 * `v16` — or `v16 · rollback to v11` when the release was published by a rollback.
 *
 * The wording is fixed by `ReleaseDoc.rolledBackTo` in `@locapush/shared`, and the
 * reason it exists is decision A4: a rollback does NOT make v11 active again, it
 * copies v11's content forward into a new version, because the SDK applies a
 * manifest only when its version is greater than the one it has cached. So the
 * number jumps forward on an operation the user asked for as "go back", and this
 * label is what explains the jump.
 */
export function releaseLabel(release: Pick<ReleaseRecord, 'version' | 'rolledBackTo'>): string {
  const base = `v${String(release.version)}`;
  return release.rolledBackTo === null
    ? base
    : `${base} · rollback to v${String(release.rolledBackTo)}`;
}

/**
 * `Sep 2, 2026` — the release history's date form.
 *
 * Longer than `formatShortDate`'s `Sep 2` on purpose, and taken from the
 * artboard: a projects-list card shows one recent date, while this list runs
 * back through years of releases, where a bare `Aug 3` is ambiguous.
 */
export function formatReleaseDate(date: Date): string {
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Whole days between two instants, floored, so an hour ago is still "today". */
function wholeDaysBetween(from: Date, to: Date): number {
  const MS_PER_DAY = 86_400_000;
  return Math.floor((to.getTime() - from.getTime()) / MS_PER_DAY);
}

/**
 * `Published Sep 2, 2026 · 7 days ago`, the line the artboard puts under the
 * heading.
 *
 * `now` is a parameter rather than a `new Date()` inside, so this is a pure
 * function with a test that cannot pass by accident of what day it is run on.
 * A future date — a clock skew between the browser and the server that stamped
 * the release — prints the date alone rather than "-2 days ago".
 */
export function publishedLine(publishedAt: Date | null, now: Date): string {
  if (publishedAt === null) return 'Publish date unknown';
  const date = `Published ${formatReleaseDate(publishedAt)}`;
  const days = wholeDaysBetween(publishedAt, now);
  if (days < 0) return date;
  if (days === 0) return `${date} · today`;
  if (days === 1) return `${date} · yesterday`;
  return `${date} · ${String(days)} days ago`;
}
