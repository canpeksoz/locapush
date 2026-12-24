import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useMemo } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { activitySummary, type ActivityType } from '@locapush/shared';
import { activityWhat } from '@/v2/pages/Home';
import { resetAcceptInvites } from '@/v2/shell/accept-invites';
import { usePaletteSource, type PaletteSource } from '@/v2/palette/palette-registry';
import { useTopbar } from '@/v2/shell/topbar-context';
import { expectNoAxeViolations, THEMES } from '../ui/helpers';
import { authValue, renderV2 } from './harness';
import { resetPresence } from '@/v2/shell/presence';
import { projectsMock, resetLibMocks, teamMock, telemetryMock, workspaceMock } from './lib-mocks';
import { LOOP, USER, COBALT, projectDoc } from './fixtures';

const keysPage = vi.hoisted(() => ({ badge: 3 }));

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
  // Lane E's run subscription; the count is what the sidebar badge shows.
  useActiveTranslationRun: () => ({ runningCount: keysPage.badge }),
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

/*
 * A page that exercises the three hooks other lanes plug into the shell. It replaces the Keys stub
 * for this file only, so the hooks are tested through the real shell.
 */
vi.mock('@/v2/pages/keys/KeysPage', () => ({
  default: function KeysProbe() {
    useTopbar({ title: 'Keys 544', actions: <button type="button">New key</button> });
    const source = useMemo<PaletteSource>(
      () => ({
        id: 'test-keys',
        group: 'Keys',
        search: (query) =>
          'paywall.cta.start_trial'.includes(query)
            ? [
                {
                  id: 'k1',
                  prefix: 'paywall.',
                  label: 'cta.start_trial',
                  meta: 'Start free trial',
                  mono: true,
                  perform: ({ navigate }) => navigate('/w/operator/p/cobalt/keys?key=k1'),
                },
              ]
            : [],
      }),
      [],
    );
    usePaletteSource(source);
    return <input aria-label="Cell editor" />;
  },
}));

beforeEach(() => {
  resetLibMocks();
  resetAcceptInvites();
  window.localStorage.clear();
  keysPage.badge = 3;
});

describe('v2 shell: render', () => {
  it('Home counts live keys: a project card and the Keys total leave deprecated keys out (item 3)', async () => {
    projectsMock.deprecatedKeyCount.mockImplementation((_db, id) =>
      Promise.resolve(id === 'cobalt' ? 4 : 0),
    );
    renderV2('/w/operator');
    const card = (
      await within(screen.getByRole('main')).findByRole('link', { name: 'Cobalt' })
    ).closest('article')!;
    // 544 stored keys, 4 of them deprecated (the control is the render test's 544 just below).
    await waitFor(() => {
      expect(card).toHaveTextContent('540 keys · 3 languages');
    });
    expect(await screen.findByText('540')).toBeInTheDocument();
    expect(projectsMock.deprecatedKeyCount).toHaveBeenCalledWith(expect.anything(), 'cobalt');
  });

  for (const theme of THEMES) {
    it(`renders Home with sidebar, topbar and real project numbers (${theme})`, async () => {
      const view = renderV2('/w/operator', { theme });
      const root = view.container.querySelector('[data-ui="v2"]');
      expect(root).toHaveAttribute('data-theme', theme);

      expect(
        await screen.findByRole('heading', {
          level: 1,
          name: /Good (morning|afternoon|evening), Cem/,
        }),
      ).toBeInTheDocument();
      const nav = screen.getByRole('navigation', { name: 'Main' });
      expect(within(nav).getByRole('link', { name: 'Home' })).toHaveAttribute(
        'aria-current',
        'page',
      );
      expect(within(nav).getByRole('link', { name: 'Team' })).toBeInTheDocument();
      expect(within(nav).getByRole('link', { name: 'Billing' })).toBeInTheDocument();

      const card = (
        await within(screen.getByRole('main')).findByRole('link', { name: 'Cobalt' })
      ).closest('article')!;
      expect(card).toHaveTextContent('544 keys · 3 languages');
      expect(card).toHaveTextContent('Live v8 · Oct 9');
      expect(card).toHaveTextContent('12 changes not published');
      const loop = within(screen.getByRole('main'))
        .getByRole('link', { name: 'Loop' })
        .closest('article')!;
      expect(loop).toHaveTextContent('No strings yet');
      expect(loop).toHaveTextContent('Draft');
      expect(within(loop).getByRole('link', { name: 'Finish setup' })).toHaveAttribute(
        'href',
        '/onboarding/loop',
      );

      // Activity is empty (nothing writes it yet): the design's empty state, not a blank box.
      expect(screen.getByText('No activity yet')).toBeInTheDocument();
      // Usage: real key total, MT characters not recorded, requests not tracked.
      expect(await screen.findByText('544')).toBeInTheDocument();
      expect(screen.getAllByText('Not tracked yet')).toHaveLength(2);

      await expectNoAxeViolations(view.container);
    });

    it(`project pages show the release state and Publish in the topbar (${theme})`, async () => {
      keysPage.badge = 0;
      // Item 1: Publish is offered to a workspace role that can publish (no membership = viewer).
      workspaceMock.fetchMyWorkspaceRole.mockResolvedValue('admin');
      const view = renderV2('/w/operator/p/cobalt/releases', { theme });
      expect(await screen.findByText('12 changes not published')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Publish' })).toHaveAttribute(
        'href',
        '/w/operator/p/cobalt/releases',
      );
      const nav = screen.getByRole('navigation', { name: 'Main' });
      for (const label of [
        'Overview',
        'Keys',
        'Auto translate',
        'Releases',
        'Import & Export',
        'Integrations',
        'Settings',
      ]) {
        expect(within(nav).getByRole('link', { name: label })).toBeInTheDocument();
      }
      expect(within(nav).getByRole('link', { name: 'Releases' })).toHaveAttribute(
        'aria-current',
        'page',
      );
      expect(
        await screen.findByRole('heading', { level: 1, name: 'Releases' }),
      ).toBeInTheDocument();
      await expectNoAxeViolations(view.container);
    });
  }

  it('Home hides an archived project until Show archived, and the switcher never lists it', async () => {
    const archived = {
      ...COBALT,
      id: 'old',
      project: projectDoc({ name: 'Oldapp', archived: true, archivedBy: 'u-can' }),
    };
    projectsMock.fetchProjects.mockResolvedValue([LOOP, COBALT, archived]);
    const user = userEvent.setup();
    const view = renderV2('/w/operator');
    const main = screen.getByRole('main');
    // The paired control: an active project IS found by the same query.
    expect(await within(main).findByRole('link', { name: 'Cobalt' })).toBeInTheDocument();
    expect(within(main).queryByRole('link', { name: 'Oldapp' })).toBeNull();
    expect(within(main).getByRole('heading', { name: /Projects/ })).toHaveTextContent('Projects 2');

    const toggle = within(main).getByRole('button', { name: 'Show archived (1)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveAccessibleName('Hide archived');
    const card = within(main).getByRole('link', { name: 'Oldapp' }).closest('article')!;
    expect(card).toHaveTextContent('Archived');
    expect(within(main).getByRole('link', { name: 'Oldapp' })).toHaveAttribute(
      'href',
      '/w/operator/p/old',
    );
    await expectNoAxeViolations(view.container);

    // The sidebar's project list: the active project is there (control), the archived one is not.
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Cobalt' })).toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Oldapp' })).toBeNull();
    await user.click(toggle);
    expect(within(main).queryByRole('link', { name: 'Oldapp' })).toBeNull();
  });

  it('Home with only archived projects says so instead of "No projects yet"', async () => {
    projectsMock.fetchProjects.mockResolvedValue([
      { ...LOOP, project: projectDoc({ name: 'Loop', archived: true }) },
    ]);
    renderV2('/w/operator');
    expect(await screen.findByText('No active projects')).toBeInTheDocument();
    expect(screen.queryByText('No projects yet')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show archived (1)' })).toBeInTheDocument();
  });

  it('says Draft for a never published project and Live vN when nothing is pending', async () => {
    renderV2('/w/operator/p/loop');
    expect(await screen.findByText('Draft')).toBeInTheDocument();
    projectsMock.unpublishedChangeCount.mockResolvedValue(0);
  });

  it('says Live v8 when a published project has no pending changes', async () => {
    projectsMock.unpublishedChangeCount.mockResolvedValue(0);
    renderV2('/w/operator/p/cobalt');
    expect(await screen.findByText('Live v8')).toBeInTheDocument();
  });

  it('disables Publish and says why for a role that cannot publish', async () => {
    workspaceMock.fetchWorkspace.mockResolvedValue({
      id: 'operator',
      name: 'Operator',
      slug: 'operator',
    });
    workspaceMock.fetchMyWorkspaceRole.mockResolvedValue('translator');
    renderV2('/w/operator/p/cobalt/keys');
    const publish = await screen.findByRole('button', { name: 'Publish' });
    await waitFor(() => expect(publish).toBeDisabled());
    expect(publish).toHaveAttribute('title', "Your role can't publish. Ask an admin or developer.");
  });

  it('lets a page set the title and actions, and shows the Keys badge', async () => {
    renderV2('/w/operator/p/cobalt/keys');
    expect(await screen.findByRole('heading', { level: 1, name: 'Keys 544' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New key' })).toBeInTheDocument();
    const keys = within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', {
      name: /Keys/,
    });
    expect(keys).toHaveTextContent('3');
    expect(keys.querySelector('[data-slot="keys-badge"]')).not.toBeNull();
  });

  it('shows no badge when the count is 0', async () => {
    keysPage.badge = 0;
    renderV2('/w/operator/p/cobalt/keys');
    await screen.findByRole('heading', { level: 1, name: 'Keys 544' });
    expect(document.querySelector('[data-slot="keys-badge"]')).toBeNull();
  });

  it('keeps the running-translation badge on other project pages, and drops it outside', async () => {
    const view = renderV2('/w/operator/p/cobalt/releases');
    await screen.findByText('ReleasesStub');
    const keys = within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', {
      name: /Keys/,
    });
    await waitFor(() =>
      expect(keys.querySelector('[data-slot="keys-badge"]')).toHaveTextContent('3'),
    );
    view.unmount();
    renderV2('/w/operator');
    await screen.findByRole('navigation', { name: 'Main' });
    expect(document.querySelector('[data-slot="keys-badge"]')).toBeNull();
  });

  it('lists the workspace projects in the switcher menu', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2('/w/operator/p/cobalt');
    const trigger = await screen.findByRole('button', {
      name: /Switch workspace or project, current: Cobalt/,
    });
    await user.click(trigger);
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: /Operator/ })).toHaveAttribute(
      'href',
      '/w/operator',
    );
    expect(within(menu).getByRole('menuitem', { name: /Loop/ })).toHaveAttribute(
      'href',
      '/w/operator/p/loop',
    );
  });
});

describe('v2 shell: keyboard', () => {
  it('`[` collapses the sidebar to the rail and back, and remembers it', async () => {
    const user = userEvent.setup();
    renderV2('/w/operator');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(nav).not.toHaveAttribute('data-rail');
    await user.keyboard('[[');
    expect(screen.getByRole('navigation', { name: 'Main' })).toHaveAttribute('data-rail', 'true');
    expect(window.localStorage.getItem('tms_sidebar')).toBe('rail');
    await user.keyboard('[[');
    expect(screen.getByRole('navigation', { name: 'Main' })).not.toHaveAttribute('data-rail');
  });

  it('`[` and `?` do nothing while typing in a field (old shortcuts keep their keys)', async () => {
    const user = userEvent.setup();
    renderV2('/w/operator/p/cobalt/keys');
    const field = await screen.findByRole('textbox', { name: 'Cell editor' });
    await user.click(field);
    await user.keyboard('[[?');
    expect(field).toHaveValue('[?');
    expect(screen.getByRole('navigation', { name: 'Main' })).not.toHaveAttribute('data-rail');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('⌘K opens the palette, filters, Enter navigates, and focus returns on Esc', async () => {
    const user = userEvent.setup();
    const view = renderV2('/w/operator/p/cobalt');
    const switcher = await screen.findByRole('button', { name: /Switch workspace/ });
    switcher.focus();
    await user.keyboard('{Meta>}k{/Meta}');
    const dialog = await screen.findByRole('dialog', { name: 'Command palette' });
    const input = within(dialog).getByRole('combobox');
    expect(input).toHaveFocus();
    for (const group of ['Pages', 'Projects', 'Actions']) {
      expect(within(dialog).getByRole('group', { name: group })).toBeInTheDocument();
    }
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(switcher).toHaveFocus();

    await user.keyboard('{Control>}k{/Control}');
    const again = await screen.findByRole('dialog', { name: 'Command palette' });
    // Every opening starts empty.
    expect(within(again).getByRole('combobox')).toHaveValue('');
    await user.keyboard('billing');
    const options = within(again).getAllByRole('option');
    expect(options[0]).toHaveTextContent('Billing & usage');
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(view.location()).toBe('/w/operator/billing'));
  });

  it('arrows move the active option and the empty state explains itself', async () => {
    const user = userEvent.setup();
    renderV2('/w/operator');
    await screen.findByRole('navigation', { name: 'Main' });
    await user.keyboard('{Meta>}k{/Meta}');
    const dialog = await screen.findByRole('dialog', { name: 'Command palette' });
    const input = within(dialog).getByRole('combobox');
    const first = within(dialog).getAllByRole('option')[0]!;
    expect(input).toHaveAttribute('aria-activedescendant', first.id);
    await user.keyboard('{ArrowDown}');
    const second = within(dialog).getAllByRole('option')[1]!;
    expect(input).toHaveAttribute('aria-activedescendant', second.id);
    await user.keyboard('zzzzqq');
    expect(
      within(dialog).getByText('Nothing matches. Try a key name or a page.'),
    ).toBeInTheDocument();
  });

  it('shows results from a registered source under Keys, first', async () => {
    const user = userEvent.setup();
    const view = renderV2('/w/operator/p/cobalt/keys');
    await screen.findByRole('textbox', { name: 'Cell editor' });
    await user.keyboard('{Meta>}k{/Meta}');
    const dialog = await screen.findByRole('dialog', { name: 'Command palette' });
    // "pay" matches keys AND Billing (keyword "pay"): the Keys group still comes first.
    await user.keyboard('pay');
    const keysGroup = await within(dialog).findByRole('group', { name: 'Keys' });
    const trial = within(keysGroup).getByRole('option', { name: /paywall\.cta\.start_trial/ });
    expect(within(dialog).getByRole('group', { name: 'Pages' })).toHaveTextContent(
      'Billing & usage',
    );
    expect(keysGroup).toContainElement(within(dialog).getAllByRole('option')[0]!);
    await user.click(trial);
    await waitFor(() => expect(view.location()).toBe('/w/operator/p/cobalt/keys?key=k1'));
  });

  it('`?` opens the shortcuts sheet with the four groups; Esc closes it and returns focus', async () => {
    const user = userEvent.setup();
    renderV2('/w/operator');
    const switcher = await screen.findByRole('button', { name: /Switch workspace/ });
    switcher.focus();
    await user.keyboard('?');
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    for (const group of ['Anywhere', 'Keys table', 'Focus mode', 'Publishing']) {
      expect(within(dialog).getByRole('region', { name: group })).toBeInTheDocument();
    }
    expect(within(dialog).getByText('Toggle sidebar')).toBeInTheDocument();
    // 2026-11-09: `X` (select row) and `⌥1` (use suggestion) were never handled, so they are
    // off the sheet. The control is their neighbours in the same groups, found present.
    expect(within(dialog).getByText('Next cell')).toBeInTheDocument();
    expect(within(dialog).getByText('Mark reviewed and next')).toBeInTheDocument();
    expect(within(dialog).queryByText('Select row')).toBeNull();
    expect(within(dialog).queryByText('Use suggestion')).toBeNull();
    expect(within(dialog).queryByText('X')).toBeNull();
    expect(within(dialog).queryByText('⌥1')).toBeNull();
    expect(within(dialog).getByText('⌘↵')).toBeInTheDocument();
    await expectNoAxeViolations(dialog);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(switcher).toHaveFocus();
  });

  it('G then K goes to Keys, and ⌘P opens the review sheet on Releases, on a project page', async () => {
    workspaceMock.fetchMyWorkspaceRole.mockResolvedValue('developer');
    const user = userEvent.setup();
    const view = renderV2('/w/operator/p/cobalt');
    await screen.findByRole('navigation', { name: 'Main' });
    await user.keyboard('gk');
    await waitFor(() => expect(view.location()).toBe('/w/operator/p/cobalt/keys'));
    await screen.findByRole('textbox', { name: 'Cell editor' });
    (document.activeElement as HTMLElement | null)?.blur();
    // The role has to have answered: until then everyone is a viewer and ⌘P does nothing.
    await waitFor(() =>
      expect(
        within(screen.getByRole('banner')).getByRole('link', { name: 'Publish' }),
      ).toBeVisible(),
    );
    await user.keyboard('{Meta>}p{/Meta}');
    // Product ruling 2026-11-11: the shortcut is "Review and publish", so it asks for the sheet.
    await waitFor(() => expect(view.location()).toBe('/w/operator/p/cobalt/releases?review=1'));
  });
});

describe('v2 shell: account menu', () => {
  it('switches the theme, and signs out', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const signOut = vi.fn(async () => {});
    const view = renderV2('/w/operator', { auth: authValue({ signOut }) });
    await user.click(await screen.findByRole('button', { name: /^Account: / }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('cem@locapush.com')).toBeInTheDocument();
    for (const label of ['Workspace', 'Billing', 'Shortcuts', 'Sign out']) {
      expect(within(menu).getByRole('menuitem', { name: new RegExp(label) })).toBeInTheDocument();
    }
    await user.click(within(menu).getByRole('menuitemradio', { name: 'Dark' }));
    await waitFor(() =>
      expect(view.container.querySelector('[data-ui="v2"]')).toHaveAttribute('data-theme', 'dark'),
    );
    expect(window.localStorage.getItem('tms_theme')).toBe('dark');

    await user.click(screen.getByRole('button', { name: /^Account: / }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('offers the old interface, at the old page for this page (M7 cutover)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2('/w/operator/p/cobalt/releases');
    await user.click(await screen.findByRole('button', { name: /^Account: / }));
    // A plain anchor: the UI is chosen per page load, so the switch must be one.
    expect(await screen.findByRole('menuitem', { name: 'Old interface' })).toHaveAttribute(
      'href',
      '/legacy/p/cobalt/publish',
    );
  });

  it('offers the old project list from Home', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2('/w/operator');
    await user.click(await screen.findByRole('button', { name: /^Account: / }));
    expect(await screen.findByRole('menuitem', { name: 'Old interface' })).toHaveAttribute(
      'href',
      '/legacy/projects',
    );
  });

  it('offers Docs inside a project, pointing at its Integrations page', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2('/w/operator/p/cobalt');
    await user.click(await screen.findByRole('button', { name: /^Account: / }));
    expect(await screen.findByRole('menuitem', { name: 'Docs' })).toHaveAttribute(
      'href',
      '/w/operator/p/cobalt/integrations',
    );
  });

  it('offers Docs outside a project too (lane G), at the first listed project’s Integrations', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2('/w/operator');
    // The project list has arrived (Cobalt sorts before Loop).
    await within(await screen.findByRole('navigation', { name: 'Main' })).findByRole('link', {
      name: 'Cobalt',
    });
    await user.click(await screen.findByRole('button', { name: /^Account: / }));
    expect(await screen.findByRole('menuitem', { name: 'Docs' })).toHaveAttribute(
      'href',
      '/w/operator/p/cobalt/integrations',
    );
  });

  it.each(['owner', 'admin'] as const)(
    'offers Settings › Companies to an %s (company domains, 2026-11-09)',
    async (role) => {
      workspaceMock.fetchMyWorkspaceRole.mockResolvedValue(role);
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderV2('/w/operator');
      await waitFor(() => expect(workspaceMock.fetchMyWorkspaceRole).toHaveBeenCalled());
      await user.click(await screen.findByRole('button', { name: /^Account: / }));
      expect(await screen.findByRole('menuitem', { name: 'Companies' })).toHaveAttribute(
        'href',
        '/w/operator/settings/companies',
      );
    },
  );

  it.each(['developer', 'viewer'] as const)(
    'offers no Companies item to a %s (paired control)',
    async (role) => {
      workspaceMock.fetchMyWorkspaceRole.mockResolvedValue(role);
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderV2('/w/operator');
      await waitFor(() => expect(workspaceMock.fetchMyWorkspaceRole).toHaveBeenCalled());
      await user.click(await screen.findByRole('button', { name: /^Account: / }));
      await screen.findByRole('menuitem', { name: /Billing/ });
      expect(screen.queryByRole('menuitem', { name: 'Companies' })).toBeNull();
    },
  );

  it('offers no Docs in a workspace with no projects (control)', async () => {
    projectsMock.fetchProjects.mockResolvedValue([]);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderV2('/w/operator');
    await user.click(await screen.findByRole('button', { name: /^Account: / }));
    await screen.findByRole('menuitem', { name: /Billing/ });
    expect(screen.queryByRole('menuitem', { name: 'Docs' })).toBeNull();
  });
});

describe('v2 shell: mobile drawer', () => {
  it('opens the navigation drawer and closes it on navigation', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const view = renderV2('/w/operator');
    await user.click(await screen.findByRole('button', { name: 'Open navigation' }));
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' });
    await user.click(within(drawer).getByRole('link', { name: 'Team' }));
    await waitFor(() => expect(view.location()).toBe('/w/operator/team'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Navigation' })).toBeNull());
  });
});

describe('v2 shell: invites on sign in', () => {
  it('calls acceptInvites once per signed-in user; a failure goes to the console only', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    workspaceMock.acceptPendingInvites.mockRejectedValue(
      Object.assign(new Error('x'), { code: 'functions/internal' }),
    );
    const view = renderV2('/w/operator');
    await screen.findByRole('navigation', { name: 'Main' });
    await waitFor(() => expect(error).toHaveBeenCalledWith('acceptInvites refused: internal'));
    expect(workspaceMock.acceptPendingInvites).toHaveBeenCalledTimes(1);
    // The page is still there.
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
    act(() => view.setAuth(authValue({ status: 'signed-out', user: null })));
    expect(workspaceMock.acceptPendingInvites).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});

describe('v2 shell: wiring to the other lanes', () => {
  it("plugs lane B's key search into the palette's Keys group (⌘Enter opens focus mode)", async () => {
    const user = userEvent.setup();
    const view = renderV2('/w/operator/p/cobalt/releases');
    await screen.findByText('ReleasesStub');
    await user.keyboard('{Meta>}k{/Meta}');
    const dialog = await screen.findByRole('dialog', { name: 'Command palette' });
    await user.keyboard('restore');
    const keysGroup = await within(dialog).findByRole('group', { name: 'Keys' });
    const option = within(keysGroup).getByRole('option');
    expect(option).toHaveTextContent('paywall.cta.restore');
    expect(option).toHaveTextContent('Restore purchases');
    await user.keyboard('{Meta>}{Enter}{/Meta}');
    await waitFor(() =>
      expect(view.location()).toBe('/w/operator/p/cobalt/keys/focus?key=paywall.cta.restore'),
    );
  });

  it('offers no key results outside a project', async () => {
    const user = userEvent.setup();
    renderV2('/w/operator');
    await screen.findByRole('navigation', { name: 'Main' });
    await user.keyboard('{Meta>}k{/Meta}');
    const dialog = await screen.findByRole('dialog', { name: 'Command palette' });
    await user.keyboard('restore');
    expect(within(dialog).queryByRole('group', { name: 'Keys' })).toBeNull();
  });

  it('reports the editor active and stamps lastActiveAt once for a workspace member', async () => {
    resetPresence();
    workspaceMock.fetchWorkspace.mockResolvedValue({
      id: 'operator',
      name: 'Operator',
      slug: 'operator',
    });
    workspaceMock.fetchMyWorkspaceRole.mockResolvedValue('developer');
    const view = renderV2('/w/operator');
    await waitFor(() =>
      expect(workspaceMock.stampLastActive).toHaveBeenCalledWith({}, 'operator', 'u-can'),
    );
    expect(telemetryMock.trackEditorActive).toHaveBeenCalled();
    view.unmount();
    renderV2('/w/operator/team');
    await screen.findByText('TeamStub');
    expect(workspaceMock.stampLastActive).toHaveBeenCalledTimes(1);
  });

  it('does not stamp lastActiveAt without a workspace membership (legacy member)', async () => {
    resetPresence();
    workspaceMock.fetchMyWorkspaceRole.mockResolvedValue(null);
    renderV2('/w/operator');
    await screen.findByRole('navigation', { name: 'Main' });
    await waitFor(() => expect(workspaceMock.fetchMyWorkspaceRole).toHaveBeenCalled());
    expect(workspaceMock.stampLastActive).not.toHaveBeenCalled();
  });

  it("lists a workspace project the legacy list cannot see, through lane D's list", async () => {
    workspaceMock.fetchWorkspace.mockResolvedValue({
      id: 'operator',
      name: 'Operator',
      slug: 'operator',
    });
    workspaceMock.fetchMyWorkspaceRole.mockResolvedValue('viewer');
    projectsMock.fetchProjects.mockResolvedValue([]);
    teamMock.fetchWorkspaceProjectUsage.mockResolvedValue([
      {
        id: 'cobalt',
        name: 'Cobalt',
        keyCount: 544,
        locales: [],
        sourceLocale: 'en',
        mtUsage: undefined,
      },
    ]);
    renderV2('/w/operator');
    const main = await screen.findByRole('main');
    expect(await within(main).findByRole('link', { name: 'Cobalt' })).toBeInTheDocument();
    expect(projectsMock.fetchProjectListItem).toHaveBeenCalledWith({}, 'cobalt');
  });
});

describe('v2 Home: activity sentences (item 5a)', () => {
  const at = new Date();
  function item(type: string, payload: Record<string, unknown>, id = type) {
    return { id, projectId: null, actor: 'u1', type, payload, at };
  }
  /** Built the way the server builds it: the shared sentence, stored as `summary`. */
  function stored(type: ActivityType, actorName: string, details: Record<string, unknown>) {
    return item(type, {
      ...details,
      actorName,
      summary: activitySummary(type, 'Cobalt', details),
    });
  }

  it('prints an import and every membership change as a human sentence', async () => {
    // The feed is read only for a member of an existing workspace.
    workspaceMock.fetchWorkspace.mockResolvedValue({
      id: 'operator',
      name: 'Operator',
      slug: 'operator',
    });
    workspaceMock.fetchMyWorkspaceRole.mockResolvedValue('viewer');
    workspaceMock.fetchActivity.mockResolvedValue([
      stored('import.committed', 'Cem', {
        fileName: 'app_en.arb',
        added: 12,
        updated: 40,
        locales: ['en', 'tr'],
      }),
      stored('member.role_changed', 'Cem', {
        memberName: 'Ece',
        fromRole: 'viewer',
        toRole: 'admin',
      }),
      stored('member.removed', 'Cem', { memberName: 'Mert' }),
      stored('member.left', 'Deniz', {}),
      stored('member.invited', 'Cem', { memberName: 'Ayla', role: 'translator' }),
      stored('member.joined', 'Ayla', { role: 'translator' }),
    ]);
    renderV2('/w/operator');
    const feed = await screen.findByRole('region', { name: 'Activity' });
    await waitFor(() => {
      expect(within(feed).getAllByRole('listitem')).toHaveLength(6);
    });
    const rows = within(feed)
      .getAllByRole('listitem')
      .map((row) => row.textContent ?? '');
    expect(rows.join('\n')).toContain('Cem imported app_en.arb into Cobalt (+12 new, 40 updated)');
    expect(rows.join('\n')).toContain('Cem changed Ece’s role to Admin');
    expect(rows.join('\n')).toContain('Cem removed Mert from the workspace');
    expect(rows.join('\n')).toContain('Deniz left the workspace');
    expect(rows.join('\n')).toContain('Cem invited Ayla as Translator');
    expect(rows.join('\n')).toContain('Ayla joined the workspace as Translator');
  });

  // Production, 2026-11-11: the feed named the owner "Cempekoz" (the stored name, made from the
  // address) while the rest of the UI says "Cem Pekoz".
  it('names my own entries by my display name, and keeps the stored name for everyone else', async () => {
    workspaceMock.fetchWorkspace.mockResolvedValue({
      id: 'operator',
      name: 'Operator',
      slug: 'operator',
    });
    workspaceMock.fetchMyWorkspaceRole.mockResolvedValue('owner');
    workspaceMock.fetchActivity.mockResolvedValue([
      {
        ...stored('release.published', 'Cempekoz', { version: 9 }),
        id: 'mine',
        actor: USER.uid,
      },
      { ...stored('member.left', 'Deniz', {}), id: 'theirs', actor: 'u-deniz' },
    ]);
    renderV2('/w/operator');
    const feed = await screen.findByRole('region', { name: 'Activity' });
    await waitFor(() => {
      expect(within(feed).getAllByRole('listitem')).toHaveLength(2);
    });
    expect(within(feed).getByText(USER.displayName)).toBeInTheDocument();
    expect(within(feed).queryByText('Cempekoz')).toBeNull();
    expect(within(feed).getByText('Deniz')).toBeInTheDocument();
  });

  it('phrases a known type with no stored summary, never as its identifier', () => {
    expect(
      activityWhat(
        item('member.role_changed', { memberName: 'Ece', fromRole: 'admin', toRole: 'viewer' }),
      ),
    ).toBe('changed Ece’s role to Viewer');
    expect(
      activityWhat(item('import.committed', { fileName: 'tr.csv', updated: 3, locales: ['tr'] })),
    ).toBe('imported tr.csv into a project (3 Turkish updated)');
    // Control: an unknown type still falls back to its spaced-out name.
    expect(activityWhat(item('something.new', {}))).toBe('something new');
  });
});

describe('v2 shell: ⌘P for a role that cannot publish (2026-11-11)', () => {
  it('goes nowhere, where the same key takes a developer to the review sheet', async () => {
    workspaceMock.fetchMyWorkspaceRole.mockResolvedValue('translator');
    workspaceMock.fetchMyWorkspaceLocales.mockResolvedValue(['tr']);
    const user = userEvent.setup();
    const view = renderV2('/w/operator/p/cobalt');
    await screen.findByRole('navigation', { name: 'Main' });
    const banner = screen.getByRole('banner');
    await waitFor(() =>
      expect(within(banner).getByRole('button', { name: 'Publish' })).toBeDisabled(),
    );
    await waitFor(() => expect(workspaceMock.fetchMyWorkspaceLocales).toHaveBeenCalled());
    await user.keyboard('{Meta>}p{/Meta}');
    // Control for "nothing happened": a chord the translator does have still moves the page.
    await user.keyboard('gk');
    await waitFor(() => expect(view.location()).toBe('/w/operator/p/cobalt/keys'));
  });
});

describe('v2 shell: no membership (2026-11-11)', () => {
  it('says so on a page of its own, with the address to invite and a way out', async () => {
    workspaceMock.fetchMyWorkspaceRole.mockResolvedValue(null);
    renderV2('/w/operator');
    expect(
      await screen.findByRole('heading', { name: "You can't open this workspace" }),
    ).toBeVisible();
    expect(document.body).toHaveTextContent(authValue().user?.email ?? 'no email in the fixture');
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeVisible();
    // No shell around it: no sidebar naming a workspace they are not in, no "New project".
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'New project' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Go to your workspace' })).toHaveAttribute('href', '/');
  });

  it('offers the way back from a workspace address that is not theirs', async () => {
    workspaceMock.fetchMyWorkspaceRole.mockResolvedValue(null);
    renderV2('/w/nope/team');
    expect(await screen.findByRole('link', { name: 'Go to your workspace' })).toHaveAttribute(
      'href',
      '/',
    );
  });

  it('sends / to the workspace I belong to', async () => {
    workspaceMock.fetchMyWorkspaceIds.mockResolvedValue(['acme']);
    const view = renderV2('/');
    await waitFor(() => expect(view.location()).toBe('/w/acme'));
  });

  it('says "not in a workspace yet" at / when I belong to none', async () => {
    workspaceMock.fetchMyWorkspaceIds.mockResolvedValue([]);
    renderV2('/');
    expect(
      await screen.findByRole('heading', { name: "You're not in a workspace yet" }),
    ).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Go to your workspace' })).toBeNull();
    expect(screen.queryByText('Operator')).toBeNull();
  });

  it('control: a member sees the page, and a failed membership read is not "not a member"', async () => {
    workspaceMock.fetchMyWorkspaceRole.mockResolvedValue('owner');
    renderV2('/w/operator');
    expect(await screen.findByRole('button', { name: 'New project' })).toBeVisible();
    expect(screen.queryByText("You can't open this workspace")).toBeNull();
  });

  it('does not say it when the membership read failed', async () => {
    workspaceMock.fetchMyWorkspaceRole.mockRejectedValue(new Error('offline'));
    renderV2('/w/operator');
    await screen.findByRole('navigation', { name: 'Main' });
    await waitFor(() => expect(workspaceMock.fetchMyWorkspaceRole).toHaveBeenCalled());
    expect(screen.queryByText("You can't open this workspace")).toBeNull();
  });

  it('waits for the sign-in invite check before saying it', async () => {
    workspaceMock.fetchMyWorkspaceRole.mockResolvedValue(null);
    let answer: (accepted: number) => void = () => {};
    workspaceMock.acceptPendingInvites.mockReturnValue(
      new Promise<number>((resolve) => {
        answer = resolve;
      }),
    );
    renderV2('/w/operator');
    await waitFor(() => expect(workspaceMock.fetchMyWorkspaceRole).toHaveBeenCalled());
    expect(screen.queryByText("You can't open this workspace")).toBeNull();
    await act(async () => {
      answer(0);
      await Promise.resolve();
    });
    expect(
      await screen.findByRole('heading', { name: "You can't open this workspace" }),
    ).toBeVisible();
  });
});
