import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LOCALES } from '@locapush/shared';
import { AuthContext, type AuthValue } from '@/auth/auth-context';
import { ProjectsScreen } from '@/routes/ProjectsScreen';

const firestoreMocks = vi.hoisted(() => ({
  getDocs: vi.fn<() => Promise<unknown>>(),
  getCountFromServer: vi.fn(),
  getDoc: vi.fn(),
  writeBatch: vi.fn(),
  batchSet: vi.fn(),
  batchCommit: vi.fn<() => Promise<void>>(),
}));

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, storage: {}, functions: {} }));

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...segments: string[]) => ({ path: segments.join('/') }),
  // `doc(collection(db, 'projects'))` is how a client-side auto id is allocated, so the mock has
  // to answer that shape too — the batch cannot reference a project it has no id for.
  doc: (first: unknown, ...segments: string[]) => {
    if (segments.length === 0) {
      const { path } = first as { path: string };
      return { path: `${path}/new-project-id`, id: 'new-project-id' };
    }
    return { path: segments.join('/'), id: segments[segments.length - 1] };
  },
  orderBy: vi.fn(),
  query: (source: { path: string }) => source,
  where: vi.fn(),
  getDocs: firestoreMocks.getDocs,
  getDoc: firestoreMocks.getDoc,
  getCountFromServer: firestoreMocks.getCountFromServer,
  serverTimestamp: () => '<server-timestamp>',
  writeBatch: firestoreMocks.writeBatch,
}));

const signedIn = {
  user: { uid: 'member-uid', email: 'cem@locapush.com', displayName: 'Cem Pekoz' },
  status: 'signed-in',
  message: null,
  signIn: async () => {},
  signOut: async () => {},
} as unknown as AuthValue;

beforeEach(() => {
  for (const mock of Object.values(firestoreMocks)) mock.mockReset();
  firestoreMocks.getDocs.mockResolvedValue({ docs: [] });
  firestoreMocks.batchCommit.mockResolvedValue(undefined);
  firestoreMocks.writeBatch.mockImplementation(() => ({
    set: firestoreMocks.batchSet,
    commit: firestoreMocks.batchCommit,
  }));
});

/**
 * Radix puts the dialog in a portal and marks the rest of the page inert, which user-event reads
 * as "pointer-events: none" in jsdom. The check is about the real browser's hit testing, not about
 * anything this test asserts, so it is turned off rather than worked around.
 *
 * `legacy` renders the screen as `App.tsx` does on the `/legacy` root after the M7 cutover: a
 * `BrowserRouter` under that basename, so the test can read where `navigate()` took the browser.
 */
function setup({ legacy = false }: { legacy?: boolean } = {}) {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Router = legacy ? BrowserRouter : MemoryRouter;
  if (legacy) window.history.replaceState(null, '', '/legacy/projects');
  render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={signedIn}>
        <Router {...(legacy ? { basename: '/legacy' } : {})}>
          <ProjectsScreen />
        </Router>
      </AuthContext.Provider>
    </QueryClientProvider>,
  );
  return user;
}

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: '+ New project' }));
  expect(await screen.findByRole('dialog')).toBeInTheDocument();
}

/**
 * Search for a locale in one of the two pickers and choose it.
 *
 * The option's accessible name concatenates its spans with no separator between the first two
 * (`Turkishtr Türkçe`), which is why the matchers below are anchored on the English name rather
 * than written out in full.
 */
async function pickLocale(
  user: ReturnType<typeof userEvent.setup>,
  field: string,
  query: string,
  option: RegExp,
) {
  await user.type(screen.getByLabelText(field), query);
  await user.click(screen.getByRole('button', { name: option }));
}

describe('new project dialog', () => {
  it('picks the source locale from ONE select over every locale, English by default', async () => {
    const user = setup();
    await openDialog(user);

    const select = screen.getByLabelText('Source locale');
    expect(select.tagName).toBe('SELECT');
    expect(select).toHaveValue('en');

    // The whole closed list, not a search over it.
    expect(within(select).getAllByRole('option')).toHaveLength(LOCALES.length);
    // Code AND English name in the label, so `tr` and `Turkish` both identify the row.
    expect(within(select).getByRole('option', { name: 'English · en' })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'Turkish · tr' })).toBeInTheDocument();

    // The point of the change: exactly one search field is left on this screen, and it is the
    // target-locale one. Two identical-looking search boxes doing different jobs was the fault.
    expect(screen.getAllByRole('searchbox')).toHaveLength(1);
    expect(screen.getByLabelText('Add a target locale')).toHaveAttribute('type', 'search');
  });

  it('drops a target locale that is then chosen as the source, and says which', async () => {
    const user = setup();
    await openDialog(user);

    await pickLocale(user, 'Add a target locale', 'Turkish', /^Turkish/);
    expect(screen.getByRole('button', { name: 'Remove Turkish' })).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Source locale'), 'tr');

    // A select is a committed choice: it shows what was chosen. A refusal would have snapped it
    // back to English and left the field disagreeing with the click.
    expect(screen.getByLabelText('Source locale')).toHaveValue('tr');

    // The conflict is resolved here, not left for the submit guard: Turkish is no longer a target.
    expect(screen.queryByRole('button', { name: 'Remove Turkish' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Turkish was removed from the target locales',
    );

    // Nothing is written by choosing locales.
    expect(firestoreMocks.writeBatch).not.toHaveBeenCalled();
  });

  it('never offers the source locale as a target', async () => {
    const user = setup();
    await openDialog(user);

    await user.type(screen.getByLabelText('Add a target locale'), 'English');
    expect(screen.queryByRole('button', { name: /^English/ })).not.toBeInTheDocument();
    expect(screen.getByText(/No locale matches/)).toBeInTheDocument();
  });

  it('flags an RTL target as RTL, from the shared registry rather than a checkbox', async () => {
    const user = setup();
    await openDialog(user);

    await pickLocale(user, 'Add a target locale', 'Arabic', /^Arabic/);
    expect(screen.getByText('RTL')).toBeInTheDocument();
  });

  it('writes the project and the creator membership in ONE batch', async () => {
    const user = setup();
    await openDialog(user);

    await user.type(screen.getByLabelText('Name'), 'Loop — Habit Tracker');
    await user.selectOptions(screen.getByLabelText('Platform'), 'ios');
    await user.selectOptions(screen.getByLabelText('Source locale'), 'en');
    await pickLocale(user, 'Add a target locale', 'Turkish', /^Turkish/);
    await pickLocale(user, 'Add a target locale', 'Arabic', /^Arabic/);
    await user.click(screen.getByRole('button', { name: 'Create project' }));

    // ONE batch. Two commits could leave `members/{uid}` and `memberUids` disagreeing, and no
    // security rule can see across a batch to stop that — this assertion is the only guard.
    expect(firestoreMocks.writeBatch).toHaveBeenCalledTimes(1);
    expect(firestoreMocks.batchCommit).toHaveBeenCalledTimes(1);
    expect(firestoreMocks.batchSet).toHaveBeenCalledTimes(2);

    const setCalls = firestoreMocks.batchSet.mock.calls as [
      { path: string },
      Record<string, unknown>,
    ][];
    const projectCall = setCalls.find(([ref]) => ref.path === 'projects/new-project-id');
    const memberCall = setCalls.find(
      ([ref]) => ref.path === 'projects/new-project-id/members/member-uid',
    );

    // Both halves of the membership pair, in that one batch.
    expect(projectCall).toBeDefined();
    expect(memberCall).toBeDefined();
    expect(memberCall?.[1]).toEqual({ role: 'admin', email: 'cem@locapush.com' });

    // THE INVARIANT THE RULES ENFORCE: `create` on a project is allowed only when the caller's uid
    // is already inside `request.resource.data.memberUids`. A project written without it is
    // rejected outright — and if it somehow were not, its creator could never list it.
    expect(projectCall?.[1].memberUids).toContain('member-uid');

    expect(projectCall?.[1]).toMatchObject({
      name: 'Loop — Habit Tracker',
      platform: 'ios',
      sourceLocale: 'en',
      locales: ['tr', 'ar'],
      // Derived from the shared registry, not from anything the form asked.
      rtlLocales: ['ar'],
      keyCount: 0,
      publishedVersion: 0,
      draftDirty: false,
      autoRetranslateOutdated: false,
      mtModel: 'claude-sonnet-5',
      createdAt: '<server-timestamp>',
      updatedAt: '<server-timestamp>',
    });
  });
  it('swaps to a success step carrying the real id, rather than a placeholder in the form', async () => {
    /*
     * THE PLACEMENT DECISION, asserted. Integration content cannot go in the form: the project id
     * does not exist until `createProject` returns, so anything shown there could only carry a
     * placeholder — and a COPYABLE setup prompt containing one is the drift-shaped footgun this
     * feature exists to remove.
     */
    const user = setup();
    await openDialog(user);

    // Before: the form points forward, and shows no id and no prompt.
    expect(
      screen.getByText(/setup prompt carrying this project.s real id once it exists/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy setup prompt' })).toBeNull();

    await user.type(screen.getByLabelText('Name'), 'Loop — Habit Tracker');
    await pickLocale(user, 'Add a target locale', 'Turkish', /^Turkish/);
    await user.click(screen.getByRole('button', { name: 'Create project' }));

    // After: the real id the mutation returned, and the prompt that carries it.
    expect(await screen.findByText('Loop — Habit Tracker is ready')).toBeInTheDocument();
    expect(screen.getByText('new-project-id')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy setup prompt' })).toBeInTheDocument();
    // And the ordering constraint, where somebody can still act on it.
    expect(screen.getByText(/list locks once the project has keys/)).toBeInTheDocument();
  });

  it('under /legacy (M7 cutover), "Go to project" stays under /legacy', async () => {
    const user = setup({ legacy: true });
    await openDialog(user);
    await user.type(screen.getByLabelText('Name'), 'Loop — Habit Tracker');
    await pickLocale(user, 'Add a target locale', 'Turkish', /^Turkish/);
    await user.click(screen.getByRole('button', { name: 'Create project' }));
    // Control: the page really started under the basename.
    expect(window.location.pathname).toBe('/legacy/projects');
    await user.click(await screen.findByRole('button', { name: 'Go to project' }));
    expect(window.location.pathname).toBe('/legacy/p/new-project-id/keys');
    window.history.replaceState(null, '', '/');
  });
});
