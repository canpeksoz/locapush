import { useId, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  canAssignRole,
  canManageCompanies,
  emailDomain,
  isInvitableEmail,
  WORKSPACE_ROLES,
  type WorkspaceRole,
} from '@locapush/shared';
import {
  Button,
  Combobox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Textarea,
  useToast,
} from '@/ui';
import { describeTeamError } from '@/lib/team';
import { useCompanies } from '../../data/companies';
import { inviteLink, useCreateInvite } from '../../data/team';
import { paths } from '../../shell/nav';
import { looksLikeEmail, parseEmails, roleLabel } from './format';
import { LanguageScopeField } from './LanguageScope';

type InviteRole = Exclude<WorkspaceRole, 'owner'>;

type Outcome = { email: string; link: string } | { email: string; error: string };

/** Copy one invite link, and say so. Shared by the dialog's result list and the pending list. */
export function CopyLinkButton({ link, email }: { link: string; email: string }) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="link"
      size="sm"
      className="h-auto px-0"
      aria-label={`Copy invite link for ${email}`}
      onClick={() => {
        void navigator.clipboard
          .writeText(link)
          .then(() => {
            setCopied(true);
            toast({ title: 'Invite link copied', tone: 'success' });
          })
          .catch(() => {
            toast({
              title: 'Could not copy the link',
              description: `Select it and copy it yourself: ${link}`,
              tone: 'error',
            });
          });
      }}
    >
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      Copy link
    </Button>
  );
}

/**
 * Invite people (Team artboard, `invite` state). One `createInvite` call per address, in order;
 * each address succeeds or fails on its own and the result says which.
 *
 * NO EMAIL IS SENT: the repo has no mail provider. The artboard's "They get an email" is replaced by
 * copy that says the truth, and the result step hands over each person's link to share.
 *
 * COMPANY DOMAINS (ruling 2026-11-09): an address outside `locapush.com` can be invited only
 * once its company is registered. The dialog reads the workspace's companies and says so BEFORE
 * sending, with a link to Settings › Companies; `createInvite` refuses the same case regardless.
 * Until the list has been read (or if it cannot be), nothing is blocked here and the server decides.
 */
export function InviteDialog({
  open,
  onOpenChange,
  workspaceId,
  actorRole,
  availableLocales,
  trigger,
}: {
  /** The button that opens the dialog; a real trigger, so focus returns to it on close. */
  trigger: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  actorRole: WorkspaceRole;
  availableLocales: readonly string[];
}) {
  const ids = { emails: useId(), role: useId(), languages: useId() };
  const create = useCreateInvite(workspaceId);
  const [emailsText, setEmailsText] = useState('');
  const [role, setRole] = useState<InviteRole>('translator');
  const [locales, setLocales] = useState<string[]>([]);
  const [outcomes, setOutcomes] = useState<Outcome[] | null>(null);
  const [busy, setBusy] = useState(false);

  const roleOptions = WORKSPACE_ROLES.filter(
    (r): r is InviteRole => r !== 'owner' && canAssignRole(actorRole, undefined, r),
  ).map((r) => ({ value: r, label: roleLabel(r) }));

  const companies = useCompanies(workspaceId, open);
  const registered = companies.data?.map((c) => c.domain);

  const emails = parseEmails(emailsText);
  const invalid = emails.filter((e) => !looksLikeEmail(e));
  const needsLanguages = role === 'translator' && locales.length === 0;
  const unregistered =
    registered === undefined
      ? []
      : [
          ...new Set(
            emails
              .filter((e) => looksLikeEmail(e) && !isInvitableEmail(e, registered))
              .map((e) => emailDomain(e) ?? e),
          ),
        ];
  const message =
    emails.length === 0
      ? 'Add at least one email address.'
      : invalid.length > 0
        ? `Check ${invalid.join(', ')}: not an email address.`
        : null;
  // Shown as its own sentence with a link, so it is a flag beside the text blockers.
  const companyBlocked = message === null && unregistered.length > 0;
  const blocker =
    message ??
    (companyBlocked
      ? unregistered.join(', ')
      : needsLanguages
        ? 'Pick at least one language for a translator.'
        : null);

  function reset() {
    setEmailsText('');
    setRole('translator');
    setLocales([]);
    setOutcomes(null);
    setBusy(false);
  }

  function close() {
    reset();
    onOpenChange(false);
  }

  async function submit() {
    if (blocker !== null || busy) return;
    setBusy(true);
    const results: Outcome[] = [];
    for (const email of emails) {
      try {
        const created = await create.mutateAsync({
          email,
          role,
          ...(role === 'translator' ? { locales } : {}),
        });
        results.push({ email: created.email, link: inviteLink(created.token) });
      } catch (error) {
        results.push({ email, error: describeTeamError(error) });
      }
    }
    setOutcomes(results);
    setBusy(false);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) onOpenChange(true);
        else close();
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="w-[520px]">
        {outcomes === null ? (
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void submit();
              }
            }}
          >
            <DialogHeader>
              <DialogTitle>Invite people</DialogTitle>
              <DialogDescription>
                We don&apos;t send emails yet. You&apos;ll get a link to share with each person; it
                works when they sign in with that address.
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={ids.emails} className="text-[13px] font-medium">
                Emails
              </label>
              <Textarea
                id={ids.emails}
                rows={3}
                value={emailsText}
                onChange={(event) => setEmailsText(event.target.value)}
                placeholder="ana@studio.com, mert@locapush.com"
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <span id={ids.role} className="text-[13px] font-medium">
                  Role
                </span>
                <Combobox
                  aria-labelledby={ids.role}
                  options={roleOptions}
                  value={role}
                  onValueChange={(next) => setRole(next as InviteRole)}
                  searchPlaceholder="Search roles"
                />
              </div>
              {role === 'translator' && (
                <div className="flex flex-col gap-1.5">
                  <span id={ids.languages} className="text-[13px] font-medium">
                    Languages
                  </span>
                  <LanguageScopeField
                    labelId={ids.languages}
                    available={availableLocales}
                    value={locales}
                    onChange={setLocales}
                  />
                </div>
              )}
            </div>
            <p className="text-muted-foreground text-[13px]">
              {role === 'translator'
                ? 'Translators are free and can only edit their languages.'
                : role === 'viewer'
                  ? 'Viewers are free and can see everything, but change nothing.'
                  : `${roleLabel(role)}s take a paid seat.`}
            </p>
            {companyBlocked ? (
              <p className="text-destructive text-[12px]" role="status">
                {unregistered.join(', ')} {unregistered.length === 1 ? 'is not' : 'are not'} a
                registered company, so {unregistered.length === 1 ? 'its' : 'their'} people
                can&apos;t be invited yet.{' '}
                {canManageCompanies(actorRole)
                  ? 'Register it first in '
                  : 'Ask the workspace owner to register it in '}
                <Link
                  to={paths.companies(workspaceId)}
                  className="text-primary-ink font-medium underline"
                >
                  Settings › Companies
                </Link>
                .
              </p>
            ) : (
              blocker !== null &&
              emailsText.trim() !== '' && (
                <p className="text-muted-foreground text-[12px]" role="status">
                  {blocker}
                </p>
              )
            )}
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={blocker !== null || busy}>
                {busy ? 'Creating…' : emails.length > 1 ? 'Create invites' : 'Create invite'}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <div className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>Share the invite links</DialogTitle>
              <DialogDescription>
                Send each person their link. They join the workspace when they sign in with the
                address you invited.
              </DialogDescription>
            </DialogHeader>
            <ul className="border-border rounded-card divide-border divide-y border text-[13px]">
              {outcomes.map((outcome) => (
                <li key={outcome.email} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <span className="min-w-0 flex-1 break-all">{outcome.email}</span>
                  {'link' in outcome ? (
                    <CopyLinkButton link={outcome.link} email={outcome.email} />
                  ) : (
                    <span className="text-destructive w-full text-[12px]">{outcome.error}</span>
                  )}
                </li>
              ))}
            </ul>
            <DialogFooter>
              <Button variant="primary" onClick={close}>
                Done
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
