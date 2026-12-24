/**
 * Company domains (ruling 2026-11-09): the read of `workspaces/{wsId}/companies` and thin
 * wrappers around the `registerCompany` / `removeCompany` callables
 * (`functions/src/workspaces/companies.ts`). The v2 hooks in `v2/data/companies.ts` bind these to
 * TanStack Query; nothing here knows about React.
 *
 * WHAT THE RULES ALLOW: every member of the workspace reads the list (the invite dialog warns before
 * sending); nobody writes it from a client. Only the callables write it, Owner only, together with
 * the sign-in allow-list `config/auth`.
 */

import { collection, getDocs, type DocumentData, type Firestore } from 'firebase/firestore';
import { httpsCallable, type Functions } from 'firebase/functions';
import { COMPANIES_COLLECTION, COMPANY_NOT_REGISTERED } from '@locapush/shared';
import { wireCount, wireRecord } from '@/lib/callables';

/** One registered company. */
export interface Company {
  domain: string;
  name: string;
  createdAt: Date | null;
}

function dateOf(value: unknown): Date | null {
  const seconds = (value as { seconds?: unknown } | null)?.seconds;
  return typeof seconds === 'number' && Number.isFinite(seconds) ? new Date(seconds * 1000) : null;
}

/** A company document, narrowed. The id is the domain; a missing name reads as the domain. */
export function toCompany(id: string, data: DocumentData): Company {
  const name = typeof data.name === 'string' && data.name.trim() !== '' ? data.name : id;
  return { domain: id, name, createdAt: dateOf(data.createdAt) };
}

/** Every company of a workspace, by name. A single collection read; the list is small. */
export async function fetchCompanies(db: Firestore, wsId: string): Promise<Company[]> {
  const snapshot = await getDocs(collection(db, 'workspaces', wsId, COMPANIES_COLLECTION));
  return snapshot.docs
    .map((d) => toCompany(d.id, d.data()))
    .sort((a, b) => a.name.localeCompare(b.name) || a.domain.localeCompare(b.domain));
}

export const REGISTER_COMPANY_CALLABLE = 'registerCompany';
export const REMOVE_COMPANY_CALLABLE = 'removeCompany';

export interface RegisterCompanyInput {
  workspaceId: string;
  name: string;
  domain: string;
}

export async function registerCompany(
  functions: Functions,
  input: RegisterCompanyInput,
): Promise<{ domain: string; name: string }> {
  const callable = httpsCallable<RegisterCompanyInput, unknown>(
    functions,
    REGISTER_COMPANY_CALLABLE,
  );
  const raw = wireRecord((await callable(input)).data);
  return {
    domain: typeof raw.domain === 'string' ? raw.domain : input.domain,
    name: typeof raw.name === 'string' ? raw.name : input.name,
  };
}

export interface RemovedCompany {
  revokedInvites: number;
}

export async function removeCompany(
  functions: Functions,
  input: { workspaceId: string; domain: string },
): Promise<RemovedCompany> {
  const raw = wireRecord((await httpsCallable(functions, REMOVE_COMPANY_CALLABLE)(input)).data);
  return { revokedInvites: wireCount(raw.revokedInvites) };
}

/** True when a callable refusal says the address's company is not registered. */
export function isCompanyNotRegistered(error: unknown): boolean {
  const details = (error as { details?: unknown } | null)?.details;
  return (details as { reason?: unknown } | null)?.reason === COMPANY_NOT_REGISTERED;
}
