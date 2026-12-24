/**
 * THE REACHABILITY TEST for M3's publish half.
 *
 * `functions/` has had `publishRelease` finished, tested and deployable for
 * days, and the panel has had a placeholder on the Publish tab. This suite is
 * the proof that the two now meet: it renders the real screen, reads the numbers
 * it computed off real key documents, presses the real button, and asserts the
 * name, the region-carrying handle, the timeout and the exact payload the
 * callable was invoked with — then asserts the screen re-reads what landed.
 *
 * Nothing here re-proves what a publish DOES. That is `functions/test/publish/**`
 * and `rules-tests/publish.test.ts`, which run the real code against emulators.
 */

// FIRST, and it has to be: `./harness` holds the `vi.mock` calls, which are
// hoisted within that file and so only win if it is the first import here.
import {
  callable,
  mocks,
  PROJECT_ID,
  readsOf,
  renderPublishScreen,
  type KeyFixture,
} from './harness';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Functions } from 'firebase/functions';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { usePublishRelease, useRollbackRelease } from '@/routes/publish/publish-callables';

/**
 * Four keys over three target locales, chosen so every number on the screen is a
 * different number — a fixture where "2 dirty keys" and "2 locales" were the
 * same 2 would let a wired-to-the-wrong-variable bug pass.
 */
const KEYS: KeyFixture[] = [
  { name: 'app.home.title', dirty: true, status: { tr: 'reviewed', ar: 'machine', de: 'empty' } },
  {
    name: 'app.paywall.cta',
    dirty: true,
    status: { tr: 'reviewed', ar: 'reviewed', de: 'reviewed' },
  },
  { name: 'app.stats.rate', dirty: false, status: { tr: 'machine', ar: 'empty', de: 'empty' } },
  { name: 'common.save', dirty: false, status: { tr: 'reviewed', ar: 'reviewed', de: 'reviewed' } },
];

const RELEASES = [
  { version: 14, publishedAt: new Date('2026-09-02T09:00:00Z'), note: 'Paywall copy pass' },
  { version: 11, publishedAt: new Date('2026-07-22T09:00:00Z') },
];

/** What a real `publishRelease` answers with, in the wire shape it answers in. */
const PUBLISHED = {
  version: 15,
  publishedAt: '2026-09-10T12:00:00.000Z',
  locales: ['en', 'tr', 'ar', 'de'],
  keyCount: 4,
  diff: { added: 3, changed: 6, removed: 1 },
  clearedDirtyKeys: 2,
};

describe('the Publish screen reaches publishRelease', () => {
  it('counts what is waiting from the key documents, not from the project flag', async () => {
    renderPublishScreen({ keys: KEYS, releases: RELEASES });

    // `draftDirty` on the project fixture is a boolean and says nothing about
    // HOW MANY. Two of the four keys carry `dirty: true`, and both the button's
    // sentence and the list have to be that 2.
    expect(await screen.findByText(/Pushes 2 changes over the air/)).toBeInTheDocument();
    expect(screen.getByText('app.home.title')).toBeInTheDocument();
    expect(screen.getByText('app.paywall.cta')).toBeInTheDocument();
    expect(screen.queryByText('app.stats.rate')).not.toBeInTheDocument();
    expect(screen.queryByText('common.save')).not.toBeInTheDocument();
  });

  it('heads the screen with the live version and the date that release landed', async () => {
    renderPublishScreen({ keys: KEYS, releases: RELEASES });

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Changes since v14' }),
    ).toBeInTheDocument();
    // From the v14 release document, not from the project's `updatedAt`.
    expect(await screen.findByText(/Published Sep 2, 2026/)).toBeInTheDocument();
  });

  it('computes live coverage in the sidebar, and lists the worst locales (B7)', async () => {
    renderPublishScreen({ keys: KEYS, releases: RELEASES });

    const card = await screen.findByRole('region', { name: 'Locale coverage' });
    // tr: 4 of 4 non-empty. ar: 3 of 4. de: 2 of 4. So one locale is fully
    // translated out of three, and the two holes are listed lowest-first.
    expect(within(card).getByText('1')).toBeInTheDocument();
    expect(within(card).getByText('of 3 target locales fully translated')).toBeInTheDocument();
    const rows = within(card).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual(['deGerman50%', 'arArabic75%']);
  });

  it('calls the deployed callable, on the region-carrying handle, with the typed note', async () => {
    const user = userEvent.setup();
    renderPublishScreen({ keys: KEYS, releases: RELEASES, callableResult: PUBLISHED });

    await user.type(
      await screen.findByLabelText('What changed? (optional)'),
      'Stats screen strings',
    );
    await user.click(screen.getByRole('button', { name: 'Publish v15' }));

    await waitFor(() => {
      expect(callable()).toHaveBeenCalledTimes(1);
    });

    // The name is the one `functions/src/index.ts` exports; the handle is the
    // one `lib/firebase.ts` built with `europe-west1`; the timeout matches the
    // function's own 540s budget, so a slow publish is not abandoned at 70s.
    // THE NAME IS A LITERAL HERE, NOT `PUBLISH_CALLABLE`. A mutation check on
    // 2026-09-10 renamed the constant to `publish` and this suite stayed green:
    // asserting against the same constant the code under test uses compares a
    // value with itself. The literal is what `functions/src/index.ts` exports,
    // read from that file, and it is the only spelling that can catch a rename.
    expect(mocks.httpsCallable).toHaveBeenCalledWith({ __handle: 'functions' }, 'publishRelease', {
      timeout: 540_000,
    });
    expect(callable()).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      note: 'Stats screen strings',
    });
  });

  it('omits an untyped note rather than sending an empty string', async () => {
    const user = userEvent.setup();
    renderPublishScreen({ keys: KEYS, releases: RELEASES, callableResult: PUBLISHED });

    await user.click(await screen.findByRole('button', { name: 'Publish v15' }));

    await waitFor(() => {
      expect(callable()).toHaveBeenCalledWith({ projectId: PROJECT_ID });
    });
  });

  it('reports the release the server actually made, in the numbers it measured', async () => {
    const user = userEvent.setup();
    renderPublishScreen({ keys: KEYS, releases: RELEASES, callableResult: PUBLISHED });

    await user.click(await screen.findByRole('button', { name: 'Publish v15' }));

    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent(
      'Published v15 — 4 keys in 4 locale files, the source included, 3 added, 6 changed and 1 removed. 2 keys no longer wait to be published. Apps pick it up on next launch.',
    );
  });

  it('does NOT ask the bundle URL whether it landed, when it landed', async () => {
    /*
     * THE REAL TEST OF THE LANDING CHECK, and it is the negative one. That check exists to answer
     * "did it land?" after a FAILURE; on a success the question is already answered, and a check
     * that fired anyway would make a second production call on every publish and print a verdict
     * beside a success banner. The alert block it lives in is the thing that must not render.
     */
    const user = userEvent.setup();
    renderPublishScreen({ keys: KEYS, releases: RELEASES, callableResult: PUBLISHED });

    await user.click(await screen.findByRole('button', { name: 'Publish v15' }));
    await screen.findByRole('status');

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/Asking the bundle URL/)).toBeNull();
    expect(screen.queryByText(/Nothing landed/)).toBeNull();
    expect(screen.queryByText(/It DID land/)).toBeNull();
  });

  it('clears the note once its release has landed', async () => {
    const user = userEvent.setup();
    renderPublishScreen({ keys: KEYS, releases: RELEASES, callableResult: PUBLISHED });

    const field = await screen.findByLabelText('What changed? (optional)');
    await user.type(field, 'Stats screen strings');
    await user.click(screen.getByRole('button', { name: 'Publish v15' }));
    await screen.findByRole('status');

    // The note belonged to the release that just landed. Leaving it in the field
    // would silently attach the same sentence to the next release as well.
    expect(field).toHaveValue('');
  });

  it('never prints a number the server did not send', async () => {
    const user = userEvent.setup();
    // A deploy whose response shape had moved. `httpsCallable` would hand this
    // straight through as a `ReleaseOutcome`, because it casts rather than checks.
    renderPublishScreen({ keys: KEYS, releases: RELEASES, callableResult: { ok: true } });

    await user.click(await screen.findByRole('button', { name: 'Publish v15' }));

    const banner = await screen.findByRole('status');
    expect(banner.textContent).not.toContain('undefined');
    expect(banner.textContent).not.toContain('NaN');
    expect(banner).toHaveTextContent('Published a new version');
  });

  it('re-reads the keys and the release history once a release lands', async () => {
    const user = userEvent.setup();
    renderPublishScreen({ keys: KEYS, releases: RELEASES, callableResult: PUBLISHED });

    await screen.findByRole('button', { name: 'Publish v15' });
    const keyReads = readsOf('keys');
    const releaseReads = readsOf('releases');

    await user.click(screen.getByRole('button', { name: 'Publish v15' }));
    await screen.findByRole('status');

    // Both, and for different reasons: a publish rewrites every `dirty` flag,
    // and it adds a row to the history. A screen that invalidated only one would
    // show a stale count beside a fresh release.
    await waitFor(() => {
      expect(readsOf('keys')).toBeGreaterThan(keyReads);
      expect(readsOf('releases')).toBeGreaterThan(releaseReads);
    });
  });

  it('refuses to publish a project with nothing waiting, and says why', async () => {
    renderPublishScreen({
      keys: KEYS.map((key) => ({ ...key, dirty: false })),
      releases: RELEASES,
    });

    // The sentence first: the button is also disabled while the keys are still
    // loading, so asserting `toBeDisabled()` on its own would pass for a reason
    // that has nothing to do with there being nothing to publish.
    expect(
      await screen.findByText(
        /Nothing has changed since v14\. Publishing again would ship the same/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish v15' })).toBeDisabled();
    // `2g`'s empty state, which had nowhere to live until this screen existed.
    expect(screen.getByRole('heading', { name: 'Everything is published' })).toBeInTheDocument();
  });

  it('lets a never-published project publish v1 even with no dirty flags', async () => {
    renderPublishScreen({
      project: { publishedVersion: 0 },
      keys: KEYS.map((key) => ({ ...key, dirty: false })),
      releases: [],
    });

    // The sentence first, because it is the thing that only appears once the
    // keys have loaded; the button's LABEL is on screen from the first paint,
    // so awaiting the button would be awaiting nothing.
    expect(
      await screen.findByText(/Publishes all 4 keys over the air for the first time/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish v1' })).toBeEnabled();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Nothing published yet' }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText('No releases yet. The first publish creates v1.'),
    ).toBeInTheDocument();
  });

  it('will not publish a project with no keys at all', async () => {
    renderPublishScreen({ project: { publishedVersion: 0 }, keys: [], releases: [] });

    expect(
      await screen.findByText(
        'This project has no keys yet. Add or import some before publishing.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish v1' })).toBeDisabled();
  });
});

/**
 * The locales that will NOT be in the bundle, on the screen and in the banner.
 *
 * The reachability claim for the product owner's 2026-09-15 decision: the publisher omits a target
 * nothing is translated into, and this is where a person finds that out. Both halves are rendered
 * from the same fixtures the rest of this suite uses — the pre-publish sentence out of the key
 * documents, the post-publish one out of the callable's own `locales` minus the project's targets.
 */
describe('the Publish screen says which targets will be left out', () => {
  /** The same four keys, with German emptied everywhere: a target of this project that ships nothing. */
  const NO_GERMAN: KeyFixture[] = KEYS.map((key) => ({
    ...key,
    status: { ...key.status, de: 'empty' as const },
  }));

  it('names them before the button is pressed, with the reason and the way out', async () => {
    renderPublishScreen({ keys: NO_GERMAN, releases: RELEASES });

    expect(
      await screen.findByText(
        '1 target locale will not be in the bundle — German (de) — because nothing is translated in it yet. A locale joins the bundle as soon as it gets its first translation.',
      ),
    ).toBeInTheDocument();
  });

  it('says nothing when every target ships something', async () => {
    // The default fixture: `de` carries one reviewed string, which is all the rule asks for.
    renderPublishScreen({ keys: KEYS, releases: RELEASES });

    expect(await screen.findByText(/Pushes 2 changes over the air/)).toBeInTheDocument();
    expect(screen.queryByText(/will not be in the bundle/)).toBeNull();
  });

  it('reports them in the banner, from the locales the server said it wrote', async () => {
    const user = userEvent.setup();
    renderPublishScreen({
      keys: NO_GERMAN,
      releases: RELEASES,
      // What a real publish of this project answers with now: no `de` file, so no `de` entry.
      callableResult: { ...PUBLISHED, locales: ['en', 'tr', 'ar'] },
    });

    await user.click(await screen.findByRole('button', { name: 'Publish v15' }));

    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent(
      'Published v15 — 4 keys in 3 locale files, the source included, 3 added, 6 changed and 1 removed. 2 keys no longer wait to be published. 1 target locale is not in this release, because nothing is translated in it yet: German (de). Apps pick it up on next launch.',
    );
  });

  it('reports no omission when the release carried every target', async () => {
    const user = userEvent.setup();
    renderPublishScreen({ keys: KEYS, releases: RELEASES, callableResult: PUBLISHED });

    await user.click(await screen.findByRole('button', { name: 'Publish v15' }));

    const banner = await screen.findByRole('status');
    expect(banner.textContent).not.toContain('not in this release');
  });
});

/**
 * What a landed release does to the cache, before any refetch answers.
 *
 * Production, 2026-11-11: right after the FIRST publish of a project the v2 Releases page said
 * "Nothing published yet" and "Apps have all 1 key in v0" under its own green "Published v1"
 * banner, for as long as the project document took to come back. The banner is written from the
 * callable's answer; the page reads `publishedVersion` from the `['project', id]` cache entry,
 * which the mutation only INVALIDATED. So the version the server just reported is written into
 * that entry at once, and the refetch then confirms it.
 */
const FUNCTIONS = {} as Functions;
const PROJECT_KEY = ['project', 'p1'];

function cachedProject(publishedVersion: number) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(PROJECT_KEY, { name: 'Cobalt', publishedVersion, keyCount: 1 });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const version = () =>
    (client.getQueryData(PROJECT_KEY) as { publishedVersion: number }).publishedVersion;
  return { client, wrapper, version };
}

function answer(data: unknown): void {
  mocks.httpsCallable.mockReturnValue(() => Promise.resolve({ data }));
}

describe('a landed release is in the project cache before the refetch', () => {
  it('a first publish moves the cached project from v0 to v1 by the time onSuccess runs', async () => {
    const { wrapper, version } = cachedProject(0);
    answer({ version: 1, publishedAt: '2026-11-11T10:00:00.000Z', locales: ['en'], keyCount: 1 });
    const { result } = renderHook(() => usePublishRelease(FUNCTIONS, 'p1'), { wrapper });

    // What the page's own `onSuccess` (the one that shows "Published v1") would read.
    let seenByThePage = -1;
    result.current.mutate(
      {},
      {
        onSuccess: () => {
          seenByThePage = version();
        },
      },
    );
    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    expect(seenByThePage).toBe(1);
    expect(version()).toBe(1);
  });

  it('a rollback moves the cached project to the new version too', async () => {
    const { wrapper, version } = cachedProject(2);
    answer({ version: 3, rolledBackTo: 1, locales: ['en'], keyCount: 1 });
    const { result } = renderHook(() => useRollbackRelease(FUNCTIONS, 'p1'), { wrapper });
    result.current.mutate({ toVersion: 1 });
    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    expect(version()).toBe(3);
  });

  it('never moves the version backwards, and never invents one the server did not name', async () => {
    const { wrapper, version, client } = cachedProject(5);
    // `readOutcome` reads a missing version as 0: "the server did not say which version".
    answer({ locales: ['en'] });
    const { result } = renderHook(() => usePublishRelease(FUNCTIONS, 'p1'), { wrapper });
    result.current.mutate({});
    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    expect(version()).toBe(5);
    // And a project that is not in the cache is not created there from a version alone.
    expect(client.getQueryData(['project', 'other'])).toBeUndefined();
  });
});
