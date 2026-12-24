import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Navigate, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthValue } from '@/auth/auth-context';
import { NewInterfaceContext } from '@/interface-switch';
import { MilestonePlaceholder } from '@/project/MilestonePlaceholder';
import { useProject } from '@/project/project-context';
import { ProjectShell } from '@/project/ProjectShell';
import { KeysScreen } from '@/routes/keys/KeysScreen';

const firestoreMocks = vi.hoisted(() => ({
  getDoc: vi.fn<(ref: unknown) => Promise<unknown>>(),
  getDocs: vi.fn<() => Promise<unknown>>(),
  getCountFromServer: vi.fn<() => Promise<{ data: () => { count: number } }>>(),
}));

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, storage: {}, functions: {} }));

vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...segments: string[]) => ({ path: segments.join('/') }),
  doc: (_db: unknown, ...segments: string[]) => ({
    path: segments.join('/'),
    id: segments[segments.length - 1],
  }),
  orderBy: vi.fn(),
  query: (source: { path: string }) => source,
  where: vi.fn(),
  getDoc: firestoreMocks.getDoc,
  getDocs: firestoreMocks.getDocs,
  getCountFromServer: firestoreMocks.getCountFromServer,
  // The keys grid opens a live listener; the shell's own reads stay one-shot,
  // which is the point of the assertions below. A listener that never fires.
  onSnapshot: () => () => undefined,
  serverTimestamp: () => '<server-timestamp>',
  writeBatch: vi.fn(),
}));

const signedIn = {
  user: { uid: 'member-uid', email: 'cem@locapush.com', displayName: 'Cem Pekoz' },
  status: 'signed-in',
  message: null,
  signIn: async () => {},
  signOut: async () => {},
} as unknown as AuthValue;

const project = {
  name: 'Loop — Habit Tracker',
  platform: 'flutter',
  sourceLocale: 'en',
  locales: ['tr', 'ar', 'de', 'fr'],
  rtlLocales: ['ar'],
  memberUids: ['member-uid'],
  keyCount: 1284,
  publishedVersion: 14,
  draftDirty: true,
  autoRetranslateOutdated: false,
  mtModel: 'claude-sonnet-5',
  createdAt: { seconds: 1, nanoseconds: 0 },
  updatedAt: { seconds: 2, nanoseconds: 0 },
};

/**
 * A stand-in for the keys lane, reading exactly what the shell promises to provide. The two lanes
 * only meet through `useProject`, so this is the contract under test.
 */
function ContextProbe() {
  const value = useProject();
  return (
    <p>
      probe: {value.projectId} · {value.visibleLocales.join(',')}
    </p>
  );
}

beforeEach(() => {
  for (const mock of Object.values(firestoreMocks)) mock.mockReset();
  firestoreMocks.getDoc.mockResolvedValue({ exists: () => true, data: () => project });
  firestoreMocks.getDocs.mockResolvedValue({ docs: [] });
  firestoreMocks.getCountFromServer.mockResolvedValue({ data: () => ({ count: 23 }) });
});

/**
 * `legacy` renders the shell the way `App.tsx` does on the `/legacy` root after the M7 cutover:
 * under the basename, with "New interface" offered.
 */
function renderShell(path: string, { legacy = false } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={signedIn}>
        <NewInterfaceContext value={legacy}>
          <MemoryRouter
            initialEntries={[legacy ? `/legacy${path}` : path]}
            {...(legacy ? { basename: '/legacy' } : {})}
          >
            <Routes>
              <Route path="/p/:projectId" element={<ProjectShell />}>
                <Route index element={<Navigate to="keys" replace />} />
                <Route
                  path="keys"
                  element={
                    <>
                      <KeysScreen />
                      <ContextProbe />
                    </>
                  }
                />
                <Route
                  path="import"
                  element={
                    <MilestonePlaceholder
                      milestone="M2"
                      title="Import is built in M2"
                      description=""
                    />
                  }
                />
                <Route
                  path="publish"
                  element={
                    <MilestonePlaceholder
                      milestone="M3"
                      title="Publish is built in M3"
                      description=""
                    />
                  }
                />
                <Route
                  path="settings"
                  element={
                    <MilestonePlaceholder
                      milestone="M3"
                      title="Settings is built in M3"
                      description=""
                    />
                  }
                />
              </Route>
            </Routes>
          </MemoryRouter>
        </NewInterfaceContext>
      </AuthContext.Provider>
    </QueryClientProvider>,
  );
}

function tabs() {
  return within(screen.getByRole('navigation', { name: 'Project sections' })).getAllByRole('link');
}

describe('project shell', () => {
  it('renders every tab and marks the current one active', async () => {
    renderShell('/p/p1/keys');

    expect(await screen.findByText('Loop — Habit Tracker')).toBeInTheDocument();

    const links = tabs();
    expect(links.map((link) => link.textContent)).toEqual([
      'Keys',
      'Import',
      'Publish',
      'Settings',
      // Last, because it is the tab you visit once per app rather than once per edit.
      'Integration',
    ]);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/p/p1/keys',
      '/p/p1/import',
      '/p/p1/publish',
      '/p/p1/settings',
      '/p/p1/docs',
    ]);

    // Active is both announced and painted: `aria-current` for a screen reader, the `bg-secondary`
    // pill for everyone else.
    expect(links[0]).toHaveAttribute('aria-current', 'page');
    expect(links[0]?.className).toContain('bg-secondary');
    for (const inactive of links.slice(1)) {
      expect(inactive).not.toHaveAttribute('aria-current');
      expect(inactive.className).not.toContain('bg-secondary');
    }
  });

  it('marks a different tab active when a different tab is the route', async () => {
    renderShell('/p/p1/settings');

    expect(
      await screen.findByRole('heading', { name: 'Settings is built in M3' }),
    ).toBeInTheDocument();

    const links = tabs();
    expect(links[3]).toHaveAttribute('aria-current', 'page');
    expect(links[0]).not.toHaveAttribute('aria-current');
  });

  it('loads the project once and provides it, with the first two targets visible', async () => {
    renderShell('/p/p1/keys');

    expect(await screen.findByText(/probe: p1 · tr,ar/)).toBeInTheDocument();

    // One document read for the whole shell — every screen inside a project reads it from context.
    expect(firestoreMocks.getDoc).toHaveBeenCalledTimes(1);
    expect(firestoreMocks.getDoc).toHaveBeenCalledWith({ path: 'projects/p1', id: 'p1' });
  });

  it('shows the unpublished-changes pill from the count aggregate', async () => {
    renderShell('/p/p1/keys');

    expect(await screen.findByText('23 unpublished changes')).toBeInTheDocument();
    expect(firestoreMocks.getCountFromServer).toHaveBeenCalledTimes(1);
  });

  it('carries the Publish button on the Keys tab and not on the Publish tab', async () => {
    renderShell('/p/p1/keys');
    await screen.findByText(/probe: p1/);
    // The tab plus the header's primary button.
    expect(screen.getAllByRole('link', { name: 'Publish' })).toHaveLength(2);
  });

  it('drops the header Publish button on the publish screen itself', async () => {
    renderShell('/p/p1/publish');
    expect(
      await screen.findByRole('heading', { name: 'Publish is built in M3' }),
    ).toBeInTheDocument();
    // Only the tab is left.
    expect(screen.getAllByRole('link', { name: 'Publish' })).toHaveLength(1);
  });

  it('offers no "New interface" outside /legacy', async () => {
    renderShell('/p/p1/keys');
    await screen.findByText(/probe: p1/);
    expect(screen.queryByRole('link', { name: 'New interface' })).toBeNull();
  });

  it('under /legacy (M7 cutover): every header link stays under it, and one leads out', async () => {
    renderShell('/p/p1/keys', { legacy: true });
    await screen.findByText(/probe: p1/);
    expect(tabs().map((link) => link.getAttribute('href'))).toEqual([
      '/legacy/p/p1/keys',
      '/legacy/p/p1/import',
      '/legacy/p/p1/publish',
      '/legacy/p/p1/settings',
      '/legacy/p/p1/docs',
    ]);
    expect(
      screen.getAllByRole('link', { name: 'Publish' }).map((link) => link.getAttribute('href')),
    ).toEqual(['/legacy/p/p1/publish', '/legacy/p/p1/publish']);
    // The same page outside /legacy: the redesign redirects /p/:id/keys to its Keys page.
    expect(screen.getByRole('link', { name: 'New interface' })).toHaveAttribute(
      'href',
      '/p/p1/keys',
    );
  });
});
