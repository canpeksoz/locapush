import { useEffect, useMemo, useRef } from 'react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { matchPath, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  canEditProjectSettings,
  canManageMembers,
  canPublish as roleCanPublish,
  canViewCompanies,
  DEFAULT_WORKSPACE_ID,
} from '@locapush/shared';
import { usePortalContainer } from '@/ui';
import { useAuth } from '@/auth/auth-context';
import { useTheme } from '@/theme/theme-context';
import {
  useCurrentWorkspace,
  useMyRole,
  useProjectDoc,
  useUnpublishedCount,
  useWorkspaceProjectList,
} from '../data/workspace';
import { CommandPalette, type PaletteGroup } from '../palette/CommandPalette';
import type { PaletteItem } from '../palette/palette-registry';
import { commandFor } from '../palette/shortcuts';
import { ShortcutsSheet } from '../palette/ShortcutsSheet';
import { NotAMember } from '../pages/NotAMember';
import { useInvitesSettled } from './accept-invites';
import { currentLabel, paths, projectNav, workspaceNav } from './nav';
import { useSessionPresence } from './presence';
import { ShellProvider, useShell } from './shell-context';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { TopbarProvider } from './topbar-context';

/** The mobile drawer (under 1024px): the same sidebar, sliding in from the left. */
function Drawer({ children }: { children: React.ReactNode }) {
  const { drawerOpen, setDrawerOpen } = useShell();
  const container = usePortalContainer();
  const { pathname } = useLocation();
  // Any navigation closes it.
  useEffect(() => setDrawerOpen(false), [pathname, setDrawerOpen]);
  return (
    <DialogPrimitive.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
      <DialogPrimitive.Portal container={container}>
        <DialogPrimitive.Overlay className="bg-scrim fixed inset-0 z-40 lg:hidden" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed inset-y-0 left-0 z-50 flex outline-none lg:hidden"
        >
          <DialogPrimitive.Title className="sr-only">Navigation</DialogPrimitive.Title>
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function ShellFrame() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // Read from the URL rather than `useParams`: a layout route does not see its children's params.
  const projectMatch = matchPath('/w/:ws/p/:project/*', pathname);
  const wsMatch = matchPath('/w/:ws/*', pathname);
  const ws = wsMatch?.params.ws ?? DEFAULT_WORKSPACE_ID;
  const projectId = projectMatch?.params.project;
  useSessionPresence(ws);
  const shell = useShell();
  const { resolvedTheme, setTheme } = useTheme();

  const workspace = useCurrentWorkspace(ws);
  const { projects } = useWorkspaceProjectList(ws);
  const { effectiveRole, notAMember } = useMyRole(ws);
  const { user } = useAuth();
  // Not before the sign-in's `acceptInvites` has answered: that call is what makes an invited
  // person a member, and it invalidates the role read when it does.
  const invitesSettled = useInvitesSettled(user?.uid ?? null);
  const showNotAMember = notAMember && invitesSettled;
  const projectQuery = useProjectDoc(projectId);
  const countQuery = useUnpublishedCount(projectId);
  const project = projectQuery.data;

  const nav = projectId !== undefined ? projectNav(ws, projectId) : workspaceNav(ws).top;
  const fallbackTitle = /\/keys\/focus\/?$/.test(pathname)
    ? 'Focus mode'
    : (currentLabel([...nav, ...workspaceNav(ws).bottom], pathname) ?? '');
  const canPublish = roleCanPublish(effectiveRole);

  // Global shortcuts: ⌘K, ?, [, ⌘P and the G chords (see palette/shortcuts.ts for which keys
  // the shell leaves to pages).
  const chord = useRef<number | null>(null);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const command = commandFor(event, chord.current, Date.now());
      if (command === 'chord-start') {
        chord.current = Date.now();
        return;
      }
      chord.current = null;
      if (command === null) return;
      // Inside an open overlay only ⌘K means anything; the overlay owns the rest.
      const inOverlay =
        event.target instanceof Element && event.target.closest('[role="dialog"]') !== null;
      if (inOverlay && command.kind !== 'palette') return;
      switch (command.kind) {
        case 'palette':
          event.preventDefault();
          shell.setShortcutsOpen(false);
          shell.setPaletteOpen(!shell.paletteOpen);
          return;
        case 'shortcuts':
          event.preventDefault();
          shell.setShortcutsOpen(true);
          return;
        case 'rail':
          event.preventDefault();
          shell.toggleRail();
          return;
        case 'publish':
          if (projectId === undefined) return;
          // Always ours on a project page: the browser's Print dialog is never what was meant.
          event.preventDefault();
          // Product ruling 2026-11-11: ⌘P is "Review and publish", so it opens the review sheet
          // (`?review=1`; the page keeps it shut when there is nothing to publish), and it does
          // nothing for a role that cannot publish.
          if (!canPublish) return;
          void navigate(`${paths.releases(ws, projectId)}?review=1`);
          return;
        case 'go':
          if (projectId === undefined) return;
          event.preventDefault();
          void navigate(
            command.section === 'releases'
              ? paths.releases(ws, projectId)
              : command.section === 'keys'
                ? paths.keys(ws, projectId)
                : paths.project(ws, projectId),
          );
          return;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canPublish, navigate, projectId, shell, ws]);

  const paletteGroups = useMemo<PaletteGroup[]>(() => {
    const pages: PaletteItem[] = [];
    const projectName = project?.name ?? '';
    if (projectId !== undefined) {
      for (const item of projectNav(ws, projectId)) {
        pages.push({
          id: `page:${item.id}`,
          label: item.label,
          meta: projectName,
          perform: ({ navigate: go }) => go(item.to),
        });
      }
    }
    pages.push(
      {
        id: 'page:home',
        label: 'Home',
        meta: workspace.name,
        perform: ({ navigate: go }) => go(paths.home(ws)),
      },
      {
        id: 'page:team',
        label: 'Team',
        meta: workspace.name,
        keywords: 'members invite roles',
        perform: ({ navigate: go }) => go(paths.team(ws)),
      },
      {
        id: 'page:billing',
        label: 'Billing & usage',
        meta: workspace.name,
        keywords: 'pay plan invoice',
        perform: ({ navigate: go }) => go(paths.billing(ws)),
      },
    );

    const projectItems: PaletteItem[] = projects
      .filter((item) => item.id !== projectId)
      .map((item) => ({
        id: `project:${item.id}`,
        label: item.project.name,
        meta: 'Switch project',
        perform: ({ navigate: go }) => go(paths.project(ws, item.id)),
      }));

    const actions: PaletteItem[] = [];
    if (projectId !== undefined) {
      actions.push({
        id: 'action:new-key',
        label: 'New key',
        kbd: 'N',
        // The Keys page owns the editor; `?new=1` asks it to open the new key row.
        perform: ({ navigate: go }) => go(`${paths.keys(ws, projectId)}?new=1`),
      });
      if (canPublish) {
        const count = countQuery.data;
        actions.push({
          id: 'action:publish',
          label: 'Publish changes',
          meta: count !== undefined && count > 0 ? `${count} not published` : undefined,
          kbd: '⌘ P',
          perform: ({ navigate: go }) => go(paths.releases(ws, projectId)),
        });
      }
    }
    if (canManageMembers(effectiveRole)) {
      actions.push({
        id: 'action:invite',
        label: 'Invite teammate',
        perform: ({ navigate: go }) => go(paths.team(ws)),
      });
    }
    if (canEditProjectSettings(effectiveRole)) {
      actions.push({
        id: 'action:new-project',
        label: 'New project',
        perform: ({ navigate: go }) => go(`${paths.home(ws)}?new=project`),
      });
    }
    actions.push(
      {
        id: 'action:theme',
        label: resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
        keywords: 'theme dark light mode appearance',
        perform: ({ close }) => {
          close();
          setTheme(resolvedTheme === 'dark' ? 'light' : 'dark');
        },
      },
      {
        id: 'action:sidebar',
        label: 'Toggle sidebar',
        kbd: '[',
        perform: ({ close }) => {
          close();
          shell.toggleRail();
        },
      },
      {
        id: 'action:shortcuts',
        label: 'Keyboard shortcuts',
        kbd: '?',
        perform: ({ close }) => {
          close();
          shell.setShortcutsOpen(true);
        },
      },
    );
    return [
      { title: 'Pages', items: pages },
      { title: 'Projects', items: projectItems },
      { title: 'Actions', items: actions },
    ];
  }, [
    canPublish,
    countQuery.data,
    effectiveRole,
    project?.name,
    projectId,
    projects,
    resolvedTheme,
    setTheme,
    shell,
    workspace.name,
    ws,
  ]);

  const sidebarProps = {
    ws,
    workspaceName: workspace.name,
    projects,
    projectId,
    project,
    keysBadge: shell.keysBadge,
    // Settings › Companies in the account menu (2026-11-09).
    showCompanies: canViewCompanies(effectiveRole),
  };

  // No sidebar, palette or topbar around it: they would name a workspace this person is not in.
  if (showNotAMember) return <NotAMember ws={ws} />;

  return (
    <div className="bg-card text-foreground flex h-dvh overflow-hidden">
      <div className="hidden lg:flex">
        <Sidebar {...sidebarProps} rail={shell.rail} />
      </div>
      <Drawer>
        <Sidebar {...sidebarProps} onNavigate={() => shell.setDrawerOpen(false)} />
      </Drawer>
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          fallbackTitle={fallbackTitle}
          ws={ws}
          projectId={projectId}
          project={project}
          unpublished={countQuery.data}
          canPublish={canPublish}
        />
        {/*
          `min-h-0` + `overflow-hidden`, as in the old ProjectShell: a page with a virtual scroller
          (Keys) needs a bounded height to fill, and an unbounded one mounts every row.
          `tabIndex={0}`: <main> is the scroll container, and a page with nothing focusable in it
          (Billing at 390, where every plan button is disabled) could not be scrolled by keyboard
          (axe scrollable-region-focusable, serious; lane F, e2e/v2-pages.spec.ts).
        */}
        <main
          id="main"
          tabIndex={0}
          className="focus-visible:ring-ring/40 flex min-h-0 flex-1 flex-col overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset"
        >
          <Outlet />
        </main>
      </div>
      <CommandPalette
        open={shell.paletteOpen}
        onOpenChange={shell.setPaletteOpen}
        groups={paletteGroups}
        navigate={(to) => void navigate(to)}
        onShowShortcuts={() => shell.setShortcutsOpen(true)}
      />
      <ShortcutsSheet open={shell.shortcutsOpen} onOpenChange={shell.setShortcutsOpen} />
    </div>
  );
}

/** The v2 app shell around every workspace and project page. */
export function Shell() {
  return (
    <ShellProvider>
      <TopbarProvider>
        <ShellFrame />
      </TopbarProvider>
    </ShellProvider>
  );
}
