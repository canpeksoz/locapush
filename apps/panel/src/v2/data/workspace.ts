/**
 * Workspace data for the redesigned UI (lane A): the current workspace, its projects, my role,
 * the activity feed, and the two project writes the shell makes (onboarding progress, a new
 * project). TanStack Query hooks over `src/lib/` -- no Firestore query is written here.
 *
 * ACCESS IS THE WORKSPACE MEMBERSHIP (Item 1). Without a membership in `workspaces/{ws}` the
 * rules admit no project at all, so a user the bootstrap (`scripts/bootstrap-workspace.mjs`) has
 * not reached sees an empty workspace named "Operator" (the stand-in below) rather than an error.
 *
 * Query keys that the old UI also uses are reused on purpose (`['projects', uid]`, `['project',
 * id]`, `['unpublished-count', id]`), so the publish mutations' invalidations in
 * `routes/publish/publish-callables.ts` refresh the v2 topbar too.
 */

import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import {
  DEFAULT_WORKSPACE_ID,
  OPERATOR_NAME,
  isProjectArchived,
  panelRole,
  type ProjectDoc,
  type ProjectOnboarding,
  type ProjectPlatform,
  type WorkspaceRole,
} from '@locapush/shared';
import { useAuth } from '@/auth/auth-context';
import { e2eRoleHold } from '@/lib/e2e-hold';
import { db } from '@/lib/firebase';
import {
  createProject,
  deprecatedKeyCount,
  fetchProject,
  fetchProjects,
  fetchProjectListItem,
  unpublishedChangeCount,
  updateProjectOnboarding,
  type ProjectListItem,
  retryProjectRead,
} from '@/lib/projects';
import {
  fetchActivity,
  fetchMyWorkspaceIds,
  fetchMyWorkspaceLocales,
  fetchMyWorkspaceRole,
  fetchWorkspace,
  type ActivityItem,
  type WorkspaceSummary,
} from '@/lib/workspace-home';
import { useWorkspaceProjects as useWorkspaceProjectUsage } from './usage';

/** The name shown for the default workspace before its document exists. */
export const FALLBACK_WORKSPACE_NAME: string = OPERATOR_NAME;

export const workspaceQueryKey = (ws: string) => ['v2', 'workspace', ws] as const;
export const myRoleQueryKey = (ws: string, uid: string) =>
  ['v2', 'workspace-role', ws, uid] as const;
export const projectListItemQueryKey = (id: string) => ['v2', 'project-list-item', id] as const;
export const activityQueryKey = (ws: string) => ['v2', 'activity', ws] as const;

/** The `:ws` route parameter, or the default workspace outside `/w/:ws`. */
export function useWorkspaceId(): string {
  const { ws } = useParams();
  return ws ?? DEFAULT_WORKSPACE_ID;
}

export interface CurrentWorkspace {
  id: string;
  name: string;
  /** False until the bootstrap has created the document (or when I am not a member of it). */
  exists: boolean;
  isPending: boolean;
}

/** The workspace document, or a stand-in named {@link FALLBACK_WORKSPACE_NAME}. */
export function useCurrentWorkspace(ws: string = DEFAULT_WORKSPACE_ID): CurrentWorkspace {
  const query = useQuery<WorkspaceSummary | null>({
    queryKey: workspaceQueryKey(ws),
    queryFn: () => fetchWorkspace(db, ws),
    staleTime: 5 * 60_000,
  });
  const doc = query.data ?? null;
  return {
    id: ws,
    name: doc?.name ?? (ws === DEFAULT_WORKSPACE_ID ? FALLBACK_WORKSPACE_NAME : ws),
    exists: doc !== null,
    isPending: query.isPending,
  };
}

/** The workspaces I belong to, for routing `/` (empty for an account nobody has invited). */
export function useMyWorkspaceIds(enabled = true) {
  const { user } = useAuth();
  const uid = user?.uid ?? '';
  return useQuery<string[]>({
    queryKey: ['v2', 'my-workspaces', uid],
    queryFn: () => fetchMyWorkspaceIds(db, uid),
    enabled: enabled && uid !== '',
  });
}

export interface MyRole {
  /** My `workspaces/{ws}/members/{uid}` role, or null without a workspace membership. */
  role: WorkspaceRole | null;
  /**
   * The role the UI should act on. Without a workspace membership the rules admit nothing
   * (Item 1: the legacy project membership grants no access), so the UI acts as the least
   * privileged role, `viewer`, and offers no write it would be refused; a connector space is
   * read-only for everybody (`panelRole`). The server and the rules stay the authority either way.
   */
  effectiveRole: WorkspaceRole;
  /**
   * The languages a Translator may write (their membership's `locales`); `[]` for every other
   * role, whose reach is decided by the role alone. Feed both to `canWriteLocale`.
   */
  locales: readonly string[];
  isPending: boolean;
  /**
   * True only when the membership read ANSWERED and there is none. A read that failed (offline,
   * refused) is not an answer: `role` is null then too, and this stays false.
   */
  notAMember: boolean;
}

const NO_LOCALES: readonly string[] = [];

export function useMyRole(ws: string = DEFAULT_WORKSPACE_ID): MyRole {
  const { user } = useAuth();
  const uid = user?.uid ?? '';
  const query = useQuery<WorkspaceRole | null>({
    queryKey: myRoleQueryKey(ws, uid),
    queryFn: async () => {
      // e2e only, dropped from a production build: lets a spec hold the role (`lib/e2e-hold.ts`).
      if (import.meta.env.VITE_USE_EMULATORS === '1') await e2eRoleHold();
      return fetchMyWorkspaceRole(db, ws, uid);
    },
    enabled: uid !== '',
    staleTime: 5 * 60_000,
  });
  const role = query.data ?? null;
  const locales = useQuery<string[]>({
    queryKey: [...myRoleQueryKey(ws, uid), 'locales'],
    queryFn: () => fetchMyWorkspaceLocales(db, ws, uid),
    enabled: uid !== '' && role === 'translator',
    staleTime: 5 * 60_000,
  });
  return {
    role,
    effectiveRole: panelRole(ws, role ?? 'viewer'),
    locales: role === 'translator' ? (locales.data ?? NO_LOCALES) : NO_LOCALES,
    isPending: query.isPending || (role === 'translator' && locales.isPending),
    notAMember: uid !== '' && query.isSuccess && query.data === null,
  };
}

/**
 * Merge the shared project list and the workspace list by id, keeping only this workspace's
 * projects. (A project with no `workspaceId` can no longer reach the shared list at all — the rules
 * refuse it — so the default-workspace fallback below only ever matters to a stale cache.)
 */
export function mergeWorkspaceProjects(
  ws: string,
  legacy: readonly ProjectListItem[],
  inWorkspace: readonly ProjectListItem[],
): ProjectListItem[] {
  const byId = new Map<string, ProjectListItem>();
  for (const item of legacy) {
    const owner = item.project.workspaceId ?? DEFAULT_WORKSPACE_ID;
    if (owner === ws) byId.set(item.id, item);
  }
  for (const item of inWorkspace) byId.set(item.id, item);
  return [...byId.values()].sort((a, b) => a.project.name.localeCompare(b.project.name));
}

/** Item 5b: active and archived projects, each in the order given. */
export function splitArchived(items: readonly ProjectListItem[]): {
  active: ProjectListItem[];
  archived: ProjectListItem[];
} {
  const active: ProjectListItem[] = [];
  const archived: ProjectListItem[] = [];
  for (const item of items) (isProjectArchived(item.project) ? archived : active).push(item);
  return { active, archived };
}

export interface WorkspaceProjects {
  /** The ACTIVE projects: what Home, the switcher and the palette list. */
  projects: ProjectListItem[];
  /**
   * Archived projects (item 5b), kept out of `projects` so every list hides them by default. Home
   * offers them behind "Show archived"; opening one by URL still works.
   */
  archivedProjects: ProjectListItem[];
  isPending: boolean;
  isError: boolean;
}

/**
 * The projects of the current workspace, with the counts a card needs.
 *
 * Two sources, no new list query: `fetchProjects` (every project of every workspace I belong to,
 * shared with the old UI's cache) and lane D's workspace list (`v2/data/usage.ts`,
 * `where('workspaceId', '==', ws)`). A workspace project the first list does not carry yet is read
 * once with a `get` (`fetchProjectListItem`) for its card numbers.
 */
export function useWorkspaceProjectList(ws: string = DEFAULT_WORKSPACE_ID): WorkspaceProjects {
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  const workspace = useCurrentWorkspace(ws);
  const { role } = useMyRole(ws);
  const member = workspace.exists && role !== null;

  // The same key the old projects screen and switcher use, so the two UIs share one cache entry.
  const legacy = useQuery({
    queryKey: ['projects', uid],
    queryFn: () => fetchProjects(db, uid ?? ''),
    enabled: uid !== null,
  });
  // Lane D's query; only asked when there is a workspace I belong to (the rule refuses otherwise).
  const usage = useWorkspaceProjectUsage(member ? ws : '');
  const legacyIds = new Set((legacy.data ?? []).map((item) => item.id));
  const missing =
    member && legacy.data !== undefined
      ? (usage.data ?? []).filter((entry) => !legacyIds.has(entry.id)).map((entry) => entry.id)
      : [];
  const extra = useQueries({
    queries: missing.map((id) => ({
      queryKey: projectListItemQueryKey(id),
      queryFn: () => fetchProjectListItem(db, id),
    })),
  });
  const scoped = extra.flatMap((result) => (result.data === undefined ? [] : [result.data]));
  const scopedPending = member && (usage.isPending || extra.some((result) => result.isPending));

  const merged = mergeWorkspaceProjects(ws, legacy.data ?? [], scoped);
  const { active, archived } = splitArchived(merged);
  return {
    projects: active,
    archivedProjects: archived,
    isPending: legacy.isPending || workspace.isPending || scopedPending,
    isError: legacy.isError && scoped.length === 0,
  };
}

/** One project document, under the key the old project shell uses. */
export function useProjectDoc(projectId: string | undefined) {
  return useQuery<ProjectDoc>({
    queryKey: ['project', projectId ?? ''],
    queryFn: () => fetchProject(db, projectId ?? ''),
    retry: retryProjectRead,
    enabled: projectId !== undefined && projectId !== '',
  });
}

/** Keys touched since the last publish (a `count()` aggregate), under the old shell's key. */
export function useUnpublishedCount(projectId: string | undefined) {
  return useQuery<number>({
    queryKey: ['unpublished-count', projectId ?? ''],
    queryFn: () => unpublishedChangeCount(db, projectId ?? ''),
    enabled: projectId !== undefined && projectId !== '',
  });
}

/**
 * Item 3: each project's deprecated key count, by project id, for Home's live key numbers. A
 * project whose count has not arrived (or failed) is absent, and reads as none deprecated.
 */
export function useDeprecatedKeyCounts(projectIds: readonly string[]): Record<string, number> {
  const results = useQueries({
    queries: projectIds.map((id) => ({
      queryKey: ['deprecated-count', id],
      queryFn: () => deprecatedKeyCount(db, id),
    })),
  });
  const counts: Record<string, number> = {};
  projectIds.forEach((id, index) => {
    const count = results[index]?.data;
    if (count !== undefined) counts[id] = count;
  });
  return counts;
}

/** A project's keys as Home counts them: `keyCount` less the deprecated ones, never below 0. */
export function liveKeyCount(keyCount: number, deprecated: number | undefined): number {
  return Math.max(0, keyCount - (deprecated ?? 0));
}

export function useActivity(ws: string = DEFAULT_WORKSPACE_ID) {
  const workspace = useCurrentWorkspace(ws);
  const { role } = useMyRole(ws);
  return useQuery<ActivityItem[]>({
    queryKey: activityQueryKey(ws),
    queryFn: () => fetchActivity(db, ws),
    // The rule admits members of the workspace only; without one there is nothing to read.
    enabled: workspace.exists && role !== null,
  });
}

/** Save the wizard's progress, then refresh every view of the project. */
export function useUpdateOnboarding(projectId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (onboarding: ProjectOnboarding) =>
      updateProjectOnboarding(db, projectId, onboarding),
    onSuccess: (_result, onboarding) => {
      client.setQueryData<ProjectDoc>(['project', projectId], (current) =>
        current === undefined ? current : { ...current, onboarding },
      );
      void client.invalidateQueries({ queryKey: ['project', projectId] });
      void client.invalidateQueries({ queryKey: ['projects'] });
      void client.invalidateQueries({ queryKey: ['v2', 'project-list-item'] });
      void client.invalidateQueries({ queryKey: ['v2', 'usage'] });
    },
  });
}

export interface NewProjectInput {
  name: string;
  platform?: ProjectPlatform;
  sourceLocale?: string;
}

/**
 * Create a project in this workspace (the old `createProject`). Item 1: always filed under `ws`;
 * the rules admit the create only for an owner, admin or developer of it.
 */
export function useCreateProject(ws: string = DEFAULT_WORKSPACE_ID) {
  const client = useQueryClient();
  const { user } = useAuth();
  return useMutation({
    mutationFn: (input: NewProjectInput) => {
      if (user === null) throw new Error('Sign in first.');
      return createProject(db, {
        name: input.name,
        platform: input.platform ?? 'flutter',
        sourceLocale: input.sourceLocale ?? 'en',
        locales: [],
        creatorUid: user.uid,
        creatorEmail: user.email ?? '',
        workspaceId: ws,
      });
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['projects'] });
      void client.invalidateQueries({ queryKey: ['v2', 'project-list-item'] });
      void client.invalidateQueries({ queryKey: ['v2', 'usage'] });
    },
  });
}

export type { ActivityItem, ProjectListItem };
