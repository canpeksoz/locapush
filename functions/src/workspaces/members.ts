/**
 * Invites and membership changes for a workspace (M6), below the callable boundary.
 *
 * Free of `firebase-functions` for the same reason `publish/` is: the emulator suites import and
 * run this exact code. `callables.ts` is the only file that knows the callable protocol.
 *
 * WHY THESE ARE CALLABLES AND NOT RULES. Every write that creates or removes a membership also
 * moves `workspaces/{wsId}.memberUids`, and a rule cannot require a sibling write in the same
 * batch — the same reason `@locapush/shared/members.ts` exists for projects. So creation and deletion
 * of a membership are server-only and happen in one transaction with the index. The last-Owner
 * guard needs the whole member list, which a rule cannot count. Invites go through here as well
 * so the token is server-random and the address is checked against the sign-in allow-list; the
 * rules ALSO admit a direct invite create by an admin, with the same field constraints.
 *
 * NO EMAIL IS SENT. There is no mail provider in this repo; an invite is accepted when the invitee
 * signs in with the matching verified address and the panel calls `acceptInvites`.
 */

import { randomBytes } from 'node:crypto';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import {
  canAssignRole,
  canManageMembers,
  emailDomain,
  isAllowedEmailFor,
  isWorkspaceRole,
  memberUidsAfterAdd,
  memberUidsAfterRemove,
  resolveLocale,
  type WorkspaceInviteDoc,
  type WorkspaceMemberDoc,
  type WorkspaceRole,
} from '@locapush/shared';
import { PublishError } from '../publish/errors';
import type { CallerIdentity } from '../publish/membership';
import { actorNameFromEmail, recordWorkspaceActivity } from './activity';
import { loadAllowedDomains, type WorkspaceCaller } from './authorize';
import { companyNotRegistered, isCompanyRegistered } from './companies';

/** Injected so tests can pin the clock and the token. */
export interface WorkspaceDeps {
  db: Firestore;
  now: () => Date;
  token?: () => string;
}

/** 24 random bytes, base64url: 32 characters, which is what the rules' `size() >= 32` expects. */
export function newInviteToken(): string {
  return randomBytes(24).toString('base64url');
}

/**
 * The actor was authorized by the callable, against the workspace id IT read. A core function asked
 * about a different workspace than its actor was checked against is a wiring bug, refused rather
 * than trusted.
 */
function sameWorkspace(actor: WorkspaceCaller, workspaceId: string): void {
  if (actor.workspaceId !== workspaceId) {
    throw new PublishError('permission-denied', 'You are not a member of this workspace.');
  }
}

const MAX_LOCALES = 200;

/** A translator's locale scope, resolved against the registry; `[]` for every other role. */
export function parseLocales(role: WorkspaceRole, value: unknown): string[] {
  if (role !== 'translator') return [];
  if (!Array.isArray(value) || value.length === 0) {
    throw new PublishError('invalid-argument', 'A translator needs at least one language.');
  }
  if (value.length > MAX_LOCALES) {
    throw new PublishError('invalid-argument', 'Too many languages.');
  }
  const resolved: string[] = [];
  for (const entry of value as unknown[]) {
    const info = typeof entry === 'string' ? resolveLocale(entry) : undefined;
    if (info === undefined) {
      throw new PublishError(
        'invalid-argument',
        `Not a language this build recognises: ${String(entry)}.`,
      );
    }
    if (!resolved.includes(info.code)) resolved.push(info.code);
  }
  return resolved;
}

function requireRole(value: unknown): WorkspaceRole {
  if (!isWorkspaceRole(value)) {
    throw new PublishError(
      'invalid-argument',
      'role must be owner, admin, developer, translator or viewer.',
    );
  }
  return value;
}

function requireUid(value: unknown): string {
  if (typeof value !== 'string' || value === '' || value.includes('/')) {
    throw new PublishError('invalid-argument', 'A member uid is required.');
  }
  return value;
}

export interface CreateInviteInput {
  workspaceId: string;
  email: unknown;
  role: unknown;
  locales?: unknown;
}

export interface CreateInviteResult {
  inviteId: string;
  token: string;
  email: string;
  role: WorkspaceRole;
  locales: string[];
}

/**
 * Invite an address into a workspace. Owner/Admin only; never as Owner. The address must be at the
 * built-in domain or at a company REGISTERED in this workspace (ruling 2026-11-09, refused
 * with `details.reason: 'company-not-registered'`), and it must be able to sign in (hard lock or
 * `config/auth`), or the invite could never be accepted. `registerCompany` keeps the two in step;
 * the second check stays for a `config/auth` edited by hand in the console.
 *
 * Refuses an address that already has a pending invite or a membership in this workspace, so a
 * double click cannot leave two invites with different roles.
 */
export async function createInvite(
  deps: WorkspaceDeps,
  actor: WorkspaceCaller,
  input: CreateInviteInput,
): Promise<CreateInviteResult> {
  const { db } = deps;
  sameWorkspace(actor, input.workspaceId);
  if (!canManageMembers(actor.role)) {
    throw new PublishError('permission-denied', 'Only an owner or admin can invite people.');
  }
  if (typeof input.email !== 'string') {
    throw new PublishError('invalid-argument', 'An email address is required.');
  }
  const email = input.email.trim().toLowerCase();
  if (emailDomain(email) === undefined || email.length > 320) {
    throw new PublishError('invalid-argument', `Not an email address: ${input.email}.`);
  }
  const role = requireRole(input.role);
  if (role === 'owner' || !canAssignRole(actor.role, undefined, role)) {
    throw new PublishError('permission-denied', `You cannot invite someone as ${role}.`);
  }
  const locales = parseLocales(role, input.locales);
  const domain = emailDomain(email)!;
  if (!(await isCompanyRegistered(db, input.workspaceId, domain))) {
    throw companyNotRegistered(email, domain);
  }
  if (!isAllowedEmailFor(email, await loadAllowedDomains(db))) {
    throw new PublishError(
      'failed-precondition',
      `${email} cannot sign in to this workspace yet: its domain is not on the allowed list.`,
    );
  }

  const ws = db.doc(`workspaces/${input.workspaceId}`);
  const invites = ws.collection('invites');
  const inviteRef = invites.doc();
  const token = (deps.token ?? newInviteToken)();
  await db.runTransaction(async (tx) => {
    const [pending, members] = await Promise.all([
      tx.get(invites.where('email', '==', email)),
      tx.get(ws.collection('members').where('email', '==', email)),
    ]);
    if (!members.empty) {
      throw new PublishError('failed-precondition', `${email} is already a member.`);
    }
    if (pending.docs.some((doc) => doc.get('acceptedAt') === undefined)) {
      throw new PublishError('failed-precondition', `${email} already has a pending invite.`);
    }
    const doc: WorkspaceInviteDoc = {
      email,
      role,
      locales,
      token,
      createdAt: Timestamp.fromDate(deps.now()),
      invitedBy: actor.caller.uid,
    };
    tx.create(inviteRef, doc);
  });
  // Item 5a. After the commit, and never in its way (see `activity.ts`). The feed names the
  // invitee by the short name, not the address: every role reads the feed, only managers the
  // invite list.
  await recordWorkspaceActivity(db, {
    workspaceId: input.workspaceId,
    actor: actor.caller.uid,
    type: 'member.invited',
    details: { memberName: actorNameFromEmail(email), role },
  });
  return { inviteId: inviteRef.id, token, email, role, locales };
}

/** Delete a PENDING invite. Owner/Admin only. An accepted invite is history, not revocable. */
export async function revokeInvite(
  deps: WorkspaceDeps,
  actor: WorkspaceCaller,
  input: { workspaceId: string; inviteId: unknown },
): Promise<{ revoked: true }> {
  const { db } = deps;
  sameWorkspace(actor, input.workspaceId);
  if (!canManageMembers(actor.role)) {
    throw new PublishError('permission-denied', 'Only an owner or admin can revoke invites.');
  }
  const inviteId = requireUid(input.inviteId);
  const ref = db.doc(`workspaces/${input.workspaceId}/invites/${inviteId}`);
  await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) throw new PublishError('not-found', 'That invite no longer exists.');
    if (snapshot.get('acceptedAt') !== undefined) {
      throw new PublishError('failed-precondition', 'That invite was already accepted.');
    }
    tx.delete(ref);
  });
  return { revoked: true };
}

export interface AcceptedInvite {
  workspaceId: string;
  inviteId: string;
  /** The role the caller now holds there: the invite's, or the one they already had. */
  role: WorkspaceRole;
  /** True when the caller was already a member and the invite was only marked accepted. */
  alreadyMember: boolean;
}

/**
 * Accept every pending invite addressed to the caller's verified email. Called by the panel right
 * after sign-in; idempotent (a second call finds nothing pending and returns `[]`).
 *
 * An existing membership is never changed by an invite: re-inviting a Viewer as an Admin does not
 * promote them — that is `setMemberRole`'s job, with its own checks. The invite is still marked
 * accepted so it stops showing as pending.
 *
 * Needs the COLLECTION_GROUP index on `invites.email` declared in `firestore.indexes.json`; the
 * emulator serves the query without it, production does not.
 */
export async function acceptInvites(
  deps: WorkspaceDeps,
  allowed: CallerIdentity & { email: string },
): Promise<{ accepted: AcceptedInvite[] }> {
  const { db } = deps;
  const email = allowed.email.toLowerCase();
  const found = await db.collectionGroup('invites').where('email', '==', email).get();
  const accepted: AcceptedInvite[] = [];
  for (const invite of found.docs) {
    const wsRef = invite.ref.parent.parent;
    // Only `workspaces/{wsId}/invites/{id}` is an invite; anything else named `invites` is not ours.
    if (wsRef === null || wsRef.parent.id !== 'workspaces') continue;
    const outcome = await db.runTransaction(async (tx): Promise<AcceptedInvite | undefined> => {
      const fresh = await tx.get(invite.ref);
      if (!fresh.exists || fresh.get('acceptedAt') !== undefined) return undefined;
      const data = fresh.data() as WorkspaceInviteDoc;
      // The stored role is data, not the type: an invite written by hand (or by the rules' direct
      // branch, which refuses owner) is re-checked, and an owner invite is never honoured.
      const role: unknown = data.role;
      if (data.email !== email || !isWorkspaceRole(role) || role === 'owner') return undefined;
      const memberRef = wsRef.collection('members').doc(allowed.uid);
      const domain = emailDomain(email);
      const [member, ws, registered] = await Promise.all([
        tx.get(memberRef),
        tx.get(wsRef),
        // Company domains (2026-11-09): an invite created while its company was registered is not
        // honoured once the company is gone from THIS workspace, even if another workspace still
        // keeps the domain able to sign in. It stays pending; nothing is written.
        domain === undefined
          ? Promise.resolve(false)
          : isCompanyRegistered(db, wsRef.id, domain, tx),
      ]);
      if (!ws.exists || !registered) return undefined;
      const at = Timestamp.fromDate(deps.now());
      tx.update(invite.ref, { acceptedAt: at, acceptedBy: allowed.uid });
      if (member.exists) {
        const role = member.get('role') as WorkspaceRole;
        return { workspaceId: wsRef.id, inviteId: invite.id, role, alreadyMember: true };
      }
      const doc: WorkspaceMemberDoc = {
        role: data.role,
        locales: data.role === 'translator' ? data.locales : [],
        invitedBy: data.invitedBy,
        joinedAt: at,
        lastActiveAt: null,
        email,
      };
      tx.create(memberRef, doc);
      const current = (ws.get('memberUids') as string[] | undefined) ?? [];
      tx.update(wsRef, { memberUids: memberUidsAfterAdd(current, allowed.uid) });
      return { workspaceId: wsRef.id, inviteId: invite.id, role: data.role, alreadyMember: false };
    });
    if (outcome === undefined) continue;
    accepted.push(outcome);
    // Item 5a: a new membership is news; marking an existing member's invite accepted is not.
    if (!outcome.alreadyMember) {
      await recordWorkspaceActivity(db, {
        workspaceId: outcome.workspaceId,
        actor: allowed.uid,
        type: 'member.joined',
        details: { role: outcome.role },
        actorName: actorNameFromEmail(email),
      });
    }
  }
  return { accepted };
}

function countOwners(roles: readonly unknown[]): number {
  return roles.filter((role) => role === 'owner').length;
}

/**
 * Change a member's role (and a translator's languages). Owner/Admin only.
 *
 * Granting or removing `owner` is the Owner's alone, and the last Owner can never be demoted —
 * the checks the rules' direct-update branch cannot make, which is why that branch refuses every
 * owner edit outright and this callable exists.
 */
export async function setMemberRole(
  deps: WorkspaceDeps,
  actor: WorkspaceCaller,
  input: { workspaceId: string; uid: unknown; role: unknown; locales?: unknown },
): Promise<{ uid: string; role: WorkspaceRole; locales: string[] }> {
  const { db } = deps;
  sameWorkspace(actor, input.workspaceId);
  if (!canManageMembers(actor.role)) {
    throw new PublishError('permission-denied', 'Only an owner or admin can change roles.');
  }
  const uid = requireUid(input.uid);
  const role = requireRole(input.role);
  const locales = parseLocales(role, input.locales);
  const members = db.collection(`workspaces/${input.workspaceId}/members`);
  const before = await db.runTransaction(async (tx) => {
    const [target, all] = await Promise.all([tx.get(members.doc(uid)), tx.get(members)]);
    if (!target.exists) throw new PublishError('not-found', 'That person is not a member.');
    const from = target.get('role') as WorkspaceRole;
    if (!canAssignRole(actor.role, from, role)) {
      throw new PublishError('permission-denied', 'Only an owner can grant or remove ownership.');
    }
    if (
      from === 'owner' &&
      role !== 'owner' &&
      countOwners(all.docs.map((d): unknown => d.get('role'))) <= 1
    ) {
      throw new PublishError('failed-precondition', 'A workspace needs at least one owner.');
    }
    tx.update(target.ref, { role, locales });
    const fromLocales: unknown = target.get('locales');
    const email: unknown = target.get('email');
    return {
      role: from,
      locales: Array.isArray(fromLocales) ? (fromLocales as unknown[]) : [],
      email: typeof email === 'string' ? email : '',
    };
  });
  // Item 5a: one entry per call that changed something. Re-saving the same role and the same
  // languages is not news, and the feed would otherwise fill with no-ops from a settings form.
  const sameLocales =
    before.locales.length === locales.length &&
    before.locales.every((code, index) => code === locales[index]);
  if (before.role !== role || !sameLocales) {
    await recordWorkspaceActivity(db, {
      workspaceId: input.workspaceId,
      actor: actor.caller.uid,
      type: 'member.role_changed',
      details: {
        memberUid: uid,
        memberName: actorNameFromEmail(before.email),
        fromRole: before.role,
        toRole: role,
        locales,
      },
    });
  }
  return { uid, role, locales };
}

/**
 * Remove a member, or leave (any member may remove themselves). Removing an Owner takes an Owner,
 * and the last Owner can neither be removed nor leave.
 */
export async function removeMember(
  deps: WorkspaceDeps,
  actor: WorkspaceCaller,
  input: { workspaceId: string; uid: unknown },
): Promise<{ removed: true }> {
  const { db } = deps;
  sameWorkspace(actor, input.workspaceId);
  const uid = requireUid(input.uid);
  const self = uid === actor.caller.uid;
  if (!self && !canManageMembers(actor.role)) {
    throw new PublishError('permission-denied', 'Only an owner or admin can remove people.');
  }
  const wsRef = db.doc(`workspaces/${input.workspaceId}`);
  const members = wsRef.collection('members');
  const removedEmail = await db.runTransaction(async (tx) => {
    const [target, all, ws] = await Promise.all([
      tx.get(members.doc(uid)),
      tx.get(members),
      tx.get(wsRef),
    ]);
    if (!target.exists) throw new PublishError('not-found', 'That person is not a member.');
    if (target.get('role') === 'owner') {
      if (actor.role !== 'owner') {
        throw new PublishError('permission-denied', 'Only an owner can remove an owner.');
      }
      if (countOwners(all.docs.map((d): unknown => d.get('role'))) <= 1) {
        throw new PublishError('failed-precondition', 'A workspace needs at least one owner.');
      }
    }
    tx.delete(target.ref);
    const current = (ws.get('memberUids') as string[] | undefined) ?? [];
    tx.update(wsRef, { memberUids: memberUidsAfterRemove(current, uid) });
    const email: unknown = target.get('email');
    return typeof email === 'string' ? email : '';
  });
  // Item 5a. Leaving is said in the first person; the leaver's membership is already gone, so
  // their name is taken from the address the transaction read rather than looked up.
  await recordWorkspaceActivity(db, {
    workspaceId: input.workspaceId,
    actor: actor.caller.uid,
    ...(self
      ? {
          type: 'member.left' as const,
          details: { memberUid: uid },
          actorName: actorNameFromEmail(removedEmail),
        }
      : {
          type: 'member.removed' as const,
          details: { memberUid: uid, memberName: actorNameFromEmail(removedEmail) },
        }),
  });
  return { removed: true };
}
