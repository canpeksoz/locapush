/**
 * Settings › Companies (ruling 2026-11-09): who sees and edits the list, the add form's
 * validation (the shared checks), and the remove dialog's refusal while a member uses the domain.
 * The callables are mocked at `@/lib/companies`; their behaviour is pinned in
 * `functions/test/__integration__/companies.test.ts`.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceRole } from '@locapush/shared';
import { AuthContext, type AuthValue } from '@/auth/auth-context';
import type { Company } from '@/lib/companies';
import type { PendingInvite, TeamMember } from '@/lib/team';
import type { ResolvedTheme } from '@/theme/theme';
import { ToastProvider } from '@/ui/toast';
import WorkspaceSettingsPage from '@/v2/pages/workspace-settings/WorkspaceSettingsPage';
import { expectNoAxeViolations, renderInTheme, THEMES } from '../../ui/helpers';

const companies = vi.hoisted(() => ({
  fetchCompanies: vi.fn<() => Promise<Company[]>>(),
  registerCompany: vi.fn<(f: unknown, input: Record<string, unknown>) => Promise<unknown>>(),
  removeCompany: vi.fn<(f: unknown, input: Record<string, unknown>) => Promise<unknown>>(),
}));
const team = vi.hoisted(() => ({
  fetchWorkspaceMembers: vi.fn<() => Promise<TeamMember[]>>(),
  fetchPendingInvites: vi.fn<() => Promise<PendingInvite[]>>(),
}));
const workspace = vi.hoisted(() => ({
  fetchMyWorkspaceRole: vi.fn<() => Promise<WorkspaceRole | null>>(),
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
vi.mock('@/lib/workspace-home', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/workspace-home')>()),
  ...workspace,
}));

function member(uid: string, email: string, role: WorkspaceRole): TeamMember {
  return {
    uid,
    email,
    role,
    locales: [],
    lastActiveAt: null,
    joinedAt: null,
    unknownRole: false,
  };
}

const HARBOR: Company = { domain: 'harbor.studio', name: 'Harbor Studio', createdAt: null };
const ACME: Company = { domain: 'acme.io', name: 'Acme', createdAt: null };

function auth(uid: string): AuthValue {
  return {
    user: { uid, email: `${uid}@locapush.com`, displayName: uid },
    status: 'signed-in',
    message: null,
    signIn: async () => {},
    signOut: async () => {},
  } as unknown as AuthValue;
}

function renderPage(role: WorkspaceRole, theme: ResolvedTheme = 'light') {
  workspace.fetchMyWorkspaceRole.mockResolvedValue(role);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderInTheme(
    <QueryClientProvider client={client}>
      <AuthContext.Provider value={auth('me')}>
        <ToastProvider>
          <MemoryRouter initialEntries={['/w/operator/settings']}>
            <Routes>
              <Route path="/w/:ws/settings/*" element={<WorkspaceSettingsPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </AuthContext.Provider>
    </QueryClientProvider>,
    theme,
  );
}

beforeEach(() => {
  companies.fetchCompanies.mockResolvedValue([HARBOR, ACME]);
  companies.registerCompany.mockImplementation((_f, input) =>
    Promise.resolve({ domain: input.domain, name: input.name }),
  );
  companies.removeCompany.mockResolvedValue({ revokedInvites: 0 });
  team.fetchWorkspaceMembers.mockResolvedValue([
    member('me', 'me@locapush.com', 'owner'),
    member('ana', 'ana@harbor.studio', 'translator'),
  ]);
  team.fetchPendingInvites.mockResolvedValue([
    {
      id: 'i1',
      email: 'bob@acme.io',
      role: 'viewer',
      locales: [],
      token: 't'.repeat(32),
      createdAt: null,
    },
  ]);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('Settings › Companies', () => {
  for (const theme of THEMES) {
    it(`owner sees the built-in domain, the companies and the form in ${theme}, with no axe violations`, async () => {
      renderPage('owner', theme);
      expect(await screen.findByText('Harbor Studio')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Companies' })).toBeInTheDocument();
      expect(screen.getByText('locapush.com')).toBeInTheDocument();
      expect(screen.getByText('Built in')).toBeInTheDocument();
      // The built-in row has no Remove; every registered company has one.
      expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(2);
      expect(screen.queryByRole('button', { name: /^Remove Operator/ })).toBeNull();
      expect(screen.getByRole('form', { name: 'Add a company' })).toBeInTheDocument();
      // `/w/operator/settings` lands on the section, and the sub-nav names it.
      expect(screen.getByRole('link', { name: 'Companies' })).toHaveAttribute(
        'href',
        '/w/operator/settings/companies',
      );
      await expectNoAxeViolations();
    });
  }

  it('an admin sees the list read-only (paired with the owner above)', async () => {
    renderPage('admin');
    expect(await screen.findByText('Harbor Studio')).toBeInTheDocument();
    expect(
      screen.getByText('Only the workspace owner can add or remove companies.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Add a company' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
  });

  it.each(['developer', 'translator', 'viewer'] as const)(
    'a %s is not shown the list and reads nothing',
    async (role) => {
      renderPage(role);
      expect(
        await screen.findByRole('heading', { name: 'Only owners and admins see companies' }),
      ).toBeInTheDocument();
      expect(screen.queryByText('Harbor Studio')).toBeNull();
      expect(companies.fetchCompanies).not.toHaveBeenCalled();
    },
  );

  it('validates before calling: public providers, the built-in domain, duplicates, non-domains', async () => {
    const user = userEvent.setup();
    renderPage('owner');
    await screen.findByText('Harbor Studio');
    const form = screen.getByRole('form', { name: 'Add a company' });
    const add = within(form).getByRole('button', { name: 'Add company' });
    await user.type(within(form).getByLabelText('Company name'), 'Someone');
    const domain = within(form).getByLabelText('Email domain');

    for (const [typed, sentence] of [
      ['gmail.com', /public email provider/],
      ['locapush.com', /is built in/],
      ['HARBOR.studio', /already registered/],
      ['@harbor.studio', /is not a domain/],
    ] as const) {
      await user.clear(domain);
      await user.type(domain, typed);
      expect(within(form).getByRole('status')).toHaveTextContent(sentence);
      expect(add).toBeDisabled();
    }
    // Paired control: a new company is accepted and sent lowercased.
    await user.clear(domain);
    await user.type(domain, 'New.Studio');
    expect(add).toBeEnabled();
    await user.click(add);
    await waitFor(() =>
      expect(companies.registerCompany).toHaveBeenCalledWith(
        {},
        { workspaceId: 'operator', name: 'Someone', domain: 'new.studio' },
      ),
    );
    expect(await screen.findByText('Someone registered')).toBeInTheDocument();
  });

  it('shows the server’s refusal in its own words', async () => {
    const user = userEvent.setup();
    companies.registerCompany.mockRejectedValue(
      Object.assign(new Error('new.studio is already registered.'), {
        code: 'functions/already-exists',
      }),
    );
    renderPage('owner');
    await screen.findByText('Harbor Studio');
    const form = screen.getByRole('form', { name: 'Add a company' });
    await user.type(within(form).getByLabelText('Company name'), 'New');
    await user.type(within(form).getByLabelText('Email domain'), 'new.studio');
    await user.click(within(form).getByRole('button', { name: 'Add company' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'new.studio is already registered.',
    );
  });

  it('refuses to remove a company a member still uses, naming them', async () => {
    const user = userEvent.setup();
    renderPage('owner');
    await screen.findByText('Harbor Studio');
    await user.click(screen.getByRole('button', { name: 'Remove Harbor Studio (harbor.studio)' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove Harbor Studio?' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('ana@harbor.studio');
    expect(within(dialog).getByRole('button', { name: 'Remove company' })).toBeDisabled();
    expect(companies.removeCompany).not.toHaveBeenCalled();
  });

  it('removing does not wait for the server: the row goes, the toast shows, the cursor goes to Add', async () => {
    const user = userEvent.setup();
    let finish: (value: unknown) => void = () => {};
    companies.removeCompany.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderPage('owner');
    await screen.findByText('Acme');
    await user.click(screen.getByRole('button', { name: 'Remove Acme (acme.io)' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove Acme?' });
    const remove = within(dialog).getByRole('button', { name: 'Remove company' });
    await waitFor(() => expect(remove).toBeEnabled());
    await user.click(remove);
    // The server has NOT answered yet.
    expect(companies.removeCompany).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Acme removed')).toBeInTheDocument();
    expect(screen.getByText('1 pending invite was revoked.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Remove Acme (acme.io)' })).toBeNull();
    // Paired control: the other company's row is still there.
    expect(
      screen.getByRole('button', { name: 'Remove Harbor Studio (harbor.studio)' }),
    ).toBeVisible();
    await waitFor(() => expect(screen.getByLabelText('Company name')).toHaveFocus());
    companies.fetchCompanies.mockResolvedValue([HARBOR]);
    finish({ revokedInvites: 1 });
    await waitFor(() => expect(companies.fetchCompanies).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('acme.io')).toBeNull();
  });

  it('a refused removal puts the row back and says why', async () => {
    const user = userEvent.setup();
    companies.removeCompany.mockRejectedValue(
      Object.assign(new Error('bob@acme.io is still a member with a acme.io address.'), {
        code: 'functions/failed-precondition',
      }),
    );
    renderPage('owner');
    await screen.findByText('Acme');
    await user.click(screen.getByRole('button', { name: 'Remove Acme (acme.io)' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove Acme?' });
    const remove = within(dialog).getByRole('button', { name: 'Remove company' });
    await waitFor(() => expect(remove).toBeEnabled());
    await user.click(remove);
    expect(await screen.findByText('Acme was not removed')).toBeInTheDocument();
    // Exact: for a second the toast's hidden announcement holds this text too, after the title.
    expect(
      screen.getByText('bob@acme.io is still a member with a acme.io address.'),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Remove Acme (acme.io)' }),
    ).toBeInTheDocument();
  });

  it('removes a company nobody uses, saying its pending invites go with it (paired)', async () => {
    const user = userEvent.setup();
    companies.removeCompany.mockResolvedValue({ revokedInvites: 1 });
    renderPage('owner');
    await screen.findByText('Acme');
    await user.click(screen.getByRole('button', { name: 'Remove Acme (acme.io)' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove Acme?' });
    expect(
      await within(dialog).findByText(/1 pending invite to this domain will be revoked/),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole('alert')).toBeNull();
    const remove = within(dialog).getByRole('button', { name: 'Remove company' });
    await waitFor(() => expect(remove).toBeEnabled());
    await user.click(remove);
    await waitFor(() =>
      expect(companies.removeCompany).toHaveBeenCalledWith(
        {},
        { workspaceId: 'operator', domain: 'acme.io' },
      ),
    );
    expect(await screen.findByText('Acme removed')).toBeInTheDocument();
    expect(screen.getByText('1 pending invite was revoked.')).toBeInTheDocument();
  });
});
