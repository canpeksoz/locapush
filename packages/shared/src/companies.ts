/**
 * Company domains (ruling 2026-11-09): an address can be invited only after
 * its company is registered in the panel: someone from another email domain can be invited only after a company
 * registration for that domain exists in the panel.
 *
 * THE MODEL. A company is `workspaces/{wsId}/companies/{domain}` ({@link CompanyDoc}), written only
 * by the `registerCompany` / `removeCompany` callables, which keep `config/auth.allowedDomains` (the
 * sign-in allow-list, `auth-config.ts`) in step in the same transaction. So `config/auth` stays the
 * one source of truth for WHO MAY SIGN IN, and the rules and every existing callable read it
 * unchanged; the company record is what decides WHO MAY BE INVITED. {@link ALLOWED_EMAIL_DOMAIN}
 * (`locapush.com`) is built in: it is never stored as a company, always invitable, never removable.
 *
 * Dependency-free like the rest of the package: the panel validates the form with these functions
 * before it calls, and the callables validate the same input with the same functions.
 */

import { ALLOWED_EMAIL_DOMAIN } from './auth-domain';
import { emailDomain, isValidDomain } from './auth-config';
import type { LocapushTimestamp } from './firestore';
import type { WorkspaceRole } from './workspaces';

/** `workspaces/{wsId}/companies/{domain}` — the document id IS the domain. */
export interface CompanyDoc {
  /** What people call the company ("Harbor Studio"). */
  name: string;
  /** Lowercase, no `@`; equal to the document id. */
  domain: string;
  /** The Owner's uid. */
  createdBy: string;
  createdAt: LocapushTimestamp;
}

/** The subcollection name under `workspaces/{wsId}`. */
export const COMPANIES_COLLECTION = 'companies';

/**
 * The `details.reason` a refused invite carries when the address's domain is neither the built-in
 * one nor a registered company. The panel branches on it to point the Owner at Settings › Companies.
 */
export const COMPANY_NOT_REGISTERED = 'company-not-registered';

/** The longest company name accepted. */
export const MAX_COMPANY_NAME_LENGTH = 100;

/**
 * Public mail providers: a company registration for one of these would let ANY account at that
 * provider sign in, which is not a company. A heuristic list, not a complete one; it names the
 * providers people actually type.
 */
export const PUBLIC_MAIL_DOMAINS: readonly string[] = [
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'yahoo.com',
  'ymail.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'gmx.com',
  'yandex.com',
  'mail.com',
];

/** Register and remove companies: the Owner only. */
export function canManageCompanies(role: WorkspaceRole): boolean {
  return role === 'owner';
}

/** See the company list: Owner and Admin (an Admin invites, so they need to know who is invitable). */
export function canViewCompanies(role: WorkspaceRole): boolean {
  return role === 'owner' || role === 'admin';
}

/** Why a typed domain was refused. */
export type CompanyDomainProblem =
  'empty' | 'not-a-domain' | 'built-in' | 'public-provider' | 'duplicate';

export type CompanyDomainCheck =
  { ok: true; domain: string } | { ok: false; problem: CompanyDomainProblem; message: string };

/**
 * Validate what an Owner typed as a company's email domain. Surrounding spaces are trimmed and the
 * text lowercased (domains are case-insensitive, and the rules compare exactly against lowercase);
 * nothing else is repaired: `@harbor.studio`, `https://harbor.studio` and `harbor.studio/` are refused
 * as "not a domain", because a repaired security setting is one nobody typed.
 *
 * `registered` are the domains already registered in this workspace.
 */
export function checkCompanyDomain(
  raw: unknown,
  registered: readonly string[],
): CompanyDomainCheck {
  const domain = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (domain === '') {
    return { ok: false, problem: 'empty', message: 'Enter the email domain, like harbor.studio.' };
  }
  // `isValidDomain` is a type guard, so `domain` reads as `never` on its false branch.
  const typed: string = domain;
  if (!isValidDomain(domain)) {
    return {
      ok: false,
      problem: 'not-a-domain',
      message: `${typed} is not a domain. Enter only the part after @, like harbor.studio.`,
    };
  }
  if (domain === ALLOWED_EMAIL_DOMAIN) {
    return {
      ok: false,
      problem: 'built-in',
      message: `${ALLOWED_EMAIL_DOMAIN} is built in. You don't need to add it.`,
    };
  }
  if (PUBLIC_MAIL_DOMAINS.includes(domain)) {
    return {
      ok: false,
      problem: 'public-provider',
      message: `${domain} is a public email provider, not a company. Anyone could sign in with it.`,
    };
  }
  if (registered.includes(domain)) {
    return { ok: false, problem: 'duplicate', message: `${domain} is already registered.` };
  }
  return { ok: true, domain };
}

export type CompanyNameCheck = { ok: true; name: string } | { ok: false; message: string };

/** A company name: trimmed, inner whitespace collapsed, 1 to {@link MAX_COMPANY_NAME_LENGTH}. */
export function checkCompanyName(raw: unknown): CompanyNameCheck {
  const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (name === '') return { ok: false, message: 'Enter the company name.' };
  if (name.length > MAX_COMPANY_NAME_LENGTH) {
    return {
      ok: false,
      message: `Keep the company name under ${String(MAX_COMPANY_NAME_LENGTH)} characters.`,
    };
  }
  return { ok: true, name };
}

/**
 * May an address be invited into a workspace whose registered company domains are `registered`?
 * The built-in domain always; any other only when its domain part is registered. The address is
 * split the way the rules split it (`emailDomain`), so `a@b@harbor.studio` is never invitable.
 */
export function isInvitableEmail(
  email: string | null | undefined,
  registered: readonly string[],
): boolean {
  const domain = emailDomain(email);
  if (domain === undefined) return false;
  return domain === ALLOWED_EMAIL_DOMAIN || registered.includes(domain);
}
