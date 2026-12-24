import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceRole } from '@locapush/shared';
import { AuthContext, type AuthValue } from '@/auth/auth-context';
import type { Company } from '@/lib/companies';
import type { PendingInvite, TeamMember, WorkspaceProjectUsage } from '@/lib/team';
import type { ResolvedTheme } from '@/theme/theme';
import { ToastProvider } from '@/ui/toast';
import TeamPage from '@/v2/pages/team/TeamPage';
import { expectNoAxeViolations, renderInTheme, THEMES } from '../../ui/helpers';

const team = vi.hoisted(() => ({
  fetchWorkspaceMembers: vi.fn<() => Promise<TeamMember[]>>(),
  fetchPendingInvites: vi.fn<() => Promise<PendingInvite[]>>(),
  fetchWorkspaceProjectUsage: vi.fn<() => Promise<WorkspaceProjectUsage[]>>(),
  createInvite: vi.fn<(f: unknown, input: Record<string, unknown>) => Promise<unknown>>(),
  revokeInvite: vi.fn<(f: unknown, input: Record<string, unknown>) => Promise<void>>(),
  setMemberRole: vi.fn<(f: unknown, input: Record<string, unknown>) => Promise<void>>(),
  removeMember: vi.fn<(f: unknown, input: Record<string, unknown>) => Promise<void>>(),
}));

const companies = vi.hoisted(() => ({
  fetchCompanies: vi.fn<() => Promise<Company[]>>(),
}));

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, functions: {}, storage: {} }));
vi.mock('@/lib/companies', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/companies')>()),
  ...companies,
}));
vi.mock('@/lib/team', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/team')>()),
  ...team,
}));

const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms);

function member(
  uid: string,
  email: string,
  role: WorkspaceRole,
  locales: string[] = [],
): TeamMember {
  return {
    uid,
    email,
    role,
    locales,
    lastActiveAt: ago(2 * 3600_000),
    joinedAt: ago(30 * 86400_000),
    unknownRole: false,
  };
}

const MEMBERS: TeamMember[] = [
  member('cem', 'cem@locapush.com', 'owner'),
  member('ece', 'ece@locapush.com', 'admin'),
  member('efe', 'efe@locapush.com', 'developer'),
  member('mert', 'mert@locapush.com', 'translator', ['tr']),
  member('vic', 'vic@locapush.com', 'viewer'),
];

const INVITES: PendingInvite[] = [
  {
    id: 'inv-1',
    email: 'lea@studio-kl.de',
    role: 'translator',
    locales: ['de'],
    token: 'tok-lea-0123456789abcdef0123456789',
    createdAt: ago(2 * 86400_000),
  },
];

const PROJECTS: WorkspaceProjectUsage[] = [
  {
    id: 'cobalt',
    name: 'Cobalt',
    keyCount: 544,
    locales: ['en', 'tr', 'de', 'es'],
    sourceLocale: 'en',
    mtUsage: undefined,
  },
];

function auth(uid: string, displayName = 'Cem Pekoz'): AuthValue {
  return {
    user: { uid, email: `${uid}@locapush.com`, displayName },
    status: 'signed-in',
    message: null,
    signIn: async () => {},
    signOut: async () => {},
  } as unknown as AuthValue;
}

function renderPage(uid = 'cem', theme: ResolvedTheme = 'light') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderInTheme(
    <QueryClientProvider client={client}>
      <AuthContext.Provider value={auth(uid)}>
        <ToastProvider>
          <MemoryRouter initialEntries={['/w/operator/team']}>
            <Routes>
              <Route path="/w/:ws/team" element={<TeamPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </AuthContext.Provider>
    </QueryClientProvider>,
    theme,
  );
}

async function ready() {
  await screen.findByText('ece@locapush.com');
}

beforeEach(() => {
  // Company domains (2026-11-09): the invite dialog reads the registered companies.
  companies.fetchCompanies.mockResolvedValue([
    { domain: 'studio-kl.de', name: 'Studio KL', createdAt: null },
  ]);
  team.fetchWorkspaceMembers.mockResolvedValue(MEMBERS);
  team.fetchPendingInvites.mockResolvedValue(INVITES);
  team.fetchWorkspaceProjectUsage.mockResolvedValue(PROJECTS);
  team.createInvite.mockImplementation((_f, input) =>
    Promise.resolve({
      inviteId: `id-${String(input.email)}`,
      token: `token-for-${String(input.email)}`,
      email: input.email,
    }),
  );
  team.revokeInvite.mockResolvedValue(undefined);
  team.setMemberRole.mockResolvedValue(undefined);
  team.removeMember.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('TeamPage', () => {
  for (const theme of THEMES) {
    it(`renders members, invites and roles in ${theme}, with no axe violations`, async () => {
      renderPage('cem', theme);
      await ready();
      const table = screen.getByRole('table');
      expect(within(table).getAllByRole('row')).toHaveLength(MEMBERS.length + 1);
      expect(screen.getByText('Cem Pekoz')).toBeInTheDocument();
      expect(screen.getByText('3 of 10 paid seats · translators are free')).toBeInTheDocument();
      expect(await screen.findByText('lea@studio-kl.de')).toBeInTheDocument();
      // No email goes out, so an invite is "Created", never "Sent".
      expect(screen.getByText('Created 2 days ago')).toBeInTheDocument();
      expect(screen.queryByText(/^Sent /)).toBeNull();
      expect(screen.getByRole('heading', { name: 'What roles can do' })).toBeInTheDocument();
      await expectNoAxeViolations();
    });
  }

  it('shows a viewer the team read-only and never asks for invites', async () => {
    renderPage('vic');
    await ready();
    expect(screen.queryByRole('button', { name: 'Invite' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Role for/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Pending invites/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Revoke/ })).not.toBeInTheDocument();
    // The only menu a viewer gets is their own row's, to leave.
    expect(screen.getAllByRole('button', { name: /^More for/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'More for vic@locapush.com' })).toBeInTheDocument();
    expect(team.fetchPendingInvites).not.toHaveBeenCalled();
    await expectNoAxeViolations();
  });

  it('lets an admin manage people but never grant or touch ownership', async () => {
    const user = userEvent.setup();
    renderPage('ece');
    await ready();
    expect(screen.getByRole('button', { name: 'Invite' })).toBeInTheDocument();
    // The owner's role is plain text for an admin.
    expect(
      screen.queryByRole('button', { name: /^Role for cem@locapush\.com/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'More for cem@locapush.com' }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Role for efe@locapush\.com/ }));
    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByRole('option', { name: 'Owner' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(within(listbox).getByRole('option', { name: 'Viewer' })).not.toHaveAttribute(
      'aria-disabled',
    );
  });

  it('keeps the last owner from stepping down or leaving', async () => {
    renderPage('cem');
    await ready();
    expect(
      screen.queryByRole('button', { name: /^Role for cem@locapush\.com/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'More for cem@locapush.com' }),
    ).not.toBeInTheDocument();
  });

  it('changes a role through setMemberRole and shows a refusal in the server’s words', async () => {
    const user = userEvent.setup();
    renderPage('cem');
    await ready();
    await user.click(screen.getByRole('button', { name: /^Role for efe@locapush\.com/ }));
    await user.click(
      within(await screen.findByRole('listbox')).getByRole('option', { name: 'Viewer' }),
    );
    await waitFor(() =>
      expect(team.setMemberRole).toHaveBeenCalledWith(
        {},
        { workspaceId: 'operator', uid: 'efe', role: 'viewer' },
      ),
    );

    team.setMemberRole.mockRejectedValueOnce(
      Object.assign(new Error('A workspace needs at least one owner.'), {
        code: 'functions/failed-precondition',
      }),
    );
    await user.click(screen.getByRole('button', { name: /^Role for ece@locapush\.com/ }));
    await user.click(
      within(await screen.findByRole('listbox')).getByRole('option', { name: 'Developer' }),
    );
    expect(await screen.findByText('A workspace needs at least one owner.')).toBeInTheDocument();
  });

  it('asks for languages before making someone a translator', async () => {
    const user = userEvent.setup();
    renderPage('cem');
    await ready();
    await user.click(screen.getByRole('button', { name: /^Role for efe@locapush\.com/ }));
    await user.click(
      within(await screen.findByRole('listbox')).getByRole('option', { name: 'Translator' }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: 'Languages for efe@locapush.com',
    });
    expect(team.setMemberRole).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: /^Languages/ }));
    await user.keyboard('de{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(team.setMemberRole).toHaveBeenCalledWith(
        {},
        { workspaceId: 'operator', uid: 'efe', role: 'translator', locales: ['de'] },
      ),
    );
  });

  it('invites by link: one createInvite per address, then a link to copy', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    team.createInvite.mockImplementation((_f, input) => {
      if (input.email === 'taken@locapush.com') {
        return Promise.reject(
          Object.assign(new Error('taken@locapush.com already has a pending invite.'), {
            code: 'functions/failed-precondition',
          }),
        );
      }
      return Promise.resolve({
        inviteId: 'x',
        token: `token-${String(input.email)}`,
        email: input.email,
      });
    });
    renderPage('cem');
    await ready();

    await user.click(screen.getByRole('button', { name: 'Invite' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invite people' });
    expect(within(dialog).getByText(/We don.t send emails yet/)).toBeInTheDocument();
    const submit = within(dialog).getByRole('button', { name: /Create invite/ });
    expect(submit).toBeDisabled();

    await user.type(within(dialog).getByLabelText('Emails'), 'lea@studio-kl.de, nope');
    expect(within(dialog).getByText(/Check nope: not an email address/)).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText('Emails'));
    await user.type(within(dialog).getByLabelText('Emails'), 'lea@studio-kl.de taken@locapush.com');
    // Translator is the default and needs a language.
    expect(
      within(dialog).getByText('Pick at least one language for a translator.'),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /^Languages/ }));
    await user.keyboard('de{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Create invites' }));

    const result = await screen.findByRole('dialog', { name: 'Share the invite links' });
    expect(team.createInvite).toHaveBeenNthCalledWith(
      1,
      {},
      {
        workspaceId: 'operator',
        email: 'lea@studio-kl.de',
        role: 'translator',
        locales: ['de'],
      },
    );
    expect(team.createInvite).toHaveBeenCalledTimes(2);
    expect(
      within(result).getByText('taken@locapush.com already has a pending invite.'),
    ).toBeInTheDocument();
    await user.click(
      within(result).getByRole('button', { name: 'Copy invite link for lea@studio-kl.de' }),
    );
    expect(writeText).toHaveBeenCalledWith(
      `${window.location.origin}/invite/token-lea%40studio-kl.de`,
    );
  });

  it('company domains: an unregistered company is refused before sending, with a link to Settings › Companies', async () => {
    const user = userEvent.setup();
    renderPage('cem');
    await ready();
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invite people' });
    await waitFor(() => expect(companies.fetchCompanies).toHaveBeenCalled());
    await user.click(within(dialog).getByRole('button', { name: /^Role/ }));
    await user.click(
      within(await screen.findByRole('listbox')).getByRole('option', { name: 'Viewer' }),
    );

    await user.type(
      within(dialog).getByLabelText('Emails'),
      'ana@harbor.studio, zeynep@harbor.studio, lea@studio-kl.de',
    );
    const status = await within(dialog).findByText(/is not a\s+registered company/);
    expect(status).toHaveTextContent('harbor.studio is not a registered company');
    expect(status).toHaveTextContent('Register it first in Settings › Companies');
    expect(within(dialog).getByRole('link', { name: 'Settings › Companies' })).toHaveAttribute(
      'href',
      '/w/operator/settings/companies',
    );
    expect(within(dialog).getByRole('button', { name: 'Create invites' })).toBeDisabled();
    expect(team.createInvite).not.toHaveBeenCalled();

    // Paired control: locapush.com and a registered company go through.
    await user.clear(within(dialog).getByLabelText('Emails'));
    await user.type(within(dialog).getByLabelText('Emails'), 'mert2@locapush.com lea@studio-kl.de');
    expect(within(dialog).queryByRole('link', { name: 'Settings › Companies' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Create invites' }));
    await screen.findByRole('dialog', { name: 'Share the invite links' });
    expect(team.createInvite).toHaveBeenCalledTimes(2);
  });

  it('company domains: an admin is told to ask the owner', async () => {
    const user = userEvent.setup();
    renderPage('ece');
    await ready();
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invite people' });
    await waitFor(() => expect(companies.fetchCompanies).toHaveBeenCalled());
    await user.type(within(dialog).getByLabelText('Emails'), 'ana@harbor.studio');
    expect(
      await within(dialog).findByText(/Ask the workspace owner to register it in/),
    ).toBeInTheDocument();
  });

  it('company domains: an unreadable company list blocks nothing, and the server’s refusal is shown', async () => {
    const user = userEvent.setup();
    companies.fetchCompanies.mockRejectedValue(new Error('offline'));
    team.createInvite.mockRejectedValue(
      Object.assign(
        new Error(
          'ana@harbor.studio cannot be invited yet: harbor.studio is not a registered company. The workspace owner can add it in Settings › Companies.',
        ),
        {
          code: 'functions/failed-precondition',
          details: { reason: 'company-not-registered', domain: 'harbor.studio' },
        },
      ),
    );
    renderPage('cem');
    await ready();
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invite people' });
    await waitFor(() => expect(companies.fetchCompanies).toHaveBeenCalled());
    await user.click(within(dialog).getByRole('button', { name: /^Role/ }));
    await user.click(
      within(await screen.findByRole('listbox')).getByRole('option', { name: 'Viewer' }),
    );
    await user.type(within(dialog).getByLabelText('Emails'), 'ana@harbor.studio');
    await user.click(within(dialog).getByRole('button', { name: 'Create invite' }));
    const result = await screen.findByRole('dialog', { name: 'Share the invite links' });
    expect(
      within(result).getByText(/harbor.studio is not a registered company/),
    ).toBeInTheDocument();
  });

  it('offers an admin no owner role in the invite dialog', async () => {
    const user = userEvent.setup();
    renderPage('ece');
    await ready();
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invite people' });
    await user.click(within(dialog).getByRole('button', { name: /^Role/ }));
    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).queryByRole('option', { name: 'Owner' })).not.toBeInTheDocument();
    expect(within(listbox).getByRole('option', { name: 'Admin' })).toBeInTheDocument();
  });

  it('revokes a pending invite', async () => {
    const user = userEvent.setup();
    renderPage('cem');
    await user.click(
      await screen.findByRole('button', { name: 'Revoke invite for lea@studio-kl.de' }),
    );
    await waitFor(() =>
      expect(team.revokeInvite).toHaveBeenCalledWith(
        {},
        { workspaceId: 'operator', inviteId: 'inv-1' },
      ),
    );
  });

  it('removes a member from the keyboard, behind a confirm', async () => {
    const user = userEvent.setup();
    renderPage('cem');
    await ready();
    screen.getByRole('button', { name: 'More for efe@locapush.com' }).focus();
    await user.keyboard('{Enter}');
    const item = await screen.findByRole('menuitem', { name: 'Remove from workspace' });
    expect(item).toBeInTheDocument();
    await user.keyboard('{ArrowDown}');
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: 'Remove efe@locapush.com?' });
    expect(team.removeMember).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(team.removeMember).toHaveBeenCalledWith({}, { workspaceId: 'operator', uid: 'efe' }),
    );
  });

  it('returns focus to the row menu when the remove dialog is cancelled', async () => {
    const user = userEvent.setup();
    renderPage('cem');
    await ready();
    const more = screen.getByRole('button', { name: 'More for efe@locapush.com' });
    more.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('menuitem', { name: 'Remove from workspace' });
    await user.keyboard('{ArrowDown}{Enter}');
    const dialog = await screen.findByRole('dialog', { name: 'Remove efe@locapush.com?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(more).toHaveFocus());
    expect(team.removeMember).not.toHaveBeenCalled();
  });

  it('opens and closes the invite dialog from the keyboard, returning focus', async () => {
    const user = userEvent.setup();
    renderPage('cem');
    await ready();
    await user.tab();
    expect(screen.getByRole('searchbox', { name: 'Search people' })).toHaveFocus();
    await user.tab();
    const invite = screen.getByRole('button', { name: 'Invite' });
    expect(invite).toHaveFocus();
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog', { name: 'Invite people' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(invite).toHaveFocus());
  });

  it('filters people by the search field', async () => {
    const user = userEvent.setup();
    renderPage('cem');
    await ready();
    await user.type(screen.getByRole('searchbox', { name: 'Search people' }), 'translator');
    expect(screen.getByText('mert@locapush.com')).toBeInTheDocument();
    expect(screen.queryByText('ece@locapush.com')).not.toBeInTheDocument();
  });

  it('says so when the team cannot be read', async () => {
    team.fetchWorkspaceMembers.mockRejectedValue(new Error('permission-denied'));
    renderPage('cem');
    expect(
      await screen.findByRole('heading', { name: "Couldn't load the team" }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
