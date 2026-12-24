import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ReleasesPage, { releaseErrorMessage } from '@/v2/pages/releases/ReleasesPage';
import { expectNoAxeViolations, THEMES } from '../../ui/helpers';
import {
  forbiddenIn,
  PROJECT_ID,
  makeKey,
  makeProject,
  mutation,
  query,
  release,
  renderPage,
} from './harness';

const state = vi.hoisted(
  (): {
    project: unknown;
    keys: unknown;
    releases: unknown;
    history: unknown[];
    publish: unknown;
    rollback: unknown;
    role: { effectiveRole: string; isPending: boolean };
  } => ({
    role: { effectiveRole: 'developer', isPending: false },
    project: undefined,
    keys: undefined,
    releases: undefined,
    history: [],
    publish: undefined,
    rollback: undefined,
  }),
);

vi.mock('@/v2/data/project', () => ({
  useProjectId: () => 'p1',
  useWorkspaceId: () => 'operator',
  useProjectDoc: () => state.project,
  useProjectKeys: () => state.keys,
  useCurrentUser: () => ({ uid: 'u1', email: 'cem@locapush.com' }),
}));
vi.mock('@/v2/data/workspace', () => ({ useMyRole: () => state.role }));
vi.mock('@/v2/data/releases', () => ({
  useReleaseHistory: () => state.releases,
  usePublish: () => state.publish,
  useRollback: () => state.rollback,
  useKeyChangeHistory: () => ({ data: state.history, error: null }),
}));

const PATH = `/w/operator/p/${PROJECT_ID}/releases`;
const PATTERN = '/w/:ws/p/:project/releases';

function setup({ dirty }: { dirty: boolean }) {
  state.project = query(makeProject({ publishedVersion: 3 }));
  state.keys = query([
    makeKey(
      'paywall.cta.start_trial',
      { en: 'Start free trial', tr: 'Ücretsiz dene', de: '' },
      { dirty },
    ),
    makeKey('settings.account.delete', { en: 'Delete account', tr: 'Sil', de: 'Löschen' }),
  ]);
  state.releases = query([release(3), release(2), release(1)]);
  state.history = [
    {
      id: 'h1',
      kind: 'edited',
      locale: 'en',
      before: 'Start your free trial',
      after: 'Start free trial',
      status: 'source',
      by: 'u1',
      at: { seconds: Math.floor(Date.now() / 1000), nanoseconds: 0 },
    },
  ];
  state.publish = mutation();
  state.rollback = mutation();
}

describe('ReleasesPage', () => {
  beforeEach(() => {
    state.role = { effectiveRole: 'developer', isPending: false };
    setup({ dirty: true });
  });

  for (const theme of THEMES) {
    it(`renders in ${theme} with no axe violations and no forbidden words`, async () => {
      renderPage(<ReleasesPage />, { path: PATH, pattern: PATTERN, theme });
      expect(screen.getByLabelText('Live version')).toHaveTextContent('v3');
      expect(screen.getByRole('list', { name: 'Release history' })).toHaveTextContent('note 2');
      expect(forbiddenIn(document.body)).toEqual([]);
      await expectNoAxeViolations(document.body);
    });
  }

  it('shows a word-level diff for a pending change', () => {
    renderPage(<ReleasesPage />, { path: PATH, pattern: PATTERN });
    const list = screen.getByRole('list', { name: 'Changes not published yet' });
    expect(list.querySelector('del')).toHaveTextContent('removed: your');
    expect(list.querySelector('ins')).toBeNull();
    expect(list).toHaveTextContent('Start removed: your free trial');
    expect(within(list).getByText('Changed · 1 language')).toBeInTheDocument();
  });

  // Production, 2026-11-11: v3 is a rollback to v1, and a key created after v1 is not in the live
  // bundle. It is new to the apps again, in the list and in the review sheet.
  it('lists a key the live release does not contain as New after a rollback', async () => {
    state.releases = query([release(3, { rolledBackTo: 1 }), release(2), release(1)]);
    // `release(n)` is published (10 - n) days ago: created 8.5 days ago is after v1, before v2.
    state.history = [
      {
        id: 'h1',
        kind: 'created',
        before: '',
        after: 'Start free trial',
        status: 'source',
        by: 'u1',
        at: { seconds: Math.floor((Date.now() - 8.5 * 86_400_000) / 1000), nanoseconds: 0 },
      },
    ];
    renderPage(<ReleasesPage />, { path: `${PATH}?review=1`, pattern: PATTERN });
    const list = screen.getByRole('list', { name: 'Changes not published yet' });
    expect(within(list).getByText('New · 1 language')).toBeInTheDocument();
    expect(within(list).queryByText(/Changed/)).toBeNull();
    const sheet = await screen.findByRole('dialog', { name: 'Review and publish' });
    expect(within(sheet).getByText('New · 1 language')).toBeInTheDocument();
  });

  it('lists the same key as Changed when the live release is an ordinary publish (control)', () => {
    state.history = [
      {
        id: 'h1',
        kind: 'created',
        before: '',
        after: 'Start free trial',
        status: 'source',
        by: 'u1',
        at: { seconds: Math.floor((Date.now() - 8.5 * 86_400_000) / 1000), nanoseconds: 0 },
      },
    ];
    renderPage(<ReleasesPage />, { path: PATH, pattern: PATTERN });
    const list = screen.getByRole('list', { name: 'Changes not published yet' });
    expect(within(list).getByText('Changed · 1 language')).toBeInTheDocument();
  });

  // Production, 2026-11-12: `walk.imported`, created by a CSV import and never published.
  it('lists a key an import created since the live release as New', () => {
    state.history = [
      {
        id: 'h1',
        kind: 'imported',
        before: '',
        after: 'Start free trial',
        status: 'source',
        by: 'u1',
        at: { seconds: Math.floor(Date.now() / 1000), nanoseconds: 0 },
      },
    ];
    renderPage(<ReleasesPage />, { path: PATH, pattern: PATTERN });
    const list = screen.getByRole('list', { name: 'Changes not published yet' });
    expect(within(list).getByText('New · 1 language')).toBeInTheDocument();
  });

  // Releases counted the source language where Overview and Settings do not.
  it('counts target languages only, on the live card and in the review sheet', async () => {
    renderPage(<ReleasesPage />, { path: `${PATH}?review=1`, pattern: PATTERN });
    // The fixture release shipped en, tr and de: two languages besides the source.
    expect(screen.getByLabelText('Live version')).toHaveTextContent('3 keys · 2 languages');
    const sheet = await screen.findByRole('dialog', { name: 'Review and publish' });
    const languages = within(sheet).getByText('Languages').parentElement;
    expect(languages).toHaveTextContent('Languages2');
  });

  it('keeps the HTTP status the Functions client appends out of a release refusal', () => {
    const error = Object.assign(
      new Error('v3 is not older than the published version, v3. [400]'),
      { code: 'functions/failed-precondition' },
    );
    expect(releaseErrorMessage(error, 'rollback')).toBe(
      'v3 is not older than the published version, v3. Nothing was rolled back.',
    );
  });

  it('disables Publish and says why when nothing changed', () => {
    setup({ dirty: false });
    renderPage(<ReleasesPage />, { path: PATH, pattern: PATTERN });
    const button = screen.getByRole('button', { name: 'Review and publish' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription('No changes since v3.');
  });

  // Production, 2026-11-13: the keys' published marks arrive before the publish returns; for a
  // moment the list said "Everything is published · Apps have all 2 keys in v3" while v4 was
  // still being written (on a first publish, "in v0").
  it('says the next version is being published while the publish runs, not the old one', () => {
    setup({ dirty: false });
    state.publish = mutation({ isPending: true });
    renderPage(<ReleasesPage />, { path: PATH, pattern: PATTERN });
    const card = screen.getByRole('region', { name: /Not published yet/ });
    expect(within(card).getByText('Publishing v4…')).toBeInTheDocument();
    expect(card).not.toHaveTextContent('in v3');
    expect(card).not.toHaveTextContent('Everything is published');
  });

  it('says everything is published once the publish is not running (control)', () => {
    setup({ dirty: false });
    renderPage(<ReleasesPage />, { path: PATH, pattern: PATTERN });
    const card = screen.getByRole('region', { name: /Not published yet/ });
    expect(card).toHaveTextContent('Everything is published');
    expect(card).toHaveTextContent('Apps have all 2 keys in v3.');
  });

  it('reviews and publishes with a note, from the keyboard', async () => {
    const user = userEvent.setup();
    renderPage(<ReleasesPage />, { path: PATH, pattern: PATTERN });
    const button = screen.getByRole('button', { name: 'Review and publish' });
    expect(button).toBeEnabled();
    button.focus();
    await user.keyboard('{Enter}');
    const sheet = await screen.findByRole('dialog', { name: 'Review and publish' });
    expect(sheet).toHaveTextContent('This becomes v4.');
    await user.type(within(sheet).getByLabelText('Release note'), 'Paywall copy');
    await user.click(within(sheet).getByRole('button', { name: 'Publish' }));
    expect((state.publish as { mutate: ReturnType<typeof vi.fn> }).mutate).toHaveBeenCalledWith(
      { note: 'Paywall copy' },
      expect.anything(),
    );
  });

  it('Escape closes the review sheet without publishing', async () => {
    const user = userEvent.setup();
    renderPage(<ReleasesPage />, { path: `${PATH}?review=1`, pattern: PATTERN });
    await screen.findByRole('dialog', { name: 'Review and publish' });
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect((state.publish as { mutate: ReturnType<typeof vi.fn> }).mutate).not.toHaveBeenCalled();
  });

  it('rolls back only after a confirm that explains copy-forward', async () => {
    const user = userEvent.setup();
    renderPage(<ReleasesPage />, { path: PATH, pattern: PATTERN });
    const rollback = (state.rollback as { mutate: ReturnType<typeof vi.fn> }).mutate;

    await user.click(screen.getByRole('button', { name: 'More actions for v2' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Roll back to v2' }));
    const dialog = await screen.findByRole('dialog', { name: 'Roll back to v2?' });
    expect(dialog).toHaveTextContent('We copy v2 forward as v4.');
    expect(dialog).toHaveTextContent('v3 stays in history.');
    expect(dialog).toHaveTextContent('Nothing is deleted');
    expect(rollback).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(rollback).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'More actions for v2' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Roll back to v2' }));
    const again = await screen.findByRole('dialog', { name: 'Roll back to v2?' });
    await user.click(within(again).getByRole('button', { name: 'Roll back to v2' }));
    expect(rollback).toHaveBeenCalledWith({ toVersion: 2 }, expect.anything());
  });

  it('offers no rollback on the live version', () => {
    renderPage(<ReleasesPage />, { path: PATH, pattern: PATTERN });
    expect(screen.queryByRole('button', { name: 'More actions for v3' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More actions for v1' })).toBeInTheDocument();
  });

  // Product ruling 2026-11-11. Before it, a Translator could open the sheet and the rollback
  // confirm, and only the server refused. The developer cases above are the control: the same
  // page, the same pending change, and both controls are offered.
  it('offers a Translator neither publish nor rollback, and says why', () => {
    state.role = { effectiveRole: 'translator', isPending: false };
    renderPage(<ReleasesPage />, { path: `${PATH}?review=1`, pattern: PATTERN });
    const button = screen.getByRole('button', { name: 'Review and publish' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(
      "Your role can't publish. Ask an admin or developer.",
    );
    // `?review=1` (what ⌘P asks for) does not open the sheet for them either.
    expect(screen.queryByRole('dialog', { name: 'Review and publish' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^More actions for v/ })).toBeNull();
    // The history itself is still theirs to read.
    expect(screen.getByText('v2')).toBeInTheDocument();
  });

  it('does not call a member a role that cannot publish while the role is still loading', () => {
    state.role = { effectiveRole: 'viewer', isPending: true };
    renderPage(<ReleasesPage />, { path: PATH, pattern: PATTERN });
    expect(screen.getByRole('button', { name: 'Review and publish' })).toHaveAccessibleDescription(
      'Counting changes…',
    );
  });
});
