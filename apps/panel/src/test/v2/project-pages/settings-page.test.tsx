import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SettingsPage from '@/v2/pages/settings/SettingsPage';
import { moveEngine } from '@/v2/pages/settings/AutoTranslationSettings';
import { expectNoAxeViolations, THEMES } from '../../ui/helpers';
import {
  PROJECT_ID,
  forbiddenIn,
  makeKey,
  makeProject,
  mutation,
  query,
  renderPage,
} from './harness';

const state = vi.hoisted(
  (): {
    project: unknown;
    keys: unknown;
    save: { save: ReturnType<typeof vi.fn> };
    retranslate: { mutate: ReturnType<typeof vi.fn> };
    order: { mutate: ReturnType<typeof vi.fn> };
    archive: { mutate: ReturnType<typeof vi.fn>; isPending: boolean; error: Error | null };
    canArchive: boolean;
  } => ({
    project: undefined,
    keys: undefined,
    save: undefined as never,
    retranslate: undefined as never,
    order: undefined as never,
    archive: undefined as never,
    canArchive: true,
  }),
);

vi.mock('@/v2/data/project', () => ({
  useProjectId: () => 'p1',
  useWorkspaceId: () => 'operator',
  useProjectDoc: () => state.project,
  useProjectKeys: () => state.keys,
  useSetTargetLocales: () => state.save,
  useAutoRetranslate: () => state.retranslate,
  useEngineOrder: () => state.order,
  useCanArchiveProject: () => ({ allowed: state.canArchive, isPending: false }),
  useSetProjectArchived: () => state.archive,
  describeArchiveError: () => 'The project could not be changed. Reload and try again.',
  // BYO key: the feature is off in this deployment, and the viewer is a manager. The engine cards'
  // own behaviour is in `engine-keys.test.tsx`.
  useEngineKeyStatus: () => ({
    data: {
      engines: {
        deepl: { set: false, suffix: null, verifiedAt: null },
        claude: { set: false, suffix: null, verifiedAt: null },
      },
      available: false,
      canManage: true,
    },
  }),
  useSetEngineKey: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null }),
  useClearEngineKey: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null }),
  describeEngineKeyError: () => 'The key didn’t save. Try again.',
}));

function LocationProbe() {
  return <output data-testid="location">{useLocation().pathname}</output>;
}

const PATTERN = '/w/:ws/p/:project/settings/*';
const at = (section: string) => `/w/operator/p/${PROJECT_ID}/settings/${section}`;
const SECTIONS = ['general', 'languages', 'auto-translation', 'danger-zone'] as const;

describe('SettingsPage', () => {
  beforeEach(() => {
    state.project = query(makeProject({ mtProviderChain: ['deepl', 'google', 'claude'] }));
    state.keys = query([
      makeKey(
        'a',
        { en: 'A', tr: 'A-tr', de: 'A-de' },
        {
          status: { en: 'source', tr: 'reviewed', de: 'machine' },
        },
      ),
      makeKey('b', { en: 'B', tr: 'B-tr', de: '' }),
      makeKey('c', { en: 'C', tr: '', de: '' }, { type: 'plural' }),
    ]);
    state.save = { save: vi.fn(), isPending: false, error: null, outcome: null } as never;
    state.retranslate = mutation();
    state.order = mutation();
    state.archive = mutation();
    state.canArchive = true;
  });

  for (const theme of THEMES) {
    for (const section of SECTIONS) {
      it(`renders ${section} in ${theme} with no axe violations or infra words`, async () => {
        renderPage(<SettingsPage />, { path: at(section), pattern: PATTERN, theme });
        expect(screen.getByRole('navigation', { name: 'Settings' })).toBeInTheDocument();
        expect(screen.getByRole('link', { current: 'page' })).toHaveAttribute('href', at(section));
        expect(forbiddenIn(document.body)).toEqual([]);
        await expectNoAxeViolations(document.body);
      });
    }
  }

  it('opens General at the bare settings path', () => {
    renderPage(<SettingsPage />, {
      path: `/w/operator/p/${PROJECT_ID}/settings`,
      pattern: PATTERN,
    });
    expect(screen.getByRole('heading', { name: 'General' })).toBeInTheDocument();
    // Lane G: the shell's topbar owns the page's one <h1>; a settings section is an <h2>.
    expect(screen.getByRole('heading', { level: 2, name: 'General' })).toBeInTheDocument();
    expect(screen.queryAllByRole('heading', { level: 1 })).toEqual([]);
    expect(screen.getByLabelText('Project ID')).toHaveValue('p1');
  });

  it.each(['danger', 'danger/zone', 'nope'])(
    'an unknown section (%s) lands on General once, not in a redirect loop',
    (section) => {
      renderPage(
        <>
          <SettingsPage />
          <LocationProbe />
        </>,
        { path: at(section), pattern: PATTERN },
      );
      expect(screen.getByRole('heading', { level: 2, name: 'General' })).toBeInTheDocument();
      expect(screen.getByTestId('location').textContent).toBe(at('general'));
    },
  );

  it('counts the languages in the search placeholder grammatically', () => {
    state.project = query(makeProject({ locales: ['tr'] }));
    const one = renderPage(<SettingsPage />, { path: at('languages'), pattern: PATTERN });
    expect(screen.getByLabelText('Search languages')).toHaveAttribute(
      'placeholder',
      'Search 1 language',
    );
    one.unmount();
    // Control: two languages are still plural.
    state.project = query(makeProject({ locales: ['tr', 'de'] }));
    renderPage(<SettingsPage />, { path: at('languages'), pattern: PATTERN });
    expect(screen.getByLabelText('Search languages')).toHaveAttribute(
      'placeholder',
      'Search 2 languages',
    );
  });

  it('removing a language asks first and says how many translations it deletes', async () => {
    const user = userEvent.setup();
    renderPage(<SettingsPage />, { path: at('languages'), pattern: PATTERN });

    await user.click(screen.getByRole('button', { name: 'More actions for Turkish' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Remove language' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove Turkish?' });
    expect(dialog).toHaveTextContent(
      'This permanently deletes 2 translations, 1 of them reviewed.',
    );
    expect(dialog).toHaveTextContent('Apps stop getting this language on the next publish.');
    expect(state.save.save).not.toHaveBeenCalled();

    await user.keyboard('{Escape}');
    expect(state.save.save).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'More actions for Turkish' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Remove language' }));
    const again = await screen.findByRole('dialog', { name: 'Remove Turkish?' });
    await user.click(within(again).getByRole('button', { name: 'Delete 2 translations' }));
    expect(state.save.save).toHaveBeenCalledWith(['de']);
  });

  it('adds a language through the combobox', async () => {
    const user = userEvent.setup();
    renderPage(<SettingsPage />, { path: at('languages'), pattern: PATTERN });
    await user.click(screen.getByRole('button', { name: /Add language/ }));
    await user.keyboard('French');
    await user.keyboard('{Enter}');
    expect(state.save.save).toHaveBeenCalledWith(['tr', 'de', 'fr']);
  });

  it('auto translation: human statuses, reorder and the switch', async () => {
    const user = userEvent.setup();
    renderPage(<SettingsPage />, { path: at('auto-translation'), pattern: PATTERN });
    const engines = screen.getByRole('list', { name: 'Engine order' });
    expect(within(engines).getAllByText('Needs API key')).toHaveLength(2);
    expect(within(engines).getByLabelText('Claude API key')).toBeDisabled();
    expect(screen.getByText(/1 plural string has no engine/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Move Google up' }));
    expect(state.order.mutate).toHaveBeenCalledWith(['google', 'deepl', 'claude']);

    const toggle = screen.getByRole('switch', { name: 'Translate again when the source changes' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    toggle.focus();
    await user.keyboard(' ');
    expect(state.retranslate.mutate).toHaveBeenCalledWith(true);
  });

  it('keeps infrastructure words inside the collapsed Technical details', async () => {
    const user = userEvent.setup();
    renderPage(<SettingsPage />, { path: at('auto-translation'), pattern: PATTERN });
    expect(document.body).not.toHaveTextContent('ANTHROPIC_API_KEY');
    await user.click(screen.getByRole('button', { name: 'Technical details' }));
    expect(document.body).toHaveTextContent('ANTHROPIC_API_KEY');
  });

  it('danger zone: there is no delete button, only archive', () => {
    renderPage(<SettingsPage />, { path: at('danger-zone'), pattern: PATTERN });
    expect(screen.getByRole('heading', { name: 'Danger zone' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete/i })).toBeNull();
    expect(screen.queryByText(/delete project/i)).toBeNull();
    // The paired control: the archive button IS found by the same query shape.
    expect(screen.getByRole('button', { name: 'Archive project' })).toBeInTheDocument();
  });

  it('danger zone: archive waits for the exact project name, then archives', async () => {
    const user = userEvent.setup();
    renderPage(<SettingsPage />, { path: at('danger-zone'), pattern: PATTERN });
    const button = screen.getByRole('button', { name: 'Archive project' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription('Type the project name to continue.');
    const input = screen.getByLabelText(/to confirm/);
    await user.type(input, 'Cobal');
    expect(button).toBeDisabled();
    await user.type(input, 't');
    expect(button).toBeEnabled();
    expect(button).toHaveAccessibleDescription('Apps are not affected.');
    await user.click(button);
    expect(state.archive.mutate).toHaveBeenCalledTimes(1);
    expect(state.archive.mutate.mock.calls[0]?.[0]).toBe(true);
  });

  it('danger zone: archive is reachable by keyboard alone', async () => {
    const user = userEvent.setup();
    renderPage(<SettingsPage />, { path: at('danger-zone'), pattern: PATTERN });
    screen.getByLabelText(/to confirm/).focus();
    await user.keyboard('Cobalt');
    await user.tab();
    expect(screen.getByRole('button', { name: 'Archive project' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(state.archive.mutate.mock.calls[0]?.[0]).toBe(true);
  });

  it('danger zone: a developer sees archive disabled, with the reason', async () => {
    state.canArchive = false;
    const user = userEvent.setup();
    renderPage(<SettingsPage />, { path: at('danger-zone'), pattern: PATTERN });
    const button = screen.getByRole('button', { name: 'Archive project' });
    expect(button).toHaveAccessibleDescription(
      'Only workspace owners and admins can archive a project.',
    );
    expect(screen.getByLabelText(/to confirm/)).toBeDisabled();
    await user.click(button);
    expect(state.archive.mutate).not.toHaveBeenCalled();
  });

  it('danger zone: an archived project offers unarchive, with no confirm', async () => {
    state.project = query(
      makeProject({
        archived: true,
        archivedAt: { seconds: 1_762_300_000, nanoseconds: 0 },
        archivedBy: 'u1',
      }),
    );
    const user = userEvent.setup();
    renderPage(<SettingsPage />, { path: at('danger-zone'), pattern: PATTERN });
    expect(screen.getByRole('heading', { name: 'This project is archived' })).toBeInTheDocument();
    expect(screen.getByText(/Archived on Nov \d+\./)).toBeInTheDocument();
    expect(screen.queryByLabelText(/to confirm/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Unarchive project' }));
    expect(state.archive.mutate).toHaveBeenCalledWith(false);
  });

  it('danger zone: an archived project renders in both themes with no axe violations', async () => {
    state.project = query(makeProject({ archived: true }));
    for (const theme of THEMES) {
      const view = renderPage(<SettingsPage />, {
        path: at('danger-zone'),
        pattern: PATTERN,
        theme,
      });
      expect(forbiddenIn(document.body)).toEqual([]);
      await expectNoAxeViolations(document.body);
      view.unmount();
    }
  });

  it('danger zone: a failed write says so in words', () => {
    state.archive = mutation({ error: new Error('x') });
    renderPage(<SettingsPage />, { path: at('danger-zone'), pattern: PATTERN });
    expect(screen.getByRole('alert')).toHaveTextContent('The project could not be changed.');
  });
});

describe('moveEngine', () => {
  it('moves within bounds and leaves the edges alone', () => {
    expect(moveEngine(['google', 'deepl', 'claude'], 2, -1)).toEqual(['google', 'claude', 'deepl']);
    expect(moveEngine(['google', 'deepl'], 0, -1)).toEqual(['google', 'deepl']);
  });
});
