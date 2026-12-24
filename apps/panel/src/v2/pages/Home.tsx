import { useMemo, useState, type FormEvent } from 'react';
import { FolderPlus, History } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  activitySummary,
  actorDisplayName,
  canEditProjectSettings,
  canManageMembers,
  charactersSentInMonth,
  isActivityType,
  isProjectArchived,
  MT_PROVIDERS,
  NEVER_PUBLISHED_VERSION,
} from '@locapush/shared';
import { useAuth } from '@/auth/auth-context';
import {
  formatCount,
  formatShortDate,
  platformLabel,
  userInitials,
} from '@/project/project-identity';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Dot,
  EmptyState,
  Input,
  Search,
  Skeleton,
  SkeletonGroup,
  UsageMeter,
} from '@/ui';
import {
  useActivity,
  useCreateProject,
  useWorkspaceId,
  liveKeyCount,
  useDeprecatedKeyCounts,
  useMyRole,
  useWorkspaceProjectList,
  type ActivityItem,
  type ProjectListItem,
} from '../data/workspace';
import { initialOf, paths, projectColour } from '../shell/nav';
import { useTopbar } from '../shell/topbar-context';
import { onboardingVisible } from './OnboardingSteps';
import { calendarDaysAgo } from './overview/parts';

/** "Good morning, Cem": the first name from Google, else nothing after the greeting. */
export function greeting(hour: number, displayName: string | null | undefined): string {
  const part = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const first = (displayName ?? '').trim().split(/\s+/)[0];
  return first ? `${part}, ${first}` : part;
}

/** Dates relative under 7 days ("2 days ago"), absolute after (guideline section 7). */
export function relativeTime(date: Date, now: Date): string {
  const seconds = Math.max(0, Math.round((now.getTime() - date.getTime()) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  // Calendar days, like `relativeDate` on Releases, so both say the same about one release.
  const days = Math.max(1, calendarDaysAgo(date, now));
  if (days < 7) return `${days} ${days === 1 ? 'day' : 'days'} ago`;
  return formatShortDate(date);
}

/** Auto translation characters sent this month across every project and engine; null if none recorded. */
export function mtCharactersThisMonth(
  projects: readonly ProjectListItem[],
  now: Date,
): number | null {
  let total: number | null = null;
  for (const { project } of projects) {
    for (const provider of MT_PROVIDERS) {
      const sent = charactersSentInMonth(project.mtUsage, now, provider);
      if (sent !== undefined) total = (total ?? 0) + sent;
    }
  }
  return total;
}

function ProjectCard({
  ws,
  item,
  keyCount,
}: {
  ws: string;
  item: ProjectListItem;
  /** Live keys (item 3): the project's `keyCount` less its deprecated keys. */
  keyCount: number;
}) {
  const { project, unpublishedCount, publishedAt } = item;
  const archived = isProjectArchived(project);
  const published = project.publishedVersion !== NEVER_PUBLISHED_VERSION;
  const setup = onboardingVisible(project);
  const meta =
    project.keyCount === 0
      ? 'No strings yet'
      : `${formatCount(keyCount)} keys · ${formatCount(project.locales.length)} ${project.locales.length === 1 ? 'language' : 'languages'}`;
  const release = published
    ? `Live v${project.publishedVersion}${publishedAt ? ` · ${formatShortDate(publishedAt)}` : ''}`
    : 'Draft';

  return (
    <article className="border-border bg-card rounded-card hover:border-border-strong relative flex flex-col gap-4 border p-[18px] transition-colors">
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          style={{ background: projectColour(project.name) }}
          className="flex size-8 shrink-0 items-center justify-center rounded-[8px] font-semibold text-white"
        >
          {initialOf(project.name)}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="m-0 truncate text-[14px] font-semibold">
            {/* The whole card is the link (stretched), with one accessible name. */}
            <Link
              to={paths.project(ws, item.id)}
              className="text-foreground focus-visible:ring-ring/30 rounded-control no-underline outline-none after:absolute after:inset-0 after:content-[''] hover:no-underline focus-visible:ring-[3px]"
            >
              {project.name}
            </Link>
          </h3>
          <span className="text-muted-foreground text-[12px]">
            {platformLabel(project.platform)}
          </span>
        </div>
      </div>
      <div className="text-muted-foreground text-[13px]">{meta}</div>
      <div className="border-border-hairline flex flex-wrap items-center gap-2 border-t pt-3 text-[12px]">
        <span className="text-muted-foreground inline-flex items-center gap-1.5">
          <Dot tone={published ? 'success' : 'faint'} />
          {release}
        </span>
        <span className="flex-1" />
        {archived ? (
          <span className="text-muted-foreground">Archived</span>
        ) : setup && !published ? (
          <Link
            to={paths.onboarding(item.id)}
            className="text-primary-ink relative z-10 font-medium"
          >
            Finish setup
          </Link>
        ) : published && unpublishedCount > 0 ? (
          <span className="text-warning-foreground">
            {formatCount(unpublishedCount)} {unpublishedCount === 1 ? 'change' : 'changes'} not
            published
          </span>
        ) : published ? (
          <span className="text-muted-foreground">Up to date</span>
        ) : null}
      </div>
    </article>
  );
}

/**
 * The sentence after the name. The server stores it (`payload.summary`); for an entry without one,
 * a type the feed knows is phrased by the same shared builder the server used (item 5a), so it
 * never prints as its identifier. Only an unknown type falls back to its spaced-out name.
 */
export function activityWhat(item: ActivityItem): string {
  if (typeof item.payload.summary === 'string') return item.payload.summary;
  if (isActivityType(item.type)) return activitySummary(item.type, 'a project', item.payload);
  return item.type.replace(/[._-]+/g, ' ');
}

function ActivityRow({
  item,
  now,
  viewer,
}: {
  item: ActivityItem;
  now: Date;
  /** The signed-in person: their own entries are named by their display name. */
  viewer: { uid: string; displayName?: string | null } | null;
}) {
  const stored = typeof item.payload.actorName === 'string' ? item.payload.actorName : '';
  const who = actorDisplayName(stored, item.actor, viewer) || 'Someone';
  const what = activityWhat(item);
  return (
    <li className="flex gap-2.5 px-4 py-2.5 text-[13px]">
      <span
        aria-hidden="true"
        className="bg-subtle flex size-6 shrink-0 items-center justify-center rounded-full text-[10px] font-medium"
      >
        {userInitials(who, null)}
      </span>
      <span className="flex flex-col">
        <span>
          <span className="font-medium">{who}</span> {what}
        </span>
        {item.at && (
          <span className="text-muted-foreground text-[12px]">{relativeTime(item.at, now)}</span>
        )}
      </span>
    </li>
  );
}

function NewProjectDialog({
  ws,
  open,
  onOpenChange,
}: {
  ws: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [name, setName] = useState('');
  const create = useCreateProject(ws);
  const navigate = useNavigate();
  const trimmed = name.trim();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (trimmed === '' || create.isPending) return;
    create.mutate(
      { name: trimmed },
      { onSuccess: (projectId) => void navigate(paths.onboarding(projectId)) },
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setName('');
          create.reset();
        }
      }}
    >
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Name your project</DialogTitle>
            <DialogDescription>One project per app. You can add more later.</DialogDescription>
          </DialogHeader>
          <label className="flex flex-col gap-1.5 text-[13px] font-medium">
            Project name
            <Input
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={80}
            />
          </label>
          {create.isError && (
            <p role="alert" className="text-destructive m-0 text-[13px]">
              We couldn&apos;t create the project. Try again.
            </p>
          )}
          <DialogFooter>
            <Button onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={trimmed === '' || create.isPending}>
              Continue
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Workspace home (Home artboard, PDF p15-16; mobile MHome, p42). */
export default function Home() {
  const ws = useWorkspaceId();
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState('');
  const [creatingByButton, setCreatingByButton] = useState(false);
  // The palette's "New project" lands here with `?new=project`, which opens the dialog too.
  const creating = creatingByButton || params.get('new') === 'project';
  const setCreating = (open: boolean) => {
    setCreatingByButton(open);
    if (!open && params.get('new') !== null) {
      const next = new URLSearchParams(params);
      next.delete('new');
      setParams(next, { replace: true });
    }
  };
  const { projects, archivedProjects, isPending, isError } = useWorkspaceProjectList(ws);
  const [showArchived, setShowArchived] = useState(false);
  const activity = useActivity(ws);
  const now = useMemo(() => new Date(), []);

  // Offer only what the rules would let this role do (a refused create read as "try again").
  const { effectiveRole } = useMyRole(ws);
  const canCreate = canEditProjectSettings(effectiveRole);
  const canInvite = canManageMembers(effectiveRole);

  useTopbar({
    title: greeting(now.getHours(), user?.displayName),
    actions: (
      <>
        {canInvite ? (
          <Button asChild className="hidden sm:inline-flex">
            <Link to={paths.team(ws)}>Invite teammate</Link>
          </Button>
        ) : null}
        {canCreate ? (
          <Button variant="primary" onClick={() => setCreating(true)}>
            New project
          </Button>
        ) : null}
      </>
    ),
  });

  const needle = filter.trim().toLowerCase();
  const matching = (items: readonly ProjectListItem[]) =>
    needle === ''
      ? items
      : items.filter((item) => item.project.name.toLowerCase().includes(needle));
  const shown = matching(projects);
  const shownArchived = matching(archivedProjects);
  // Item 3: live keys only. `keyCount` counts deprecated keys too (they still ship).
  const deprecated = useDeprecatedKeyCounts(
    [...projects, ...archivedProjects].map((item) => item.id),
  );
  const keysOf = (item: ProjectListItem) =>
    liveKeyCount(item.project.keyCount, deprecated[item.id]);
  const totalKeys = projects.reduce((sum, item) => sum + keysOf(item), 0);
  const mtCharacters = mtCharactersThisMonth(projects, now);

  return (
    <div className="flex flex-wrap items-start gap-6 p-4 sm:p-6">
      <section
        aria-labelledby="home-projects"
        className="flex min-w-0 flex-[999_1_560px] flex-col gap-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="home-projects" className="m-0 flex-1 text-[14px] font-semibold">
            Projects{' '}
            {!isPending && (
              <span className="text-muted-foreground font-normal">{projects.length}</span>
            )}
          </h2>
          {projects.length > 3 && (
            <Search
              value={filter}
              onValueChange={setFilter}
              placeholder="Search projects"
              aria-label="Search projects"
              className="w-[220px]"
            />
          )}
        </div>
        {isPending ? (
          <SkeletonGroup
            label="Loading projects"
            className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3"
          >
            {[0, 1].map((n) => (
              <Skeleton key={n} className="rounded-card h-[150px] w-full" />
            ))}
          </SkeletonGroup>
        ) : isError ? (
          <EmptyState
            title="We couldn't load your projects"
            description="Check your connection and reload the page."
          />
        ) : projects.length === 0 && archivedProjects.length > 0 ? (
          <EmptyState
            icon={FolderPlus}
            headingLevel={3}
            title="No active projects"
            description="Every project here is archived. Show archived to open one."
            actions={
              canCreate ? (
                <Button variant="primary" onClick={() => setCreating(true)}>
                  New project
                </Button>
              ) : undefined
            }
          />
        ) : projects.length === 0 ? (
          <EmptyState
            icon={FolderPlus}
            headingLevel={3}
            title="No projects yet"
            description={
              canCreate
                ? "Create one for your app and we'll walk you through setup."
                : 'An admin or developer in this workspace creates projects. Ask one to add you to the first.'
            }
            actions={
              canCreate ? (
                <Button variant="primary" onClick={() => setCreating(true)}>
                  New project
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
            {shown.map((item) => (
              <ProjectCard key={item.id} ws={ws} item={item} keyCount={keysOf(item)} />
            ))}
          </div>
        )}
        {!isPending && archivedProjects.length > 0 && (
          <div className="flex flex-col gap-3">
            <div>
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={showArchived}
                aria-controls="home-archived"
                onClick={() => setShowArchived((open) => !open)}
              >
                {showArchived ? 'Hide archived' : `Show archived (${archivedProjects.length})`}
              </Button>
            </div>
            {showArchived && (
              <section id="home-archived" aria-labelledby="home-archived-heading">
                <h3 id="home-archived-heading" className="sr-only">
                  Archived projects
                </h3>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
                  {shownArchived.map((item) => (
                    <ProjectCard key={item.id} ws={ws} item={item} keyCount={keysOf(item)} />
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </section>

      <aside className="flex max-w-full flex-[1_1_300px] flex-col gap-6 lg:max-w-[360px]">
        <section
          aria-labelledby="home-activity"
          className="border-border bg-card rounded-card border"
        >
          <h2
            id="home-activity"
            className="border-border-hairline m-0 border-b px-4 py-3.5 text-[14px] font-semibold"
          >
            Activity
          </h2>
          {activity.data !== undefined && activity.data.length > 0 ? (
            <ol className="m-0 list-none p-0 py-1">
              {activity.data.map((item) => (
                <ActivityRow key={item.id} item={item} now={now} viewer={user} />
              ))}
            </ol>
          ) : activity.isLoading ? (
            <SkeletonGroup label="Loading activity" className="flex flex-col gap-3 p-4">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-2/3" />
            </SkeletonGroup>
          ) : (
            <EmptyState
              bare
              icon={History}
              headingLevel={3}
              title="No activity yet"
              description="Publishes, imports and reviews show up here."
            />
          )}
        </section>
        <section
          aria-labelledby="home-usage"
          className="border-border bg-card rounded-card flex flex-col gap-3.5 border p-4"
        >
          <div className="flex items-baseline justify-between">
            <h2 id="home-usage" className="m-0 text-[14px] font-semibold">
              Usage this month
            </h2>
            <Link to={paths.billing(ws)} className="text-primary-ink text-[12px] font-medium">
              Billing
            </Link>
          </div>
          {isPending ? (
            <SkeletonGroup label="Loading usage" className="flex flex-col gap-3">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-full" />
            </SkeletonGroup>
          ) : (
            <>
              <UsageMeter label="Keys" value={totalKeys} limit={null} />
              {/* Characters sent to per-character engines; token-billed engines are not in it. */}
              <UsageMeter
                label="Auto translation"
                value={mtCharacters}
                limit={null}
                format={(n) => `${formatCount(n)} chars`}
              />
              {/* The CDN logs no requests anywhere this panel can read. */}
              <UsageMeter label="App requests" value={null} limit={null} />
            </>
          )}
        </section>
      </aside>

      <NewProjectDialog ws={ws} open={creating} onOpenChange={setCreating} />
    </div>
  );
}
