/**
 * The bulk translate flow end to end in jsdom: modal -> run (mocked callables and run-document
 * snapshots) -> progress -> result bar -> undo / mark reviewed, plus the sidebar hook.
 */

import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranslationRunDoc } from '@locapush/shared';
import { keysQueryKey } from '@/lib/keys';
import { resetTrackedRuns } from '@/v2/data/translation-runs';
import { expectNoAxeViolations, THEMES } from '../ui/helpers';
import { keysAfterRun, PROJECT_ID, runDoc, SELECTED, SHOWN } from './fixtures';
import { renderFlow, type FlowHarness } from './harness';
import { clearViewport, setViewport } from '../v2-keys/harness';

const runs = vi.hoisted(() => ({
  estimateTranslation: vi.fn(),
  runBulkTranslation: vi.fn(),
  stopTranslationRun: vi.fn(),
  undoTranslationRun: vi.fn(),
  newTranslationRunId: vi.fn(() => 'run-1'),
  subscribeTranslationRun: vi.fn<typeof import('@/lib/translation-runs').subscribeTranslationRun>(),
  subscribeActiveTranslationRuns:
    vi.fn<typeof import('@/lib/translation-runs').subscribeActiveTranslationRuns>(),
}));
const keysLib = vi.hoisted(() => ({
  writeMarkReviewedCounted: vi.fn<typeof import('@/lib/keys').writeMarkReviewedCounted>(),
}));

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, storage: {}, functions: {} }));
vi.mock('@/v2/telemetry', async () => (await import('../v2/lib-mocks')).telemetryMock);
vi.mock('@/lib/translation-runs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/translation-runs')>()),
  ...runs,
}));
vi.mock('@/lib/keys', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/keys')>();
  const { useQuery } = await import('@tanstack/react-query');
  return {
    ...actual,
    writeMarkReviewedCounted: keysLib.writeMarkReviewedCounted,
    // The grid's listener is the harness: the test writes the cache.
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

/** The run-document listener the store opened, so a test can push snapshots through it. */
let pushRun: (doc: TranslationRunDoc | null) => void = () => {};
let pushActive: (runs: { runId: string; run: TranslationRunDoc }[]) => void = () => {};
let resolveRun: (value: unknown) => void = () => {};
let rejectRun: (error: unknown) => void = () => {};

beforeEach(() => {
  resetTrackedRuns();
  for (const fn of Object.values(runs)) fn.mockReset();
  keysLib.writeMarkReviewedCounted.mockReset();
  runs.newTranslationRunId.mockReturnValue('run-1');
  runs.subscribeTranslationRun.mockImplementation((_db, _p, _id, onNext) => {
    pushRun = onNext;
    return () => {};
  });
  const activeListeners = new Set<(runs: { runId: string; run: TranslationRunDoc }[]) => void>();
  pushActive = (list) => {
    for (const listener of activeListeners) listener(list);
  };
  runs.subscribeActiveTranslationRuns.mockImplementation((_db, _p, onNext) => {
    activeListeners.add(onNext);
    return () => {
      activeListeners.delete(onNext);
    };
  });
  runs.runBulkTranslation.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        resolveRun = resolve;
        rejectRun = reject;
      }),
  );
});

afterEach(() => {
  resetTrackedRuns();
});

async function openAndStart(h: FlowHarness) {
  const dialog = await screen.findByRole('dialog', { name: 'Translate 4 keys' });
  await h.user.click(within(dialog).getByRole('button', { name: 'Translate 7 cells' }));
  return dialog;
}

describe('the flow', () => {
  it('starts a run with the defaults, subscribed before the call, and shows progress', async () => {
    const h = renderFlow();
    await openAndStart(h);

    // Subscribed to the client-named run BEFORE the callable was asked.
    expect(runs.subscribeTranslationRun).toHaveBeenCalledWith(
      {},
      PROJECT_ID,
      'run-1',
      expect.any(Function),
    );
    const subscribeOrder = runs.subscribeTranslationRun.mock.invocationCallOrder[0] ?? 0;
    const runOrder = runs.runBulkTranslation.mock.invocationCallOrder[0] ?? 0;
    expect(subscribeOrder).toBeLessThan(runOrder);
    expect(runs.runBulkTranslation).toHaveBeenCalledWith(
      {},
      {
        projectId: PROJECT_ID,
        locales: SHOWN,
        mode: 'missing',
        overwriteReviewed: false,
        keyIds: SELECTED,
        runId: 'run-1',
      },
    );
    expect(h.onOpenChange).toHaveBeenCalledWith(false);

    const progress = await screen.findByRole('dialog', { name: 'Translating 7 cells' });
    expect(within(progress).getByText(/DeepL, then Google/)).toBeInTheDocument();
    expect(within(progress).getByText('0 of 7 done')).toBeInTheDocument();

    act(() => {
      pushRun(
        runDoc({
          done: 4,
          perLocale: {
            tr: { total: 3, done: 2, skipped: 1, failed: 0 },
            es: { total: 3, done: 2, skipped: 0, failed: 0 },
            de: { total: 3, done: 0, skipped: 1, failed: 0 },
          },
        }),
      );
    });
    expect(within(progress).getByText('4 of 7 done')).toBeInTheDocument();
    expect(within(progress).getByText('Turkish ✓ · Spanish … · German')).toBeInTheDocument();
    expect(
      within(progress).getByRole('progressbar', { name: 'Translation progress' }),
    ).toHaveAttribute('aria-valuenow', '57');
  });

  it('done: the result bar says what happened and the cells get their green dot', async () => {
    const h = renderFlow({ withBar: true });
    await openAndStart(h);
    act(() => {
      h.queryClient.setQueryData(keysQueryKey(PROJECT_ID), keysAfterRun());
      pushRun(runDoc({ status: 'done', done: 7 }));
    });

    expect(screen.queryByRole('dialog', { name: /Translating/ })).not.toBeInTheDocument();
    const bar = await screen.findByRole('status', { name: 'Translation result' });
    expect(within(bar).getByTestId('result-line')).toHaveTextContent(
      '7 cells translated · 2 skipped',
    );
    expect(screen.getByTestId('just-translated')).toHaveTextContent('7');
    expect(screen.getByTestId('dot-r4-tr')).toHaveTextContent('yes');
    expect(screen.getByTestId('dot-r2-tr')).toHaveTextContent('no');

    // Pending changes: the count the topbar reads is invalidated when the run settles.
    expect(h.invalidated()).toEqual(
      expect.arrayContaining([
        ['unpublished-count', PROJECT_ID],
        ['project', PROJECT_ID],
      ]),
    );

    // Review them hands Keys the keys the run filled.
    await h.user.click(within(bar).getByRole('button', { name: 'Review them' }));
    expect(h.onReviewThem).toHaveBeenCalledWith(['r1', 'r4', 'r5'], undefined);

    // Needs attention: the plural cells, per key, with a reason.
    await h.user.click(within(bar).getByRole('button', { name: '2 need attention' }));
    const list = await screen.findByRole('dialog', { name: 'Needs attention' });
    expect(within(list).getByText('credits.remaining')).toBeInTheDocument();
    expect(within(list).getByText('Turkish: Plural forms needed')).toBeInTheDocument();
    expect(within(list).getByText('German: Plural forms needed')).toBeInTheDocument();
  });

  it('Keep working closes the dialog, the run goes on, and the bar appears when it ends', async () => {
    const h = renderFlow({ withBar: true });
    await openAndStart(h);
    act(() => {
      pushRun(runDoc({ done: 2 }));
    });
    expect(screen.getByTestId('running-count')).toHaveTextContent('1');
    await h.user.click(screen.getByRole('button', { name: 'Keep working, notify me' }));
    expect(screen.queryByRole('dialog', { name: /Translating/ })).not.toBeInTheDocument();
    expect(runs.stopTranslationRun).not.toHaveBeenCalled();
    expect(screen.queryByRole('status', { name: 'Translation result' })).not.toBeInTheDocument();

    act(() => {
      pushRun(runDoc({ status: 'done', done: 7 }));
    });
    expect(await screen.findByRole('status', { name: 'Translation result' })).toBeInTheDocument();
    expect(screen.getByTestId('running-count')).toHaveTextContent('0');
    // Notify me: the toast says it finished, because the dialog was closed.
    expect(await screen.findByText('Translation finished')).toBeInTheDocument();
  });

  it('Stop calls the server and the stopped run reports what it did', async () => {
    const h = renderFlow({ withBar: true });
    await openAndStart(h);
    act(() => {
      pushRun(runDoc({ done: 3 }));
    });
    runs.stopTranslationRun.mockResolvedValue({ stopped: true, status: 'stopped', cancelled: 4 });
    await h.user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(runs.stopTranslationRun).toHaveBeenCalledWith({}, PROJECT_ID, 'run-1');
    expect(screen.getByRole('button', { name: 'Stopping…' })).toBeDisabled();
    act(() => {
      pushRun(runDoc({ status: 'stopped', done: 3, cancelled: 4 }));
    });
    const bar = await screen.findByRole('status', { name: 'Translation result' });
    expect(within(bar).getByTestId('result-line')).toHaveTextContent(
      'Stopped · 3 cells translated · 2 skipped',
    );
  });

  it('a refused start says why, in human words, and leaves no run behind', async () => {
    const h = renderFlow({ withBar: true });
    await openAndStart(h);
    act(() => {
      rejectRun({ code: 'functions/failed-precondition', details: { reason: 'no-engine' } });
    });
    expect(
      await screen.findByText(
        'No translation engine is connected for this project, so nothing can be translated yet.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: /Translating/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('running-count')).toHaveTextContent('0');
  });

  it('a call that times out after the run exists is not a failure', async () => {
    const h = renderFlow({ withBar: true });
    await openAndStart(h);
    act(() => {
      pushRun(runDoc({ done: 1 }));
      rejectRun({ code: 'functions/deadline-exceeded' });
    });
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Translating 7 cells' })).toBeInTheDocument();
    });
    act(() => {
      pushRun(runDoc({ status: 'done', done: 7 }));
    });
    expect(await screen.findByRole('status', { name: 'Translation result' })).toBeInTheDocument();
  });

  it('counts runs other people started for the badge', () => {
    renderFlow({ open: false, withBar: true });
    expect(screen.getByTestId('running-count')).toHaveTextContent('0');
    act(() => {
      pushActive([
        { runId: 'a', run: runDoc() },
        { runId: 'b', run: runDoc() },
      ]);
    });
    expect(screen.getByTestId('running-count')).toHaveTextContent('2');
  });
});

describe('the result bar actions', () => {
  async function finishedRun(h: FlowHarness) {
    await openAndStart(h);
    act(() => {
      h.queryClient.setQueryData(keysQueryKey(PROJECT_ID), keysAfterRun());
      pushRun(runDoc({ status: 'done', done: 7 }));
      resolveRun({ runId: 'run-1', status: 'done', total: 9, done: 7, skipped: 2, failed: 0 });
    });
    return screen.findByRole('status', { name: 'Translation result' });
  }

  it('Undo restores and says how many', async () => {
    const h = renderFlow({ withBar: true });
    const bar = await finishedRun(h);
    runs.undoTranslationRun.mockResolvedValue({ restored: 7, kept: 0 });
    await h.user.click(within(bar).getByRole('button', { name: 'Undo' }));
    expect(runs.undoTranslationRun).toHaveBeenCalledWith({}, PROJECT_ID, 'run-1');
    expect(await screen.findByText('Translation undone')).toBeInTheDocument();
    expect(screen.getByText('7 cells restored')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Translation result' })).not.toBeInTheDocument();
  });

  it.each([
    ['undo-window-expired', 'Undo is only available for 10 minutes after a translation.'],
    ['published-since', 'These translations were published since, so they can’t be undone here.'],
    ['already-undone', 'This translation was already undone.'],
    ['run-in-progress', 'The translation is still running. Stop it first, then undo.'],
    ['no-engine', 'No translation engine is connected for this project.'],
  ])('Undo refused (%s) shows a toast and keeps the bar', async (reason, message) => {
    const h = renderFlow({ withBar: true });
    const bar = await finishedRun(h);
    runs.undoTranslationRun.mockRejectedValue({
      code: 'functions/failed-precondition',
      message: 'server words',
      details: { reason },
    });
    await h.user.click(within(bar).getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText('server words')).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Translation result' })).toBeInTheDocument();
  });

  it('Mark all reviewed reviews exactly the translated cells, locale by locale', async () => {
    const h = renderFlow({ withBar: true });
    const bar = await finishedRun(h);
    // Each locale's write reports every key it was handed as one reviewed cell, so the counts below
    // (3, 2, 2) are the cells, carried from the write to the event.
    keysLib.writeMarkReviewedCounted.mockImplementation((_db, input) =>
      Promise.resolve({ keys: input.keys.length, cells: input.keys.length }),
    );
    const { telemetryMock } = await import('../v2/lib-mocks');
    telemetryMock.trackKeysReviewed.mockClear();
    await h.user.click(within(bar).getByRole('button', { name: 'Mark all reviewed' }));
    await screen.findByText('7 cells marked reviewed');
    // The "% reviewed" metric (M7 fixes #2): one event per locale written, counting the cells it
    // reviewed (ruling 2026-11-09 #2b).
    expect(telemetryMock.trackKeysReviewed.mock.calls.map((call): unknown => call[0])).toEqual(
      expect.arrayContaining([
        { projectId: PROJECT_ID, count: 3, locale: 'es' },
        { projectId: PROJECT_ID, count: 2, locale: 'de' },
        { projectId: PROJECT_ID, count: 2, locale: 'tr' },
      ]),
    );
    expect(telemetryMock.trackKeysReviewed).toHaveBeenCalledTimes(3);
    const calls = keysLib.writeMarkReviewedCounted.mock.calls.map(([, input]) => ({
      locales: input.locales,
      keys: input.keys.map((key) => key.id).sort(),
    }));
    expect(calls).toEqual(
      expect.arrayContaining([
        { locales: ['es'], keys: ['r1', 'r4', 'r5'] },
        { locales: ['de'], keys: ['r1', 'r4'] },
        { locales: ['tr'], keys: ['r4', 'r5'] },
      ]),
    );
    expect(calls).toHaveLength(3);
  });

  it('navigation after the result was seen clears the dots and the bar', async () => {
    const h = renderFlow({ withBar: true });
    await finishedRun(h);
    expect(screen.getByTestId('just-translated')).toHaveTextContent('7');
    await h.user.click(screen.getByRole('link', { name: 'Go elsewhere' }));
    expect(screen.getByTestId('just-translated')).toHaveTextContent('0');
    expect(screen.queryByRole('status', { name: 'Translation result' })).not.toBeInTheDocument();
  });

  it.each(THEMES)('result bar and progress have no axe violations (%s)', async (theme) => {
    const h = renderFlow({ withBar: true, theme });
    await openAndStart(h);
    act(() => {
      pushRun(runDoc({ done: 2 }));
    });
    await expectNoAxeViolations(screen.getByRole('dialog', { name: 'Translating 7 cells' }));
    act(() => {
      h.queryClient.setQueryData(keysQueryKey(PROJECT_ID), keysAfterRun());
      pushRun(runDoc({ status: 'done', done: 7 }));
    });
    const bar = await screen.findByRole('status', { name: 'Translation result' });
    expect(bar.closest('[data-ui="v2"]')).toHaveAttribute('data-theme', theme);
    await expectNoAxeViolations(bar);
  });
});

describe('item 7: under 1024px the modal and the progress are bottom sheets', () => {
  afterEach(() => {
    clearViewport();
  });

  it('at 390: same content docked to the bottom, Esc closes, axe clean', async () => {
    setViewport(390);
    const h = renderFlow();
    const dialog = await screen.findByRole('dialog', { name: 'Translate 4 keys' });
    expect(dialog).toHaveAttribute('data-layout', 'bottom-sheet');
    expect(dialog.className).toContain('bottom-0');
    expect(dialog.className).not.toContain('top-[72px]');
    // The same tree: the defaults and the footer's action are all there.
    expect(within(dialog).getByRole('radio', { name: /Only missing cells/ })).toBeChecked();
    expect(within(dialog).getByText('You can undo for 10 minutes.')).toBeInTheDocument();
    await expectNoAxeViolations(document.body);
    // Focus is inside the sheet (Radix's trap), and Escape closes it.
    expect(dialog.contains(document.activeElement)).toBe(true);
    await h.user.keyboard('{Escape}');
    expect(h.onOpenChange).toHaveBeenCalledWith(false);
  });

  it('at 390 the progress dialog is a bottom sheet too', async () => {
    setViewport(390);
    const h = renderFlow();
    await openAndStart(h);
    const progress = await screen.findByRole('dialog', { name: 'Translating 7 cells' });
    expect(progress).toHaveAttribute('data-layout', 'bottom-sheet');
    expect(within(progress).getByRole('button', { name: 'Keep working, notify me' })).toBeVisible();
  });

  it('at 1440 both stay centred dialogs (control)', async () => {
    setViewport(1440);
    const h = renderFlow();
    const dialog = await openAndStart(h);
    expect(dialog).toHaveAttribute('data-layout', 'dialog');
    expect(dialog.className).toContain('top-[72px]');
    const progress = await screen.findByRole('dialog', { name: 'Translating 7 cells' });
    expect(progress).toHaveAttribute('data-layout', 'dialog');
  });
});
