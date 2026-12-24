import { useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, NavLink, Outlet, useLocation, useParams } from 'react-router-dom';
import type { ProjectDoc } from '@locapush/shared';
import { useAuth } from '@/auth/auth-context';
import { NewInterfaceLink } from '@/components/NewInterfaceLink';
import { ProjectSquare } from '@/components/ProjectSquare';
import { ProjectStatusPill } from '@/components/ProjectStatusPill';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  dropdownMenuItemClass,
} from '@/components/ui/dropdown-menu';
import { db } from '@/lib/firebase';
import { fetchProject, fetchProjects, unpublishedChangeCount } from '@/lib/projects';
import { cn } from '@/lib/utils';
import { ProjectContext, type ProjectValue } from '@/project/project-context';

/** The four tabs, in the order the design puts them. */
const TABS = [
  { segment: 'keys', label: 'Keys' },
  { segment: 'import', label: 'Import' },
  { segment: 'publish', label: 'Publish' },
  { segment: 'settings', label: 'Settings' },
  // Last, because it is the tab you visit once per app rather than once per edit.
  { segment: 'docs', label: 'Integration' },
] as const;

/**
 * How many target locales the grid shows when nobody has chosen yet.
 *
 * The design shows one or two columns and never all 55 — 55 columns is not a table anybody can
 * read, and every visible locale is a column the keys screen has to paint and roll a status up
 * over.
 */
const DEFAULT_VISIBLE_LOCALES = 2;

/**
 * The provider, split out and mounted with the project id as its `key`.
 *
 * That key is doing real work: `visibleLocales` is per-project state, and switching projects from
 * the switcher menu changes a route parameter without unmounting the shell. Without the key the
 * old project's locale columns would survive into the new project, where they may not even exist.
 */
function ProjectProvider({
  projectId,
  project,
  children,
}: {
  projectId: string;
  project: ProjectDoc;
  children: ReactNode;
}) {
  const [visibleLocales, setVisibleLocales] = useState<string[]>(() =>
    project.locales.slice(0, DEFAULT_VISIBLE_LOCALES),
  );

  const value = useMemo<ProjectValue>(
    () => ({ projectId, project, visibleLocales, setVisibleLocales }),
    [projectId, project, visibleLocales],
  );

  return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
}

/** The project switcher: this project, a menu of the others, and the way back out to the list. */
function ProjectSwitcher({ projectId, project }: { projectId: string; project: ProjectDoc }) {
  const { user } = useAuth();
  const uid = user?.uid ?? null;

  const { data } = useQuery({
    // The same key the projects screen uses, so opening the switcher after visiting the list
    // costs nothing.
    queryKey: ['projects', uid],
    queryFn: () => fetchProjects(db, uid ?? ''),
    enabled: uid !== null,
  });
  const others = (data ?? []).filter((item) => item.id !== projectId);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex items-center gap-2 rounded-md">
        <ProjectSquare name={project.name} size="sm" variant="solid" />
        <span className="text-[13px] font-semibold">{project.name}</span>
        <span aria-hidden="true" className="text-placeholder text-[10px]">
          ▾
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {others.length > 0 && (
          <>
            <DropdownMenuLabel>Switch project</DropdownMenuLabel>
            {others.map((item) => (
              <DropdownMenuItem key={item.id} asChild className={dropdownMenuItemClass}>
                <Link to={`/p/${item.id}/keys`} className="no-underline hover:no-underline">
                  <ProjectSquare name={item.project.name} size="sm" />
                  <span className="truncate">{item.project.name}</span>
                </Link>
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem asChild className={dropdownMenuItemClass}>
          <Link to="/projects" className="no-underline hover:no-underline">
            All projects
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The in-project shell from `2a`: the 46px header with the switcher, the four tabs, the
 * unpublished-changes pill and the Publish button, over whichever tab is showing.
 *
 * The project document is loaded HERE, once, and handed down through `ProjectContext`. No screen
 * inside a project re-reads it — the keys grid, the publish screen and settings all read the same
 * object, so they cannot disagree about the source locale or the locale list.
 */
export function ProjectShell() {
  const { projectId = '' } = useParams();
  const location = useLocation();

  const projectQuery = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => fetchProject(db, projectId),
    enabled: projectId !== '',
  });

  const countQuery = useQuery({
    queryKey: ['unpublished-count', projectId],
    queryFn: () => unpublishedChangeCount(db, projectId),
    enabled: projectId !== '',
  });

  if (projectQuery.isPending) {
    return <p className="text-muted-foreground p-6 text-sm">Loading project…</p>;
  }

  if (projectQuery.isError) {
    return (
      <p className="text-destructive p-6 text-sm" role="alert">
        Could not open this project: {projectQuery.error.message}
      </p>
    );
  }

  const project = projectQuery.data;
  // The header's Publish button appears on the Keys tab only. That is what the artboards draw:
  // `2a` (Keys) has it, and the headers of `2e` (Import), `2f` (Publish) and `1f` (Settings) do
  // not — the publish screen has its own primary button, and the other two are places you are
  // doing something else.
  const onKeysTab = location.pathname.endsWith('/keys');

  return (
    <ProjectProvider key={projectId} projectId={projectId} project={project}>
      {/*
        `h-dvh` and `overflow-hidden`, NOT `min-h-dvh`. A minimum height lets
        this column grow past the window, which gives `main` and then the grid
        an unbounded height to fill — and an unbounded scroller is not a
        scroller: TanStack Virtual measures a viewport as tall as its content
        and mounts every row. Measured, on the production build at 5,000 keys:
        with `min-h-dvh` the grid mounted 5,001 rows and 85,087 DOM nodes and
        `scrollTop` would not move; with a fixed window height it is 20 rows and
        412 nodes. The screenshots look identical either way, which is exactly
        why this needs a comment.
      */}
      <div className="flex h-dvh flex-col overflow-hidden">
        <header className="bg-card border-border-rule flex h-[46px] shrink-0 items-center gap-3.5 border-b px-4">
          <ProjectSwitcher projectId={projectId} project={project} />
          <nav aria-label="Project sections" className="ml-2 flex gap-0.5">
            {TABS.map((tab) => (
              <NavLink
                key={tab.segment}
                to={`/p/${projectId}/${tab.segment}`}
                className={({ isActive }) =>
                  cn(
                    'rounded-md px-2.5 py-1 text-[12.5px] no-underline hover:no-underline',
                    isActive
                      ? 'bg-secondary text-foreground font-semibold'
                      : 'text-muted-foreground hover:bg-accent font-medium',
                  )
                }
              >
                {tab.label}
              </NavLink>
            ))}
          </nav>
          <div className="flex-1" />
          <NewInterfaceLink />
          {countQuery.data !== undefined && (
            <ProjectStatusPill
              publishedVersion={project.publishedVersion}
              unpublishedCount={countQuery.data}
            />
          )}
          {onKeysTab && (
            <Button asChild size="sm" className="h-7 px-3 text-[12.5px]">
              <Link to={`/p/${projectId}/publish`} className="no-underline hover:no-underline">
                Publish
              </Link>
            </Button>
          )}
        </header>
        {/*
          A flex column with min-h-0, not a plain block: the grid is a flex-1
          panel that fills what is left of the window, and a block parent gives
          it no height to fill. `min-h-0` is the half that matters — without it
          a flex child refuses to shrink below its content, so the grid grows to
          fit all its rows and its own scroller never engages.
        */}
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden p-4">
          <Outlet />
        </main>
      </div>
    </ProjectProvider>
  );
}
