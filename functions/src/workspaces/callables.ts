/**
 * The workspace callables (M6): invites, acceptance, role changes and removal; and (2026-11-09)
 * registering and removing company domains.
 *
 * This file is the boundary only — identity off the verified token, the workspace id, the gate,
 * and `PublishError` → `HttpsError`. The behaviour is in `members.ts`, the checks in
 * `authorize.ts`.
 *
 * AUTHORIZE FIRST, PARSE SECOND, as `functions/test/callable-shape.test.ts` requires of every
 * callable: only the workspace id is read before the gate, because the gate needs it.
 */

import { getFirestore } from 'firebase-admin/firestore';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/https';
import type { CallerIdentity } from '../publish/membership';
import { isPublishError, PublishError } from '../publish/errors';
import { assertProjectEditor, assertSignedInCaller, assertWorkspaceCaller } from './authorize';
import {
  registerCompany,
  removeCompany,
  type RegisterCompanyResult,
  type RemoveCompanyResult,
} from './companies';
import { recordImport, type RecordImportResult } from './imports';
import {
  acceptInvites,
  createInvite,
  removeMember,
  revokeInvite,
  setMemberRole,
  type AcceptedInvite,
  type CreateInviteResult,
  type WorkspaceDeps,
} from './members';

const REGION = 'europe-west1';

/*
 * DO NOT ADD `invoker` HERE — it type-checks and does nothing. See `publish/callables.ts` and
 * DEPLOY.md; `functions/test/callable-shape.test.ts` fails if it is typed.
 */
/** Small reads and one transaction each: the defaults would do, stated so the region is explicit. */
const RUNTIME = { region: REGION, memory: '256MiB', timeoutSeconds: 60 } as const;

function callerOf(request: CallableRequest<unknown>): CallerIdentity | undefined {
  const auth = request.auth;
  if (auth === undefined) return undefined;
  return {
    uid: auth.uid,
    email: typeof auth.token.email === 'string' ? auth.token.email : undefined,
    emailVerified: auth.token.email_verified === true,
  };
}

function requireWorkspaceId(data: unknown): string {
  const value = (data as { workspaceId?: unknown } | null)?.workspaceId;
  if (typeof value !== 'string' || value === '' || value.includes('/')) {
    throw new PublishError('invalid-argument', 'A workspaceId is required.');
  }
  return value;
}

function field(data: unknown, name: string): unknown {
  return (data as Record<string, unknown> | null)?.[name];
}

function deps(): WorkspaceDeps {
  return { db: getFirestore(), now: () => new Date() };
}

function toHttpsError(error: unknown): HttpsError {
  // `details` carries the machine-readable reason (a refused invite's `company-not-registered`).
  if (isPublishError(error)) return new HttpsError(error.code, error.message, error.details);
  return new HttpsError('internal', 'The team change could not be completed.');
}

/**
 * Request: `{ workspaceId, email, role, locales? }` (locales required for a translator).
 * Response: {@link CreateInviteResult}.
 */
export const createInviteCallable = onCall(
  RUNTIME,
  async (request): Promise<CreateInviteResult> => {
    try {
      const workspaceId = requireWorkspaceId(request.data);
      const actor = await assertWorkspaceCaller(getFirestore(), workspaceId, callerOf(request));
      return await createInvite(deps(), actor, {
        workspaceId,
        email: field(request.data, 'email'),
        role: field(request.data, 'role'),
        locales: field(request.data, 'locales'),
      });
    } catch (error) {
      throw toHttpsError(error);
    }
  },
);

/** Request: `{ workspaceId, inviteId }`. Response: `{ revoked: true }`. */
export const revokeInviteCallable = onCall(RUNTIME, async (request): Promise<{ revoked: true }> => {
  try {
    const workspaceId = requireWorkspaceId(request.data);
    const actor = await assertWorkspaceCaller(getFirestore(), workspaceId, callerOf(request));
    return await revokeInvite(deps(), actor, {
      workspaceId,
      inviteId: field(request.data, 'inviteId'),
    });
  } catch (error) {
    throw toHttpsError(error);
  }
});

/**
 * Accept every pending invite for the caller's verified address. Call it right after sign-in.
 * Request: `{}`. Response: `{ accepted: AcceptedInvite[] }` (empty when there was nothing).
 */
export const acceptInvitesCallable = onCall(
  RUNTIME,
  async (request): Promise<{ accepted: AcceptedInvite[] }> => {
    try {
      const allowed = await assertSignedInCaller(getFirestore(), callerOf(request));
      return await acceptInvites(deps(), allowed);
    } catch (error) {
      throw toHttpsError(error);
    }
  },
);

/**
 * Request: `{ workspaceId, uid, role, locales? }`.
 * Response: `{ uid, role, locales }`.
 */
export const setMemberRoleCallable = onCall(
  RUNTIME,
  async (request): Promise<{ uid: string; role: string; locales: string[] }> => {
    try {
      const workspaceId = requireWorkspaceId(request.data);
      const actor = await assertWorkspaceCaller(getFirestore(), workspaceId, callerOf(request));
      return await setMemberRole(deps(), actor, {
        workspaceId,
        uid: field(request.data, 'uid'),
        role: field(request.data, 'role'),
        locales: field(request.data, 'locales'),
      });
    } catch (error) {
      throw toHttpsError(error);
    }
  },
);

/** Request: `{ workspaceId, uid }` (your own uid to leave). Response: `{ removed: true }`. */
export const removeMemberCallable = onCall(RUNTIME, async (request): Promise<{ removed: true }> => {
  try {
    const workspaceId = requireWorkspaceId(request.data);
    const actor = await assertWorkspaceCaller(getFirestore(), workspaceId, callerOf(request));
    return await removeMember(deps(), actor, { workspaceId, uid: field(request.data, 'uid') });
  } catch (error) {
    throw toHttpsError(error);
  }
});

function requireProjectId(data: unknown): string {
  const value = (data as { projectId?: unknown } | null)?.projectId;
  if (typeof value !== 'string' || value === '' || value.includes('/')) {
    throw new PublishError('invalid-argument', 'A projectId is required.');
  }
  return value;
}

/**
 * Item 5a: record a committed import in the project's history and the workspace feed.
 * Request: `{ projectId, fileName, format, added, updated, unchanged, locales, complete }`.
 * Response: `{ importId }`. Owner/Admin/Developer of the project's workspace only.
 */
export const recordImportCallable = onCall(
  RUNTIME,
  async (request): Promise<RecordImportResult> => {
    try {
      const projectId = requireProjectId(request.data);
      const editor = await assertProjectEditor(getFirestore(), projectId, callerOf(request));
      return await recordImport({ db: getFirestore() }, editor, {
        fileName: field(request.data, 'fileName'),
        format: field(request.data, 'format'),
        added: field(request.data, 'added'),
        updated: field(request.data, 'updated'),
        unchanged: field(request.data, 'unchanged'),
        locales: field(request.data, 'locales'),
        complete: field(request.data, 'complete'),
      });
    } catch (error) {
      throw toHttpsError(error);
    }
  },
);

/**
 * Company domains (ruling 2026-11-09). Owner only.
 * Request: `{ workspaceId, name, domain }`. Response: {@link RegisterCompanyResult}.
 */
export const registerCompanyCallable = onCall(
  RUNTIME,
  async (request): Promise<RegisterCompanyResult> => {
    try {
      const workspaceId = requireWorkspaceId(request.data);
      const actor = await assertWorkspaceCaller(getFirestore(), workspaceId, callerOf(request));
      return await registerCompany(deps(), actor, {
        workspaceId,
        name: field(request.data, 'name'),
        domain: field(request.data, 'domain'),
      });
    } catch (error) {
      throw toHttpsError(error);
    }
  },
);

/**
 * Company domains (ruling 2026-11-09). Owner only; refused while a member uses the domain.
 * Request: `{ workspaceId, domain }`. Response: {@link RemoveCompanyResult}.
 */
export const removeCompanyCallable = onCall(
  RUNTIME,
  async (request): Promise<RemoveCompanyResult> => {
    try {
      const workspaceId = requireWorkspaceId(request.data);
      const actor = await assertWorkspaceCaller(getFirestore(), workspaceId, callerOf(request));
      return await removeCompany(deps(), actor, {
        workspaceId,
        domain: field(request.data, 'domain'),
      });
    } catch (error) {
      throw toHttpsError(error);
    }
  },
);
