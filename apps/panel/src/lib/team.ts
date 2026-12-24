/**
 * Workspace members, invites and the four member callables, for the panel (redesign M6).
 *
 * WHAT THIS IS. The reads of `workspaces/{wsId}/members` and `workspaces/{wsId}/invites`, the read
 * of a workspace's projects that the Billing meters sum, and thin wrappers around the callables in
 * `functions/src/workspaces/callables.ts`. The v2 hooks in `v2/data/team.ts` and `v2/data/usage.ts`
 * are TanStack Query bindings over these functions; nothing here knows about React.
 *
 * NEW FILE, NOT AN EDIT. Nothing in the old UI reads workspaces, so there was no existing query to
 * reuse. It sits in `src/lib/` because that is where the data layer lives (`docs/redesign-lanes.md`).
 *
 * EVERY DOCUMENT IS NARROWED, NEVER CAST. A member written by hand in the console, or by a newer
 * server, must not take the Team page down: an unknown role reads as `viewer` (the role that can do
 * nothing) and is flagged, rather than being trusted as a type it is not.
 *
 * WHAT THE RULES ALLOW, so a caller knows why a read can fail: every workspace member reads
 * `members`; only owner/admin read `invites` (a translator's page asks for none); a project list
 * needs `where('workspaceId', '==', ws)` and a workspace membership.
 */

import {
  collection,
  getDocs,
  query,
  where,
  type DocumentData,
  type Firestore,
} from 'firebase/firestore';
import { httpsCallable, type Functions } from 'firebase/functions';
import { isWorkspaceRole, type MtUsageByBucket, type WorkspaceRole } from '@locapush/shared';
import { callableErrorCode, callableErrorMessage, wireRecord } from '@/lib/callables';

/** One row of the Team table. */
export interface TeamMember {
  uid: string;
  email: string;
  role: WorkspaceRole;
  /** Meaningful for a translator only; `[]` otherwise. */
  locales: string[];
  lastActiveAt: Date | null;
  joinedAt: Date | null;
  /** True when the stored role was not one of the five, and `role` is the `viewer` fallback. */
  unknownRole: boolean;
}

/** A pending invite: one with no `acceptedAt`. Accepted invites are history and never listed. */
export interface PendingInvite {
  id: string;
  email: string;
  role: WorkspaceRole;
  locales: string[];
  /** The `/invite/:token` handle. Not a credential: acceptance is decided by verified email. */
  token: string;
  createdAt: Date | null;
}

/** The slice of a workspace project the usage meters read. */
export interface WorkspaceProjectUsage {
  id: string;
  name: string;
  keyCount: number;
  locales: string[];
  sourceLocale: string;
  mtUsage: MtUsageByBucket | undefined;
}

function dateOf(value: unknown): Date | null {
  const seconds = (value as { seconds?: unknown } | null)?.seconds;
  return typeof seconds === 'number' && Number.isFinite(seconds) ? new Date(seconds * 1000) : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** A member document, narrowed. */
export function toTeamMember(uid: string, data: DocumentData): TeamMember {
  const known = isWorkspaceRole(data.role);
  const role: WorkspaceRole = known ? (data.role as WorkspaceRole) : 'viewer';
  return {
    uid,
    email: str(data.email),
    role,
    locales: role === 'translator' ? stringList(data.locales) : [],
    lastActiveAt: dateOf(data.lastActiveAt),
    joinedAt: dateOf(data.joinedAt),
    unknownRole: !known,
  };
}

/** An invite document, or `undefined` when it was accepted (or is unreadable as an invite). */
export function toPendingInvite(id: string, data: DocumentData): PendingInvite | undefined {
  if (data.acceptedAt !== undefined) return undefined;
  if (!isWorkspaceRole(data.role) || data.role === 'owner') return undefined;
  return {
    id,
    email: str(data.email),
    role: data.role,
    locales: stringList(data.locales),
    token: str(data.token),
    createdAt: dateOf(data.createdAt),
  };
}

/** Order the Team table lists people in: role (owner first), then address. */
const ROLE_ORDER: Record<WorkspaceRole, number> = {
  owner: 0,
  admin: 1,
  developer: 2,
  translator: 3,
  viewer: 4,
};

export function sortMembers(members: readonly TeamMember[]): TeamMember[] {
  return [...members].sort(
    (a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.email.localeCompare(b.email),
  );
}

/** Every member of a workspace. A single collection read; the subcollection is small. */
export async function fetchWorkspaceMembers(db: Firestore, wsId: string): Promise<TeamMember[]> {
  const snapshot = await getDocs(collection(db, 'workspaces', wsId, 'members'));
  return sortMembers(snapshot.docs.map((d) => toTeamMember(d.id, d.data())));
}

/**
 * The pending invites, newest first. Reads the whole `invites` subcollection and filters accepted
 * ones in memory: `where('acceptedAt', '==', null)` would miss every pending invite, because a
 * pending invite has NO `acceptedAt` field and Firestore does not match a missing field to null.
 */
export async function fetchPendingInvites(db: Firestore, wsId: string): Promise<PendingInvite[]> {
  const snapshot = await getDocs(collection(db, 'workspaces', wsId, 'invites'));
  return snapshot.docs
    .map((d) => toPendingInvite(d.id, d.data()))
    .filter((invite): invite is PendingInvite => invite !== undefined)
    .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
}

/**
 * The projects of one workspace, as far as the usage meters need them.
 *
 * ONE `where`, as the rules require (`allow list` on a workspace's projects admits exactly this
 * query) and as the house rule on composite indexes asks: everything else is done in memory.
 */
export async function fetchWorkspaceProjectUsage(
  db: Firestore,
  wsId: string,
): Promise<WorkspaceProjectUsage[]> {
  const snapshot = await getDocs(
    query(collection(db, 'projects'), where('workspaceId', '==', wsId)),
  );
  return snapshot.docs
    .map((d) => {
      const data = d.data();
      const keyCount =
        typeof data.keyCount === 'number' && Number.isFinite(data.keyCount) ? data.keyCount : 0;
      const mtUsage =
        typeof data.mtUsage === 'object' && data.mtUsage !== null
          ? (data.mtUsage as MtUsageByBucket)
          : undefined;
      return {
        id: d.id,
        name: str(data.name),
        keyCount,
        locales: stringList(data.locales),
        sourceLocale: str(data.sourceLocale),
        mtUsage,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------------------------
// Callables. Names are the exported function names in `functions/src/index.ts`.

export const CREATE_INVITE_CALLABLE = 'createInvite';
export const REVOKE_INVITE_CALLABLE = 'revokeInvite';
export const SET_MEMBER_ROLE_CALLABLE = 'setMemberRole';
export const REMOVE_MEMBER_CALLABLE = 'removeMember';

export interface CreateInviteInput {
  workspaceId: string;
  email: string;
  role: Exclude<WorkspaceRole, 'owner'>;
  locales?: string[];
}

export interface CreatedInvite {
  inviteId: string;
  token: string;
  email: string;
}

export async function createInvite(
  functions: Functions,
  input: CreateInviteInput,
): Promise<CreatedInvite> {
  const callable = httpsCallable<CreateInviteInput, unknown>(functions, CREATE_INVITE_CALLABLE);
  const raw = wireRecord((await callable(input)).data);
  return {
    inviteId: str(raw.inviteId),
    token: str(raw.token),
    email: str(raw.email) || input.email,
  };
}

export async function revokeInvite(
  functions: Functions,
  input: { workspaceId: string; inviteId: string },
): Promise<void> {
  await httpsCallable(functions, REVOKE_INVITE_CALLABLE)(input);
}

export interface SetMemberRoleInput {
  workspaceId: string;
  uid: string;
  role: WorkspaceRole;
  locales?: string[];
}

export async function setMemberRole(
  functions: Functions,
  input: SetMemberRoleInput,
): Promise<void> {
  await httpsCallable(functions, SET_MEMBER_ROLE_CALLABLE)(input);
}

export async function removeMember(
  functions: Functions,
  input: { workspaceId: string; uid: string },
): Promise<void> {
  await httpsCallable(functions, REMOVE_MEMBER_CALLABLE)(input);
}

/**
 * A refusal from one of the four callables, as a sentence.
 *
 * The server's messages for the codes it raises on purpose are already written for a person ("A
 * workspace needs at least one owner.", "ana@x.co already has a pending invite."), so for those the
 * server's sentence is shown as it is. Anything else (`internal`, a network failure, a 404 from a
 * region mismatch) gets a generic sentence that says what to do, because the raw message there is
 * written for a developer.
 */
export function describeTeamError(error: unknown): string {
  const code = callableErrorCode(error);
  const serverSentence = callableErrorMessage(error);
  switch (code) {
    case 'failed-precondition':
    case 'permission-denied':
    case 'invalid-argument':
    case 'not-found':
    case 'already-exists':
      if (serverSentence !== '') return serverSentence;
      break;
    case 'unauthenticated':
      return 'Your session ended. Sign in again and retry.';
    default:
      break;
  }
  return 'That change did not go through. Check your connection and try again.';
}
