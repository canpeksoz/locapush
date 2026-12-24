/**
 * Company domains for the v2 UI: TanStack Query hooks over `src/lib/companies.ts`.
 *
 * Every mutation invalidates the list (and, for a removal, the pending invites it may have revoked):
 * the callables are the authority. A removal also patches the cache first (see `useRemoveCompany`).
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { db, functions } from '@/lib/firebase';
import {
  fetchCompanies,
  registerCompany,
  removeCompany,
  type Company,
  type RemovedCompany,
} from '@/lib/companies';
import { teamKeys } from './team';

export type { Company } from '@/lib/companies';

export const companyKeys = {
  list: (ws: string) => ['v2', 'companies', ws] as const,
};

export function useCompanies(ws: string, enabled = true): UseQueryResult<Company[], Error> {
  return useQuery({
    queryKey: companyKeys.list(ws),
    queryFn: () => fetchCompanies(db, ws),
    enabled: enabled && ws !== '',
  });
}

export function useRegisterCompany(
  ws: string,
): UseMutationResult<{ domain: string; name: string }, Error, { name: string; domain: string }> {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input) => registerCompany(functions, { ...input, workspaceId: ws }),
    onSettled: () => client.invalidateQueries({ queryKey: companyKeys.list(ws) }),
  });
}

/**
 * Removal is OPTIMISTIC (ruling 2026-11-17): the server's transaction reads every workspace
 * and takes 4–9 s, during which the dialog showed nothing. The row leaves the cached list at once;
 * a refusal puts the list back as it was, and the settled refetch makes the server the authority
 * either way.
 */
export function useRemoveCompany(
  ws: string,
): UseMutationResult<RemovedCompany, Error, string, { before: Company[] | undefined }> {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (domain) => removeCompany(functions, { workspaceId: ws, domain }),
    onMutate: async (domain) => {
      await client.cancelQueries({ queryKey: companyKeys.list(ws) });
      const before = client.getQueryData<Company[]>(companyKeys.list(ws));
      if (before !== undefined) {
        client.setQueryData<Company[]>(
          companyKeys.list(ws),
          before.filter((company) => company.domain !== domain),
        );
      }
      return { before };
    },
    onError: (_error, _domain, context) => {
      if (context?.before !== undefined) {
        client.setQueryData<Company[]>(companyKeys.list(ws), context.before);
      }
    },
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: companyKeys.list(ws) }),
        client.invalidateQueries({ queryKey: teamKeys.invites(ws) }),
      ]);
    },
  });
}
