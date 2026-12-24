/**
 * The v2 route table (brief section 4 "Routing"; lanes contract route table). Owned by lane A.
 *
 * Every page module is lazy, so a page's code loads when it is first visited. Settings routes its
 * own sub pages (general, languages, auto-translation, danger-zone) under `settings/*`.
 *
 * OLD ROUTES REDIRECT, so bookmarks and links into the old UI keep working while the flag is on:
 * `/projects` goes Home, and every `/p/:projectId/<tab>` goes to the matching new page.
 */

import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { DEFAULT_WORKSPACE_ID } from '@locapush/shared';
import { useAuth } from '@/auth/auth-context';
import { Skeleton, SkeletonGroup } from '@/ui';
import { useMyWorkspaceIds } from './data/workspace';
import { NotAMember } from './pages/NotAMember';
import { ProjectScope } from './palette/key-search';
import { useInvitesSettled } from './shell/accept-invites';
import { paths } from './shell/nav';
import { Shell } from './shell/Shell';

const Home = lazy(() => import('./pages/Home'));
const SignIn = lazy(() => import('./pages/SignIn'));
const Invite = lazy(() => import('./pages/Invite'));
const Onboarding = lazy(() => import('./pages/Onboarding'));
const TeamPage = lazy(() => import('./pages/team/TeamPage'));
const BillingPage = lazy(() => import('./pages/billing/BillingPage'));
const OverviewPage = lazy(() => import('./pages/overview/OverviewPage'));
const KeysPage = lazy(() => import('./pages/keys/KeysPage'));
const FocusPage = lazy(() => import('./pages/keys/FocusPage'));
const ReleasesPage = lazy(() => import('./pages/releases/ReleasesPage'));
const ImportExportPage = lazy(() => import('./pages/import-export/ImportExportPage'));
const IntegrationsPage = lazy(() => import('./pages/integrations/IntegrationsPage'));
const SettingsPage = lazy(() => import('./pages/settings/SettingsPage'));
const WorkspaceSettingsPage = lazy(
  () => import('./pages/workspace-settings/WorkspaceSettingsPage'),
);

/** What a page shows while its code or its session loads: skeleton lines, never "Loading...". */
export function PageFallback() {
  return (
    <div className="p-6">
      <SkeletonGroup label="Opening page" className="flex flex-col gap-3">
        <Skeleton className="h-5 w-1/3" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
      </SkeletonGroup>
    </div>
  );
}

function page(element: ReactNode) {
  return <Suspense fallback={<PageFallback />}>{element}</Suspense>;
}

/** Where to go back to after signing in: the route that sent the visitor to `/signin`. */
export interface SignInState {
  from?: { pathname: string; search?: string; hash?: string };
}

/** Signed-in routes. Anyone else goes to `/signin`, remembering where they were going. */
function RequireSignedIn() {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <PageFallback />;
  if (status !== 'signed-in') {
    const state: SignInState = {
      from: { pathname: location.pathname, search: location.search, hash: location.hash },
    };
    return <Navigate to={paths.signIn()} replace state={state} />;
  }
  return <Outlet />;
}

/**
 * `/`: the workspace I belong to (the default one when I belong to it), after the sign-in's
 * `acceptInvites` has answered, so a just-invited person lands in the workspace that invited them.
 * Nobody invited me anywhere: the "no workspace" page, not an empty "Operator" shell.
 */
function WorkspaceRedirect() {
  const { user } = useAuth();
  const settled = useInvitesSettled(user?.uid ?? null);
  const mine = useMyWorkspaceIds(settled);
  if (!settled || mine.isPending) return <PageFallback />;
  const ids = mine.data ?? [];
  // A failed read keeps the old target: the shell there explains what is wrong.
  if (mine.isError || ids.length > 0) {
    const target =
      mine.isError || ids.includes(DEFAULT_WORKSPACE_ID) ? DEFAULT_WORKSPACE_ID : ids[0];
    return <Navigate to={paths.home(target ?? DEFAULT_WORKSPACE_ID)} replace />;
  }
  return <NotAMember />;
}

/** The old tab segment to the new page segment. */
const LEGACY_TABS: Record<string, string> = {
  keys: 'keys',
  import: 'import-export',
  publish: 'releases',
  settings: 'settings',
  docs: 'integrations',
};

/** `/p/:projectId/<tab>` from the old UI to `/w/operator/p/:projectId/<page>`. */
export function legacyProjectTarget(projectId: string, rest: string, search = ''): string {
  const tab = rest.split('/')[0] ?? '';
  const base = paths.project(DEFAULT_WORKSPACE_ID, projectId);
  const segment = LEGACY_TABS[tab];
  return `${segment === undefined ? base : `${base}/${segment}`}${search}`;
}

function LegacyProjectRedirect() {
  const { projectId = '', '*': rest = '' } = useParams();
  const { search } = useLocation();
  return <Navigate to={legacyProjectTarget(projectId, rest, search)} replace />;
}

export function V2Routes() {
  return (
    <Routes>
      <Route path="/signin" element={page(<SignIn />)} />
      <Route path="/invite/:token" element={page(<Invite />)} />
      <Route element={<RequireSignedIn />}>
        <Route path="/" element={<WorkspaceRedirect />} />
        <Route path="/projects" element={<WorkspaceRedirect />} />
        <Route path="/p/:projectId/*" element={<LegacyProjectRedirect />} />
        <Route path="/onboarding/:project" element={page(<Onboarding />)} />
        <Route path="/w/:ws" element={<Shell />}>
          <Route index element={page(<Home />)} />
          <Route path="team" element={page(<TeamPage />)} />
          <Route path="billing" element={page(<BillingPage />)} />
          <Route path="settings/*" element={page(<WorkspaceSettingsPage />)} />
          <Route path="p/:project" element={<ProjectScope />}>
            <Route index element={page(<OverviewPage />)} />
            <Route path="keys" element={page(<KeysPage />)} />
            <Route path="keys/focus" element={page(<FocusPage />)} />
            <Route path="releases" element={page(<ReleasesPage />)} />
            <Route path="import-export" element={page(<ImportExportPage />)} />
            <Route path="integrations" element={page(<IntegrationsPage />)} />
            <Route path="settings/*" element={page(<SettingsPage />)} />
          </Route>
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
