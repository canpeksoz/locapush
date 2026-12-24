/**
 * The modal on its own: counts per mode, the checkbox gate, the estimate for All / Pick, the engine
 * override, ⌘↵, the frozen quote, both themes and axe.
 */

import { act, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EstimateTranslationResult } from '@locapush/shared';
import { keysQueryKey } from '@/lib/keys';
import { resetTrackedRuns } from '@/v2/data/translation-runs';
import { expectNoAxeViolations, THEMES } from '../ui/helpers';
import { designKeys, keysAfterRun, PROJECT_ID, SELECTED } from './fixtures';
import { renderFlow } from './harness';

const runs = vi.hoisted(() => ({
  estimateTranslation: vi.fn(),
  runBulkTranslation: vi.fn(),
  newTranslationRunId: vi.fn(() => 'run-1'),
  subscribeTranslationRun: vi.fn(() => () => {}),
  subscribeActiveTranslationRuns: vi.fn(() => () => {}),
}));

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, storage: {}, functions: {} }));
vi.mock('@/lib/translation-runs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/translation-runs')>()),
  ...runs,
}));
vi.mock('@/lib/keys', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/keys')>();
  const { useQuery } = await import('@tanstack/react-query');
  return {
    ...actual,
    useKeys: (_db: unknown, projectId: string) =>
      useQuery({
        queryKey: actual.keysQueryKey(projectId),
        queryFn: () => Promise.resolve([]),
        staleTime: Number.POSITIVE_INFINITY,
      }),
  };
});
vi.mock('@/lib/projects', async (importOriginal) => {
  const { projectFixture } = await import('./fixtures');
  return {
    ...(await importOriginal<typeof import('@/lib/projects')>()),
    fetchProject: vi.fn(() => Promise.resolve(projectFixture())),
  };
});

function estimate(overrides: Partial<EstimateTranslationResult> = {}): EstimateTranslationResult {
  return {
    locales: [],
    cells: 120,
    characters: 4_560,
    skippedPlural: 0,
    pluralKeys: 1,
    reviewedCells: 0,
    perLocale: {},
    byMode: { missing: 120, missingAndAuto: 150, everything: 170, everythingReviewed: 20 },
    ...overrides,
  };
}

beforeEach(() => {
  resetTrackedRuns();
  runs.estimateTranslation.mockReset();
  runs.runBulkTranslation.mockReset();
  runs.runBulkTranslation.mockReturnValue(new Promise(() => {}));
});

async function modal() {
  return screen.findByRole('dialog', { name: 'Translate 4 keys' });
}

function count(id: string) {
  return screen.getByTestId(`mode-count-${id}`);
}

describe('defaults and counts', () => {
  it('opens on Shown now, Only missing cells, project order, counted from the loaded rows', async () => {
    renderFlow();
    const dialog = await modal();
    expect(
      within(dialog).getByText('From English. Nothing is published until you say so.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: 'Shown now · 3' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(within(dialog).getByRole('list', { name: 'Shown languages' })).toHaveTextContent(
      'trTurkishesSpanishdeGerman',
    );
    expect(within(dialog).getByRole('radio', { name: /Only missing cells/ })).toBeChecked();
    expect(count('missing')).toHaveTextContent('7 cells');
    expect(count('missingAndAuto')).toHaveTextContent('8 cells');
    expect(count('everything')).toHaveTextContent('9 cells');
    expect(
      within(dialog).getByText('Replaces 1 translation a person approved.'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('translate-summary')).toHaveTextContent('7 cells · about');
    expect(within(dialog).getByRole('button', { name: /Engine for this run/ })).toHaveTextContent(
      'DeepL, then Google',
    );
    expect(within(dialog).getByText('You can undo for 10 minutes.')).toBeInTheDocument();
    // The estimate callable is for All / Pick only.
    expect(runs.estimateTranslation).not.toHaveBeenCalled();
  });

  it('warns about plural cells and links to Claude, and the count moves with the mode', async () => {
    const h = renderFlow();
    const dialog = await modal();
    const warning = within(dialog).getByRole('status');
    expect(warning).toHaveTextContent(
      '2 cells need plural forms and only Claude can do those. They’ll be skipped and stay marked for you.',
    );
    expect(within(warning).getByRole('link', { name: 'Connect Claude' })).toHaveAttribute(
      'href',
      `/w/operator/p/${PROJECT_ID}/settings`,
    );
    await h.user.click(
      within(dialog).getByRole('radio', { name: /Missing, auto translated and source changed/ }),
    );
    expect(within(dialog).getByRole('button', { name: 'Translate 8 cells' })).toBeEnabled();
    expect(within(dialog).getByRole('status')).toHaveTextContent('3 cells need plural forms');
  });

  it('choosing a connected Claude for the run sends the plural cells; nothing is skipped', async () => {
    const h = renderFlow({ credentialState: () => 'configured' });
    const dialog = await modal();
    // The project's own order (DeepL, then Google) cannot write plurals, configured or not.
    expect(count('missing')).toHaveTextContent('7 cells');
    await h.user.click(within(dialog).getByRole('button', { name: /Engine for this run/ }));
    await h.user.click(
      within(await screen.findByRole('listbox')).getByRole('option', { name: /^Claude/ }),
    );
    expect(count('missing')).toHaveTextContent('9 cells');
    expect(within(dialog).queryByRole('status')).not.toBeInTheDocument();
  });

  it('Everything, including reviewed, keeps Translate disabled until the checkbox is ticked', async () => {
    const h = renderFlow();
    const dialog = await modal();
    await h.user.click(
      within(dialog).getByRole('radio', { name: /Everything, including reviewed/ }),
    );
    const button = within(dialog).getByRole('button', { name: 'Translate 9 cells' });
    expect(button).toBeDisabled();
    // ⌘↵ is gated the same way.
    await h.user.keyboard('{Meta>}{Enter}{/Meta}');
    expect(runs.runBulkTranslation).not.toHaveBeenCalled();
    await h.user.click(
      within(dialog).getByRole('checkbox', {
        name: 'I understand 1 reviewed translation will be replaced.',
      }),
    );
    expect(button).toBeEnabled();
    await h.user.click(button);
    expect(runs.runBulkTranslation).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ mode: 'everything', overwriteReviewed: true }),
    );
  });

  it('names the three modes with their descriptions', async () => {
    renderFlow();
    const dialog = await modal();
    expect(within(dialog).getByRole('radio', { name: /^Only missing cells/ })).toBeInTheDocument();
    expect(
      within(dialog).getByRole('radio', {
        name: /^Missing, auto translated and source changed/,
      }),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('Fills the blanks. Existing text stays.')).toBeInTheDocument();
    expect(
      within(dialog).getByText('Reviewed text with unchanged source stays.'),
    ).toBeInTheDocument();
  });

  it('source changed cells count in the second mode only, even ones a person had reviewed', async () => {
    // Item 2 (2026-11-05): mode 1 never touches a source-changed cell; mode 2 includes it,
    // whatever its status was before the source moved.
    const keys = designKeys().map((record) => {
      if (record.id === 'r4') {
        // Was empty (counted in mode 1); now source changed.
        return {
          ...record,
          translations: { ...record.translations, tr: 'İstediğin zaman iptal et.' },
          status: { ...record.status, tr: 'outdated' as const },
        };
      }
      if (record.id === 'r5') {
        // Was reviewed (only in Everything); the source moved, so it is source changed now.
        return { ...record, status: { ...record.status, de: 'outdated' as const } };
      }
      return record;
    });
    renderFlow({ keys });
    const dialog = await modal();
    expect(count('missing')).toHaveTextContent('6 cells');
    expect(count('missingAndAuto')).toHaveTextContent('9 cells');
    expect(count('everything')).toHaveTextContent('9 cells');
    expect(
      within(dialog).getByText('Replaces 0 translations a person approved.'),
    ).toBeInTheDocument();
  });

  it('switching modes clears the checkbox', async () => {
    const h = renderFlow();
    const dialog = await modal();
    await h.user.click(within(dialog).getByRole('radio', { name: /Everything/ }));
    await h.user.click(within(dialog).getByRole('checkbox'));
    await h.user.click(within(dialog).getByRole('radio', { name: /Only missing/ }));
    await h.user.click(within(dialog).getByRole('radio', { name: /Everything/ }));
    expect(within(dialog).getByRole('checkbox')).not.toBeChecked();
    expect(within(dialog).getByRole('button', { name: 'Translate 9 cells' })).toBeDisabled();
  });
});

describe('All and Pick ask the server', () => {
  it('All languages updates the counts from estimateTranslation', async () => {
    runs.estimateTranslation.mockResolvedValue(estimate());
    const h = renderFlow();
    const dialog = await modal();
    await h.user.click(within(dialog).getByRole('radio', { name: 'All · 52' }));
    expect(within(dialog).getByText('All 52 languages in this project.')).toBeInTheDocument();
    await waitFor(() => {
      expect(count('missing')).toHaveTextContent('120 cells');
    });
    expect(count('missingAndAuto')).toHaveTextContent('150 cells');
    expect(count('everything')).toHaveTextContent('170 cells');
    expect(screen.getByTestId('translate-summary')).toHaveTextContent(
      '120 cells · about 4.6k characters',
    );
    expect(runs.estimateTranslation).toHaveBeenCalledWith(
      {},
      {
        projectId: PROJECT_ID,
        locales: 'all',
        mode: 'missing',
        overwriteReviewed: false,
        keyIds: SELECTED,
      },
    );
    await h.user.click(within(dialog).getByRole('button', { name: 'Translate 120 cells' }));
    expect(runs.runBulkTranslation).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ locales: 'all', mode: 'missing' }),
    );
  });

  it('shows "Counting cells…" while it waits and offers a retry when it fails', async () => {
    let reject: (error: unknown) => void = () => {};
    runs.estimateTranslation.mockReturnValueOnce(
      new Promise((_resolve, rej) => {
        reject = rej;
      }),
    );
    const h = renderFlow();
    const dialog = await modal();
    await h.user.click(within(dialog).getByRole('radio', { name: 'All · 52' }));
    expect(screen.getByTestId('translate-summary')).toHaveTextContent('Counting cells…');
    expect(within(dialog).getByRole('button', { name: /^Translate/ })).toBeDisabled();
    act(() => {
      reject(new Error('offline'));
    });
    await screen.findByText(/Couldn’t count the cells/);
    runs.estimateTranslation.mockResolvedValue(
      estimate({
        cells: 3,
        byMode: { missing: 3, missingAndAuto: 3, everything: 3, everythingReviewed: 0 },
      }),
    );
    await h.user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(count('missing')).toHaveTextContent('3 cells');
    });
  });

  it('Pick sends exactly the picked languages', async () => {
    runs.estimateTranslation.mockResolvedValue(estimate({ cells: 4 }));
    const h = renderFlow();
    const dialog = await modal();
    await h.user.click(within(dialog).getByRole('radio', { name: 'Pick…' }));
    expect(within(dialog).getByRole('button', { name: /^Translate/ })).toBeDisabled();
    await h.user.click(within(dialog).getByRole('button', { name: /Pick languages/ }));
    await h.user.keyboard('Japanese{Enter}');
    expect(within(dialog).getByRole('list', { name: 'Picked languages' })).toHaveTextContent(
      'jaJapanese',
    );
    await waitFor(() => {
      expect(runs.estimateTranslation).toHaveBeenCalledWith(
        {},
        expect.objectContaining({ locales: ['ja'] }),
      );
    });
    await h.user.click(within(dialog).getByRole('button', { name: 'Remove Japanese' }));
    expect(
      within(dialog).queryByRole('list', { name: 'Picked languages' }),
    ).not.toBeInTheDocument();
  });
});

describe('engine override and the press', () => {
  it('the override is per run: it travels with the request and nothing else', async () => {
    runs.estimateTranslation.mockResolvedValue(estimate());
    const h = renderFlow();
    const dialog = await modal();
    const engine = within(dialog).getByRole('button', { name: /Engine for this run/ });
    await h.user.click(engine);
    const list = await screen.findByRole('listbox');
    // Engines without a key cannot be chosen.
    expect(within(list).getByRole('option', { name: /^DeepL(?!,)/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await h.user.click(within(list).getByRole('option', { name: /^Google/ }));
    expect(engine).toHaveTextContent('Google');
    await h.user.click(within(dialog).getByRole('button', { name: 'Translate 7 cells' }));
    expect(runs.runBulkTranslation).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ engineOverride: 'google' }),
    );
  });

  it('⌘↵ translates, and so does Ctrl+Enter', async () => {
    const h = renderFlow();
    await modal();
    await h.user.keyboard('{Meta>}{Enter}{/Meta}');
    expect(runs.runBulkTranslation).toHaveBeenCalledTimes(1);
  });

  it('Ctrl+Enter translates too', async () => {
    const h = renderFlow();
    await modal();
    await h.user.keyboard('{Control>}{Enter}{/Control}');
    expect(runs.runBulkTranslation).toHaveBeenCalledTimes(1);
  });

  it('the quote is frozen at open: rows landing meanwhile do not move it', async () => {
    const h = renderFlow();
    const dialog = await modal();
    // The query cache notifies on a timer, so give it one before asserting nothing moved.
    await act(async () => {
      h.queryClient.setQueryData(keysQueryKey(PROJECT_ID), keysAfterRun());
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(count('missing')).toHaveTextContent('7 cells');
    expect(within(dialog).getByRole('button', { name: 'Translate 7 cells' })).toBeEnabled();
  });

  it('Cancel closes without starting anything', async () => {
    const h = renderFlow();
    const dialog = await modal();
    await h.user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(h.onOpenChange).toHaveBeenCalledWith(false);
    expect(runs.runBulkTranslation).not.toHaveBeenCalled();
  });
});

describe.each(THEMES)('%s theme', (theme) => {
  it('renders inside the themed v2 root with no axe violations', async () => {
    renderFlow({ theme });
    const dialog = await modal();
    expect(dialog.closest('[data-ui="v2"]')).toHaveAttribute('data-theme', theme);
    await expectNoAxeViolations(dialog);
  });

  it('the reviewed-replacement state has no axe violations either', async () => {
    const h = renderFlow({ theme });
    const dialog = await modal();
    await h.user.click(within(dialog).getByRole('radio', { name: /Everything/ }));
    await expectNoAxeViolations(dialog);
  });
});
