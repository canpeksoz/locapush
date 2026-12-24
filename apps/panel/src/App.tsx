import { lazy, Suspense, useEffect, useRef, useState, type ComponentType } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from '@/components/AppShell';
import { AuthProvider } from '@/auth/AuthProvider';
import { uiV2 } from '@/flags';
import { useAuth } from '@/auth/auth-context';
import { NewInterfaceContext } from '@/interface-switch';
import { ProjectShell } from '@/project/ProjectShell';
import { ImportScreen } from '@/routes/import/ImportScreen';
import { KeysScreen } from '@/routes/keys/KeysScreen';
import { PublishScreen } from '@/routes/publish/PublishScreen';
import { ProjectsScreen } from '@/routes/ProjectsScreen';
import { DocsScreen } from '@/routes/docs/DocsScreen';
import { SettingsScreen } from '@/routes/settings/SettingsScreen';
import { RequireAuth } from '@/routes/RequireAuth';
import { SignInScreen } from '@/routes/SignInScreen';
import { chooseRoot, LEGACY_BASENAME, type RootChoice } from '@/root-choice';

const queryClient = new QueryClient();

/**
 * Drops every cached read when the signed-in account changes (sign-out included): workspace and
 * role queries are keyed by workspace, not by user, so the next person on this tab would briefly
 * see the last one's workspace.
 */
function ClearCacheOnAccountChange() {
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  const last = useRef(uid);
  useEffect(() => {
    if (last.current !== uid) queryClient.clear();
    last.current = uid;
  }, [uid]);
  return null;
}

/**
 * The v2 root, loaded only on the `v2` root: with the flag off, or under `/legacy`, this import
 * never runs and the chunk is never fetched, so the old app is byte-for-byte the same at run time.
 */
let loadedV2App: ComponentType | null = null;
function loadV2App() {
  return import('@/v2/App').then((module) => {
    loadedV2App = module.default;
    return module;
  });
}
const V2App = lazy(loadV2App);

/**
 * Fetch the v2 root BEFORE the first render, on the `v2` root only (`main.tsx` awaits it).
 *
 * WHY (docs/DECISIONS.md "M7 cold load on CI"). Rendered lazily, the root's `<Suspense>` commits
 * its fallback on the first render, and React 19 then holds the reveal of whatever suspended there
 * until 300 ms after that fallback was shown (`FALLBACK_THROTTLE_MS`, the `globalMostRecentFallbackTime
 * + 300` check in react-dom 19.2's work loop), however fast the chunk arrived. Measured on the
 * 544 x 52 cold load: the shell appeared at 370 ms with its scripts loaded at 80 ms, and the keys
 * query left the browser only after it; loading the module first and rendering it directly, the
 * shell appears with its scripts and the whole load is ~270 ms shorter, on every machine.
 *
 * Never rejects: a chunk that fails to load here leaves the lazy path below to try again and to
 * fail where it always did.
 */
export function preloadRoot(pathname: string = window.location.pathname): Promise<void> {
  if (chooseRoot(pathname, uiV2()) !== 'v2') return Promise.resolve();
  return loadV2App().then(
    () => undefined,
    () => undefined,
  );
}

/**
 * The v2 component gallery, dev server only. `import.meta.env.DEV` is a build
 * time constant, so in a production build this is `null`, the lazy import is
 * dead code, and neither the route nor the gallery chunk is emitted
 * (scripts/assert-production-build.mjs checks the emitted bytes).
 */
const DevUiScreen = import.meta.env.DEV ? lazy(() => import('@/dev/DevUiScreen')) : null;

/** Signing in is the only thing you can do while signed out — and the only thing you cannot do after. */
function SignInRoute() {
  const { status } = useAuth();
  return status === 'signed-in' ? <Navigate to="/projects" replace /> : <SignInScreen />;
}

/**
 * The OLD UI's route table.
 *
 * Two shells, not one. `/projects` is the global level and sits inside `AppShell` (the `T Locapush` bar
 * with the avatar). Everything under `/p/:projectId` is inside a project and gets `ProjectShell`
 * instead, whose header carries the project switcher and the four tabs. Both levels stay behind
 * `RequireAuth`, so there is no route in the app that renders project data without a session.
 *
 * Every path here is written from the root (`/projects`, `/p/:id/keys`, `/signin`), and every
 * `Link`, `NavLink`, `Navigate` and `navigate()` in the old UI resolves against the router's
 * basename. That is what keeps the whole old UI under `/legacy` on the `legacy` root without a
 * single path being rewritten (docs/DECISIONS.md "M7 cutover" lists each one).
 */
function OldRoutes() {
  return (
    <Routes>
      <Route path="/signin" element={<SignInRoute />} />
      <Route path="/" element={<Navigate to="/projects" replace />} />
      <Route
        path="/projects"
        element={
          <RequireAuth>
            <AppShell>
              <ProjectsScreen />
            </AppShell>
          </RequireAuth>
        }
      />
      <Route
        path="/p/:projectId"
        element={
          <RequireAuth>
            <ProjectShell />
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="keys" replace />} />
        <Route path="keys" element={<KeysScreen />} />
        <Route path="import" element={<ImportScreen />} />
        <Route path="publish" element={<PublishScreen />} />
        <Route path="settings" element={<SettingsScreen />} />
        <Route path="docs" element={<DocsScreen />} />
      </Route>
      {DevUiScreen && (
        <Route
          path="/dev/ui"
          element={
            <Suspense fallback={null}>
              <DevUiScreen />
            </Suspense>
          }
        />
      )}
      <Route path="*" element={<Navigate to="/projects" replace />} />
    </Routes>
  );
}

/**
 * Where the shell is chosen (brief section 4, "the root layout picks the shell"; section 5, M7).
 *
 * Decided once per page load (`chooseRoot`, `root-choice.ts`):
 * - `/legacy` and below: the old route table under `basename="/legacy"`, whatever the flag says;
 * - elsewhere, flag on: the v2 root, which carries redirects from every old route;
 * - elsewhere, flag off: the old route table at the root, untouched.
 *
 * Switching between them is therefore a page load ("Old interface" in the v2 account menu,
 * "New interface" in the old headers), never a client-side navigation.
 */
export default function App() {
  // `Loaded` is read once: switching from the lazy path to the loaded module mid-life would remount
  // the whole v2 tree.
  const [{ root, v2, Loaded }] = useState<{
    root: RootChoice;
    v2: boolean;
    Loaded: ComponentType | null;
  }>(() => {
    const flag = uiV2();
    return { root: chooseRoot(window.location.pathname, flag), v2: flag, Loaded: loadedV2App };
  });
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ClearCacheOnAccountChange />
        <BrowserRouter {...(root === 'legacy' ? { basename: LEGACY_BASENAME } : {})}>
          {root === 'v2' ? (
            Loaded !== null ? (
              <Loaded />
            ) : (
              <Suspense fallback={null}>
                <V2App />
              </Suspense>
            )
          ) : (
            <NewInterfaceContext value={root === 'legacy' && v2}>
              <OldRoutes />
            </NewInterfaceContext>
          )}
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}
