import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mtUsageMonth } from '@locapush/shared';
import type { TeamMember, WorkspaceProjectUsage } from '@/lib/team';
import type { ResolvedTheme } from '@/theme/theme';
import BillingPage from '@/v2/pages/billing/BillingPage';
import { expectNoAxeViolations, renderInTheme, THEMES } from '../../ui/helpers';

const team = vi.hoisted(() => ({
  fetchWorkspaceMembers: vi.fn<() => Promise<TeamMember[]>>(),
  fetchWorkspaceProjectUsage: vi.fn<() => Promise<WorkspaceProjectUsage[]>>(),
}));

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, functions: {}, storage: {} }));
vi.mock('@/lib/team', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/team')>()),
  ...team,
}));

const month = mtUsageMonth(new Date());
const bucket = (cells: number, charactersSent: number) => ({
  inputTokens: 10,
  outputTokens: 10,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
  cells,
  charactersSent,
});

function m(uid: string, role: TeamMember['role']): TeamMember {
  return {
    uid,
    email: `${uid}@locapush.com`,
    role,
    locales: [],
    lastActiveAt: null,
    joinedAt: null,
    unknownRole: false,
  };
}

beforeEach(() => {
  team.fetchWorkspaceMembers.mockResolvedValue([
    m('a', 'owner'),
    m('b', 'developer'),
    m('c', 'translator'),
    m('d', 'viewer'),
  ]);
  team.fetchWorkspaceProjectUsage.mockResolvedValue([
    {
      id: 'cobalt',
      name: 'Cobalt',
      keyCount: 544,
      locales: ['en', 'tr'],
      sourceLocale: 'en',
      mtUsage: {
        [`${month}#google#default`]: bucket(30, 41_200),
        [`${month}#claude#claude-sonnet-5`]: bucket(12, 0),
      },
    },
    { id: 'loop', name: 'Loop', keyCount: 0, locales: [], sourceLocale: 'en', mtUsage: undefined },
  ]);
});

afterEach(() => {
  vi.clearAllMocks();
});

function renderPage(theme: ResolvedTheme = 'light', ws = 'acme') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderInTheme(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/w/${ws}/billing`]}>
        <Routes>
          <Route path="/w/:ws/billing" element={<BillingPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
    theme,
  );
}

function meter(label: string): HTMLElement {
  const node = screen
    .getAllByText(label)
    .map((el) => el.closest('[data-slot="usage-meter"]'))
    .find((el): el is HTMLElement => el instanceof HTMLElement);
  if (node === undefined) throw new Error(`no meter ${label}`);
  return node;
}

describe('BillingPage', () => {
  for (const theme of THEMES) {
    it(`renders plan placeholders and real meters in ${theme}, with no axe violations`, async () => {
      renderPage(theme);
      expect(await screen.findByText('Paid seats')).toBeInTheDocument();
      // Two paid seats (owner, developer); translator and viewer are free.
      expect(meter('Paid seats')).toHaveTextContent('2 / 10');
      expect(meter('Keys')).toHaveTextContent('544 / 2,000');
      expect(screen.getByText('Across 2 projects')).toBeInTheDocument();
      // Only Google's characters; Claude's 12 strings are named, not counted.
      expect(meter('Auto translation')).toHaveTextContent('41.2k / 500k');
      expect(screen.getByText(/Claude bills by tokens, so its 12 strings/)).toBeInTheDocument();
      expect(screen.getAllByText('[PRICE]').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText(/\[PRICE\] \/ month/)).toBeInTheDocument();
      await expectNoAxeViolations();
    });
  }

  it('shows app requests as not tracked', async () => {
    renderPage();
    await screen.findByText('Paid seats');
    const requests = meter('App requests');
    expect(within(requests).getByText('Not tracked yet')).toBeInTheDocument();
    expect(within(requests).queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('never claims a payment: plan actions disabled with the reason, no invoices', async () => {
    renderPage();
    await screen.findByText('Paid seats');
    for (const name of ['Upgrade to Team', 'Change plan', 'Downgrade', 'Upgrade', 'Current plan']) {
      const button = screen.getByRole('button', { name });
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription('Plan changes aren’t available yet.');
    }
    expect(screen.getByRole('heading', { name: 'No invoices yet' })).toBeInTheDocument();
    expect(screen.queryByText('Paid')).not.toBeInTheDocument();
  });

  it('has no focusable plan action for the keyboard to land on', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Paid seats');
    await user.tab();
    // Every control on this page is a disabled placeholder, so Tab finds nothing to stop on.
    expect(document.body).toHaveFocus();
  });

  it('says so when usage cannot be read', async () => {
    team.fetchWorkspaceProjectUsage.mockRejectedValue(new Error('offline'));
    renderPage();
    expect(await screen.findByText(/Couldn.t load usage/)).toBeInTheDocument();
  });

  it('bills usage past a limit as extra instead of only painting it red (2026-11-19)', async () => {
    team.fetchWorkspaceProjectUsage.mockResolvedValue([
      {
        id: 'big',
        name: 'Big',
        keyCount: 2_350,
        locales: ['en', 'tr'],
        sourceLocale: 'en',
        mtUsage: { [`${month}#google#default`]: bucket(30, 850_700) },
      },
    ]);
    renderPage();
    await screen.findByText('Paid seats');
    expect(meter('Keys')).toHaveTextContent('2,350 / 2,000');
    const notes = screen.getAllByTestId('overage-note').map((el) => el.textContent);
    expect(notes).toEqual([
      '350 over the plan · billed as extra usage',
      '350.7k over the plan · billed as extra usage',
    ]);
  });

  it('shows no overage note within the plan', async () => {
    renderPage();
    await screen.findByText('Paid seats');
    expect(screen.queryByTestId('overage-note')).not.toBeInTheDocument();
  });

  it('shows operator as unlimited: no limits, no bars, nothing over (2026-11-18)', async () => {
    team.fetchWorkspaceProjectUsage.mockResolvedValue([
      {
        id: 'cobalt',
        name: 'Cobalt',
        keyCount: 832,
        locales: ['en', 'tr'],
        sourceLocale: 'en',
        mtUsage: { [`${month}#google#default`]: bucket(30, 850_700) },
      },
    ]);
    renderPage('light', 'operator');
    await screen.findByText('Paid seats');
    expect(screen.getByText('Unlimited')).toBeInTheDocument();
    expect(screen.getByText('No charge')).toBeInTheDocument();
    expect(meter('Auto translation')).toHaveTextContent('850.7k');
    expect(meter('Auto translation')).not.toHaveTextContent('/');
    expect(meter('Keys')).not.toHaveTextContent('/');
    expect(within(meter('Keys')).queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('overage-note')).not.toBeInTheDocument();
    expect(screen.queryByText('Current')).not.toBeInTheDocument();
  });
});
