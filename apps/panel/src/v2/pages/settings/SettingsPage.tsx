import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import type { ProjectDoc } from '@locapush/shared';
import { EmptyState, Skeleton, SkeletonGroup } from '@/ui';
import { cn } from '@/lib/utils';
import { useProjectDoc, useProjectId, useWorkspaceId } from '@/v2/data/project';
import { PageBody, useTopbar } from '../overview/parts';
import { AutoTranslationSettings } from './AutoTranslationSettings';
import { DangerZoneSettings } from './DangerZoneSettings';
import { GeneralSettings } from './GeneralSettings';
import { LanguagesSettings } from './LanguagesSettings';

/** The settings sub pages, in sub-nav order. The sidebar's "Auto translate" points at the third. */
export const SETTINGS_SECTIONS = [
  { path: 'general', label: 'General' },
  { path: 'languages', label: 'Languages' },
  { path: 'auto-translation', label: 'Auto translation' },
  { path: 'danger-zone', label: 'Danger zone' },
] as const;

export default function SettingsPage() {
  useTopbar({ title: 'Settings' });
  const projectId = useProjectId();
  const ws = useWorkspaceId();
  const projectQuery = useProjectDoc(projectId);
  const base = `/w/${ws}/p/${projectId}`;

  return (
    <PageBody label="Settings">
      <div className="grid grid-cols-1 gap-6 md:grid-cols-[180px_1fr]">
        <nav aria-label="Settings">
          <ul className="flex gap-1 overflow-x-auto md:flex-col">
            {SETTINGS_SECTIONS.map((section) => (
              <li key={section.path}>
                <NavLink
                  to={`${base}/settings/${section.path}`}
                  className={({ isActive }) =>
                    cn(
                      'rounded-control focus-visible:ring-ring/30 block px-2.5 py-1.5 text-[13px] whitespace-nowrap outline-none focus-visible:ring-[3px]',
                      isActive
                        ? 'bg-accent text-foreground font-medium'
                        : 'text-muted-foreground hover:text-foreground',
                    )
                  }
                >
                  {section.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="max-w-[720px] min-w-0">
          {projectQuery.error !== null ? (
            <EmptyState
              title="This project could not be opened"
              description="Reload the page."
              role="alert"
            />
          ) : projectQuery.data === undefined ? (
            <SkeletonGroup label="Reading settings">
              <Skeleton className="h-[160px] w-full" />
            </SkeletonGroup>
          ) : (
            <SettingsRoutes projectId={projectId} project={projectQuery.data} base={base} ws={ws} />
          )}
        </div>
      </div>
    </PageBody>
  );
}

function SettingsRoutes({
  projectId,
  project,
  base,
  ws,
}: {
  projectId: string;
  project: ProjectDoc;
  base: string;
  ws: string;
}) {
  // Absolute: a relative `to` under the `*` route resolves against the unmatched segment, so
  // `settings/danger` went to `settings/danger/general`, matched `*` again, and looped forever.
  const general = `${base}/settings/general`;
  return (
    <Routes>
      <Route index element={<Navigate to={general} replace />} />
      <Route path="general" element={<GeneralSettings projectId={projectId} project={project} />} />
      <Route
        path="languages"
        element={<LanguagesSettings projectId={projectId} project={project} />}
      />
      <Route
        path="auto-translation"
        element={<AutoTranslationSettings projectId={projectId} project={project} base={base} />}
      />
      <Route
        path="danger-zone"
        element={<DangerZoneSettings projectId={projectId} project={project} ws={ws} />}
      />
      <Route path="*" element={<Navigate to={general} replace />} />
    </Routes>
  );
}
