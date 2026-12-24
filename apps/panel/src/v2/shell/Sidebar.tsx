import { ChevronsUpDown, Check } from 'lucide-react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import type { ProjectDoc } from '@locapush/shared';
import { cn } from '@/lib/utils';
import { ProgressBar } from '@/ui';
import type { ProjectListItem } from '@/lib/projects';
import { ONBOARDING_STEPS, onboardingVisible, stepsDone } from '../pages/OnboardingSteps';
import { AccountMenu } from './AccountMenu';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from './menu';
import {
  initialOf,
  isCurrent,
  paths,
  projectColour,
  projectNav,
  workspaceNav,
  type NavItem,
} from './nav';

export interface SidebarProps {
  ws: string;
  workspaceName: string;
  projects: readonly ProjectListItem[];
  /** The open project, when on a project page. */
  projectId?: string | undefined;
  project?: ProjectDoc | undefined;
  /** The 56px icon rail instead of the 220px sidebar. */
  rail?: boolean | undefined;
  /** Running-translation count on the Keys item; absent or 0 shows nothing. */
  keysBadge?: number | undefined;
  /** Called after a navigation, so the mobile drawer can close. */
  onNavigate?: (() => void) | undefined;
  /** The account menu offers Settings › Companies (owner and admin; 2026-11-09). */
  showCompanies?: boolean | undefined;
}

function Avatar({ name, colour, size = 24 }: { name: string; colour: string; size?: 24 | 20 }) {
  return (
    <span
      aria-hidden="true"
      style={{ background: colour }}
      className={cn(
        'rounded-control flex shrink-0 items-center justify-center font-semibold text-white',
        size === 24 ? 'size-6 text-[12px]' : 'size-5 text-[11px]',
      )}
    >
      {initialOf(name)}
    </span>
  );
}

const WORKSPACE_COLOUR = '#18181B';

/** Top of the sidebar: where you are (project or workspace) and a menu to go elsewhere. */
function Switcher({
  ws,
  workspaceName,
  projects,
  projectId,
  project,
  rail,
}: Pick<SidebarProps, 'ws' | 'workspaceName' | 'projects' | 'projectId' | 'project' | 'rail'>) {
  const label = project?.name ?? workspaceName;
  const colour = project ? projectColour(project.name) : WORKSPACE_COLOUR;
  return (
    <Menu>
      {/* Named by content so the visible label is in the name (WCAG 2.5.3; see AccountMenu). */}
      <MenuTrigger
        className={cn(
          'rounded-control hover:bg-accent focus-visible:ring-ring/30 mb-3 flex items-center gap-2.5 px-2 py-1.5 text-left text-[14px] font-medium outline-none focus-visible:ring-[3px]',
          rail && 'justify-center px-0',
        )}
      >
        <Avatar name={label} colour={colour} />
        <span className="sr-only">Switch workspace or project, current:</span>{' '}
        <span className={rail ? 'sr-only' : 'min-w-0 flex-1 truncate'}>{label}</span>
        {!rail && <ChevronsUpDown aria-hidden="true" className="text-muted-foreground size-3.5" />}
      </MenuTrigger>
      <MenuContent className="w-[240px]">
        <MenuLabel>Workspace</MenuLabel>
        <MenuItem asChild>
          <Link to={paths.home(ws)}>
            <Avatar name={workspaceName} colour={WORKSPACE_COLOUR} size={20} />
            <span className="flex-1 truncate">{workspaceName}</span>
            {project === undefined && <Check aria-label="Current" />}
          </Link>
        </MenuItem>
        {projects.length > 0 && (
          <>
            <MenuSeparator />
            <MenuLabel>Projects</MenuLabel>
            {projects.map((item) => (
              <MenuItem asChild key={item.id}>
                <Link to={paths.project(ws, item.id)}>
                  <Avatar
                    name={item.project.name}
                    colour={projectColour(item.project.name)}
                    size={20}
                  />
                  <span className="flex-1 truncate">{item.project.name}</span>
                  {item.id === projectId && <Check aria-label="Current" />}
                </Link>
              </MenuItem>
            ))}
          </>
        )}
      </MenuContent>
    </Menu>
  );
}

function NavRow({
  item,
  rail,
  badge,
  onNavigate,
}: {
  item: NavItem;
  rail: boolean;
  badge?: number | undefined;
  onNavigate?: (() => void) | undefined;
}) {
  const { pathname } = useLocation();
  const current = isCurrent(item, pathname);
  const Icon = item.icon;
  const showBadge = badge !== undefined && badge > 0;
  return (
    <NavLink
      to={item.to}
      end={item.end ?? false}
      onClick={onNavigate}
      aria-current={current ? 'page' : undefined}
      aria-label={
        rail ? (showBadge ? `${item.label}, ${badge} translating` : item.label) : undefined
      }
      title={rail ? item.label : undefined}
      className={cn(
        'rounded-control focus-visible:ring-ring/30 relative flex items-center gap-2.5 px-2 py-1.5 text-[14px] font-medium no-underline outline-none hover:no-underline focus-visible:ring-[3px]',
        current
          ? 'bg-secondary text-foreground'
          : 'text-subtle-foreground hover:bg-accent hover:text-foreground',
        rail && 'justify-center px-0',
      )}
    >
      <Icon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.5} />
      {!rail && <span className="min-w-0 flex-1 truncate">{item.label}</span>}
      {showBadge &&
        (rail ? (
          <span
            aria-hidden="true"
            className="bg-primary absolute top-1 right-2 size-1.5 rounded-full"
          />
        ) : (
          <span
            data-slot="keys-badge"
            className="bg-primary-tint text-primary-ink rounded-full px-1.5 text-[11px] leading-[18px] font-medium tabular-nums"
          >
            <span className="sr-only">, translating </span>
            {badge}
          </span>
        ))}
    </NavLink>
  );
}

/** Onboarding checklist card, pinned above the account until the project is set up. */
function Checklist({ projectId, project }: { projectId: string; project: ProjectDoc }) {
  const done = stepsDone(project);
  const count = done.filter(Boolean).length;
  const next = ONBOARDING_STEPS.find((step) => !done[step.step - 1]);
  return (
    <section
      aria-label="Setup checklist"
      className="border-border bg-card rounded-card mb-2 flex flex-col gap-2 border p-3 text-[13px]"
    >
      <div className="flex items-baseline justify-between">
        <span className="font-medium">Set up {project.name}</span>
        <span className="text-muted-foreground text-[12px] tabular-nums">
          {count}/{ONBOARDING_STEPS.length}
        </span>
      </div>
      <ProgressBar value={(count / ONBOARDING_STEPS.length) * 100} label="Setup progress" />
      <ol className="m-0 flex list-none flex-col gap-1 p-0 text-[12px]">
        {ONBOARDING_STEPS.map((step) => (
          <li
            key={step.step}
            className={cn(
              'flex items-center gap-2',
              done[step.step - 1] ? 'text-muted-foreground line-through' : '',
            )}
          >
            <span aria-hidden="true">{done[step.step - 1] ? '✓' : '○'}</span>
            {step.label}
            <span className="sr-only">{done[step.step - 1] ? ', done' : ', to do'}</span>
          </li>
        ))}
      </ol>
      {next && (
        <Link to={paths.onboarding(projectId)} className="text-primary-ink text-[12px] font-medium">
          Continue setup
        </Link>
      )}
    </section>
  );
}

/**
 * The sidebar (Side artboard, PDF p45): 220px, or a 56px icon rail. Workspace pages list Home and
 * the projects; project pages list the project's seven sections. Team and Billing sit at the
 * bottom, above the onboarding checklist and the account button.
 */
export function Sidebar({
  ws,
  workspaceName,
  projects,
  projectId,
  project,
  rail = false,
  keysBadge,
  onNavigate,
  showCompanies = false,
}: SidebarProps) {
  const ws_ = workspaceNav(ws);
  const top = projectId !== undefined ? projectNav(ws, projectId) : ws_.top;
  const showChecklist =
    !rail && projectId !== undefined && project !== undefined && onboardingVisible(project);

  return (
    <nav
      aria-label="Main"
      data-rail={rail || undefined}
      className={cn(
        'bg-background border-border flex h-full flex-col gap-0.5 overflow-y-auto border-r px-2.5 py-3',
        rail ? 'w-14' : 'w-[220px]',
      )}
    >
      <Switcher
        ws={ws}
        workspaceName={workspaceName}
        projects={projects}
        projectId={projectId}
        project={project}
        rail={rail}
      />
      {top.map((item) => (
        <NavRow
          key={item.id}
          item={item}
          rail={rail}
          badge={item.id === 'keys' ? keysBadge : undefined}
          onNavigate={onNavigate}
        />
      ))}
      {projectId === undefined && !rail && projects.length > 0 && (
        <>
          <div className="text-muted-foreground px-2 pt-4 pb-1.5 text-[12px]">Projects</div>
          {projects.map((item) => (
            <Link
              key={item.id}
              to={paths.project(ws, item.id)}
              onClick={onNavigate}
              className="rounded-control text-subtle-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring/30 flex items-center gap-2.5 px-2 py-1.5 text-[14px] font-medium no-underline outline-none hover:no-underline focus-visible:ring-[3px]"
            >
              <span
                aria-hidden="true"
                style={{ background: projectColour(item.project.name) }}
                className="size-2 shrink-0 rounded-[3px]"
              />
              <span className="min-w-0 flex-1 truncate">{item.project.name}</span>
            </Link>
          ))}
        </>
      )}
      <div className="flex-1" />
      {showChecklist && <Checklist projectId={projectId} project={project} />}
      {ws_.bottom.map((item) => (
        <NavRow key={item.id} item={item} rail={rail} onNavigate={onNavigate} />
      ))}
      <AccountMenu
        ws={ws}
        workspaceName={workspaceName}
        // Docs is a project's Integrations page; outside a project, the first listed one's.
        project={projectId ?? projects[0]?.id}
        rail={rail}
        showCompanies={showCompanies}
      />
    </nav>
  );
}
