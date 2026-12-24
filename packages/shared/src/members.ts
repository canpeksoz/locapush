/**
 * The `memberUids` invariant.
 *
 * LEGACY SINCE ITEM 1 (2026-11-05). Neither half described below grants access any more: project
 * access comes only from the workspace membership (`workspaces.ts`), and neither the rules nor the
 * callables read `members/{uid}` or `memberUids` for it. The pair is still written beside a new
 * project and still read by the bootstrap, so the invariant below still holds for what is stored.
 *
 * A project's membership is stored twice. `projects/{projectId}/members/{uid}` is the source of
 * truth for `role` and `email`; `projects/{projectId}.memberUids` is a denormalised index of the
 * same uids. The index exists because a subcollection cannot back a "list my projects" query:
 * Firestore evaluates a collection query's rule once with no document bound, so
 * `exists(.../members/$(uid))` has no `projectId` to resolve and the query is refused outright. A
 * query can only be scoped by a field of the documents it returns, so the membership has to be
 * readable from the project document itself.
 *
 * Storing it twice means the two halves have to move together, and Firestore security rules CANNOT
 * enforce that: a rule sees only the write it is evaluating, never a sibling write in the same
 * batch, so no rule on `members/{uid}` can require the accompanying project update (or the other
 * way round). Therefore the pair MUST be committed in a single `WriteBatch` or transaction, never
 * as two separate commits, and this module is the only guard that it is: every function here
 * returns BOTH writes or neither, and never tells a caller that one of them can be skipped.
 */

/** A member's permission level inside one project. */
export type MemberRole = 'admin' | 'editor' | 'viewer';

/** One Firestore write, described so a caller can only ever apply the pair. */
export interface MemberWrite {
  kind: 'set' | 'update' | 'delete';
  /** Path relative to the database root, e.g. `projects/p1/members/u1`. */
  path: string;
  data?: Record<string, unknown>;
}

export interface AddMemberInput {
  projectId: string;
  uid: string;
  email: string;
  role: MemberRole;
  /** The project's `memberUids` as currently stored. */
  currentMemberUids: readonly string[];
}

export interface RemoveMemberInput {
  projectId: string;
  uid: string;
  currentMemberUids: readonly string[];
}

/** The project document both writes of a pair hang off. */
function projectPath(projectId: string): string {
  return `projects/${projectId}`;
}

/** The membership document, which stays the source of truth for role and email. */
function memberPath(projectId: string, uid: string): string {
  return `projects/${projectId}/members/${uid}`;
}

/** A uid appears in `memberUids` at most once, and the order it arrived in is preserved. */
export function memberUidsAfterAdd(currentMemberUids: readonly string[], uid: string): string[] {
  if (currentMemberUids.includes(uid)) return [...currentMemberUids];
  return [...currentMemberUids, uid];
}

/** Removing a uid removes every copy of it, so a previously duplicated index heals on removal. */
export function memberUidsAfterRemove(currentMemberUids: readonly string[], uid: string): string[] {
  return currentMemberUids.filter((entry) => entry !== uid);
}

/**
 * Adding a member is always these two writes, in this order, committed together: the membership
 * document, then the project's `memberUids`. The project write carries the WHOLE new array rather
 * than an `arrayUnion` sentinel so the stored value cannot drift from the one the caller computed
 * and validated. Adding somebody who is already a member still returns both writes -- a caller
 * must never learn that one of them is skippable.
 */
export function addMemberWrites(input: AddMemberInput): MemberWrite[] {
  return [
    {
      kind: 'set',
      path: memberPath(input.projectId, input.uid),
      data: { role: input.role, email: input.email },
    },
    {
      kind: 'update',
      path: projectPath(input.projectId),
      data: { memberUids: memberUidsAfterAdd(input.currentMemberUids, input.uid) },
    },
  ];
}

/**
 * Removing a member is the mirror image: delete the membership document and store the whole
 * shortened array. Removing somebody who was never a member still returns both writes, for the
 * same reason `addMemberWrites` does.
 */
export function removeMemberWrites(input: RemoveMemberInput): MemberWrite[] {
  return [
    {
      kind: 'delete',
      path: memberPath(input.projectId, input.uid),
    },
    {
      kind: 'update',
      path: projectPath(input.projectId),
      data: { memberUids: memberUidsAfterRemove(input.currentMemberUids, input.uid) },
    },
  ];
}
