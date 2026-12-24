/**
 * Team data for the v2 UI: TanStack Query hooks over `src/lib/team.ts`.
 *
 * The page reads the member list for everybody, and the pending invites only when the viewer may
 * manage members (the rules refuse anyone else, and asking anyway would paint an error on a
 * Translator's page for a list they are not meant to see).
 *
 * Every mutation invalidates the two lists rather than patching the cache: the callables are the
 * authority (they carry the last-owner guard and the duplicate-invite check), so the page shows what
 * the server stored, not what it hoped to store.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { db, functions } from '@/lib/firebase';
import {
  createInvite,
  fetchPendingInvites,
  fetchWorkspaceMembers,
  removeMember,
  revokeInvite,
  setMemberRole,
  type CreatedInvite,
  type CreateInviteInput,
  type PendingInvite,
  type SetMemberRoleInput,
  type TeamMember,
} from '@/lib/team';

export type { CreatedInvite, PendingInvite, TeamMember } from '@/lib/team';

export const teamKeys = {
  members: (ws: string) => ['v2', 'team', 'members', ws] as const,
  invites: (ws: string) => ['v2', 'team', 'invites', ws] as const,
};

export function useTeamMembers(ws: string): UseQueryResult<TeamMember[], Error> {
  return useQuery({
    queryKey: teamKeys.members(ws),
    queryFn: () => fetchWorkspaceMembers(db, ws),
    enabled: ws !== '',
  });
}

export function usePendingInvites(
  ws: string,
  enabled: boolean,
): UseQueryResult<PendingInvite[], Error> {
  return useQuery({
    queryKey: teamKeys.invites(ws),
    queryFn: () => fetchPendingInvites(db, ws),
    enabled: enabled && ws !== '',
  });
}

function useInvalidateTeam(ws: string): () => Promise<void> {
  const client = useQueryClient();
  return async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: teamKeys.members(ws) }),
      client.invalidateQueries({ queryKey: teamKeys.invites(ws) }),
    ]);
  };
}

export function useCreateInvite(
  ws: string,
): UseMutationResult<CreatedInvite, Error, Omit<CreateInviteInput, 'workspaceId'>> {
  const invalidate = useInvalidateTeam(ws);
  return useMutation({
    mutationFn: (input) => createInvite(functions, { ...input, workspaceId: ws }),
    onSettled: invalidate,
  });
}

export function useRevokeInvite(ws: string): UseMutationResult<void, Error, string> {
  const invalidate = useInvalidateTeam(ws);
  return useMutation({
    mutationFn: (inviteId) => revokeInvite(functions, { workspaceId: ws, inviteId }),
    onSettled: invalidate,
  });
}

export function useSetMemberRole(
  ws: string,
): UseMutationResult<void, Error, Omit<SetMemberRoleInput, 'workspaceId'>> {
  const invalidate = useInvalidateTeam(ws);
  return useMutation({
    mutationFn: (input) => setMemberRole(functions, { ...input, workspaceId: ws }),
    onSettled: invalidate,
  });
}

export function useRemoveMember(ws: string): UseMutationResult<void, Error, string> {
  const invalidate = useInvalidateTeam(ws);
  return useMutation({
    mutationFn: (uid) => removeMember(functions, { workspaceId: ws, uid }),
    onSettled: invalidate,
  });
}

/**
 * The link an invitee opens. The `/invite/:token` route is lane A's; the token only identifies the
 * invite, acceptance is by verified email.
 */
export function inviteLink(token: string, origin: string = window.location.origin): string {
  return `${origin}/invite/${encodeURIComponent(token)}`;
}
