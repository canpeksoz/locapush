import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SDK_GIT_URL, type ServingReport } from '@locapush/shared';
import { platformDoc } from '@/integration/content';
import { renderSetupPrompt } from '@/integration/render-prompt';
import { integrationValues } from '@/integration/values';
import IntegrationsPage, {
  connectionVerdict,
  servedLanguages,
} from '@/v2/pages/integrations/IntegrationsPage';
import { renderCustomerSetupPrompt } from '@/v2/pages/integrations/setup-prompt';
import { expectNoAxeViolations, THEMES } from '../../ui/helpers';
import { forbiddenIn, PROJECT_ID, makeProject, mutation, query, renderPage } from './harness';

const state = vi.hoisted(
  (): { project: unknown; join: { mutate: ReturnType<typeof vi.fn> }; test: unknown } => ({
    project: undefined,
    join: undefined as never,
    test: undefined,
  }),
);

vi.mock('@/v2/data/project', () => ({
  useProjectId: () => 'p1',
  useWorkspaceId: () => 'operator',
  useProjectDoc: () => state.project,
  useCurrentUser: () => ({ uid: 'u1', email: 'cem@locapush.com' }),
  useJoinWaitlist: () => state.join,
  useConnectionTest: () => state.test,
}));

const PATH = `/w/operator/p/${PROJECT_ID}/integrations`;
const PATTERN = '/w/:ws/p/:project/integrations';

const PUBLISHED: ServingReport = {
  manifestUrl: 'https://example.test/bundles/p1/manifest.json',
  controlOk: true,
  state: 'published',
  problems: [],
  version: 8,
  localeCount: 3,
  sourceLocale: 'en',
};

describe('IntegrationsPage', () => {
  beforeEach(() => {
    state.project = query(makeProject());
    state.join = mutation();
    state.test = mutation();
  });

  for (const theme of THEMES) {
    it(`renders in ${theme} with no axe violations`, async () => {
      renderPage(<IntegrationsPage />, { path: PATH, pattern: PATTERN, theme });
      const platforms = screen.getByRole('list', { name: 'Platforms' });
      expect(within(platforms).getByText('Available')).toBeInTheDocument();
      expect(
        within(platforms).getAllByRole('button', { name: /^Join waitlist for / }),
      ).toHaveLength(2);
      // The Swift package exists: its tile leads to its guide, not to a waitlist.
      expect(within(platforms).getByRole('link', { name: 'Setup guide for iOS' })).toHaveAttribute(
        'href',
        SDK_GIT_URL.replace('.git', '/tree/main/packages/locapush_swift'),
      );
      expect(screen.getByLabelText('Project ID')).toHaveValue('p1');
      expect(forbiddenIn(document.body)).toEqual([]);
      await expectNoAxeViolations(document.body);
    });
  }

  it('writes a waitlist entry for the platform, keyboard only', async () => {
    const user = userEvent.setup();
    renderPage(<IntegrationsPage />, { path: PATH, pattern: PATTERN });
    screen.getByRole('button', { name: 'Join waitlist for React Native / Expo' }).focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', {
      name: 'Join the React Native / Expo waitlist',
    });
    const email = within(dialog).getByLabelText('Email');
    expect(email).toHaveValue('cem@locapush.com');
    await user.clear(email);
    await user.type(email, 'dev@example.com{Enter}');
    expect(state.join.mutate).toHaveBeenCalledWith(
      { email: 'dev@example.com', platform: 'react_native' },
      expect.anything(),
    );
  });

  it('refuses an invalid email', async () => {
    const user = userEvent.setup();
    renderPage(<IntegrationsPage />, { path: PATH, pattern: PATTERN });
    await user.click(screen.getByRole('button', { name: 'Join waitlist for Android' }));
    const dialog = await screen.findByRole('dialog');
    await user.clear(within(dialog).getByLabelText('Email'));
    await user.type(within(dialog).getByLabelText('Email'), 'nope');
    expect(within(dialog).getByRole('button', { name: 'Join waitlist' })).toBeDisabled();
    expect(state.join.mutate).not.toHaveBeenCalled();
  });

  it('shows a pass card after a passing test', () => {
    state.test = mutation({ data: { kind: 'report', report: PUBLISHED } });
    renderPage(<IntegrationsPage />, { path: PATH, pattern: PATTERN });
    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(screen.getByText(/Apps get v8 · English \+ 2 languages/)).toBeInTheDocument();
  });

  it('shows a fail card with a reason in plain words', () => {
    state.test = mutation({
      data: {
        kind: 'report',
        report: {
          ...PUBLISHED,
          problems: [{ kind: 'hash-mismatch', path: 'x', actual: 'a', expected: 'b' }],
        },
      },
    });
    renderPage(<IntegrationsPage />, { path: PATH, pattern: PATTERN });
    expect(screen.getByText('Apps cannot get your strings')).toBeInTheDocument();
    expect(screen.getByText(/does not match the release/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/hash-mismatch/);
  });

  it('runs the connection test on demand', async () => {
    const user = userEvent.setup();
    renderPage(<IntegrationsPage />, { path: PATH, pattern: PATTERN });
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    expect((state.test as { mutate: ReturnType<typeof vi.fn> }).mutate).toHaveBeenCalled();
  });
});

describe('servedLanguages', () => {
  it.each([
    [{ localeCount: 3, sourceLocale: 'en' }, 'English + 2 languages'],
    [{ localeCount: 2, sourceLocale: 'en' }, 'English + 1 language'],
    [{ localeCount: 1, sourceLocale: 'tr' }, 'Turkish'],
    // A report without a source (an old manifest) keeps the plain count: the control.
    [{ localeCount: 3 }, '3 languages'],
    [{ localeCount: 1 }, '1 language'],
  ] as const)('%j reads %s', (fields, expected) => {
    const { sourceLocale: _drop, ...withoutSource } = PUBLISHED;
    expect(servedLanguages({ ...withoutSource, ...fields })).toBe(expected);
  });
});

describe('connectionVerdict', () => {
  it('is not a pass when the control is broken', () => {
    expect(
      connectionVerdict({ kind: 'report', report: { ...PUBLISHED, controlOk: false } }).ok,
    ).toBe(false);
  });
});

describe('the AI setup prompt', () => {
  const values = integrationValues('p1', { name: 'Cobalt', sourceLocale: 'en', locales: ['tr'] });
  const internal =
    /Locapush repo|\.test\.ts|_test\.dart|personal access token|ls-remote|\bPAT\b|deploy key|40-character SHA/i;

  it('keeps the setup content and drops internal references', () => {
    const text = renderCustomerSetupPrompt(platformDoc('flutter'), values);
    expect(text).toContain('Locapush.init(');
    expect(text).toContain("projectId: 'p1'");
    expect(text).not.toMatch(internal);
  });

  it('control: the unfiltered prompt does carry them', () => {
    expect(renderSetupPrompt(platformDoc('flutter'), values)).toMatch(internal);
  });
});
