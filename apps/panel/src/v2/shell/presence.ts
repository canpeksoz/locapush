/**
 * Once per session in the shell: report the editor as active (telemetry, "weekly active editors")
 * and stamp my `lastActiveAt` on my workspace membership (Team page). Both fire and forget.
 */

import { useEffect } from 'react';
import { useAuth } from '@/auth/auth-context';
import { db } from '@/lib/firebase';
import { stampLastActive } from '@/lib/workspace-home';
import { trackEditorActive } from '@/v2/telemetry';
import { useMyRole } from '../data/workspace';

const stamped = new Set<string>();

/** For tests. */
export function resetPresence(): void {
  stamped.clear();
}

export function useSessionPresence(ws: string): void {
  const { user, status } = useAuth();
  const uid = status === 'signed-in' ? (user?.uid ?? null) : null;
  const { role } = useMyRole(ws);

  useEffect(() => {
    // `trackEditorActive` dedupes per UTC day itself.
    if (uid !== null) trackEditorActive();
  }, [uid]);

  useEffect(() => {
    // Only a member has a document to stamp; the rule refuses anyone else.
    if (uid === null || role === null) return;
    const key = `${ws}/${uid}`;
    if (stamped.has(key)) return;
    stamped.add(key);
    stampLastActive(db, ws, uid).catch((error: unknown) => {
      console.error('Could not record activity time', error);
    });
  }, [uid, role, ws]);
}
