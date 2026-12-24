/**
 * Company domains (ruling 2026-11-09, DECISIONS "Company domains"), below the callable
 * boundary: register and remove a workspace's companies, and the invite-time check.
 *
 * Free of `firebase-functions` like the rest of `workspaces/`, so the emulator suites run this exact
 * code. `callables.ts` is the only file that knows the callable protocol.
 *
 * TWO DOCUMENTS MOVE TOGETHER OR NOT AT ALL. `workspaces/{ws}/companies/{domain}` is the record of
 * the registration (who may be INVITED); `config/auth.allowedDomains` is the sign-in allow-list the
 * rules and every callable already read (who may SIGN IN). Both are written in one transaction, so
 * there is no moment where a registered company cannot sign in, or a removed one still can.
 *
 * `config/auth` IS GLOBAL, COMPANIES ARE PER WORKSPACE. Removing a company drops its domain from
 * `config/auth` only when no OTHER workspace still registers it; otherwise that workspace's people
 * would be signed out by a change they never saw. Registering a domain that `config/auth` already
 * lists (opened from the console before this feature) adds the record and leaves the list as it is.
 *
 * THE RULES GRANT NO CLIENT WRITE on either document; these callables, on the Admin SDK, are the
 * only writers besides the console.
 */

import {
  Timestamp,
  type Firestore,
  type QueryDocumentSnapshot,
  type Transaction,
} from 'firebase-admin/firestore';
import {
  ALLOWED_EMAIL_DOMAIN,
  AUTH_CONFIG_DOC_PATH,
  COMPANIES_COLLECTION,
  COMPANY_NOT_REGISTERED,
  canManageCompanies,
  checkCompanyDomain,
  checkCompanyName,
  emailDomain,
  isMcpSpace,
  isValidDomain,
  type CompanyDoc,
} from '@locapush/shared';
import { PublishError } from '../publish/errors';
import { recordWorkspaceActivity } from './activity';
import type { WorkspaceCaller } from './authorize';

/** Injected so tests can pin the clock. */
export interface CompanyDeps {
  db: Firestore;
  now: () => Date;
}

function sameWorkspace(actor: WorkspaceCaller, workspaceId: string): void {
  if (actor.workspaceId !== workspaceId) {
    throw new PublishError('permission-denied', 'You are not a member of this workspace.');
  }
}

function requireOwner(actor: WorkspaceCaller): void {
  // Anyone who connects the MCP connector owns their own space (docs/mcp-design.md section 6), and
  // a company domain opens panel sign-in for every workspace, so a connector space registers none.
  if (isMcpSpace(actor.workspaceId)) {
    throw new PublishError(
      'permission-denied',
      'Companies cannot be registered or removed in a connector space.',
    );
  }
  if (!canManageCompanies(actor.role)) {
    throw new PublishError(
      'permission-denied',
      'Only the workspace owner can register or remove companies.',
    );
  }
}

/** The raw `allowedDomains` entries, kept as stored (entries this code did not write are not ours to drop). */
function storedDomains(value: unknown): unknown[] {
  return Array.isArray(value) ? [...(value as unknown[])] : [];
}

export interface RegisterCompanyInput {
  workspaceId: string;
  name: unknown;
  domain: unknown;
}

export interface RegisterCompanyResult {
  domain: string;
  name: string;
}

/**
 * Register a company: Owner only. Writes the company record and adds its domain to
 * `config/auth.allowedDomains` in one transaction.
 */
export async function registerCompany(
  deps: CompanyDeps,
  actor: WorkspaceCaller,
  input: RegisterCompanyInput,
): Promise<RegisterCompanyResult> {
  const { db } = deps;
  sameWorkspace(actor, input.workspaceId);
  requireOwner(actor);
  const name = checkCompanyName(input.name);
  if (!name.ok) throw new PublishError('invalid-argument', name.message);
  // Shape first, against no list; the duplicate check reads the stored record in the transaction.
  const shape = checkCompanyDomain(input.domain, []);
  if (!shape.ok) throw new PublishError('invalid-argument', shape.message);
  const domain = shape.domain;

  const companyRef = db.doc(`workspaces/${input.workspaceId}/${COMPANIES_COLLECTION}/${domain}`);
  const configRef = db.doc(AUTH_CONFIG_DOC_PATH);
  await db.runTransaction(async (tx) => {
    const [existing, config] = await Promise.all([tx.get(companyRef), tx.get(configRef)]);
    if (existing.exists) {
      throw new PublishError('already-exists', `${domain} is already registered.`);
    }
    const doc: CompanyDoc = {
      name: name.name,
      domain,
      createdBy: actor.caller.uid,
      createdAt: Timestamp.fromDate(deps.now()),
    };
    tx.create(companyRef, doc);
    const current = storedDomains(config.exists ? config.get('allowedDomains') : undefined);
    if (!current.includes(domain)) {
      tx.set(configRef, { allowedDomains: [...current, domain] }, { merge: true });
    }
  });
  await recordWorkspaceActivity(db, {
    workspaceId: input.workspaceId,
    actor: actor.caller.uid,
    type: 'company.registered',
    details: { companyName: name.name, domain },
  });
  return { domain, name: name.name };
}

export interface RemoveCompanyResult {
  removed: true;
  /** Pending invites to this domain that were revoked with it. */
  revokedInvites: number;
  /** False when another workspace still registers the domain, so its people can still sign in. */
  signInClosed: boolean;
}

/**
 * Remove a company: Owner only. Refused while any member of this workspace has an address at that
 * domain (the refusal names them), because removing the domain from `config/auth` would sign them
 * out with no warning. Pending invites to the domain are revoked in the same transaction: they
 * could never be accepted again.
 */
export async function removeCompany(
  deps: CompanyDeps,
  actor: WorkspaceCaller,
  input: { workspaceId: string; domain: unknown },
): Promise<RemoveCompanyResult> {
  const { db } = deps;
  sameWorkspace(actor, input.workspaceId);
  requireOwner(actor);
  const raw = typeof input.domain === 'string' ? input.domain.trim().toLowerCase() : '';
  if (raw === ALLOWED_EMAIL_DOMAIN) {
    throw new PublishError(
      'failed-precondition',
      `${ALLOWED_EMAIL_DOMAIN} is built in and cannot be removed.`,
    );
  }
  // Shape only: a domain registered before a provider joined PUBLIC_MAIL_DOMAINS must stay removable.
  if (!isValidDomain(raw)) {
    throw new PublishError('invalid-argument', `${raw === '' ? 'That' : raw} is not a domain.`);
  }
  const domain = raw;

  const wsRef = db.doc(`workspaces/${input.workspaceId}`);
  const companyRef = wsRef.collection(COMPANIES_COLLECTION).doc(domain);
  const configRef = db.doc(AUTH_CONFIG_DOC_PATH);
  const outcome = await db.runTransaction(async (tx) => {
    const [company, members, invites, workspaces, config] = await Promise.all([
      tx.get(companyRef),
      tx.get(wsRef.collection('members')),
      tx.get(wsRef.collection('invites')),
      tx.get(db.collection('workspaces')),
      tx.get(configRef),
    ]);
    if (!company.exists) {
      throw new PublishError('not-found', `${domain} is not a registered company.`);
    }
    const using = members.docs
      .map((doc): unknown => doc.get('email'))
      .filter((email): email is string => typeof email === 'string')
      .filter((email) => emailDomain(email) === domain)
      .sort();
    if (using.length > 0) {
      const who = using.join(', ');
      throw new PublishError(
        'failed-precondition',
        using.length === 1
          ? `${who} is still a member with a ${domain} address. Remove them from the team ` +
              'first, or they could no longer sign in.'
          : `${who} are still members with ${domain} addresses. Remove them from the team ` +
              'first, or they could no longer sign in.',
        { reason: 'company-in-use', domain },
      );
    }
    const others = workspaces.docs.filter((ws) => ws.id !== input.workspaceId);
    const stillRegistered = await registeredElsewhere(tx, others, domain);

    const pending = invites.docs.filter((invite) => {
      const email: unknown = invite.get('email');
      return (
        invite.get('acceptedAt') === undefined &&
        typeof email === 'string' &&
        emailDomain(email) === domain
      );
    });
    for (const invite of pending) tx.delete(invite.ref);
    tx.delete(companyRef);
    if (!stillRegistered && config.exists) {
      const current = storedDomains(config.get('allowedDomains'));
      if (current.includes(domain)) {
        tx.update(configRef, { allowedDomains: current.filter((entry) => entry !== domain) });
      }
    }
    const name: unknown = company.get('name');
    return {
      companyName: typeof name === 'string' ? name : domain,
      revokedInvites: pending.length,
      signInClosed: !stillRegistered,
    };
  });
  await recordWorkspaceActivity(db, {
    workspaceId: input.workspaceId,
    actor: actor.caller.uid,
    type: 'company.removed',
    details: { companyName: outcome.companyName, domain },
  });
  return {
    removed: true,
    revokedInvites: outcome.revokedInvites,
    signInClosed: outcome.signInClosed,
  };
}

async function registeredElsewhere(
  tx: Transaction,
  workspaces: readonly QueryDocumentSnapshot[],
  domain: string,
): Promise<boolean> {
  if (workspaces.length === 0) return false;
  const records = await tx.getAll(
    ...workspaces.map((ws) => ws.ref.collection(COMPANIES_COLLECTION).doc(domain)),
  );
  return records.some((record) => record.exists);
}

/**
 * The invite-time check: refuse an address whose domain is neither the built-in one nor a company
 * registered in this workspace, with `details.reason` = {@link COMPANY_NOT_REGISTERED} so the panel
 * can point the Owner at Settings › Companies. Reads inside `tx` when given one (acceptance), so
 * the check and the membership write see the same state.
 */
export async function isCompanyRegistered(
  db: Firestore,
  workspaceId: string,
  domain: string,
  tx?: Transaction,
): Promise<boolean> {
  if (domain === ALLOWED_EMAIL_DOMAIN) return true;
  if (domain.includes('/')) return false;
  const ref = db.doc(`workspaces/${workspaceId}/${COMPANIES_COLLECTION}/${domain}`);
  const snapshot = tx === undefined ? await ref.get() : await tx.get(ref);
  return snapshot.exists;
}

/** The refusal {@link isCompanyRegistered} leads to, in one place. */
export function companyNotRegistered(email: string, domain: string): PublishError {
  return new PublishError(
    'failed-precondition',
    `${email} cannot be invited yet: ${domain} is not a registered company. The workspace owner ` +
      'can add it in Settings › Companies.',
    { reason: COMPANY_NOT_REGISTERED, domain },
  );
}
