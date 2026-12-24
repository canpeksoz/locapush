import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCEPTED_EXTENSIONS } from '@/routes/import/read-file';
import { onboardingVisible, startingStep, stepsDone } from '@/v2/pages/OnboardingSteps';
import { snippetFiles } from '@/v2/pages/Onboarding';
import { resetAcceptInvites } from '@/v2/shell/accept-invites';
import { expectNoAxeViolations, THEMES } from '../ui/helpers';
import { LOOP, COBALT, projectDoc, renderV2 } from './harness';
import { projectsMock, resetLibMocks, telemetryMock } from './lib-mocks';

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
vi.mock('@/v2/pages/overview/OverviewPage', () => ({ default: () => <p>OverviewStub</p> }));
vi.mock('@/v2/pages/releases/ReleasesPage', () => ({ default: () => <p>ReleasesStub</p> }));

beforeEach(() => {
  resetLibMocks();
  resetAcceptInvites();
  window.localStorage.clear();
});

describe('onboarding progress', () => {
  it('derives four steps from the project and stores only Install SDK', () => {
    expect(stepsDone(LOOP.project)).toEqual([true, false, false, false, false]);
    expect(
      stepsDone(projectDoc({ publishedVersion: 0, onboarding: { step: 5, done: false } })),
    ).toEqual([true, true, true, true, false]);
    expect(stepsDone(COBALT.project)).toEqual([true, true, true, true, true]);
  });

  it('hides the checklist once everything is done or the wizard is marked done', () => {
    expect(onboardingVisible(LOOP.project)).toBe(true);
    expect(onboardingVisible(COBALT.project)).toBe(false);
    expect(onboardingVisible({ ...LOOP.project, onboarding: { step: 2, done: true } })).toBe(false);
  });

  it('opens on the stored step, else the first open one, clamped', () => {
    expect(startingStep(LOOP.project)).toBe(2);
    expect(startingStep({ ...LOOP.project, onboarding: { step: 4, done: false } })).toBe(4);
    expect(startingStep({ ...LOOP.project, onboarding: { step: 99, done: false } })).toBe(5);
    expect(startingStep({ ...LOOP.project, onboarding: { step: -3, done: false } })).toBe(1);
  });

  it('splits the SDK snippet into pubspec.yaml and main.dart with the real project id', () => {
    const [pubspec, main] = snippetFiles('loop', 'en');
    expect(pubspec?.name).toBe('pubspec.yaml');
    expect(pubspec?.code).toContain('dependencies:');
    expect(main?.name).toBe('main.dart');
    expect(main?.code).toContain("projectId: 'loop'");
    expect(main?.code).not.toContain('dependencies:');
  });
});

describe('onboarding wizard', () => {
  for (const theme of THEMES) {
    it(`renders the five steps on the first open one (${theme})`, async () => {
      const view = renderV2('/onboarding/loop', { theme });
      expect(
        await screen.findByRole('heading', { level: 1, name: 'Pick your languages' }),
      ).toBeInTheDocument();
      expect(screen.getByText('Step 2 of 5')).toBeInTheDocument();
      const current = screen.getByRole('button', { current: 'step' });
      expect(current).toHaveTextContent('Languages');
      await expectNoAxeViolations(view.container);
    });
  }

  it('Continue saves the furthest step and reports the step completed', async () => {
    const user = userEvent.setup();
    renderV2('/onboarding/loop');
    await screen.findByRole('heading', { level: 1, name: 'Pick your languages' });
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Add your strings' }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(projectsMock.updateProjectOnboarding).toHaveBeenCalledWith({}, 'loop', {
        step: 3,
        done: false,
      }),
    );
    expect(telemetryMock.trackOnboardingStep).toHaveBeenCalledWith({
      projectId: 'loop',
      step: 2,
      done: false,
    });
    // Going back never rewinds the saved step.
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Pick your languages' }),
    ).toBeInTheDocument();
    expect(projectsMock.updateProjectOnboarding).toHaveBeenCalledTimes(1);
  });

  it('shows the SDK snippet with the project id on step 4', async () => {
    projectsMock.fetchProject.mockResolvedValue({
      ...LOOP.project,
      onboarding: { step: 4, done: false },
    });
    renderV2('/onboarding/loop');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Install the Flutter SDK' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'pubspec.yaml' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'main.dart' })).toBeInTheDocument();
  });

  it('the last step marks onboarding done and goes to Releases', async () => {
    const user = userEvent.setup();
    projectsMock.fetchProject.mockResolvedValue({
      ...LOOP.project,
      onboarding: { step: 5, done: false },
    });
    const view = renderV2('/onboarding/loop');
    await user.click(await screen.findByRole('button', { name: 'Review and publish' }));
    await waitFor(() => expect(view.location()).toBe('/w/operator/p/loop/releases'));
    expect(projectsMock.updateProjectOnboarding).toHaveBeenCalledWith({}, 'loop', {
      step: 5,
      done: true,
    });
    expect(telemetryMock.trackOnboardingStep).toHaveBeenCalledWith({
      projectId: 'loop',
      step: 5,
      done: true,
    });
  });

  it('Skip for now saves where you are and goes to the overview', async () => {
    const user = userEvent.setup();
    const view = renderV2('/onboarding/loop');
    await user.click(await screen.findByRole('button', { name: 'Skip for now' }));
    await waitFor(() => expect(view.location()).toBe('/w/operator/p/loop'));
    expect(projectsMock.updateProjectOnboarding).toHaveBeenCalledWith({}, 'loop', {
      step: 2,
      done: false,
    });
  });

  it('says so when saving fails, and lets you keep going', async () => {
    const user = userEvent.setup();
    projectsMock.updateProjectOnboarding.mockRejectedValue(new Error('denied'));
    renderV2('/onboarding/loop');
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't save your progress.");
    expect(screen.getByRole('heading', { level: 1, name: 'Add your strings' })).toBeInTheDocument();
  });
});

describe('the import card on step 3', () => {
  // Production walk, 2026-11-10: the card promised XLIFF, which the importer did not read then.
  it('names only file formats the importer accepts', async () => {
    const user = userEvent.setup();
    renderV2('/onboarding/loop');
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    const card = await screen.findByRole('link', { name: /Import a file/ });
    const named = (card.textContent ?? '')
      .replace('Import a file', '')
      .split(',')
      .map((format) => `.${format.trim().toLowerCase()}`);
    const accepted = ACCEPTED_EXTENSIONS.split(',');
    // Control: the card names formats at all, so the loop below checks something.
    expect(named.length).toBeGreaterThanOrEqual(3);
    for (const extension of named) expect(accepted).toContain(extension);
  });

  // Product ruling 2026-11-17: XLIFF is read now, so the card promises it -- and the promise is
  // checked against the importer, not against this test's say-so.
  it('promises XLIFF now that the importer reads it, and still no format it does not read', async () => {
    const user = userEvent.setup();
    renderV2('/onboarding/loop');
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    const card = await screen.findByRole('link', { name: /Import a file/ });
    const accepted = ACCEPTED_EXTENSIONS.split(',');
    expect(accepted).toContain('.xliff');
    expect(card).toHaveTextContent('XLIFF');
    // Paired control: the design's iOS `.strings` card is not read, and the card does not name it.
    expect(accepted).not.toContain('.strings');
    expect(card.textContent ?? '').not.toMatch(/strings/i);
    // And the control above can see a name when it is there.
    expect(card.textContent ?? '').toMatch(/arb/i);
  });
});

describe('sidebar checklist', () => {
  it('shows on a project still being set up, with progress and a way back in', async () => {
    renderV2('/w/operator/p/loop');
    const checklist = await screen.findByRole('region', { name: 'Setup checklist' });
    expect(checklist).toHaveTextContent('1/5');
    expect(within(checklist).getByRole('link', { name: 'Continue setup' })).toHaveAttribute(
      'href',
      '/onboarding/loop',
    );
  });

  it('does not show on a project that has done everything', async () => {
    renderV2('/w/operator/p/cobalt');
    await screen.findByText('Live v8', {}, { timeout: 3000 }).catch(() => undefined);
    await screen.findByRole('navigation', { name: 'Main' });
    expect(screen.queryByRole('region', { name: 'Setup checklist' })).toBeNull();
  });
});
