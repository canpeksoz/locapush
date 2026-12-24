// FIRST — see the note in `publish-screen.test.tsx`.
import { callable, mocks, PROJECT_ID, renderPublishScreen, type KeyFixture } from './harness';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

/**
 * Rollback, from the history row to the callable — and the copy correction that
 * decision A4 requires.
 *
 * The artboard `2f` says a rollback makes v2.13 "the active release" and that
 * the draft changes "stay unpublished". Both are wrong about the system that was
 * built, and both are wrong in a direction that would mislead somebody at the
 * exact moment they are fixing a production problem:
 *
 * - `docs/ARCHITECTURE.md` and `functions/src/publish/rollback.ts`: a rollback COPIES the
 *   old locale files forward into a NEW version, because the SDK applies a
 *   manifest only when its version is greater than the cached one. The old
 *   version does not become active.
 * - `rollbackProject` recomputes `dirty` in BOTH directions against the content
 *   it restores, so the unpublished count can go UP.
 *
 * These tests assert the corrected sentences AND assert the artboard's wrong
 * ones are absent, so a future edit cannot quietly put them back.
 */

const KEYS: KeyFixture[] = [
  { name: 'app.home.title', dirty: true, status: { tr: 'reviewed', ar: 'machine', de: 'empty' } },
  { name: 'common.save', dirty: false, status: { tr: 'reviewed', ar: 'reviewed', de: 'reviewed' } },
];

const RELEASES = [
  { version: 14, publishedAt: new Date('2026-09-02T09:00:00Z'), note: 'Paywall copy pass' },
  { version: 12, publishedAt: new Date('2026-08-03T09:00:00Z'), keyCount: 1269 },
  { version: 11, publishedAt: new Date('2026-07-22T09:00:00Z'), keyCount: 1240 },
];

/** What a real `rollbackRelease` answers with: a NEW version carrying v11's content. */
const ROLLED_BACK = {
  version: 15,
  publishedAt: '2026-09-10T12:00:00.000Z',
  locales: ['en', 'tr', 'ar', 'de'],
  keyCount: 1240,
  diff: { added: 0, changed: 4, removed: 2 },
  clearedDirtyKeys: 1,
  markedDirtyKeys: 41,
  rolledBackTo: 11,
};

describe('the release history reaches rollbackRelease', () => {
  it('badges the live version Active and offers a rollback on the older ones only', async () => {
    renderPublishScreen({ keys: KEYS, releases: RELEASES });

    const rows = await screen.findAllByRole('listitem');
    const history = rows.filter((row) => /^v\d/.test(row.textContent ?? ''));
    expect(history).toHaveLength(3);
    expect(within(history[0]!).getByText('Active')).toBeInTheDocument();
    expect(within(history[0]!).queryByRole('button')).not.toBeInTheDocument();
    expect(
      within(history[1]!).getByRole('button', { name: 'Roll back to v12' }),
    ).toBeInTheDocument();
    expect(
      within(history[2]!).getByRole('button', { name: 'Roll back to v11' }),
    ).toBeInTheDocument();
  });

  it('badges the version the PROJECT says is live, not simply the top row', async () => {
    // A publish that died after writing its release document leaves a row above
    // the active one. Badging the top row Active would offer a rollback TO the
    // version already live, which `rollbackProject` refuses outright — after the
    // user had every reason to expect it to work.
    renderPublishScreen({
      project: { publishedVersion: 14 },
      keys: KEYS,
      releases: [...RELEASES, { version: 15, publishedAt: new Date('2026-09-09T09:00:00Z') }],
    });

    const rows = (await screen.findAllByRole('listitem')).filter((row) =>
      /^v\d/.test(row.textContent ?? ''),
    );
    expect(rows[0]).toHaveTextContent('v15');
    expect(within(rows[0]!).queryByText('Active')).not.toBeInTheDocument();
    expect(rows[1]).toHaveTextContent('v14');
    expect(within(rows[1]!).getByText('Active')).toBeInTheDocument();
  });

  it('renders a rollback release as `v16 · rollback to v11`', async () => {
    renderPublishScreen({
      project: { publishedVersion: 16 },
      keys: KEYS,
      releases: [...RELEASES, { version: 16, rolledBackTo: 11 }],
    });

    expect(await screen.findByText('v16 · rollback to v11')).toBeInTheDocument();
  });

  it('states what a rollback actually does, not what the artboard says it does', async () => {
    const user = userEvent.setup();
    renderPublishScreen({ keys: KEYS, releases: RELEASES });

    await user.click(await screen.findByRole('button', { name: 'Roll back to v11' }));

    const prompt = screen.getByRole('group', { name: /Roll back to v11\?/ });
    expect(prompt).toHaveTextContent(
      "A new release is published carrying v11's strings — v11 itself does not become active again",
    );
    expect(prompt).toHaveTextContent(
      'Every key that has changed since v11 is marked unpublished again, so the count above can go up.',
    );
    // The two claims from `2f` that decision A4 overrides.
    expect(prompt).not.toHaveTextContent('becomes the active release');
    expect(prompt).not.toHaveTextContent('stay unpublished');
  });

  it('moves focus to the confirm button so the question is announced', async () => {
    const user = userEvent.setup();
    renderPublishScreen({ keys: KEYS, releases: RELEASES });

    await user.click(await screen.findByRole('button', { name: 'Roll back to v11' }));

    // Two buttons now carry that name — the row's trigger and the confirm
    // panel's — and it is the second one, inside the panel, that must have focus.
    await waitFor(() => {
      const named = screen.getAllByRole('button', { name: 'Roll back to v11' });
      expect(named).toHaveLength(2);
      expect(named[1]).toHaveFocus();
    });
  });

  it('calls nothing until the confirm is pressed, then calls it with the version', async () => {
    const user = userEvent.setup();
    renderPublishScreen({ keys: KEYS, releases: RELEASES, callableResult: ROLLED_BACK });

    await user.click(await screen.findByRole('button', { name: 'Roll back to v11' }));
    expect(callable()).not.toHaveBeenCalled();

    // The confirm panel's own button, which carries the same accessible name as
    // the trigger; it is the one that now has focus.
    await user.click(document.activeElement as HTMLElement);

    await waitFor(() => {
      expect(callable()).toHaveBeenCalledTimes(1);
    });
    // A literal, not the module's own constant — see the note in
    // `publish-screen.test.tsx` about the mutation check that caught this.
    expect(mocks.httpsCallable).toHaveBeenCalledWith({ __handle: 'functions' }, 'rollbackRelease', {
      timeout: 540_000,
    });
    expect(callable()).toHaveBeenCalledWith({ projectId: PROJECT_ID, toVersion: 11 });
  });

  it('cancelling closes the panel and calls nothing', async () => {
    const user = userEvent.setup();
    renderPublishScreen({ keys: KEYS, releases: RELEASES, callableResult: ROLLED_BACK });

    await user.click(await screen.findByRole('button', { name: 'Roll back to v11' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('group', { name: /Roll back to v11\?/ })).not.toBeInTheDocument();
    expect(callable()).not.toHaveBeenCalled();
  });

  it('reports the new version AND the keys the rollback made unpublished again', async () => {
    const user = userEvent.setup();
    renderPublishScreen({ keys: KEYS, releases: RELEASES, callableResult: ROLLED_BACK });

    await user.click(await screen.findByRole('button', { name: 'Roll back to v11' }));
    await user.click(document.activeElement as HTMLElement);

    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent(
      'Rolled back to v11, published as v15 — 1,240 keys in 4 locale files, the source included. 41 keys are unpublished again, because the draft has moved past what this release restores, and 1 key now matches what is live again. Apps pick it up on next launch.',
    );
  });
});
