/**
 * Workspaces, workspace members, roles and invites (redesign M2 item 3, M6 item 1).
 *
 * WHAT THIS MODULE IS. The document shapes of `workspaces/{wsId}` and its `members` and `invites`
 * subcollections, the three top-level collections the redesign adds (`activity`, `waitlist`,
 * `metrics`), and the PURE role-capability helpers every UI lane binds to. `firestore.rules`
 * enforces the same table for the browser and `functions/src/workspaces/authorize.ts` enforces it
 * for the callables; this file is the one place the table is written in TypeScript, and
 * `test/workspaces.test.ts` pins every cell of it.
 *
 * ONE MEMBERSHIP MODEL GRANTS ACCESS (Item 1, 2026-11-05):
 *
 *   - WORKSPACE: `workspaces/{wsId}/members/{uid}` with {@link WorkspaceRole}, for every project
 *     whose `workspaceId` names the workspace. Enforced by `firestore.rules` and by the callables
 *     (`functions/src/workspaces/authorize.ts`). A project with no `workspaceId` is reachable by
 *     nobody.
 *   - LEGACY: `projects/{projectId}/members/{uid}` with {@link MemberRole}. Still written beside a
 *     new project and read by the bootstrap, but it GRANTS NOTHING: no rule and no callable reads
 *     it for access. Before Item 1 it granted everything, and any domain user could create their
 *     own. See `docs/DECISIONS.md`, "Item 1: membership".
 *
 * Dependency-free like the rest of the package.
 */

import { OPERATOR_WORKSPACE_ID } from './deployment';
import type { MemberRole } from './members';
import type { LocapushTimestamp } from './firestore';

/** A member's permission level inside one workspace, highest first. */
export type WorkspaceRole = 'owner' | 'admin' | 'developer' | 'translator' | 'viewer';

/** Every {@link WorkspaceRole}, highest first. The order is the one the Team page lists them in. */
export const WORKSPACE_ROLES: readonly WorkspaceRole[] = [
  'owner',
  'admin',
  'developer',
  'translator',
  'viewer',
];

/** The workspace id prefix of a space the MCP connector created for one person (`mcp-{uid}`). */
export const MCP_SPACE_PREFIX = 'mcp-';

export function isMcpSpace(workspaceId: string): boolean {
  return workspaceId.startsWith(MCP_SPACE_PREFIX);
}

/**
 * The role a member acts with in the panel. A connector space is read-only there, its owner
 * included: only the connector changes it, because the connector holds the limits
 * (`docs/mcp-design.md` section 6). `hasWsRole` in `firestore.rules` is the same rule.
 */
export function panelRole(workspaceId: string, role: WorkspaceRole): WorkspaceRole {
  return isMcpSpace(workspaceId) ? 'viewer' : role;
}

/** The id the bootstrap gives the one workspace this release creates. */
export const DEFAULT_WORKSPACE_ID: string = OPERATOR_WORKSPACE_ID;

/** `workspaces/{wsId}` */
export interface WorkspaceDoc {
  name: string;
  /** URL segment, lowercase. Unique by convention; nothing enforces it (one workspace exists). */
  slug: string;
  createdAt: LocapushTimestamp;
  /** The uid that created the workspace — the bootstrap's Owner. */
  createdBy: string;
  /**
   * The uids in `members`, denormalised onto the workspace document, maintained by the server
   * only (callables and the bootstrap script).
   *
   * NOT IN THE BRIEF'S SECTION 6, ADDED FOR THE SAME REASON `ProjectDoc.memberUids` EXISTS: a
   * "which workspaces am I in" query cannot be answered from a subcollection, because Firestore
   * evaluates a collection query's rule with no document bound. `firestore.rules` admits
   * `where('memberUids', 'array-contains', uid)` and nothing wider.
   */
  memberUids: string[];
}

/** `workspaces/{wsId}/members/{uid}` — the document id is the Firebase Auth uid. */
export interface WorkspaceMemberDoc {
  role: WorkspaceRole;
  /**
   * The locales a translator may write. Meaningful only for `translator`; every other role stores
   * `[]` and ignores it. A translator with `[]` can read everything and write nothing.
   */
  locales: string[];
  /** The uid that sent the accepted invite; `null` for the bootstrap's migrated members. */
  invitedBy: string | null;
  joinedAt: LocapushTimestamp;
  /** Stamped by the member themselves (the only field they may write); `null` until first seen. */
  lastActiveAt: LocapushTimestamp | null;
  /** Lowercased address the membership was granted to. */
  email: string;
}

/** `workspaces/{wsId}/invites/{inviteId}` */
export interface WorkspaceInviteDoc {
  /** Lowercased. Acceptance matches the signed-in user's verified address against it exactly. */
  email: string;
  /** Never `owner`: ownership changes hands through `setMemberRole`, never through an invite. */
  role: Exclude<WorkspaceRole, 'owner'>;
  locales: string[];
  /**
   * A random handle for the `/invite/:token` link. NOT A CREDENTIAL: acceptance is decided by the
   * verified email address, never by possession of the token, so a leaked link admits nobody.
   */
  token: string;
  createdAt: LocapushTimestamp;
  invitedBy: string;
  /** Set once, by `acceptInvites`. A pending invite has no `acceptedAt`. */
  acceptedAt?: LocapushTimestamp;
  /** The uid that accepted it, written beside `acceptedAt`. */
  acceptedBy?: string;
}

/** `projects/{projectId}.onboarding` — the wizard and the sidebar checklist (M5). */
export interface ProjectOnboarding {
  step: number;
  done: boolean;
}

/** `activity/{id}` — written by the server only, readable by members of `workspaceId`. */
export interface ActivityDoc {
  workspaceId: string;
  projectId?: string;
  /** A uid, or `system:mt`-style actor. */
  actor: string;
  type: string;
  payload: Record<string, unknown>;
  at: LocapushTimestamp;
}

/** `waitlist/{id}` — create-only, by any signed-in user. */
export interface WaitlistDoc {
  email: string;
  platform: string;
  at: LocapushTimestamp;
}

/** `metrics/{id}` — create-only telemetry, one document per event; nobody reads it from a client. */
export interface MetricDoc {
  name: string;
  props: Record<string, unknown>;
  at: LocapushTimestamp;
}

/** True for a string that is one of the five workspace roles. */
export function isWorkspaceRole(value: unknown): value is WorkspaceRole {
  return typeof value === 'string' && (WORKSPACE_ROLES as readonly string[]).includes(value);
}

/** The two roles that manage people. */
const MEMBER_MANAGERS: readonly WorkspaceRole[] = ['owner', 'admin'];

/** The three roles that edit keys, import, change project settings and publish. */
const KEY_EDITORS: readonly WorkspaceRole[] = ['owner', 'admin', 'developer'];

/** Create, rename, delete or retype keys, and import. Owner, Admin, Developer. */
export function canEditKeys(role: WorkspaceRole): boolean {
  return KEY_EDITORS.includes(role);
}

/** Publish a release or roll back. Owner, Admin, Developer — never a Translator or a Viewer. */
export function canPublish(role: WorkspaceRole): boolean {
  return KEY_EDITORS.includes(role);
}

/**
 * Change a project's settings (locales, engines, name). Owner, Admin, Developer.
 *
 * The artboard gives Admin "projects and settings" and Developer "manage API keys"; the rules
 * cannot tell a settings field from the bookkeeping fields a key edit moves on the project
 * (`keyCount`, `draftDirty`), so the line is drawn at the same three roles as key editing.
 */
export function canEditProjectSettings(role: WorkspaceRole): boolean {
  return KEY_EDITORS.includes(role);
}

/** Invite, remove and re-role members. Owner and Admin. */
export function canManageMembers(role: WorkspaceRole): boolean {
  return MEMBER_MANAGERS.includes(role);
}

/**
 * Archive or unarchive a project (item 5b). Owner and Admin — the same pair `firestore.rules`
 * names in the project's archive branch (`wsManagers()`). A Developer edits settings but cannot
 * hide a project from everyone else's Home.
 */
export function canArchiveProject(role: WorkspaceRole): boolean {
  return MEMBER_MANAGERS.includes(role);
}

/**
 * Set, replace or remove a project's own engine API key (BYO key, option B). Owner and Admin: a
 * key bills a customer's account, so it is the managers' call, not every editor's. Enforced by
 * `assertProjectCapability(..., 'manageEngineKeys')`; the rules deny the key documents to every
 * client, so there is no rules half to keep in step.
 */
export function canManageEngineKeys(role: WorkspaceRole): boolean {
  return MEMBER_MANAGERS.includes(role);
}

/** The slice of a member the locale check reads. */
export interface LocaleScopedMember {
  role: WorkspaceRole;
  /** Read only for `translator`. */
  locales?: readonly string[];
}

/**
 * May this member write the TRANSLATION of `locale` (the text and its status) on an existing key?
 *
 * Owner, Admin and Developer: any locale. Translator: only a locale in their `locales`, and never
 * the project's source locale even if it is listed — editing the source re-outdates every other
 * language, which is a key edit, not a translation. Viewer: nothing.
 *
 * `firestore.rules` enforces exactly this on `keys/{keyId}` updates for translators.
 */
export function canWriteLocale(
  member: LocaleScopedMember,
  locale: string,
  sourceLocale: string,
): boolean {
  if (canEditKeys(member.role)) return true;
  if (member.role !== 'translator') return false;
  if (locale === sourceLocale) return false;
  return (member.locales ?? []).includes(locale);
}

/**
 * May `actor` move a member from `from` (absent for a new invite) to `to`?
 *
 * Only managers act at all. Granting or taking away `owner` is the Owner's alone, so an Admin can
 * neither make an Owner nor demote one. The last-Owner guard (a workspace never ends up with zero
 * owners) needs the whole member list, so it lives in `setMemberRole`, not here.
 */
export function canAssignRole(
  actor: WorkspaceRole,
  from: WorkspaceRole | undefined,
  to: WorkspaceRole,
): boolean {
  if (!canManageMembers(actor)) return false;
  if (to === 'owner' || from === 'owner') return actor === 'owner';
  return true;
}

/**
 * The workspace role a migrated legacy project member receives. Every hand-added legacy member is
 * an Admin (brief section 3.1); the bootstrap promotes exactly one of them, the earliest project's
 * creator, to Owner. Stated as a function so the legacy role is visibly IGNORED rather than
 * forgotten: a legacy `viewer` becomes an Admin too, because the legacy role never restricted
 * anything.
 */
export function workspaceRoleForLegacyMember(_legacyRole: MemberRole | undefined): WorkspaceRole {
  return 'admin';
}
