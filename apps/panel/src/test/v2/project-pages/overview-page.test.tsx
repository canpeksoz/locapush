import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UiRoot } from '@/ui';
import OverviewPage, { OVERVIEW_LOCALE_ROWS } from '@/v2/pages/overview/OverviewPage';
import { expectNoAxeViolations, THEMES } from '../../ui/helpers';
import {
  PROJECT_ID,
  forbiddenIn,
  makeKey,
  makeProject,
  query,
  release,
  renderPage,
} from './harness';

const state = vi.hoisted((): { project: unknown; keys: unknown } => ({
  project: undefined,
  keys: undefined,
}));

vi.mock('@/v2/data/project', () => ({
  useProjectId: () => 'p1',
  useWorkspaceId: () => 'operator',
  useProjectDoc: () => state.project,
  useProjectKeys: () => state.keys,
}));
vi.mock('@/v2/data/releases', () => ({
  useReleaseHistory: () => ({ data: [release(3)], error: null }),
}));
vi.mock('@/v2/telemetry', async () => (await import('../lib-mocks')).telemetryMock);

const { telemetryMock } = await import('../lib-mocks');

const PATH = `/w/operator/p/${PROJECT_ID}`;
const PATTERN = '/w/:ws/p/:project';

describe('OverviewPage', () => {
  beforeEach(() => {
    state.project = query(makeProject({ mtProviderChain: ['google', 'claude'] }));
    state.keys = query([
      makeKey('a', { en: 'A', tr: 'A-tr', de: '' }, { dirty: true }),
      makeKey(
        'b',
        { en: 'B', tr: 'B-tr', de: 'B-de' },
        {
          status: { en: 'source', tr: 'reviewed', de: 'machine' },
        },
      ),
      makeKey('c', { en: '{n} items', tr: '', de: '' }, { type: 'plural' }),
    ]);
  });

  for (const theme of THEMES) {
    it(`renders in ${theme} with no axe violations`, async () => {
      renderPage(<OverviewPage />, { path: PATH, pattern: PATTERN, theme });
      expect(screen.getByLabelText('Project summary')).toBeInTheDocument();
      expect(forbiddenIn(document.body)).toEqual([]);
      await expectNoAxeViolations(document.body);
    });
  }

  it('computes the KPI row from the keys', () => {
    renderPage(<OverviewPage />, { path: PATH, pattern: PATTERN });
    const kpis = screen.getByLabelText('Project summary');
    // 6 target cells: tr a,b ; de b shipped = 3 of 6.
    expect(kpis).toHaveTextContent('Translated50%');
    expect(kpis).toHaveTextContent('Reviewed16%');
    expect(kpis).toHaveTextContent('Not published1');
    expect(kpis).toHaveTextContent('Live versionv3');
    expect(kpis).toHaveTextContent('Needs you3');
  });

  it('leaves a deprecated key out of every progress number, but not out of Not published (item 3)', () => {
    const live = state.keys;
    state.keys = query([
      ...((live as { data: unknown[] }).data as ReturnType<typeof makeKey>[]),
      // Fully translated and dirty: it would raise Translated and Not published if counted.
      makeKey(
        'old',
        { en: 'Old', tr: 'Eski', de: 'Alt' },
        { deprecated: true, dirty: true, status: { en: 'source', tr: 'reviewed', de: 'reviewed' } },
      ),
    ]);
    renderPage(<OverviewPage />, { path: PATH, pattern: PATTERN });
    const kpis = screen.getByLabelText('Project summary');
    // The same numbers as the three live keys alone (the KPI test above)...
    expect(kpis).toHaveTextContent('Translated50%');
    expect(kpis).toHaveTextContent('Reviewed16%');
    expect(kpis).toHaveTextContent('Needs you3');
    // ...except Not published: a publish still carries the deprecated key.
    expect(kpis).toHaveTextContent('Not published2');
  });

  it('lists languages least translated first, and says what is not wired in plain words', () => {
    renderPage(<OverviewPage />, { path: PATH, pattern: PATTERN });
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('German');
    expect(screen.getByRole('link', { name: 'Review and publish' })).toHaveAttribute(
      'href',
      '/w/operator/p/p1/releases?review=1',
    );
    expect(
      screen.getByText(/Claude isn't connected, so plural strings stay in English/),
    ).toBeInTheDocument();
  });

  it('records review coverage once, with the counts the KPI row shows (M7 fixes #2)', () => {
    telemetryMock.trackReviewCoverage.mockClear();
    const tree = () => (
      <UiRoot theme="light">
        <MemoryRouter initialEntries={[PATH]}>
          <Routes>
            <Route path={PATTERN} element={<OverviewPage />} />
          </Routes>
        </MemoryRouter>
      </UiRoot>
    );
    const view = render(tree());
    expect(screen.getByLabelText('Project summary')).toHaveTextContent('Reviewed16%');
    expect(telemetryMock.trackReviewCoverage).toHaveBeenCalledTimes(1);
    expect(telemetryMock.trackReviewCoverage).toHaveBeenCalledWith({
      projectId: 'p1',
      reviewedCells: 1,
      totalCells: 6,
    });
    // A live key update re-renders the page (the KPI row moves: the control that it did); it is
    // not a second snapshot.
    state.keys = query([makeKey('a', { en: 'A', tr: 'x', de: 'y' })]);
    view.rerender(tree());
    expect(screen.getByLabelText('Project summary')).toHaveTextContent('Translated100%');
    expect(telemetryMock.trackReviewCoverage).toHaveBeenCalledTimes(1);
  });

  it('records no coverage while the keys are still loading (paired with the test above)', () => {
    telemetryMock.trackReviewCoverage.mockClear();
    state.keys = query(undefined);
    renderPage(<OverviewPage />, { path: PATH, pattern: PATTERN });
    expect(screen.getByText("Counting this project's strings")).toBeInTheDocument();
    expect(screen.queryByLabelText('Project summary')).toBeNull();
    expect(telemetryMock.trackReviewCoverage).not.toHaveBeenCalled();
  });

  // A project URL whose project does not exist used to say "Check your connection".
  it('says a missing project was not found, with the way back to Home', () => {
    // What the rules answer for a project that does not exist or is not yours.
    state.project = query(
      undefined,
      Object.assign(new Error('denied'), { code: 'permission-denied' }),
    );
    state.keys = query(
      undefined,
      Object.assign(new Error('denied'), { code: 'permission-denied' }),
    );
    renderPage(<OverviewPage />, { path: PATH, pattern: PATTERN });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Project not found');
    expect(alert).toHaveTextContent("This project doesn't exist, or you don't have access to it.");
    expect(alert).not.toHaveTextContent('Check your connection');
    expect(within(alert).getByRole('link', { name: 'Back to Home' })).toHaveAttribute(
      'href',
      '/w/operator',
    );
  });

  it('keeps "Check your connection" for a real load failure (control)', () => {
    state.project = query(undefined, Object.assign(new Error('offline'), { code: 'unavailable' }));
    renderPage(<OverviewPage />, { path: PATH, pattern: PATTERN });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('This project could not be opened');
    expect(alert).toHaveTextContent('Check your connection and reload the page.');
    expect(within(alert).queryByRole('link', { name: 'Back to Home' })).toBeNull();
  });

  // "Languages 3" sat next to "across 2 languages" on the same page.
  it('counts target languages only in the Ready to publish card, like the KPI row', () => {
    renderPage(<OverviewPage />, { path: PATH, pattern: PATTERN });
    expect(screen.getByLabelText('Project summary')).toHaveTextContent('across 2 languages');
    const languages = screen.getByText('Languages', { selector: 'dt' }).parentElement;
    expect(languages).toHaveTextContent('Languages2');
  });

  it('says why there is nothing to publish', () => {
    state.keys = query([makeKey('a', { en: 'A', tr: 'x', de: 'y' })]);
    renderPage(<OverviewPage />, { path: PATH, pattern: PATTERN });
    expect(screen.getByText(/No changes since v3/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Review and publish' })).not.toBeInTheDocument();
  });

  it('expands the language list from the keyboard', async () => {
    const user = userEvent.setup();
    const locales = Array.from({ length: OVERVIEW_LOCALE_ROWS + 2 }, (_, i) => `x${String(i)}`);
    state.project = query(makeProject({ locales }));
    state.keys = query([makeKey('a', { en: 'A' })]);
    renderPage(<OverviewPage />, { path: PATH, pattern: PATTERN });
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(
      OVERVIEW_LOCALE_ROWS + 1,
    );
    screen.getByRole('button', { name: `Show all ${String(locales.length)} languages` }).focus();
    await user.keyboard('{Enter}');
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(locales.length + 1);
  });
});
