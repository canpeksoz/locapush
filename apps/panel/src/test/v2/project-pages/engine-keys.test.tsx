/**
 * BYO key (option B) on Settings › Auto translation: the engine cards' set / replace / remove,
 * who sees what, the human errors, and axe in both themes.
 *
 * The data layer is replaced (`@/v2/data/project`), except `describeEngineKeyError`, which is the
 * real one so the sentences under test are the shipped sentences.
 */

import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineKeyStatusResponse } from '@locapush/shared';
import SettingsPage from '@/v2/pages/settings/SettingsPage';
import { emptyEngineKeyStatus, narrowEngineKeyStatus } from '@/lib/engine-keys';
import { expectNoAxeViolations, THEMES } from '../../ui/helpers';
import { PROJECT_ID, forbiddenIn, makeProject, mutation, query, renderPage } from './harness';

const state = vi.hoisted(
  (): {
    project: unknown;
    status: EngineKeyStatusResponse | undefined;
    save: ReturnType<typeof mutation>;
    clear: ReturnType<typeof mutation>;
  } => ({
    project: undefined,
    status: undefined,
    save: undefined as never,
    clear: undefined as never,
  }),
);

vi.mock('@/v2/data/project', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/v2/data/project')>();
  return {
    describeEngineKeyError: actual.describeEngineKeyError,
    useProjectId: () => 'p1',
    useWorkspaceId: () => 'operator',
    useProjectDoc: () => state.project,
    useProjectKeys: () => ({ data: [], error: null, isPending: false }),
    useSetTargetLocales: () => ({ save: vi.fn(), isPending: false, error: null, outcome: null }),
    useAutoRetranslate: () => ({ mutate: vi.fn(), isPending: false, error: null }),
    useEngineOrder: () => ({ mutate: vi.fn(), isPending: false, error: null }),
    useCanArchiveProject: () => ({ allowed: true, isPending: false }),
    useSetProjectArchived: () => ({ mutate: vi.fn(), isPending: false, error: null }),
    describeArchiveError: () => '',
    useEngineKeyStatus: () => ({ data: state.status }),
    useSetEngineKey: () => state.save,
    useClearEngineKey: () => state.clear,
  };
});

const PATTERN = '/w/:ws/p/:project/settings/*';
const AT = `/w/operator/p/${PROJECT_ID}/settings/auto-translation`;

function status(over: {
  deepl?: Partial<EngineKeyStatusResponse['engines']['deepl']>;
  claude?: Partial<EngineKeyStatusResponse['engines']['claude']>;
  available?: boolean;
  canManage?: boolean;
}): EngineKeyStatusResponse {
  return {
    engines: {
      deepl: { set: false, suffix: null, verifiedAt: null, ...over.deepl },
      claude: { set: false, suffix: null, verifiedAt: null, ...over.claude },
    },
    available: over.available ?? true,
    canManage: over.canManage ?? true,
  };
}

const card = (name: string) => {
  const list = screen.getByRole('list', { name: 'Engine order' });
  const item = within(list)
    .getAllByRole('listitem')
    .find((li) => within(li).queryByText(name, { selector: 'span' }) !== null);
  if (item === undefined) throw new Error(`no card for ${name}`);
  return within(item);
};

/** A callable refusal as the Firebase SDK raises it. */
const refusal = (code: string, reason?: string) =>
  Object.assign(new Error('x'), {
    code: `functions/${code}`,
    details: reason === undefined ? undefined : { reason },
  });

describe('Auto translation: your own engine key', () => {
  beforeEach(() => {
    state.project = query(makeProject({ mtProviderChain: ['google', 'deepl', 'claude'] }));
    state.status = status({});
    state.save = mutation();
    state.clear = mutation();
  });

  it('a manager pastes a key and connects it; the key is sent once and the field is not echoed', async () => {
    const user = userEvent.setup();
    renderPage(<SettingsPage />, { path: AT, pattern: PATTERN });
    const deepl = card('DeepL');
    const input = deepl.getByLabelText('DeepL API key');
    expect(input).toHaveAttribute('type', 'password');
    expect(input).toHaveAttribute('autocomplete', 'off');
    expect(deepl.getByRole('button', { name: 'Connect' })).toBeDisabled();
    await user.type(input, 'abc-123:fx');
    await user.click(deepl.getByRole('button', { name: 'Connect' }));
    expect(state.save.mutate).toHaveBeenCalledTimes(1);
    expect(state.save.mutate.mock.calls[0]?.[0]).toEqual({ engine: 'deepl', key: 'abc-123:fx' });
    expect(
      screen.getByText('Keys you add are stored encrypted and only used for this project.'),
    ).toBeInTheDocument();
  });

  it('connects by keyboard alone: type, then Enter submits', async () => {
    const user = userEvent.setup();
    renderPage(<SettingsPage />, { path: AT, pattern: PATTERN });
    card('Claude').getByLabelText('Claude API key').focus();
    await user.keyboard('sk-ant-xyz{Enter}');
    expect(state.save.mutate.mock.calls[0]?.[0]).toEqual({ engine: 'claude', key: 'sk-ant-xyz' });
  });

  it('a set key shows only its last four, Verified, and the engine reads Active', () => {
    state.status = status({
      deepl: { set: true, suffix: 'k:fx', verifiedAt: '2026-11-06T09:00:00Z' },
    });
    renderPage(<SettingsPage />, { path: AT, pattern: PATTERN });
    const deepl = card('DeepL');
    expect(deepl.getByText('••••k:fx')).toBeInTheDocument();
    expect(deepl.getByText('Verified')).toBeInTheDocument();
    expect(deepl.getByText('Active')).toBeInTheDocument();
    expect(deepl.getByText(/Uses your own key\./)).toBeInTheDocument();
    expect(deepl.queryByLabelText('DeepL API key')).toBeNull();
    // Paired control: the unset Claude card on the same screen does show its field.
    expect(card('Claude').getByLabelText('Claude API key')).toBeInTheDocument();
  });

  it('an own key counts as connected for the Needs-you warnings', () => {
    state.project = query(makeProject({ mtProviderChain: ['claude'] }));
    // Control: no key anywhere, so the warning shows (this deploy binds no engine secret).
    const view = renderPage(<SettingsPage />, { path: AT, pattern: PATTERN });
    expect(screen.getByText('No engine is connected')).toBeInTheDocument();
    view.unmount();
    state.status = status({ claude: { set: true, suffix: 'wxyz', verifiedAt: null } });
    renderPage(<SettingsPage />, { path: AT, pattern: PATTERN });
    expect(screen.queryByText('No engine is connected')).toBeNull();
  });

  it('an unchecked key says so', () => {
    state.status = status({ claude: { set: true, suffix: 'wxyz', verifiedAt: null } });
    renderPage(<SettingsPage />, { path: AT, pattern: PATTERN });
    expect(card('Claude').getByText('Not checked')).toBeInTheDocument();
  });

  it('replace opens the field; remove clears the key', async () => {
    state.status = status({
      deepl: { set: true, suffix: 'k:fx', verifiedAt: '2026-11-06T09:00:00Z' },
    });
    const user = userEvent.setup();
    renderPage(<SettingsPage />, { path: AT, pattern: PATTERN });
    await user.click(card('DeepL').getByRole('button', { name: 'Remove key' }));
    expect(state.clear.mutate).toHaveBeenCalledWith('deepl');
    await user.click(card('DeepL').getByRole('button', { name: 'Replace key' }));
    await user.type(card('DeepL').getByLabelText('DeepL API key'), 'new-key-0001');
    await user.click(card('DeepL').getByRole('button', { name: 'Save' }));
    expect(state.save.mutate.mock.calls[0]?.[0]).toEqual({ engine: 'deepl', key: 'new-key-0001' });
  });

  it('a developer, translator or viewer sees the status read-only, without the suffix', () => {
    state.status = status({
      canManage: false,
      deepl: { set: true, suffix: null, verifiedAt: '2026-11-06T09:00:00Z' },
    });
    renderPage(<SettingsPage />, { path: AT, pattern: PATTERN });
    expect(card('DeepL').getByText('Your own key is connected.')).toBeInTheDocument();
    expect(card('DeepL').queryByRole('button', { name: 'Remove key' })).toBeNull();
    expect(card('DeepL').queryByRole('button', { name: 'Replace key' })).toBeNull();
    expect(card('Claude').queryByLabelText('Claude API key')).toBeNull();
    expect(
      card('Claude').getByText('Only workspace owners and admins can add a key for Claude.'),
    ).toBeInTheDocument();
  });

  it('with the feature off, the field is disabled and says why', () => {
    state.status = status({ available: false });
    renderPage(<SettingsPage />, { path: AT, pattern: PATTERN });
    expect(card('DeepL').getByLabelText('DeepL API key')).toBeDisabled();
    expect(card('DeepL').getByText(/can’t be added yet/)).toBeInTheDocument();
  });

  it('Google says it takes no key', () => {
    renderPage(<SettingsPage />, { path: AT, pattern: PATTERN });
    expect(
      card('Google').getByText('Google runs on our account, so it doesn’t take your own key.'),
    ).toBeInTheDocument();
    expect(card('Google').queryByLabelText('Google API key')).toBeNull();
  });

  it.each([
    [
      refusal('invalid-argument', 'rejected'),
      'DeepL didn’t accept this key. Check it and paste it again.',
    ],
    [
      refusal('failed-precondition', 'not-available'),
      'Your own keys can’t be added yet. Ask us to turn this on for your workspace.',
    ],
    [
      refusal('invalid-argument', 'malformed'),
      'That doesn’t look like an API key. Copy it again from your provider.',
    ],
    [refusal('permission-denied'), 'Only workspace owners and admins can change API keys.'],
    [new Error('network'), 'The key didn’t save. Try again.'],
  ])('a failed save says what happened and what to do (%#)', (error, sentence) => {
    state.save = mutation({ error });
    renderPage(<SettingsPage />, { path: AT, pattern: PATTERN });
    expect(card('DeepL').getByRole('alert')).toHaveTextContent(sentence);
  });

  for (const theme of THEMES) {
    it(`renders set, unset and read-only states in ${theme} with no axe violations`, async () => {
      state.status = status({
        deepl: { set: true, suffix: 'k:fx', verifiedAt: '2026-11-06T09:00:00Z' },
      });
      const view = renderPage(<SettingsPage />, { path: AT, pattern: PATTERN, theme });
      expect(forbiddenIn(document.body)).toEqual([]);
      await expectNoAxeViolations(document.body);
      view.unmount();
      state.status = status({ canManage: false, claude: { set: true, verifiedAt: null } });
      renderPage(<SettingsPage />, { path: AT, pattern: PATTERN, theme });
      expect(forbiddenIn(document.body)).toEqual([]);
      await expectNoAxeViolations(document.body);
    });
  }
});

describe('narrowEngineKeyStatus', () => {
  it('reads a well-formed answer and keeps at most four characters of a suffix', () => {
    const narrowed = narrowEngineKeyStatus({
      engines: { deepl: { set: true, suffix: 'LEAKED-WHOLE-KEY', verifiedAt: 'x' } },
      available: true,
      canManage: true,
    });
    expect(narrowed.engines.deepl).toEqual({ set: true, suffix: '-KEY', verifiedAt: 'x' });
    expect(narrowed.engines.claude).toEqual({ set: false, suffix: null, verifiedAt: null });
    expect(narrowed.available).toBe(true);
  });

  it('reads garbage as nothing set, nothing available, no controls', () => {
    expect(narrowEngineKeyStatus('nope')).toEqual(emptyEngineKeyStatus());
    expect(narrowEngineKeyStatus({ available: 'yes', canManage: 1 })).toEqual(
      emptyEngineKeyStatus(),
    );
  });
});
