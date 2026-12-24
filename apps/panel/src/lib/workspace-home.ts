/**
 * The workspace reads the redesigned shell and Home need (redesign M2): the workspace document,
 * the signed-in user's role in it, the activity feed, and the `acceptInvites` callable.
 *
 * Like `lib/projects.ts`, every function takes its handle (`Firestore`, `Functions`) as the first
 * argument. Each one has exactly the query shape `firestore.rules` admits; see the notes.
 *
 * A WORKSPACE MAY NOT EXIST YET. `scripts/bootstrap-workspace.mjs` creates it, and until it has run
 * in an environment the panel must keep working on legacy project memberships alone. So "not
 * found" and "not allowed" both read as `null` here: for a `get` on a document the caller is not a
 * member of, Firestore answers permission-denied, which to this screen means the same thing.
 */

import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  updateDoc,
  where,
  type Firestore,
} from 'firebase/firestore';
import { httpsCallable, type Functions } from 'firebase/functions';
import { isWorkspaceRole, type WorkspaceRole } from '@locapush/shared';
import { callableErrorCode } from '@/lib/callables';

/** The deployed name, from `functions/src/index.ts` (`acceptInvitesCallable as acceptInvites`). */
export const ACCEPT_INVITES_CALLABLE = 'acceptInvites';

export interface WorkspaceSummary {
  id: string;
  name: string;
  slug: string;
}

/** Firestore's "you may not read this", which for a workspace means "not yours", read structurally. */
export function isPermissionDenied(error: unknown): boolean {
  const code: unknown = (error as { code?: unknown } | null)?.code;
  return code === 'permission-denied' || code === 'firestore/permission-denied';
}

/** `workspaces/{wsId}`, or `null` when it does not exist or the caller is not a member. */
export async function fetchWorkspace(
  db: Firestore,
  workspaceId: string,
): Promise<WorkspaceSummary | null> {
  try {
    const snapshot = await getDoc(doc(db, 'workspaces', workspaceId));
    if (!snapshot.exists()) return null;
    const data = snapshot.data();
    return {
      id: snapshot.id,
      name: typeof data.name === 'string' && data.name !== '' ? data.name : snapshot.id,
      slug: typeof data.slug === 'string' ? data.slug : snapshot.id,
    };
  } catch (error) {
    if (isPermissionDenied(error)) return null;
    throw error;
  }
}

/**
 * The ids of the workspaces I am a member of, sorted. The one filter the workspace `list` rule
 * admits (`memberUids` array-contains me); `fetchProjects` in `./projects.ts` runs the same query.
 */
export async function fetchMyWorkspaceIds(db: Firestore, uid: string): Promise<string[]> {
  const snapshot = await getDocs(
    query(collection(db, 'workspaces'), where('memberUids', 'array-contains', uid)),
  );
  return snapshot.docs.map((d) => d.id).sort();
}

/**
 * The caller's role in a workspace, from `workspaces/{wsId}/members/{uid}`; `null` when there is
 * no membership (or no workspace). A malformed role reads as `null`, never as a guess.
 */
export async function fetchMyWorkspaceRole(
  db: Firestore,
  workspaceId: string,
  uid: string,
): Promise<WorkspaceRole | null> {
  try {
    const snapshot = await getDoc(doc(db, 'workspaces', workspaceId, 'members', uid));
    if (!snapshot.exists()) return null;
    const role: unknown = snapshot.data().role;
    return isWorkspaceRole(role) ? role : null;
  } catch (error) {
    if (isPermissionDenied(error)) return null;
    throw error;
  }
}

/**
 * The languages my `workspaces/{wsId}/members/{uid}` document scopes me to (a Translator's
 * `locales`), or `[]` without a membership. Only strings are kept; nothing is guessed.
 */
export async function fetchMyWorkspaceLocales(
  db: Firestore,
  workspaceId: string,
  uid: string,
): Promise<string[]> {
  try {
    const snapshot = await getDoc(doc(db, 'workspaces', workspaceId, 'members', uid));
    if (!snapshot.exists()) return [];
    const locales: unknown = snapshot.data().locales;
    return Array.isArray(locales)
      ? locales.filter((locale): locale is string => typeof locale === 'string')
      : [];
  } catch (error) {
    if (isPermissionDenied(error)) return [];
    throw error;
  }
}

export interface ActivityItem {
  id: string;
  projectId: string | null;
  actor: string;
  type: string;
  payload: Record<string, unknown>;
  at: Date | null;
}

/**
 * The newest `max` activity entries of a workspace.
 *
 * ONE `where`, sorted in memory -- the house rule from `fetchProjects`: `where` plus `orderBy` on
 * another field needs a composite index, which the emulator does not enforce. Nothing writes this
 * collection yet (the brief's "start writing it now" belongs to the server), so it is empty or
 * small; when it grows, an index and a `limit` replace the in-memory sort.
 */
export async function fetchActivity(
  db: Firestore,
  workspaceId: string,
  max = 8,
): Promise<ActivityItem[]> {
  const snapshot = await getDocs(
    query(collection(db, 'activity'), where('workspaceId', '==', workspaceId)),
  );
  const items = snapshot.docs.map((entry): ActivityItem => {
    const data = entry.data();
    const seconds: unknown = (data.at as { seconds?: unknown } | undefined)?.seconds;
    return {
      id: entry.id,
      projectId: typeof data.projectId === 'string' ? data.projectId : null,
      actor: typeof data.actor === 'string' ? data.actor : '',
      type: typeof data.type === 'string' ? data.type : '',
      payload:
        typeof data.payload === 'object' && data.payload !== null
          ? (data.payload as Record<string, unknown>)
          : {},
      at: typeof seconds === 'number' ? new Date(seconds * 1000) : null,
    };
  });
  return items.sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0)).slice(0, max);
}

/**
 * Accept every pending invite for the signed-in user's verified address. Returns how many were
 * accepted. The server is idempotent, so calling this on every sign-in is safe.
 */
export async function acceptPendingInvites(functions: Functions): Promise<number> {
  const call = httpsCallable<Record<string, never>, unknown>(functions, ACCEPT_INVITES_CALLABLE);
  const result = await call({});
  const accepted: unknown = (result.data as { accepted?: unknown } | null)?.accepted;
  return Array.isArray(accepted) ? accepted.length : 0;
}

/** A failed acceptance, for the console only: it never blocks the panel. */
export function describeAcceptFailure(error: unknown): string {
  const code = callableErrorCode(error);
  return code === undefined ? String(error) : `acceptInvites refused: ${code}`;
}

/**
 * Stamp my own `lastActiveAt` on my workspace membership (the Team page's "Last active"). The one
 * field a member may write about themselves (`firestore.rules`, M6: affectedKeys hasOnly
 * lastActiveAt). Callers do it once per session and ignore a failure.
 */
export async function stampLastActive(
  db: Firestore,
  workspaceId: string,
  uid: string,
): Promise<void> {
  await updateDoc(doc(db, 'workspaces', workspaceId, 'members', uid), {
    lastActiveAt: serverTimestamp(),
  });
}
