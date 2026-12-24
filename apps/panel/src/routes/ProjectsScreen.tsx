import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { NEVER_PUBLISHED_VERSION } from '@locapush/shared';
import { useAuth } from '@/auth/auth-context';
import { ProjectSquare } from '@/components/ProjectSquare';
import { ProjectStatusPill } from '@/components/ProjectStatusPill';
import { Button } from '@/components/ui/button';
import { Pill } from '@/components/ui/pill';
import { db } from '@/lib/firebase';
import { fetchProjects, type ProjectListItem } from '@/lib/projects';
import { cn } from '@/lib/utils';
import {
  formatVersion,
  platformLabel,
  projectsSubtitle,
  projectSummary,
  publishedLine,
} from '@/project/project-identity';
import { NewProjectDialog } from '@/routes/NewProjectDialog';

function ProjectCard({ item }: { item: ProjectListItem }) {
  const { project } = item;

  return (
    <li>
      <Link
        to={`/p/${item.id}/keys`}
        className="bg-card border-border flex items-center gap-3.5 rounded-xl border px-[18px] py-4 no-underline hover:border-[#C9CEEA] hover:no-underline hover:shadow-[0_1px_4px_rgba(76,91,212,.08)]"
      >
        <ProjectSquare name={project.name} size="lg" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-foreground text-sm font-semibold">{project.name}</span>
            <Pill tone="info" className="text-[10.5px]">
              {platformLabel(project.platform)}
            </Pill>
          </div>
          <div className="text-muted-foreground mt-[3px] text-xs">{projectSummary(project)}</div>
        </div>
        <div className="text-right">
          <div
            className={cn(
              'font-mono text-xs font-medium',
              project.publishedVersion === NEVER_PUBLISHED_VERSION
                ? 'text-faint'
                : 'text-[#3E3E45]',
            )}
          >
            {formatVersion(project.publishedVersion)}
          </div>
          <div className="text-faint mt-0.5 text-[11.5px]">
            {publishedLine(project.publishedVersion, item.publishedAt)}
          </div>
        </div>
        <ProjectStatusPill
          publishedVersion={project.publishedVersion}
          unpublishedCount={item.unpublishedCount}
        />
      </Link>
    </li>
  );
}

/** The global projects screen from `1a`: a centred 920px column, one card per project. */
export function ProjectsScreen() {
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  const [dialogOpen, setDialogOpen] = useState(false);

  const { data, isPending, error } = useQuery({
    queryKey: ['projects', uid],
    queryFn: () => fetchProjects(db, uid ?? ''),
    enabled: uid !== null,
  });

  const projects = data ?? [];
  // The count is only ever rendered from a query that HAS answered. `data === undefined` covers
  // all three ways it may not have: still pending, not started because there is no uid yet, and
  // failed — in every one of them `projects.length` is 0 for a reason that has nothing to do with
  // how many projects exist.
  const knownCount = data === undefined ? null : projects.length;

  return (
    <div className="mx-auto max-w-[920px] px-6 py-12">
      <div className="mb-5 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Projects</h1>
          <p className="text-muted-foreground mt-0.5 text-[12.5px]">
            {projectsSubtitle(knownCount)}
          </p>
        </div>
        <Button
          size="sm"
          onClick={() => {
            setDialogOpen(true);
          }}
        >
          + New project
        </Button>
      </div>

      {uid === null || isPending ? (
        <p className="text-muted-foreground text-sm">Loading projects…</p>
      ) : error !== null ? (
        <p className="text-destructive text-sm" role="alert">
          Could not load projects: {error.message}
        </p>
      ) : projects.length === 0 ? (
        <section className="bg-card border-border rounded-xl border px-6 py-20 text-center">
          <h2 className="text-[15px] font-semibold">No projects yet</h2>
          <p className="text-muted-foreground mx-auto mt-1.5 max-w-[340px] text-[12.5px] leading-relaxed">
            A project groups the translation keys for one app, together with the locales it ships
            in.
          </p>
          <div className="mt-4 flex justify-center">
            <Button
              size="sm"
              onClick={() => {
                setDialogOpen(true);
              }}
            >
              Create your first project
            </Button>
          </div>
        </section>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {projects.map((item) => (
            <ProjectCard key={item.id} item={item} />
          ))}
        </ul>
      )}

      <NewProjectDialog open={dialogOpen} onOpenChange={setDialogOpen} />
    </div>
  );
}
