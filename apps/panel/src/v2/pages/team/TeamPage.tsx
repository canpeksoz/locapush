/**
 * Team (`/w/:ws/team`, Team artboard, PDF p33–34; brief M6 item 1).
 *
 * WHO SEES WHAT is decided by `@locapush/shared`'s role helpers, the same table the rules and the
 * callables enforce: `canManageMembers` (owner, admin) unlocks the Invite button, the role select,
 * the languages editor, Remove and the pending invites; `canAssignRole` decides which roles each
 * select offers (only an owner grants or removes ownership). Everyone else gets the same page,
 * read-only. The UI is a convenience over those checks, never the check: every change goes
 * through a callable that re-checks it, and a refusal is shown in the server's own sentence (the
 * last-owner guard's "A workspace needs at least one owner." is one of them).
 */

import { useId, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { MoreHorizontal, RefreshCw, Users } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import {
  canAssignRole,
  canManageMembers,
  findLocale,
  panelRole,
  WORKSPACE_ROLES,
  type WorkspaceRole,
} from '@locapush/shared';
import { useAuth } from '@/auth/auth-context';
import { describeTeamError } from '@/lib/team';
import {
  Button,
  Combobox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Search,
  SkeletonTable,
  usePortalContainer,
  useToast,
} from '@/ui';
import {
  inviteLink,
  usePendingInvites,
  useRemoveMember,
  useRevokeInvite,
  useSetMemberRole,
  useTeamMembers,
  type PendingInvite,
  type TeamMember,
} from '../../data/team';
import { isPaidRole, PLACEHOLDER_PLAN, useWorkspaceProjects } from '../../data/usage';
import { initials, relativeTime, ROLE_DESCRIPTIONS, roleLabel } from './format';
import { CopyLinkButton, InviteDialog } from './InviteDialog';
import { LanguageScopeDialog } from './LanguageScope';
import { useTopbar } from '@/v2/shell/topbar-context';

function languagesText(member: TeamMember): string {
  if (member.role !== 'translator') return 'All';
  return member.locales.length === 0 ? 'None' : member.locales.join(', ');
}

function languageNames(codes: readonly string[]): string {
  return codes.map((c) => findLocale(c)?.englishName ?? c).join(', ');
}

interface ScopeEdit {
  member: TeamMember;
  role: WorkspaceRole;
}

export default function TeamPage() {
  const { ws = '' } = useParams();
  const { user } = useAuth();
  const uid = user?.uid ?? '';
  const { toast } = useToast();
  const now = useMemo(() => new Date(), []);
  const searchLabel = useId();

  useTopbar({ title: 'Team' });

  const members = useTeamMembers(ws);
  const me = members.data?.find((m) => m.uid === uid);
  const myRole: WorkspaceRole | undefined =
    me === undefined ? undefined : panelRole(ws, me.unknownRole ? 'viewer' : me.role);
  const manage = myRole !== undefined && canManageMembers(myRole);
  const invites = usePendingInvites(ws, manage);
  const projects = useWorkspaceProjects(ws);
  const availableLocales = useMemo(() => {
    const out: string[] = [];
    for (const p of projects.data ?? []) {
      for (const code of p.locales)
        if (code !== p.sourceLocale && !out.includes(code)) out.push(code);
    }
    return out;
  }, [projects.data]);

  const setRole = useSetMemberRole(ws);
  const remove = useRemoveMember(ws);
  const revoke = useRevokeInvite(ws);

  const [query, setQuery] = useState('');
  const [inviteOpen, setInviteOpen] = useState(false);
  const [scopeEdit, setScopeEdit] = useState<ScopeEdit | null>(null);
  const [removing, setRemoving] = useState<TeamMember | null>(null);
  /**
   * The control a row dialog was opened from. These dialogs open from a menu item or a Combobox
   * pick, not from a DialogTrigger, so Radix has nothing to hand focus back to on close.
   */
  const returnFocus = useRef<HTMLElement | null>(null);
  function restoreFocus(event: Event) {
    const target = returnFocus.current;
    if (target?.isConnected) {
      event.preventDefault();
      target.focus();
    }
  }

  const list = members.data ?? [];
  const visible = list.filter((m) => {
    const needle = query.trim().toLowerCase();
    if (needle === '') return true;
    const name = m.uid === uid ? (user?.displayName ?? '') : '';
    return [m.email, name, roleLabel(m.role)].some((t) => t.toLowerCase().includes(needle));
  });
  const paidSeats = list.filter((m) => isPaidRole(m.role)).length;
  const ownerCount = list.filter((m) => m.role === 'owner').length;

  function fail(title: string, error: unknown) {
    toast({ title, description: describeTeamError(error), tone: 'error' });
  }

  function changeRole(member: TeamMember, role: WorkspaceRole, locales?: string[]) {
    setRole.mutate(
      { uid: member.uid, role, ...(role === 'translator' ? { locales: locales ?? [] } : {}) },
      {
        onSuccess: () => {
          setScopeEdit(null);
          toast({ title: `${member.email} is now ${roleLabel(role)}`, tone: 'success' });
        },
        onError: (error) => fail('Role not changed', error),
      },
    );
  }

  function pickRole(member: TeamMember, role: WorkspaceRole, from: HTMLElement | null) {
    if (role === member.role) return;
    returnFocus.current = from;
    // A translator needs at least one language before the server accepts the change.
    if (role === 'translator') setScopeEdit({ member, role });
    else changeRole(member, role);
  }

  function confirmRemove(member: TeamMember) {
    const self = member.uid === uid;
    remove.mutate(member.uid, {
      onSuccess: () => {
        setRemoving(null);
        toast({
          title: self ? 'You left the workspace' : `${member.email} was removed`,
          tone: 'success',
        });
      },
      onError: (error) => {
        setRemoving(null);
        fail(self ? 'You are still a member' : 'Not removed', error);
      },
    });
  }

  function revokeInvite(invite: PendingInvite) {
    revoke.mutate(invite.id, {
      onSuccess: () => toast({ title: `Invite for ${invite.email} revoked`, tone: 'success' }),
      onError: (error) => fail('Invite not revoked', error),
    });
  }

  if (members.isError) {
    return (
      <div className="p-6">
        <EmptyState
          icon={Users}
          title="Couldn't load the team"
          description="Check your connection and try again. If it keeps happening, ask an owner to check that you're a member of this workspace."
          actions={
            <Button onClick={() => void members.refetch()}>
              <RefreshCw aria-hidden="true" />
              Try again
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="flex max-w-[1100px] flex-col gap-6 p-6">
      <section
        aria-label="Members"
        className="border-border bg-card rounded-card overflow-hidden border"
      >
        <div className="border-border flex flex-wrap items-center gap-3 border-b px-3 py-2.5">
          <Search
            aria-label="Search people"
            placeholder="Search people"
            value={query}
            onValueChange={setQuery}
            className="w-full max-w-[300px]"
            id={searchLabel}
          />
          <span className="text-muted-foreground ml-auto text-[13px]">
            {members.isPending
              ? ' '
              : `${String(paidSeats)} of ${String(PLACEHOLDER_PLAN.seats)} paid seats · translators are free`}
          </span>
          {manage && myRole !== undefined && (
            <InviteDialog
              open={inviteOpen}
              onOpenChange={setInviteOpen}
              workspaceId={ws}
              actorRole={myRole}
              availableLocales={availableLocales}
              trigger={<Button variant="primary">Invite</Button>}
            />
          )}
        </div>
        {members.isPending ? (
          <div className="p-4">
            <SkeletonTable label="Loading the team" rows={4} columns={4} />
          </div>
        ) : (
          // A keyboard must reach this scroll region (axe `scrollable-region-focusable`): at 390 the
          // table scrolls sideways, and a team of one owner has no focusable control inside it.
          // Found by the e2e page sweep once the seed (Item 1) gave the workspace a real member.
          // `relative` contains the sr-only (absolutely positioned) caption: without it the caption
          // escapes this scroll box and widened the whole page by 361px at 390 (measured).
          <div
            className="relative overflow-x-auto"
            tabIndex={0}
            role="region"
            aria-label="Team members"
          >
            <table className="w-full min-w-[760px] border-collapse text-[13px]">
              <caption className="sr-only">
                {`Team, ${String(list.length)} ${list.length === 1 ? 'person' : 'people'}`}
              </caption>
              <thead>
                <tr className="text-muted-foreground text-left text-[12px]">
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Person
                  </th>
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Role
                  </th>
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Languages
                  </th>
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Last active
                  </th>
                  <th scope="col" className="px-4 py-2.5">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((member, index) => (
                  <MemberRow
                    key={member.uid}
                    member={member}
                    zebra={index % 2 === 1}
                    isMe={member.uid === uid}
                    myName={user?.displayName ?? null}
                    myRole={myRole}
                    ownerCount={ownerCount}
                    now={now}
                    onPickRole={pickRole}
                    onEditLanguages={(m, from) => {
                      returnFocus.current = from;
                      setScopeEdit({ member: m, role: 'translator' });
                    }}
                    onRemove={(m, from) => {
                      returnFocus.current = from;
                      setRemoving(m);
                    }}
                  />
                ))}
                {visible.length === 0 && (
                  <tr>
                    <td colSpan={5} className="text-muted-foreground px-4 py-6 text-center">
                      {list.length === 0
                        ? 'No one is in this workspace yet.'
                        : 'No one matches that search.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="flex flex-wrap items-start gap-6">
        {manage && (
          <section
            aria-labelledby="pending-invites-heading"
            className="border-border bg-card rounded-card min-w-0 flex-[1_1_420px] border"
          >
            <h2
              id="pending-invites-heading"
              className="border-border border-b px-4 py-3 text-[14px] font-semibold"
            >
              Pending invites{' '}
              <span className="text-muted-foreground font-normal">
                {String(invites.data?.length ?? 0)}
              </span>
            </h2>
            {invites.isPending ? (
              <div className="p-4">
                <SkeletonTable label="Loading invites" rows={2} columns={2} />
              </div>
            ) : invites.isError ? (
              <p className="text-muted-foreground px-4 py-3 text-[13px]">
                Couldn&apos;t load invites. {describeTeamError(invites.error)}
              </p>
            ) : invites.data.length === 0 ? (
              <p className="text-muted-foreground px-4 py-3 text-[13px]">No pending invites.</p>
            ) : (
              <ul>
                {invites.data.map((invite) => (
                  <li
                    key={invite.id}
                    className="border-border-hairline flex flex-wrap items-center gap-3 border-b px-4 py-3 text-[13px] last:border-b-0"
                  >
                    <span className="min-w-0 flex-[1_1_200px]">
                      <span className="break-all">{invite.email}</span>{' '}
                      <span className="text-muted-foreground whitespace-nowrap">
                        · {roleLabel(invite.role)}
                        {invite.role === 'translator' && invite.locales.length > 0
                          ? ` · ${invite.locales.join(', ')}`
                          : ''}
                      </span>
                    </span>
                    <span className="text-muted-foreground text-[12px]">
                      Created {relativeTime(invite.createdAt, now).replace(/^Now$/, 'just now')}
                    </span>
                    {invite.token !== '' && (
                      <CopyLinkButton link={inviteLink(invite.token)} email={invite.email} />
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Revoke invite for ${invite.email}`}
                      disabled={revoke.isPending && revoke.variables === invite.id}
                      onClick={() => revokeInvite(invite)}
                    >
                      Revoke
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <section
          aria-labelledby="roles-heading"
          className="border-border bg-card rounded-card flex min-w-0 flex-[1_1_420px] flex-col gap-2.5 border p-4 text-[13px]"
        >
          <h2 id="roles-heading" className="text-[14px] font-semibold">
            What roles can do
          </h2>
          <dl className="flex flex-col gap-2.5">
            {ROLE_DESCRIPTIONS.map(({ role, text }) => (
              <div key={role} className="grid grid-cols-[96px_1fr] gap-3">
                <dt className="font-medium">{roleLabel(role)}</dt>
                <dd className="text-muted-foreground">{text}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>

      {scopeEdit !== null && (
        <LanguageScopeDialog
          open
          onOpenChange={(open) => {
            if (!open) setScopeEdit(null);
          }}
          who={scopeEdit.member.email}
          initial={scopeEdit.member.role === 'translator' ? scopeEdit.member.locales : []}
          available={availableLocales}
          pending={setRole.isPending}
          onCloseAutoFocus={restoreFocus}
          onSave={(locales) => changeRole(scopeEdit.member, scopeEdit.role, locales)}
        />
      )}

      <Dialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <DialogContent className="w-[480px]" onCloseAutoFocus={restoreFocus}>
          {removing !== null && (
            <>
              <DialogHeader>
                <DialogTitle>
                  {removing.uid === uid ? 'Leave this workspace?' : `Remove ${removing.email}?`}
                </DialogTitle>
                <DialogDescription>
                  {removing.uid === uid
                    ? 'You lose access to every project in it right away. An admin can invite you back.'
                    : 'They lose access to every project in this workspace right away. You can invite them again later.'}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="secondary" onClick={() => setRemoving(null)}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  disabled={remove.isPending}
                  onClick={() => confirmRemove(removing)}
                >
                  {removing.uid === uid ? 'Leave' : 'Remove'}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function MemberRow({
  member,
  zebra,
  isMe,
  myName,
  myRole,
  ownerCount,
  now,
  onPickRole,
  onEditLanguages,
  onRemove,
}: {
  member: TeamMember;
  zebra: boolean;
  isMe: boolean;
  myName: string | null;
  myRole: WorkspaceRole | undefined;
  ownerCount: number;
  now: Date;
  onPickRole: (member: TeamMember, role: WorkspaceRole, from: HTMLElement | null) => void;
  onEditLanguages: (member: TeamMember, from: HTMLElement | null) => void;
  onRemove: (member: TeamMember, from: HTMLElement | null) => void;
}) {
  const container = usePortalContainer();
  const rowRef = useRef<HTMLTableRowElement>(null);
  const roleTrigger = () =>
    rowRef.current?.querySelector<HTMLElement>('[aria-haspopup="listbox"]') ?? null;
  const menuTrigger = () => rowRef.current?.querySelector<HTMLElement>('[data-row-menu]') ?? null;
  const manage = myRole !== undefined && canManageMembers(myRole);
  const name = isMe && myName ? myName : null;
  const lastOwner = member.role === 'owner' && ownerCount <= 1;

  const roleOptions = WORKSPACE_ROLES.map((role) => {
    const allowed =
      role === member.role ||
      (myRole !== undefined &&
        canAssignRole(myRole, member.role, role) &&
        // The last owner cannot step down; the server refuses it too.
        !(lastOwner && role !== 'owner'));
    return { value: role, label: roleLabel(role), disabled: !allowed };
  });
  const editableRole = manage && roleOptions.some((o) => o.value !== member.role && !o.disabled);

  // Removing an owner takes an owner; the last owner can neither be removed nor leave.
  const canRemove =
    !lastOwner && (isMe || (manage && (member.role !== 'owner' || myRole === 'owner')));
  const canEditLanguages = manage && member.role === 'translator';
  const hasMenu = canRemove || canEditLanguages;

  return (
    <tr ref={rowRef} className={`border-border-hairline border-t ${zebra ? 'bg-zebra' : ''}`}>
      <td className="px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="bg-subtle flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-medium"
          >
            {initials(member.email, name)}
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-medium">
              {name ?? member.email}
              {isMe && <span className="text-muted-foreground font-normal"> (you)</span>}
            </span>
            {name !== null && (
              <span className="text-muted-foreground truncate text-[12px]">{member.email}</span>
            )}
          </span>
        </div>
      </td>
      <td className="px-4 py-2.5">
        {editableRole ? (
          <Combobox
            aria-label={`Role for ${member.email}`}
            options={roleOptions}
            value={member.role}
            onValueChange={(role) => onPickRole(member, role as WorkspaceRole, roleTrigger())}
            searchPlaceholder="Search roles"
            className="h-7 w-[130px] text-[12px]"
          />
        ) : (
          <span>{roleLabel(member.role)}</span>
        )}
      </td>
      <td className="text-muted-foreground px-4 py-2.5">
        {member.role === 'translator' && member.locales.length > 0 ? (
          <span title={languageNames(member.locales)}>{languagesText(member)}</span>
        ) : (
          languagesText(member)
        )}
      </td>
      <td className="text-muted-foreground px-4 py-2.5">
        {relativeTime(member.lastActiveAt, now)}
      </td>
      <td className="px-4 py-2.5 text-right">
        {hasMenu && (
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button
                variant="ghost"
                size="sm"
                icon
                data-row-menu=""
                aria-label={`More for ${member.email}`}
              >
                <MoreHorizontal aria-hidden="true" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal container={container}>
              <DropdownMenu.Content
                align="end"
                sideOffset={4}
                className="bg-popover text-popover-foreground border-border shadow-menu rounded-card z-50 min-w-[180px] border p-1 text-[13px]"
              >
                {canEditLanguages && (
                  <DropdownMenu.Item
                    className="data-[highlighted]:bg-accent rounded-control cursor-default px-2 py-1.5 outline-none"
                    onSelect={() => onEditLanguages(member, menuTrigger())}
                  >
                    Change languages
                  </DropdownMenu.Item>
                )}
                {canRemove && (
                  <DropdownMenu.Item
                    className="text-destructive data-[highlighted]:bg-accent rounded-control cursor-default px-2 py-1.5 outline-none"
                    onSelect={() => onRemove(member, menuTrigger())}
                  >
                    {isMe ? 'Leave workspace' : 'Remove from workspace'}
                  </DropdownMenu.Item>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}
      </td>
    </tr>
  );
}
