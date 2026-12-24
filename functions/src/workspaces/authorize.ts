/**
 * Who may do what, for the callables. Since Item 1 (2026-11-05) project access on the server is
 * derived ONLY from workspace membership and role, exactly as `firestore.rules` derives it.
 *
 * RULES CANNOT PROTECT A CALLABLE. These run on the Admin SDK, so the checks below are the whole
 * enforcement for every callable that uses them — see `../publish/membership.ts` for the longer
 * version of that warning, which applies here unchanged.
 *
 * THE MODEL. A project's `workspaceId` names its workspace; the caller's
 * `workspaces/{ws}/members/{uid}.role` decides:
 *
 *   read          owner, admin, developer, translator, viewer
 *   editKeys      owner, admin, developer   (bulk translate, MT enqueue)
 *   publish       owner, admin, developer   (publish, rollback)
 *   editSettings  owner, admin, developer   (setProjectLocales)
 *   manageEngineKeys  owner, admin          (setEngineKey, clearEngineKey: a key bills an account)
 *
 * The legacy `projects/{id}/members/{uid}` document is NEVER read: before Item 1 a caller with no
 * workspace membership fell back to it, and the rules' self-join let any domain user create one.
 * In a connector space (`mcp-{uid}`) every member acts here as a viewer (`panelRole`): only the
 * connector changes it, through {@link assertMcpCapability}.
 * A project with no `workspaceId` is refused for everybody — the bootstrap
 * (`scripts/bootstrap-workspace.mjs`) gives every production project one before this deploys.
 *
 * DOMAIN. The hard-locked domain OR a domain listed in `config/auth`, exactly as the rules'
 * `isAllowedUser()` admits. The configuration is read only when the hard lock says no.
 */

import type { DocumentSnapshot, Firestore } from 'firebase-admin/firestore';
import {
  AUTH_CONFIG_DOC_PATH,
  canEditKeys,
  canEditProjectSettings,
  canManageEngineKeys,
  canPublish,
  effectiveAllowedDomains,
  isAllowedEmail,
  isAllowedEmailFor,
  isMcpSpace,
  isWorkspaceRole,
  panelRole,
  WORKSPACE_ROLES,
  type WorkspaceMemberDoc,
  type WorkspaceRole,
} from '@locapush/shared';
import { PublishError } from '../publish/errors';
import type { CallerIdentity } from '../publish/membership';

/** What a project-scoped callable asks permission for. */
export type ProjectCapability =
  'read' | 'editKeys' | 'publish' | 'editSettings' | 'manageEngineKeys';

const CAPABILITY: Record<ProjectCapability, (role: WorkspaceRole) => boolean> = {
  read: (role) => WORKSPACE_ROLES.includes(role),
  editKeys: canEditKeys,
  publish: canPublish,
  editSettings: canEditProjectSettings,
  manageEngineKeys: canManageEngineKeys,
};

const VERB: Record<ProjectCapability, string> = {
  read: 'read this project',
  editKeys: 'translate or edit keys in this project',
  publish: 'publish this project',
  editSettings: 'change this project’s settings',
  manageEngineKeys: 'change this project’s API keys',
};

/** The effective allow-list: the hard-locked domain plus whatever `config/auth` lists. */
export async function loadAllowedDomains(db: Firestore): Promise<string[]> {
  const snapshot = await db.doc(AUTH_CONFIG_DOC_PATH).get();
  return effectiveAllowedDomains(snapshot.exists ? snapshot.get('allowedDomains') : undefined);
}

/**
 * Signed in, verified, and admitted by the hard lock or the configured list.
 *
 * The configuration is read only when the hard lock says no, so a `locapush.com` caller costs no
 * extra read — the same short-circuit `isAllowedUser()` takes in the rules.
 */
export async function assertSignedInCaller(
  db: Firestore,
  caller: CallerIdentity | undefined,
): Promise<CallerIdentity & { email: string }> {
  if (caller === undefined) {
    throw new PublishError('unauthenticated', 'Sign in first.');
  }
  if (!caller.emailVerified) {
    throw new PublishError('permission-denied', 'Your email address is not verified.');
  }
  if (typeof caller.email !== 'string') {
    throw new PublishError('permission-denied', 'Your account is outside the allowed domain.');
  }
  if (
    !isAllowedEmail(caller.email) &&
    !isAllowedEmailFor(caller.email, await loadAllowedDomains(db))
  ) {
    throw new PublishError('permission-denied', 'Your account is outside the allowed domain.');
  }
  return { ...caller, email: caller.email };
}

/** A caller who passed {@link assertWorkspaceCaller}, with the role they hold there. */
export interface WorkspaceCaller {
  workspaceId: string;
  caller: CallerIdentity & { email: string };
  role: WorkspaceRole;
  member: WorkspaceMemberDoc;
}

/**
 * Refuse unless the caller is an allowed user holding a membership in `workspaceId`.
 *
 * Every denial past "sign in" is `permission-denied` with no hint whether the workspace exists.
 */
export async function assertWorkspaceCaller(
  db: Firestore,
  workspaceId: string,
  caller: CallerIdentity | undefined,
): Promise<WorkspaceCaller> {
  const allowed = await assertSignedInCaller(db, caller);
  const snapshot = await db.doc(`workspaces/${workspaceId}/members/${allowed.uid}`).get();
  const member = snapshot.data() as WorkspaceMemberDoc | undefined;
  if (member === undefined || !isWorkspaceRole(member.role)) {
    throw new PublishError('permission-denied', 'You are not a member of this workspace.');
  }
  return { workspaceId, caller: allowed, role: panelRole(workspaceId, member.role), member };
}

/**
 * The caller's workspace role on a project, or `undefined` when they have none.
 *
 * Item 1: this is the ONLY source of project access on the server. A project with no
 * `workspaceId`, a missing project, a missing membership and a membership with an unknown role all
 * come back `undefined` — and the callables refuse all four with the same sentence, so a caller
 * cannot tell them apart. The legacy `projects/{id}/members/{uid}` document is never read.
 */
export async function projectRoleOf(
  db: Firestore,
  projectId: string,
  uid: string,
): Promise<WorkspaceRole | undefined> {
  const project = await db.doc(`projects/${projectId}`).get();
  const workspaceId: unknown = project.exists ? project.get('workspaceId') : undefined;
  if (typeof workspaceId !== 'string' || workspaceId === '' || workspaceId.includes('/')) {
    return undefined;
  }
  const membership = await db.doc(`workspaces/${workspaceId}/members/${uid}`).get();
  const role: unknown = membership.exists ? membership.get('role') : undefined;
  return isWorkspaceRole(role) ? panelRole(workspaceId, role) : undefined;
}

/**
 * Refuse unless the caller may do `capability` on this project, and hand back the identity that
 * passed (its uid is what `publishedBy` records) — the very object passed in, not a copy.
 *
 * Order: no auth → `unauthenticated`; unverified, outside the allowed domains, no workspace role on
 * the project, or a role without the capability → `permission-denied`. The token checks run before
 * any project read, so a refused identity learns nothing about which projects exist.
 */
export async function assertProjectCapability(
  db: Firestore,
  projectId: string,
  caller: CallerIdentity | undefined,
  capability: ProjectCapability,
): Promise<CallerIdentity> {
  const allowed = await assertSignedInCaller(db, caller);
  const role = await projectRoleOf(db, projectId, allowed.uid);
  if (role === undefined) {
    throw new PublishError('permission-denied', 'You are not a member of this project.');
  }
  if (!CAPABILITY[capability](role)) {
    throw new PublishError(
      'permission-denied',
      `Your role (${role}) cannot ${VERB[capability]}. Ask an admin.`,
    );
  }
  // assertSignedInCaller returned a narrowed copy; `caller` is defined once it has passed.
  return caller as CallerIdentity;
}

/** A caller who passed {@link assertProjectEditor}, with the project document it read. */
export interface ProjectEditor extends WorkspaceCaller {
  projectId: string;
  project: DocumentSnapshot;
}

/**
 * Item 5a: refuse unless the project belongs to a workspace and the caller holds an editing role
 * there (owner, admin, developer — `canEditKeys`). WORKSPACE-ONLY, like
 * {@link assertProjectCapability} since Item 1 (neither has a legacy fallback): a project
 * membership document grants nothing, and a project without a workspace is refused the same way a
 * non-member is (whether it exists is not the caller's to learn).
 */
export async function assertProjectEditor(
  db: Firestore,
  projectId: string,
  caller: CallerIdentity | undefined,
): Promise<ProjectEditor> {
  if (caller === undefined) {
    throw new PublishError('unauthenticated', 'Sign in first.');
  }
  const project = await db.doc(`projects/${projectId}`).get();
  const workspaceId: unknown = project.exists ? project.get('workspaceId') : undefined;
  if (typeof workspaceId !== 'string' || workspaceId === '') {
    throw new PublishError('permission-denied', 'You are not a member of this workspace.');
  }
  const actor = await assertWorkspaceCaller(db, workspaceId, caller);
  if (!canEditKeys(actor.role)) {
    throw new PublishError(
      'permission-denied',
      `Your role (${actor.role}) cannot import into this project. Ask an admin.`,
    );
  }
  return { ...actor, projectId, project };
}

/**
 * May the MCP connector's signed-in person change this project? (`docs/mcp-design.md` section 6.)
 *
 * The connector has no roles of its own: it needs an editing role (owner, admin, developer) in the
 * project's workspace, exactly as {@link assertProjectEditor}. The ONE difference is the domain
 * rule: a person's own `mcp-{uid}` space admits any verified Google address, because open sign-up
 * is the point of the connector; every other workspace keeps the panel's domain check, so a
 * removed company domain is refused here at the same moment the panel refuses it.
 */
export async function assertMcpCapability(
  db: Firestore,
  projectId: string,
  uid: string,
  email: string,
): Promise<{ workspaceId: string; project: DocumentSnapshot; role: WorkspaceRole }> {
  const denied = new PublishError('permission-denied', 'This app does not exist or is not yours.');
  if (projectId === '' || projectId.includes('/')) throw denied;
  const project = await db.doc(`projects/${projectId}`).get();
  const workspaceId: unknown = project.exists ? project.get('workspaceId') : undefined;
  if (typeof workspaceId !== 'string' || workspaceId === '' || workspaceId.includes('/')) {
    throw denied;
  }
  if (!isMcpSpace(workspaceId) && !(await isPanelEmail(db, email))) throw denied;
  const membership = await db.doc(`workspaces/${workspaceId}/members/${uid}`).get();
  const role: unknown = membership.exists ? membership.get('role') : undefined;
  if (!isWorkspaceRole(role) || !canEditKeys(role)) throw denied;
  return { workspaceId, project, role };
}

/** The panel's sign-in rule (hard lock, then `config/auth`), for one address. */
export async function isPanelEmail(db: Firestore, email: string): Promise<boolean> {
  return isAllowedEmail(email) || isAllowedEmailFor(email, await loadAllowedDomains(db));
}
