import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAcceptInvites } from '@/v2/shell/accept-invites';
import { expectNoAxeViolations, THEMES } from '../ui/helpers';
import { authValue, renderV2 } from './harness';
import { resetLibMocks, workspaceMock } from './lib-mocks';

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, storage: {}, functions: {} }));
vi.mock('@/lib/projects', async (orig) => ({
  ...(await orig<typeof import('@/lib/projects')>()),
  ...(await import('./lib-mocks')).projectsMock,
}));
vi.mock('@/lib/workspace-home', async (orig) => ({
  ...(await orig<typeof import('@/lib/workspace-home')>()),
  ...(await import('./lib-mocks')).workspaceMock,
}));
vi.mock('@/lib/team', async (orig) => ({
  ...(await orig<typeof import('@/lib/team')>()),
  ...(await import('./lib-mocks')).teamMock,
}));
vi.mock('@/v2/telemetry', async () => (await import('./lib-mocks')).telemetryMock);
vi.mock('@/v2/pages/keys/translate/use-active-translation-run', () => ({
  useActiveTranslationRun: () => ({ runningCount: 0 }),
}));
vi.mock('@/v2/data/keys', async (orig) => ({
  ...(await orig<typeof import('@/v2/data/keys')>()),
  // Lane B's key search over a fixed list, so the palette wiring is tested without Firestore.
  useKeySearchSource: () => ({
    projectId: 'cobalt',
    search: (query: string) =>
      'paywall.cta.restore'.includes(query)
        ? [{ id: 'paywall.cta.restore', name: 'paywall.cta.restore', source: 'Restore purchases' }]
        : [],
  }),
}));
/*
 * The page lanes' modules are replaced by markers: their own suites test them, and this file tests
 * that the shell routes to them. Each marker names its module.
 */
vi.mock('@/v2/pages/team/TeamPage', () => ({ default: () => <p>TeamStub</p> }));
vi.mock('@/v2/pages/billing/BillingPage', () => ({ default: () => <p>BillingStub</p> }));
vi.mock('@/v2/pages/overview/OverviewPage', () => ({ default: () => <p>OverviewStub</p> }));
vi.mock('@/v2/pages/keys/FocusPage', () => ({ default: () => <p>FocusStub</p> }));
vi.mock('@/v2/pages/releases/ReleasesPage', () => ({ default: () => <p>ReleasesStub</p> }));
vi.mock('@/v2/pages/import-export/ImportExportPage', () => ({
  default: () => <p>ImportExportStub</p>,
}));
vi.mock('@/v2/pages/integrations/IntegrationsPage', () => ({
  default: () => <p>IntegrationsStub</p>,
}));
vi.mock('@/v2/pages/settings/SettingsPage', () => ({ default: () => <p>SettingsStub</p> }));
vi.mock('@/v2/pages/keys/KeysPage', () => ({ default: () => <p>KeysStub</p> }));

const signedOut = () => authValue({ status: 'signed-out', user: null });

beforeEach(() => {
  resetLibMocks();
  resetAcceptInvites();
  window.localStorage.clear();
});

describe('v2 routing: old routes redirect into the new ones', () => {
  const cases: [string, string][] = [
    ['/', '/w/operator'],
    ['/projects', '/w/operator'],
    ['/p/cobalt', '/w/operator/p/cobalt'],
    ['/p/cobalt/keys', '/w/operator/p/cobalt/keys'],
    ['/p/cobalt/import', '/w/operator/p/cobalt/import-export'],
    ['/p/cobalt/publish', '/w/operator/p/cobalt/releases'],
    ['/p/cobalt/settings', '/w/operator/p/cobalt/settings'],
    ['/p/cobalt/docs', '/w/operator/p/cobalt/integrations'],
    ['/p/cobalt/keys?q=paywall', '/w/operator/p/cobalt/keys?q=paywall'],
    ['/nowhere', '/w/operator'],
  ];
  for (const [from, to] of cases) {
    it(`${from} → ${to}`, async () => {
      const view = renderV2(from);
      await waitFor(() => expect(view.location()).toBe(to));
    });
  }

  it('each route renders its lane module inside the shell, with the nav title', async () => {
    const pages: [string, string, string][] = [
      ['/w/operator/team', 'TeamStub', 'Team'],
      ['/w/operator/billing', 'BillingStub', 'Billing'],
      ['/w/operator/p/cobalt', 'OverviewStub', 'Overview'],
      ['/w/operator/p/cobalt/keys', 'KeysStub', 'Keys'],
      ['/w/operator/p/cobalt/keys/focus', 'FocusStub', 'Focus mode'],
      ['/w/operator/p/cobalt/releases', 'ReleasesStub', 'Releases'],
      ['/w/operator/p/cobalt/import-export', 'ImportExportStub', 'Import & Export'],
      ['/w/operator/p/cobalt/integrations', 'IntegrationsStub', 'Integrations'],
      ['/w/operator/p/cobalt/settings/general', 'SettingsStub', 'Settings'],
      ['/w/operator/p/cobalt/settings/auto-translation', 'SettingsStub', 'Auto translate'],
    ];
    for (const [path, marker, title] of pages) {
      const view = renderV2(path);
      expect(await screen.findByText(marker)).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument();
      expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
      view.unmount();
    }
  });
});

describe('v2 routing: sign in', () => {
  it('sends a signed-out visitor to /signin and back to the requested route after sign in', async () => {
    const view = renderV2('/w/operator/p/cobalt/releases', { auth: signedOut() });
    await waitFor(() => expect(view.location()).toBe('/signin'));
    expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeInTheDocument();
    // GitHub and magic link keep their slots but are not shown in this release.
    expect(screen.queryByRole('button', { name: /GitHub/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /sign in link/ })).toBeNull();

    act(() => view.setAuth(authValue()));
    await waitFor(() => expect(view.location()).toBe('/w/operator/p/cobalt/releases'));
    await waitFor(() => expect(workspaceMock.acceptPendingInvites).toHaveBeenCalledTimes(1));
  });

  it('Continue with Google calls the existing sign in', async () => {
    const user = userEvent.setup();
    const signIn = vi.fn(async () => {});
    renderV2('/signin', { auth: authValue({ status: 'signed-out', user: null, signIn }) });
    await user.click(await screen.findByRole('button', { name: 'Continue with Google' }));
    expect(signIn).toHaveBeenCalledTimes(1);
  });

  it('shows the domain-lock message from auth', async () => {
    renderV2('/signin', {
      auth: authValue({
        status: 'wrong-domain',
        user: null,
        message:
          "x@gmail.com can't sign in. This Google account's company is not registered in Locapush. Ask your workspace owner.",
      }),
    });
    expect(await screen.findByRole('alert')).toHaveTextContent("can't sign in");
  });

  for (const theme of THEMES) {
    it(`renders the brand panel and form with no axe violations (${theme})`, async () => {
      const view = renderV2('/signin', { auth: signedOut(), theme });
      expect(
        await screen.findByText("Update your app's text without a store release.", {
          selector: 'section p',
        }),
      ).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
      await expectNoAxeViolations(view.container);
    });
  }

  it('a signed-in visitor at /signin goes home', async () => {
    const view = renderV2('/signin');
    await waitFor(() => expect(view.location()).toBe('/w/operator'));
  });
});

describe('v2 routing: /invite/:token', () => {
  it('asks a signed-out visitor to sign in first', async () => {
    renderV2('/invite/abc', { auth: signedOut() });
    expect(
      await screen.findByRole('heading', { name: "You're invited to Locapush" }),
    ).toBeInTheDocument();
    expect(workspaceMock.acceptPendingInvites).not.toHaveBeenCalled();
  });

  it('accepts once signed in and says so', async () => {
    workspaceMock.acceptPendingInvites.mockResolvedValue(1);
    const view = renderV2('/invite/abc', { auth: signedOut() });
    await screen.findByRole('heading', { name: "You're invited to Locapush" });
    act(() => view.setAuth(authValue()));
    expect(await screen.findByRole('heading', { name: "You're in" })).toBeInTheDocument();
    // The root's call and the page's are the same call.
    expect(workspaceMock.acceptPendingInvites).toHaveBeenCalledTimes(1);
    await expectNoAxeViolations(view.container);
  });

  it('says there is no invite for this account when nothing was pending', async () => {
    renderV2('/invite/abc');
    expect(
      await screen.findByRole('heading', { name: 'No invite for this account' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/cem@locapush\.com/)).toBeInTheDocument();
  });

  it('offers a retry after a failure, which calls again', async () => {
    const user = userEvent.setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    workspaceMock.acceptPendingInvites.mockRejectedValueOnce(new Error('down'));
    workspaceMock.acceptPendingInvites.mockResolvedValueOnce(2);
    renderV2('/invite/abc');
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: "You're in" })).toBeInTheDocument();
    expect(workspaceMock.acceptPendingInvites).toHaveBeenCalledTimes(2);
  });
});
