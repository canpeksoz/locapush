/**
 * v2 data hooks for releases (lane C). Thin wrappers over the old Publish screen's data code in
 * `routes/publish/` — the same callables, the same query keys, the same invalidation after a
 * release lands — so publish semantics cannot drift between the two UIs.
 *
 * Publish semantics are NOT changed here: `publishRelease` builds the bundle, the "nothing
 * changed" guard is the server's, and a rollback copies an old version FORWARD into a new one.
 * The optional release `note` is already accepted by both callables (`optionalNote` in
 * `functions/src/publish/callables.ts`), so it is always sent when non-empty.
 */

import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import type { ReleaseOutcome } from '@locapush/shared';
import { db, functions } from '@/lib/firebase';
import { useKeyHistory, type HistoryEntry } from '@/lib/keys';
import { usePublishRelease, useRollbackRelease } from '@/routes/publish/publish-callables';
import { useReleases, type ReleaseRecord } from '@/routes/publish/releases';

export type { ReleaseRecord } from '@/routes/publish/releases';
export type { HistoryEntry } from '@/lib/keys';

/** Every release of the project, newest first. */
export function useReleaseHistory(projectId: string): UseQueryResult<ReleaseRecord[], Error> {
  return useReleases(db, projectId);
}

/** Publish the draft as the next version. */
export function usePublish(
  projectId: string,
): UseMutationResult<ReleaseOutcome, Error, { note?: string }> {
  return usePublishRelease(functions, projectId);
}

/** Roll back by copying `toVersion` forward into a new version. */
export function useRollback(
  projectId: string,
): UseMutationResult<ReleaseOutcome, Error, { toVersion: number; note?: string }> {
  return useRollbackRelease(functions, projectId);
}

/**
 * A key's recent history (newest first, capped), which is where the panel can find the text that
 * was live before an edit: every source edit records `before` and `after`. `keyId` null disables
 * the read.
 */
export function useKeyChangeHistory(
  projectId: string,
  keyId: string | null,
): UseQueryResult<HistoryEntry[], Error> {
  return useKeyHistory(db, projectId, keyId);
}
