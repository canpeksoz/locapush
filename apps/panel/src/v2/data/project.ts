/**
 * v2 data hooks for the project pages (lane C: Overview, Import & Export, Integrations, Settings).
 *
 * EVERY HOOK HERE WRAPS A FUNCTION THAT ALREADY EXISTS in `src/lib/` or in the old UI's
 * `routes/settings/` (redesign-lanes.md, "Data layer"), with the same TanStack Query keys, so the
 * old UI and the new one share one cache and invalidate each other. Nothing here issues a second
 * Firestore query for something `src/lib/` already reads.
 *
 * The pages import ONLY from this module and `./releases` for data, which is what lets their tests
 * replace the whole data layer with `vi.mock` and never touch Firebase.
 */

import {
  useMutation,
  useQuery,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import {
  canArchiveProject,
  type ByoEngine,
  type EngineKeyStatusResponse,
  type MtProvider,
  type SetEngineKeyResponse,
  type ProjectDoc,
  type ServingReport,
} from '@locapush/shared';
import { useAuth } from '@/auth/auth-context';
import { db, functions } from '@/lib/firebase';
import { useKeys, type KeyRecord } from '@/lib/keys';
import {
  fetchProject,
  writeMtProviderChain,
  writeProjectArchived,
  retryProjectRead,
} from '@/lib/projects';
import { joinWaitlist, type WaitlistEntry } from '@/lib/waitlist';
import { useImportCommit, type ImportCommitResult } from '@/lib/import/commit';
import type { ImportPlan } from '@/lib/import/diff';
import {
  fetchImportHistory,
  importHistoryQueryKey,
  type ImportFileInfo,
  type ImportHistoryItem,
} from '@/lib/import/history';
import { callableErrorCode } from '@/lib/callables';
import {
  engineKeyRefusal,
  engineKeyStatusQueryKey,
  fetchEngineKeyStatus,
  removeEngineKey,
  saveEngineKey,
} from '@/lib/engine-keys';
import { useEnqueueMachineTranslation } from '@/lib/mt';
import { useMyRole } from './workspace';
import { useAutoRetranslateToggle, useSetProjectLocales } from '@/routes/settings/project-settings';
import {
  useSetProjectLocalesOnServer,
  type SetLocalesOutcome,
} from '@/routes/settings/set-locales-callable';

/**
 * A language-list failure in product words. The old card's sentences name a source file and a
 * constant (`FUNCTIONS_REGION`), which the redesign keeps out of the UI (brief 2.4).
 */
export function describeLocalesError(error: unknown): string {
  switch (callableErrorCode(error)) {
    case 'unauthenticated':
      return 'You are signed out, so nothing changed. Sign in again and retry.';
    case 'permission-denied':
      return 'Your role cannot change this project’s languages. Ask an admin.';
    case 'deadline-exceeded':
      return 'This took too long and stopped part way, but nothing is broken. Reload and try again.';
    default:
      return 'The language list could not be changed. Reload and try again.';
  }
}

/** What the server measured after a pass over the keys. */
export function describeLocalesOutcome(outcome: SetLocalesOutcome): string {
  const parts: string[] = [];
  if (outcome.added.length > 0) parts.push(`Added ${outcome.added.join(', ')}`);
  if (outcome.removed.length > 0) parts.push(`removed ${outcome.removed.join(', ')}`);
  if (parts.length === 0) return 'Nothing changed.';
  const keys = `${outcome.keysTouched.toLocaleString('en-US')} ${outcome.keysTouched === 1 ? 'key' : 'keys'}`;
  return `${parts.join(' and ')} across ${keys}.`;
}

/** The `:project` route param, or `''` outside a project route. */
export function useProjectId(): string {
  return useParams().project ?? '';
}

/** The `:ws` route param, or `''` outside a workspace route. */
export function useWorkspaceId(): string {
  return useParams().ws ?? '';
}

/** The project document. Same key as `ProjectShell`, so a write in either UI refreshes both. */
export function useProjectDoc(projectId: string): UseQueryResult<ProjectDoc, Error> {
  return useQuery({
    queryKey: ['project', projectId],
    queryFn: () => fetchProject(db, projectId),
    retry: retryProjectRead,
    enabled: projectId !== '',
  });
}

/** Every key of the project, through the one cached listener the Keys grid uses. */
export function useProjectKeys(projectId: string): UseQueryResult<KeyRecord[], Error> {
  return useKeys(db, projectId);
}

/** The signed-in user's uid, email and display name (null when the account has none), or null. */
export function useCurrentUser(): {
  uid: string;
  email: string;
  displayName: string | null;
} | null {
  const { user } = useAuth();
  return user === null
    ? null
    : { uid: user.uid, email: user.email ?? '', displayName: user.displayName ?? null };
}

export interface TargetLocalesSave {
  /** Replace the target list with `locales` (the complete list, not a delta). */
  save: (locales: readonly string[], onDone?: () => void) => void;
  isPending: boolean;
  /** A sentence for the person, or null. */
  error: string | null;
  /** What the server measured, as a sentence, after a pass over the keys; null otherwise. */
  outcome: string | null;
}

/**
 * Change a project's target locales, by the path the old Settings card uses: one document write
 * while the project has no keys, the `setProjectLocales` callable once it has some (it rewrites
 * every key; removing a locale deletes that language's translations on every key).
 */
export function useSetTargetLocales(projectId: string, keyCount: number): TargetLocalesSave {
  const browser = useSetProjectLocales(db, { projectId });
  const server = useSetProjectLocalesOnServer(functions, { projectId });
  const onServer = keyCount > 0;
  return {
    save: (locales, onDone) => {
      const options = onDone === undefined ? undefined : { onSuccess: onDone };
      if (onServer) server.mutate(locales, options);
      else browser.mutate(locales, options);
    },
    isPending: browser.isPending || server.isPending,
    error:
      server.error !== null
        ? describeLocalesError(server.error)
        : browser.error !== null
          ? describeLocalesError(browser.error)
          : null,
    outcome:
      server.data !== undefined && server.error === null
        ? describeLocalesOutcome(server.data)
        : null,
  };
}

/** "Translate again when the source changes": the project's `autoRetranslateOutdated`. */
export function useAutoRetranslate(projectId: string): UseMutationResult<void, Error, boolean> {
  return useAutoRetranslateToggle(db, { projectId });
}

/** Save the engine order (`mtProviderChain`). */
export function useEngineOrder(
  projectId: string,
): UseMutationResult<void, Error, readonly MtProvider[]> {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (chain: readonly MtProvider[]) => writeMtProviderChain(db, { projectId, chain }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['project', projectId] });
    },
  });
}

/**
 * Whether I may archive or unarchive projects in workspace `ws` (item 5b): Owner or Admin. A user
 * with only a legacy project membership acts as `admin` (`useMyRole`), which the legacy rule admits.
 * The rules stay the authority; this only decides whether the button is live.
 */
export function useCanArchiveProject(ws: string): { allowed: boolean; isPending: boolean } {
  const { effectiveRole, isPending } = useMyRole(ws);
  return { allowed: canArchiveProject(effectiveRole), isPending };
}

/** A failed archive or unarchive, in product words. */
export function describeArchiveError(error: unknown): string {
  // A Firestore write, so the code arrives bare (`permission-denied`), not `functions/...`.
  const code: unknown = (error as { code?: unknown } | null)?.code;
  if (code === 'permission-denied') {
    return 'Only workspace owners and admins can archive a project.';
  }
  return 'The project could not be changed. Reload and try again.';
}

/** Archive (`true`) or unarchive (`false`) the project, then refresh every list that shows it. */
export function useSetProjectArchived(projectId: string): UseMutationResult<void, Error, boolean> {
  const client = useQueryClient();
  const user = useCurrentUser();
  return useMutation({
    mutationFn: (archived: boolean) => {
      if (user === null) throw new Error('Sign in first.');
      return writeProjectArchived(db, { projectId, archived, uid: user.uid });
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['project', projectId] });
      void client.invalidateQueries({ queryKey: ['projects'] });
      void client.invalidateQueries({ queryKey: ['v2', 'project-list-item'] });
      void client.invalidateQueries({ queryKey: ['v2', 'usage'] });
    },
  });
}

/** `checkServing`: fetches the manifest the way a shipped app does and hash-verifies a file. */
export const CHECK_SERVING_CALLABLE = 'checkServing';

export type ConnectionResult =
  | { kind: 'report'; report: ServingReport }
  /** The callable is not deployed (or the region is wrong): nothing was measured. */
  | { kind: 'unavailable' };

export function useConnectionTest(
  projectId: string,
): UseMutationResult<ConnectionResult, Error, void> {
  return useMutation({
    mutationFn: async () => {
      const call = httpsCallable<{ projectId: string }, ServingReport>(
        functions,
        CHECK_SERVING_CALLABLE,
      );
      try {
        const result = await call({ projectId });
        return { kind: 'report', report: result.data } satisfies ConnectionResult;
      } catch (error: unknown) {
        // The same reading as the old `ConnectionTest`: `not-found`/`internal` is the callable
        // being absent, not the bundle being absent.
        const code = (error as { code?: unknown }).code;
        if (typeof code === 'string' && (code.endsWith('not-found') || code.endsWith('internal'))) {
          return { kind: 'unavailable' } satisfies ConnectionResult;
        }
        throw error;
      }
    },
  });
}

/** Add an email to the waitlist for a platform with no SDK yet. */
export function useJoinWaitlist(): UseMutationResult<void, Error, WaitlistEntry> {
  return useMutation({ mutationFn: (entry: WaitlistEntry) => joinWaitlist(db, entry) });
}

export interface ImportRun {
  /**
   * `translate: false` skips the follow-up auto translation ("Auto translate new strings").
   * `file` names the import in the project's history (item 5a).
   */
  run: (plan: ImportPlan, options?: { translate?: boolean; file?: ImportFileInfo }) => void;
  reset: () => void;
  isPending: boolean;
  result: ImportCommitResult | null;
  error: Error | null;
  /** Why the follow-up auto translation could not be started; the import itself still landed. */
  translateError: string | null;
}

/**
 * Commit an import plan, then queue auto translation for the cells the commit says landed —
 * exactly the old Import screen's two steps (`commitImportPlan` never deletes a key; it only
 * creates and updates the keys in the plan's `writes`).
 */
/**
 * The line under a finished import when its auto translation did not all get queued.
 *
 * A chunk that failed comes back as DATA (`failure`), not as a thrown error: until 2026-11-17 the
 * import read only the thrown error, so 10,612 of Cobalt's 14,612 cells went unqueued with nothing
 * on screen.
 */
export function importTranslateError(
  error: Error | null,
  data: { failure?: unknown } | undefined,
): string | null {
  if (error === null && data?.failure === undefined) return null;
  return 'We imported your strings, but auto translation did not start for all of them. Open Keys and press Translate.';
}

export function useImportRun(projectId: string, project: ProjectDoc): ImportRun {
  const user = useCurrentUser();
  const enqueue = useEnqueueMachineTranslation(functions, { projectId });
  const commit = useImportCommit(db, {
    projectId,
    project: { sourceLocale: project.sourceLocale, locales: project.locales },
    uid: user?.uid ?? '',
    autoRetranslateOutdated: project.autoRetranslateOutdated,
    functions,
  });
  return {
    run: (plan, options) => {
      commit.mutate(
        { plan, ...(options?.file === undefined ? {} : { file: options.file }) },
        {
          onSuccess: (outcome) => {
            const cells = outcome.machineTranslation.cellList;
            if (options?.translate !== false && cells.length > 0) enqueue.mutate({ cells });
          },
        },
      );
    },
    reset: () => {
      commit.reset();
      enqueue.reset();
    },
    isPending: commit.isPending,
    result: commit.data ?? null,
    error: commit.error,
    translateError: importTranslateError(enqueue.error, enqueue.data),
  };
}

/* BYO key (option B) ------------------------------------------------------------------------- */

/** Per engine: is the project's own key set, its last four characters (managers), verified when. */
export function useEngineKeyStatus(
  projectId: string,
): UseQueryResult<EngineKeyStatusResponse, Error> {
  return useQuery({
    queryKey: engineKeyStatusQueryKey(projectId),
    queryFn: () => fetchEngineKeyStatus(functions, projectId),
    enabled: projectId !== '',
  });
}

/** Save (or replace) one engine's key. The key goes to the server once and never comes back. */
export function useSetEngineKey(
  projectId: string,
): UseMutationResult<SetEngineKeyResponse, Error, { engine: ByoEngine; key: string }> {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ engine, key }: { engine: ByoEngine; key: string }) =>
      saveEngineKey(functions, { projectId, engine, key }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: engineKeyStatusQueryKey(projectId) });
    },
  });
}

/** Remove one engine's key; the engine falls back to our account. */
export function useClearEngineKey(projectId: string): UseMutationResult<void, Error, ByoEngine> {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (engine: ByoEngine) => removeEngineKey(functions, { projectId, engine }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: engineKeyStatusQueryKey(projectId) });
    },
  });
}

/** A failed save or remove, in product words (guideline 7: what happened, and what to do). */
export function describeEngineKeyError(error: unknown, engineName: string): string {
  switch (engineKeyRefusal(error)) {
    case 'not-available':
      return 'Your own keys can’t be added yet. Ask us to turn this on for your workspace.';
    case 'rejected':
      return `${engineName} didn’t accept this key. Check it and paste it again.`;
    case 'malformed':
      return 'That doesn’t look like an API key. Copy it again from your provider.';
    default:
      break;
  }
  switch (callableErrorCode(error)) {
    case 'unauthenticated':
      return 'You are signed out, so nothing changed. Sign in again and retry.';
    case 'permission-denied':
      return 'Only workspace owners and admins can change API keys.';
    default:
      return 'The key didn’t save. Try again.';
  }
}

/** Item 5a: the project's recent imports, newest first ("Recent imports"). */
export function useImportHistory(projectId: string): UseQueryResult<ImportHistoryItem[], Error> {
  return useQuery({
    queryKey: importHistoryQueryKey(projectId),
    queryFn: () => fetchImportHistory(db, projectId),
  });
}
