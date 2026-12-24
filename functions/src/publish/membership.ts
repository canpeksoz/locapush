/**
 * The caller identity every callable's access check reads, and the plain "may read this project"
 * check.
 *
 * READ THIS BEFORE CHANGING ANYTHING HERE. `firestore.rules` protects the
 * panel, and it protects nothing at all here: these functions run on the Admin
 * SDK, which bypasses security rules entirely. That is exactly why the release
 * and bundle writes live in Functions rather than in the browser -- and it
 * means the checks in `../workspaces/authorize.ts`, not `firestore.rules`, are
 * the whole enforcement for a callable. A callable with no membership check is
 * a world-writable publish button.
 *
 * ITEM 1 (2026-11-05). This file used to admit anybody holding a legacy
 * `projects/{id}/members/{uid}` document -- a document the rules let any domain
 * user create for themselves. That check is gone. `assertProjectMember` now
 * means "holds ANY workspace role on the project's workspace", and is
 * `assertProjectCapability(..., 'read')`; the role table lives in
 * `../workspaces/authorize.ts`.
 */

import type { Firestore } from 'firebase-admin/firestore';
import { assertProjectCapability } from '../workspaces/authorize';

/**
 * The caller, reduced to the four things the check reads.
 *
 * Shaped from `CallableRequest.auth` in `callables.ts` rather than taken whole,
 * so this module -- and every test of it -- stays free of
 * `firebase-functions`. See `errors.ts`.
 */
export interface CallerIdentity {
  /** `request.auth.uid`: the Firebase Auth uid, which is what workspace memberships are keyed by. */
  uid: string;
  email: string | undefined;
  emailVerified: boolean;
}

/**
 * Refuse unless the caller is a signed-in, verified, allowed user holding a
 * role in this project's workspace, and hand back the identity that passed.
 *
 * The codes are distinguishable on purpose. `unauthenticated` tells the panel
 * to send the user back through sign-in; `permission-denied` tells it not to,
 * because signing in again will not help. Every denial past the first says
 * `permission-denied` and says nothing else about which condition failed: an
 * unauthorised caller learns whether a project exists from nothing here.
 */
export function assertProjectMember(
  db: Firestore,
  projectId: string,
  caller: CallerIdentity | undefined,
): Promise<CallerIdentity> {
  return assertProjectCapability(db, projectId, caller, 'read');
}
