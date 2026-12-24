import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderResult } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, type Mock } from 'vitest';
import type { KeyType, ProjectDoc, TranslationStatus } from '@locapush/shared';
import { AuthContext, type AuthValue } from '@/auth/auth-context';
import type { ResolvedTheme } from '@/theme/theme';
import { ToastProvider, UiRoot } from '@/ui';
import FocusPage from '@/v2/pages/keys/FocusPage';
import KeysPage from '@/v2/pages/keys/KeysPage';
import { projectFixture, restoreLayout, stubLayout, TEST_UID } from '../keys/harness';
// Imported for its jsdom stand-ins (ResizeObserver, pointer capture) that Radix needs.
import '../ui/helpers';

export { TEST_UID };

/**
 * The redesigned Keys page's test harness (M3, lane B). The Firestore surface is the old keys
 * suite's (`../keys/harness.tsx`), plus `getDoc`, because the v2 page reads its project document
 * itself instead of receiving it from the old project shell.
 */

export interface V2FirestoreMocks {
  getDoc: Mock;
  getDocs: Mock;
  onSnapshot: Mock;
  collection: Mock;
  doc: Mock;
  orderBy: Mock;
  query: Mock;
  limit: Mock;
  serverTimestamp: Mock;
  increment: Mock;
  arrayUnion: Mock;
  runTransaction: Mock;
  writeBatch: Mock;
  batchUpdate: Mock;
  batchSet: Mock;
  batchDelete: Mock;
  batchCommit: Mock;
}

const ZERO_TIME = { seconds: 0, nanoseconds: 0 };

/** Seven targets, so the five-column limit is reachable. */
export function v2Project(overrides: Partial<ProjectDoc> = {}): ProjectDoc {
  return projectFixture({
    name: 'Cobalt',
    sourceLocale: 'en',
    locales: ['tr', 'es', 'de', 'ar', 'fr', 'ja'],
    rtlLocales: ['ar'],
    mtProviderChain: ['claude'],
    ...overrides,
  });
}

export interface V2Key {
  name: string;
  en: string;
  description?: string;
  tags?: string[];
  type?: KeyType;
  /** Locale to [text, status]; a locale left out is an `empty` hole. */
  cells?: Record<string, [string, TranslationStatus]>;
  mtFailed?: Record<string, string>;
  mtUnroutable?: Record<string, string>;
  deprecated?: boolean;
}

const TARGETS = ['tr', 'es', 'de', 'ar', 'fr', 'ja'];

export function v2KeyDoc(fixture: V2Key): Record<string, unknown> {
  const translations: Record<string, string> = { en: fixture.en };
  const status: Record<string, string> = { en: 'source' };
  for (const locale of TARGETS) {
    const cell = fixture.cells?.[locale];
    translations[locale] = cell?.[0] ?? '';
    status[locale] = cell?.[1] ?? 'empty';
  }
  return {
    name: fixture.name,
    namespace: fixture.name.split('.')[0],
    description: fixture.description ?? '',
    tags: fixture.tags ?? [],
    type: fixture.type ?? 'text',
    placeholders: [],
    translations,
    status,
    sourceUpdatedAt: ZERO_TIME,
    updatedAt: ZERO_TIME,
    dirty: false,
    updatedBy: TEST_UID,
    ...(fixture.mtFailed === undefined ? {} : { mtFailed: fixture.mtFailed }),
    ...(fixture.mtUnroutable === undefined ? {} : { mtUnroutable: fixture.mtUnroutable }),
    ...(fixture.deprecated === undefined ? {} : { deprecated: fixture.deprecated }),
  };
}

/** KeysSimple's own rows, statuses as drawn: two source-changed/needs-you dots and one hole. */
export const SIMPLE_KEYS: V2Key[] = [
  {
    name: 'auth.email_in_use.error',
    en: 'This email is already used with a different sign-in method.',
    cells: {
      tr: ['Bu e-posta adresi farklı bir giriş yöntemiyle zaten kullanılıyor.', 'reviewed'],
      es: ['Este correo ya está asociado a otro método de inicio de sesión.', 'reviewed'],
      de: ['Diese E-Mail wird schon mit einer anderen Anmeldemethode genutzt.', 'reviewed'],
    },
  },
  {
    name: 'auth.keep_it.dismiss_action',
    en: 'Not now',
    cells: {
      tr: ['Şimdi değil', 'machine'],
      es: ['Ahora no', 'reviewed'],
      de: ['Jetzt nicht', 'reviewed'],
    },
  },
  {
    name: 'auth.migration.failed',
    en: 'Signed in, but your credits could not be moved.',
    cells: {
      tr: ['Giriş yaptınız, ancak kredileriniz taşınamadı.', 'outdated'],
      es: ['Has iniciado sesión, pero no pudimos mover tus créditos.', 'reviewed'],
    },
  },
  {
    name: 'credits.remaining',
    en: '{count} credits left',
    tags: ['paywall'],
    cells: {
      es: ['Te quedan {count} créditos', 'reviewed'],
    },
    mtUnroutable: { tr: 'Plural forms needed', de: 'Plural forms needed' },
  },
  {
    name: 'paywall.cta.restore',
    en: 'Restore purchases',
    cells: {
      tr: ['Satın alımları geri yükle', 'reviewed'],
      es: ['Restaurar compras', 'reviewed'],
      de: ['Käufe wiederherstellen', 'reviewed'],
    },
  },
];

export function snapshotOfV2(fixtures: readonly V2Key[]): {
  docs: { id: string; data: () => unknown }[];
} {
  return { docs: fixtures.map((f) => ({ id: f.name, data: () => v2KeyDoc(f) })) };
}

export function projectSnapshot(project: ProjectDoc) {
  return { exists: () => true, data: () => project };
}

/**
 * Serve `project` for the project `getDoc`, and an ADMIN workspace membership for the member
 * `getDoc` (`useMyRole`). Item 1: without a workspace membership the page acts as a viewer, as the
 * rules would treat that user, so every editing test needs one.
 */
export function serveProject(mocks: V2FirestoreMocks, project: ProjectDoc = v2Project()): void {
  mocks.getDoc.mockImplementation((ref: unknown) =>
    Promise.resolve(
      refPath(ref).includes('members')
        ? { exists: () => true, data: () => ({ role: 'admin', locales: [] }) }
        : projectSnapshot(project),
    ),
  );
}

export function useV2Harness(mocks: V2FirestoreMocks): void {
  beforeEach(() => {
    stubLayout();
    const everyMock = Object.values(mocks) as Mock[];
    for (const mock of everyMock) mock.mockReset();
    mocks.onSnapshot.mockImplementation(() => () => undefined);
    mocks.collection.mockImplementation((...path: unknown[]) => ({ path }));
    mocks.doc.mockImplementation((...path: unknown[]) => ({ path }));
    mocks.orderBy.mockImplementation((...args: unknown[]) => ({ orderBy: args }));
    mocks.query.mockImplementation((...args: unknown[]) => ({ query: args }));
    mocks.limit.mockImplementation((count: unknown) => ({ limit: count }));
    mocks.serverTimestamp.mockImplementation(() => '<serverTimestamp>');
    mocks.increment.mockImplementation((by: unknown) => ({ increment: by }));
    mocks.arrayUnion.mockImplementation((value: unknown) => ({ arrayUnion: value }));
    mocks.batchCommit.mockResolvedValue(undefined);
    mocks.writeBatch.mockImplementation(() => ({
      update: mocks.batchUpdate,
      set: mocks.batchSet,
      delete: mocks.batchDelete,
      commit: mocks.batchCommit,
    }));
    serveProject(mocks);
    mocks.getDocs.mockImplementation((ref: unknown) => {
      // History reads carry an orderBy; everything else here is the keys query.
      const isHistory = JSON.stringify(ref).includes('"history"');
      return Promise.resolve(isHistory ? { docs: [] } : snapshotOfV2(SIMPLE_KEYS));
    });
  });
  afterEach(() => {
    restoreLayout();
    window.localStorage.clear();
  });
}

const signedIn = {
  user: { uid: TEST_UID },
  status: 'signed-in',
  message: null,
  signIn: async () => {},
  signOut: async () => {},
} as unknown as AuthValue;

/** Prints the current location so a test can assert a navigation. */
function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

export function renderV2(
  options: { path?: string; theme?: ResolvedTheme } = {},
): RenderResult & { queryClient: QueryClient } {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const result = render(
    <MemoryRouter initialEntries={[options.path ?? '/w/operator/p/cobalt/keys']}>
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={signedIn}>
          <UiRoot theme={options.theme ?? 'light'}>
            <ToastProvider>
              <Routes>
                <Route path="/w/:ws/p/:project/keys" element={<KeysPage />} />
                <Route path="/w/:ws/p/:project/keys/focus" element={<FocusPage />} />
                <Route path="*" element={<p>elsewhere</p>} />
              </Routes>
              <LocationProbe />
            </ToastProvider>
          </UiRoot>
        </AuthContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return Object.assign(result, { queryClient });
}

/** Make `matchMedia` answer as a phone (390px) or a desktop. */
export function setViewport(width: number): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => {
      const max = /max-width:\s*(\d+)px/.exec(query);
      const matches = max?.[1] === undefined ? false : width <= Number(max[1]);
      return {
        matches,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      };
    },
  });
}

export function clearViewport(): void {
  // jsdom has no matchMedia of its own; removing ours restores that.
  delete (window as { matchMedia?: unknown }).matchMedia;
}

export function refPath(ref: unknown): unknown[] {
  return (ref as { path?: unknown[] }).path ?? [];
}
