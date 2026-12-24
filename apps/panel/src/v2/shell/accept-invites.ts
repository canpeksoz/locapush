/**
 * `acceptInvites` after sign-in (brief M2/M6; `functions/src/workspaces/members.ts`).
 *
 * ONE CALL PER SIGNED-IN USER PER PAGE LOAD, SHARED. The v2 root fires it as soon as a session
 * exists (fire-and-forget, errors to the console only), and the `/invite/:token` page awaits the
 * SAME promise to tell the user what happened. Two separate calls would race: the first would
 * accept the invite and the second would truthfully report that nothing was pending.
 */

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/auth/auth-context';
import { functions } from '@/lib/firebase';
import { acceptPendingInvites, describeAcceptFailure } from '@/lib/workspace-home';

const calls = new Map<string, Promise<number>>();

/** Accept pending invites for `uid`, once. Resolves to the number accepted; rejects on failure. */
export function acceptInvitesOnce(uid: string): Promise<number> {
  let call = calls.get(uid);
  if (call === undefined) {
    call = acceptPendingInvites(functions);
    calls.set(uid, call);
    // A failure must not be cached forever: the invite page offers a retry.
    call.catch(() => calls.delete(uid));
  }
  return call;
}

/** For tests. */
export function resetAcceptInvites(): void {
  calls.clear();
}

/** Mounted once in the v2 root. */
export function useAcceptInvitesOnSignIn(): void {
  const { user, status } = useAuth();
  const client = useQueryClient();
  const uid = status === 'signed-in' ? (user?.uid ?? null) : null;
  useEffect(() => {
    if (uid === null) return;
    acceptInvitesOnce(uid).then(
      (accepted) => {
        // A new membership changes the workspace, my role and my project list.
        if (accepted > 0) void client.invalidateQueries();
      },
      (error: unknown) => {
        console.error(describeAcceptFailure(error));
      },
    );
  }, [uid, client]);
}

/**
 * Whether this page load's `acceptInvites` call for `uid` has answered (either way). The shell
 * waits for it before saying "you're not a member": an invited person's membership is created by
 * that very call, a moment after sign-in.
 */
export function useInvitesSettled(uid: string | null): boolean {
  const [settledFor, setSettledFor] = useState<string | null>(null);
  useEffect(() => {
    if (uid === null) return;
    let live = true;
    const done = () => {
      if (live) setSettledFor(uid);
    };
    acceptInvitesOnce(uid).then(done, done);
    return () => {
      live = false;
    };
  }, [uid]);
  return uid !== null && settledFor === uid;
}
