/**
 * Settings › Companies (ruling 2026-11-09). The company email domains people may be invited
 * from, besides the built-in `locapush.com`.
 *
 * WHO SEES WHAT, from `@locapush/shared`: `canManageCompanies` (Owner) adds and removes;
 * `canViewCompanies` (Owner, Admin) sees the list; everyone else is told who to ask. The UI is a
 * convenience over the `registerCompany` / `removeCompany` callables, which re-check the role, the
 * domain and the members using it, and whose refusal is shown in the server's own sentence.
 *
 * REMOVING NEVER STRANDS A MEMBER SILENTLY: the dialog names the members whose address is at the
 * domain and will not remove while there are any (the server refuses the same case). Pending
 * invites to the domain are revoked with it, and the dialog says how many.
 *
 * REMOVING DOES NOT WAIT (ruling 2026-11-17): the server takes 4–9 s, so confirming closes
 * the dialog at once, says the company was removed, drops its row and puts the cursor in "Add a
 * company". If the server refuses, the row comes back and an error toast says why.
 */

import { useId, useRef, useState, type FormEvent, type RefObject } from 'react';
import { Building2 } from 'lucide-react';
import {
  ALLOWED_EMAIL_DOMAIN,
  OPERATOR_NAME,
  canManageCompanies,
  canViewCompanies,
  checkCompanyDomain,
  checkCompanyName,
  emailDomain,
} from '@locapush/shared';
import { describeTeamError } from '@/lib/team';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Input,
  Pill,
  Skeleton,
  SkeletonGroup,
  useToast,
} from '@/ui';
import {
  useCompanies,
  useRegisterCompany,
  useRemoveCompany,
  type Company,
} from '../../data/companies';
import { usePendingInvites, useTeamMembers } from '../../data/team';
import { useMyRole } from '../../data/workspace';
import { Card } from '../overview/parts';
import { SettingsHeading } from '../settings/heading';

/** The name the built-in row shows. */
const BUILT_IN_NAME: string = OPERATOR_NAME;

export function CompaniesSettings({ ws }: { ws: string }) {
  const { effectiveRole, isPending: rolePending } = useMyRole(ws);
  const view = canViewCompanies(effectiveRole);
  const manage = canManageCompanies(effectiveRole);
  const companies = useCompanies(ws, view);
  const addNameRef = useRef<HTMLInputElement>(null);

  return (
    <>
      <SettingsHeading
        title="Companies"
        description={`You can invite people at ${ALLOWED_EMAIL_DOMAIN} and at the companies registered here. Registering a company lets its people sign in once they're invited.`}
      />
      {rolePending ? (
        <SkeletonGroup label="Reading companies">
          <Skeleton className="h-[160px] w-full" />
        </SkeletonGroup>
      ) : !view ? (
        <EmptyState
          icon={Building2}
          title="Only owners and admins see companies"
          description="Ask your workspace owner which companies you can invite people from."
        />
      ) : (
        <div className="flex flex-col gap-4">
          {manage ? (
            <AddCompanyForm
              ws={ws}
              registered={(companies.data ?? []).map((c) => c.domain)}
              nameRef={addNameRef}
            />
          ) : (
            <p className="text-muted-foreground m-0 text-[13px]">
              Only the workspace owner can add or remove companies.
            </p>
          )}
          <CompanyList
            ws={ws}
            manage={manage}
            companies={companies}
            onRemoved={() => {
              const input = addNameRef.current;
              if (input === null) return;
              input.scrollIntoView?.({ block: 'center' });
              input.focus();
            }}
          />
        </div>
      )}
    </>
  );
}

function AddCompanyForm({
  ws,
  registered,
  nameRef,
}: {
  ws: string;
  registered: readonly string[];
  nameRef: RefObject<HTMLInputElement | null>;
}) {
  const ids = { name: useId(), domain: useId(), hint: useId() };
  const register = useRegisterCompany(ws);
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [domain, setDomain] = useState('');
  const [serverError, setServerError] = useState<string | null>(null);

  const nameCheck = checkCompanyName(name);
  const domainCheck = checkCompanyDomain(domain, registered);
  const typed = name.trim() !== '' || domain.trim() !== '';
  const problem = !nameCheck.ok ? nameCheck.message : !domainCheck.ok ? domainCheck.message : null;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!nameCheck.ok || !domainCheck.ok || register.isPending) return;
    setServerError(null);
    register.mutate(
      { name: nameCheck.name, domain: domainCheck.domain },
      {
        onSuccess: (created) => {
          setName('');
          setDomain('');
          toast({
            title: `${created.name} registered`,
            description: `You can now invite people at ${created.domain}.`,
            tone: 'success',
          });
        },
        onError: (error) => setServerError(describeTeamError(error)),
      },
    );
  }

  return (
    <Card className="p-4">
      <form className="flex flex-col gap-3" onSubmit={submit} aria-label="Add a company">
        <h3 className="m-0 text-[14px] font-semibold">Add a company</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={ids.name} className="text-[13px] font-medium">
              Company name
            </label>
            <Input
              ref={nameRef}
              id={ids.name}
              value={name}
              autoComplete="off"
              placeholder="Harbor Studio"
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={ids.domain} className="text-[13px] font-medium">
              Email domain
            </label>
            <Input
              id={ids.domain}
              value={domain}
              mono
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="harbor.studio"
              aria-describedby={ids.hint}
              onChange={(event) => setDomain(event.target.value)}
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" disabled={problem !== null || register.isPending}>
            {register.isPending ? 'Adding…' : 'Add company'}
          </Button>
          <span id={ids.hint} className="text-muted-foreground text-[12px]" role="status">
            {typed && problem !== null ? problem : 'The part after @ in their work email.'}
          </span>
        </div>
        {serverError !== null && (
          <p role="alert" className="text-destructive m-0 text-[13px]">
            {serverError}
          </p>
        )}
      </form>
    </Card>
  );
}

function CompanyList({
  ws,
  manage,
  companies,
  onRemoved,
}: {
  ws: string;
  manage: boolean;
  companies: ReturnType<typeof useCompanies>;
  onRemoved: () => void;
}) {
  const [removing, setRemoving] = useState<Company | null>(null);

  return (
    <Card aria-labelledby="companies-list-heading">
      <h3
        id="companies-list-heading"
        className="border-border m-0 border-b px-4 py-3 text-[14px] font-semibold"
      >
        Registered companies
      </h3>
      <ul className="m-0 list-none p-0 text-[13px]">
        <li className="border-border-hairline flex flex-wrap items-center gap-3 border-b px-4 py-3">
          <span className="min-w-0 flex-[1_1_160px] font-medium">{BUILT_IN_NAME}</span>
          <span className="text-muted-foreground font-mono">{ALLOWED_EMAIL_DOMAIN}</span>
          <Pill>Built in</Pill>
        </li>
        {companies.isPending ? (
          <li className="px-4 py-3">
            <SkeletonGroup label="Reading companies">
              <Skeleton className="h-4 w-1/2" />
            </SkeletonGroup>
          </li>
        ) : companies.isError ? (
          <li className="text-muted-foreground px-4 py-3" role="alert">
            Couldn&apos;t read the companies. Reload the page to try again.
          </li>
        ) : companies.data.length === 0 ? (
          <li className="text-muted-foreground px-4 py-3">
            No other companies yet. Add one to invite people from it.
          </li>
        ) : (
          companies.data.map((company) => (
            <li
              key={company.domain}
              className="border-border-hairline flex flex-wrap items-center gap-3 border-b px-4 py-3 last:border-b-0"
            >
              <span className="min-w-0 flex-[1_1_160px] font-medium break-words">
                {company.name}
              </span>
              <span className="text-muted-foreground font-mono break-all">{company.domain}</span>
              {manage && (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove ${company.name} (${company.domain})`}
                  onClick={() => setRemoving(company)}
                >
                  Remove
                </Button>
              )}
            </li>
          ))
        )}
      </ul>
      {manage && (
        <RemoveCompanyDialog
          ws={ws}
          company={removing}
          onClose={() => setRemoving(null)}
          onRemoved={onRemoved}
        />
      )}
    </Card>
  );
}

function RemoveCompanyDialog({
  ws,
  company,
  onClose,
  onRemoved,
}: {
  ws: string;
  company: Company | null;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const remove = useRemoveCompany(ws);
  const members = useTeamMembers(ws);
  const invites = usePendingInvites(ws, company !== null);
  const { toast } = useToast();
  const removedByUs = useRef(false);

  const domain = company?.domain ?? '';
  const using = (members.data ?? [])
    .filter((m) => emailDomain(m.email) === domain)
    .map((m) => m.email);
  const pendingCount = (invites.data ?? []).filter((i) => emailDomain(i.email) === domain).length;

  function close() {
    onClose();
  }

  function confirm() {
    if (company === null) return;
    // Optimistic: say it is done now; the server confirms or undoes it in the background.
    remove.mutate(company.domain, {
      onError: (error) =>
        toast({
          title: `${company.name} was not removed`,
          description: describeTeamError(error),
          tone: 'error',
        }),
    });
    removedByUs.current = true;
    close();
    toast({
      title: `${company.name} removed`,
      description:
        pendingCount > 0
          ? `${String(pendingCount)} pending ${pendingCount === 1 ? 'invite was' : 'invites were'} revoked.`
          : undefined,
      tone: 'success',
    });
  }

  return (
    <Dialog
      open={company !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        className="w-[480px]"
        onCloseAutoFocus={(event) => {
          // The row that opened the dialog is gone: send the cursor to "Add a company" instead.
          if (!removedByUs.current) return;
          removedByUs.current = false;
          event.preventDefault();
          onRemoved();
        }}
      >
        {company !== null && (
          <>
            <DialogHeader>
              <DialogTitle>Remove {company.name}?</DialogTitle>
              <DialogDescription>
                People at {company.domain} can no longer be invited or sign in.
                {pendingCount > 0
                  ? ` ${String(pendingCount)} pending ${pendingCount === 1 ? 'invite' : 'invites'} to this domain will be revoked.`
                  : ''}
              </DialogDescription>
            </DialogHeader>
            {using.length > 0 && (
              <div role="alert" className="text-destructive flex flex-col gap-1 text-[13px]">
                <p className="m-0">
                  Remove {using.length === 1 ? 'this person' : 'these people'} from the team first,
                  or they could no longer sign in:
                </p>
                <ul className="m-0 list-disc pl-5">
                  {using.map((email) => (
                    <li key={email} className="break-all">
                      {email}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <DialogFooter>
              <Button variant="secondary" onClick={close}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                disabled={remove.isPending || members.isPending || using.length > 0}
                onClick={confirm}
              >
                Remove company
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
