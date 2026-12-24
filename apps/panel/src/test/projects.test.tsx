import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthValue } from '@/auth/auth-context';
import { ProjectsScreen } from '@/routes/ProjectsScreen';

interface FakeProject {
  id: string;
  data: Record<string, unknown>;
  /** Keys with `dirty == true`, i.e. what the `count()` aggregate would answer. */
  dirty: number;
  /** Seconds on the release document, or `null` for a project that has no release. */
  publishedAtSeconds: number | null;
}

const firestoreMocks = vi.hoisted(() => ({
  getDocs: vi.fn<(source: unknown) => Promise<unknown>>(),
  getCountFromServer: vi.fn<(query: unknown) => Promise<{ data: () => { count: number } }>>(),
  getDoc: vi.fn<(ref: unknown) => Promise<unknown>>(),
  where: vi.fn(),
  collection: vi.fn(),
  doc: vi.fn(),
}));

// Same reason as the auth tests: no live project, no emulator.
vi.mock('@/lib/firebase', () => ({
  app: {},
  auth: {},
  db: {},
  storage: {},
}));

/**
 * The mocked SDK keeps just enough of Firestore's shape for the module under test to be exercised
 * honestly: `collection` and `doc` return their path, and the aggregate and document reads are
 * dispatched on that path. A mock that ignored paths would pass even if the screen counted the
 * wrong project's keys.
 */
vi.mock('firebase/firestore', () => ({
  collection: firestoreMocks.collection,
  doc: firestoreMocks.doc,
  orderBy: vi.fn(),
  query: (source: { path: string }) => source,
  where: firestoreMocks.where,
  getDocs: firestoreMocks.getDocs,
  getDoc: firestoreMocks.getDoc,
  getCountFromServer: firestoreMocks.getCountFromServer,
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

function projectDoc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Loop — Habit Tracker',
    platform: 'flutter',
    sourceLocale: 'en',
    locales: new Array<string>(55).fill('tr'),
    rtlLocales: ['ar'],
    memberUids: ['member-uid'],
    keyCount: 1284,
    publishedVersion: 14,
    draftDirty: true,
    autoRetranslateOutdated: false,
    mtModel: 'claude-sonnet-5',
    createdAt: { seconds: 1, nanoseconds: 0 },
    updatedAt: { seconds: 2, nanoseconds: 0 },
    ...overrides,
  };
}

/** Sep 2, 2026 at noon UTC — noon so the local date is Sep 2 in every plausible timezone. */
const SEP_2_2026 = Date.UTC(2026, 8, 2, 12) / 1000;

function serve(projects: FakeProject[]) {
  firestoreMocks.collection.mockImplementation((_db: unknown, ...segments: string[]) => ({
    path: segments.join('/'),
  }));
  firestoreMocks.doc.mockImplementation((_db: unknown, ...segments: string[]) => ({
    path: segments.join('/'),
    id: segments[segments.length - 1] ?? 'auto-id',
  }));
  // Item 1: `fetchProjects` lists "my workspaces" first, then each workspace's projects.
  firestoreMocks.getDocs.mockImplementation((source: unknown) => {
    const { path } = source as { path: string };
    if (path === 'workspaces') {
      return Promise.resolve({ docs: [{ id: 'operator', data: () => ({ name: 'Operator' }) }] });
    }
    if (path !== 'projects') throw new Error(`Unexpected list query on ${path}`);
    return Promise.resolve({
      docs: projects.map((project) => ({ id: project.id, data: () => project.data })),
    });
  });
  firestoreMocks.getCountFromServer.mockImplementation((source: unknown) => {
    const { path } = source as { path: string };
    const match = projects.find((project) => path === `projects/${project.id}/keys`);
    if (match === undefined) throw new Error(`Unexpected count query on ${path}`);
    return Promise.resolve({ data: () => ({ count: match.dirty }) });
  });
  firestoreMocks.getDoc.mockImplementation((ref: unknown) => {
    const { path } = ref as { path: string };
    const match = projects.find((project) => path.startsWith(`projects/${project.id}/releases/`));
    if (match?.publishedAtSeconds == null) {
      return Promise.resolve({ exists: () => false, data: () => undefined });
    }
    return Promise.resolve({
      exists: () => true,
      data: () => ({ publishedAt: { seconds: match.publishedAtSeconds } }),
    });
  });
}

beforeEach(() => {
  for (const mock of Object.values(firestoreMocks)) mock.mockReset();
});

function renderProjects() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={signedIn}>
        <MemoryRouter>
          <ProjectsScreen />
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  );
}

describe('projects screen', () => {
  it('shows no project count until the query has answered', async () => {
    // A query that is deliberately left hanging, so the pending render can be inspected rather
    // than raced past.
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    serve([
      { id: 'loop', data: projectDoc(), dirty: 23, publishedAtSeconds: SEP_2_2026 },
      {
        id: 'watch',
        data: projectDoc({ name: 'Loop Watch' }),
        dirty: 0,
        publishedAtSeconds: SEP_2_2026,
      },
    ]);
    // `serve` wired the aggregate and release reads; only the list read is held back.
    firestoreMocks.getDocs.mockImplementation(async (source: unknown) => {
      await held;
      if ((source as { path: string }).path === 'workspaces') {
        return { docs: [{ id: 'operator', data: () => ({ name: 'Operator' }) }] };
      }
      return {
        docs: [
          { id: 'loop', data: () => projectDoc() },
          { id: 'watch', data: () => projectDoc({ name: 'Loop Watch' }) },
        ],
      };
    });

    renderProjects();

    // Control: this really is the pending state, not an already-settled one.
    expect(await screen.findByText('Loading projects…')).toBeInTheDocument();

    // THE POINT: `0 projects` is a number that would be true only because nothing has loaded.
    expect(screen.queryByText(/0 projects/)).not.toBeInTheDocument();
    // The rest of the subtitle still reads, under the heading it belongs to.
    expect(screen.getByRole('heading', { name: 'Projects' })).toBeInTheDocument();
    expect(screen.getByText('over-the-air publishing enabled')).toBeInTheDocument();

    release?.();

    // And once it answers, the real count appears.
    expect(
      await screen.findByText('2 projects · over-the-air publishing enabled'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/0 projects/)).not.toBeInTheDocument();
  });

  it('renders the empty state when the query resolves to zero projects', async () => {
    serve([]);

    renderProjects();

    expect(await screen.findByRole('heading', { name: 'No projects yet' })).toBeInTheDocument();
    expect(screen.getByText(/A project groups the translation keys/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create your first project' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '+ New project' })).toBeEnabled();

    // Liveness control: the empty state must come from our queries running, not from a screen that
    // never asked Firestore anything: "my workspaces", then that workspace's projects.
    expect(firestoreMocks.getDocs).toHaveBeenCalledTimes(2);

    // And each query must carry the filter its rule reads (Item 1). Without them Firestore refuses
    // the whole list, so a screen that forgets one would show an error in production while this
    // test stayed green. The legacy `memberUids` filter over projects is refused now, so it must
    // only ever be asked of `workspaces`.
    expect(firestoreMocks.where).toHaveBeenCalledWith('memberUids', 'array-contains', 'member-uid');
    expect(firestoreMocks.where).toHaveBeenCalledWith('workspaceId', '==', 'operator');
  });

  it('renders one card per project with its locale, key and version summary', async () => {
    serve([
      {
        id: 'loop',
        data: projectDoc(),
        dirty: 23,
        publishedAtSeconds: SEP_2_2026,
      },
      {
        id: 'watch',
        data: projectDoc({
          name: 'Loop Watch',
          platform: 'ios',
          locales: new Array<string>(12).fill('tr'),
          keyCount: 214,
          publishedVersion: 3,
        }),
        dirty: 0,
        publishedAtSeconds: SEP_2_2026,
      },
    ]);

    renderProjects();

    const cards = await screen.findAllByRole('listitem');
    expect(cards).toHaveLength(2);

    const loop = within(cards[0]!);
    expect(loop.getByText('Loop — Habit Tracker')).toBeInTheDocument();
    expect(loop.getByText('Flutter')).toBeInTheDocument();
    expect(loop.getByText('55 locales · 1,284 keys · English source')).toBeInTheDocument();
    expect(loop.getByText('v14')).toBeInTheDocument();
    expect(loop.getByText('published Sep 2')).toBeInTheDocument();
    // The whole card is the way into the project's Keys tab.
    expect(loop.getByRole('link')).toHaveAttribute('href', '/p/loop/keys');

    const watch = within(cards[1]!);
    expect(watch.getByText('Loop Watch')).toBeInTheDocument();
    expect(watch.getByText('iOS')).toBeInTheDocument();
    expect(watch.getByText('12 locales · 214 keys · English source')).toBeInTheDocument();
    expect(watch.getByText('v3')).toBeInTheDocument();
    expect(watch.getByRole('link')).toHaveAttribute('href', '/p/watch/keys');

    expect(screen.getByText('2 projects · over-the-air publishing enabled')).toBeInTheDocument();

    // One aggregate per project, on that project's own keys subcollection: this is where the
    // unpublished count comes from, and a card that read `draftDirty` instead would still render.
    expect(firestoreMocks.getCountFromServer).toHaveBeenCalledTimes(2);
    expect(firestoreMocks.where).toHaveBeenCalledWith('dirty', '==', true);
    expect(firestoreMocks.collection).toHaveBeenCalledWith({}, 'projects', 'loop', 'keys');
    expect(firestoreMocks.collection).toHaveBeenCalledWith({}, 'projects', 'watch', 'keys');
  });

  it('renders each of the three pill states for the project shape that earns it', async () => {
    serve([
      {
        id: 'dirty-one',
        data: projectDoc({ name: 'Aaa published and dirty' }),
        dirty: 23,
        publishedAtSeconds: SEP_2_2026,
      },
      {
        id: 'clean-one',
        data: projectDoc({ name: 'Bbb published and clean', publishedVersion: 3 }),
        dirty: 0,
        publishedAtSeconds: SEP_2_2026,
      },
      {
        id: 'never-one',
        data: projectDoc({ name: 'Ccc never published', publishedVersion: 0, keyCount: 42 }),
        // A never-published project can still have dirty keys; `draft` must win over the count.
        dirty: 42,
        publishedAtSeconds: null,
      },
    ]);

    renderProjects();

    const cards = await screen.findAllByRole('listitem');
    expect(cards).toHaveLength(3);

    expect(within(cards[0]!).getByText('23 unpublished changes')).toBeInTheDocument();
    expect(within(cards[1]!).getByText('Up to date')).toBeInTheDocument();
    expect(within(cards[2]!).getByText('draft')).toBeInTheDocument();

    // The never-published card shows no version and says so, rather than `v0`.
    expect(within(cards[2]!).getByText('—')).toBeInTheDocument();
    expect(within(cards[2]!).getByText('never published')).toBeInTheDocument();

    // A never-published project has no release document to read, so nothing asks for one.
    expect(firestoreMocks.getDoc).toHaveBeenCalledTimes(2);
  });
});
