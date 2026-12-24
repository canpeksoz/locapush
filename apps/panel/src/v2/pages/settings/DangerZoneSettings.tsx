import { useState } from 'react';
import { isProjectArchived, type ProjectDoc } from '@locapush/shared';
import { Button, Input } from '@/ui';
import { formatShortDate } from '@/project/project-identity';
import {
  describeArchiveError,
  useCanArchiveProject,
  useSetProjectArchived,
} from '@/v2/data/project';
import { Card } from '../overview/parts';
import { SettingsHeading } from './heading';

/**
 * Danger zone (item 5b). Project deletion is out of this release (2026-11-05): there is no
 * Delete button. Archive is the one action: it hides the project from Home and the project switcher
 * for everyone in the workspace, and changes nothing else. Releases stay, and shipped apps keep
 * downloading the last release because the bundle bucket never reads the project document
 * (`rules-tests/archive-serving.test.ts`). Owner and Admin only, matching the archive branch of
 * `firestore.rules`.
 */
export function DangerZoneSettings({
  projectId,
  project,
  ws,
}: {
  projectId: string;
  project: ProjectDoc;
  ws: string;
}) {
  const [typed, setTyped] = useState('');
  const permission = useCanArchiveProject(ws);
  const setArchived = useSetProjectArchived(projectId);
  const archived = isProjectArchived(project);
  const matches = typed.trim() === project.name && project.name !== '';
  const allowed = permission.allowed;
  const archivedOn =
    archived && project.archivedAt !== undefined && project.archivedAt.seconds > 0
      ? formatShortDate(new Date(project.archivedAt.seconds * 1000))
      : null;

  return (
    <>
      <SettingsHeading
        title="Danger zone"
        description="Changes here affect everyone in the workspace."
      />
      <Card className="border-destructive-border flex flex-col gap-3 p-4">
        <h2 className="text-destructive text-[14px] font-semibold">
          {archived ? 'This project is archived' : 'Archive project'}
        </h2>
        {archived ? (
          <p className="text-[13px]">
            {archivedOn === null ? 'Archived.' : `Archived on ${archivedOn}.`} It is hidden from
            Home and the project list, and apps keep downloading the last release.
          </p>
        ) : (
          <p className="text-[13px]">
            Hides {project.name} from Home and the project list for everyone in the workspace.
            Nothing is deleted, apps keep downloading the live release, and you can unarchive it at
            any time.
          </p>
        )}
        {!archived && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="archive-confirm" className="text-[13px] font-medium">
              Type <span className="font-mono">{project.name}</span> to confirm
            </label>
            <Input
              id="archive-confirm"
              value={typed}
              autoComplete="off"
              disabled={!allowed || setArchived.isPending}
              onChange={(event) => {
                setTyped(event.target.value);
              }}
            />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          {archived ? (
            <Button
              variant="secondary"
              disabled={!allowed || setArchived.isPending}
              aria-describedby="archive-hint"
              onClick={() => {
                setArchived.mutate(false);
              }}
            >
              Unarchive project
            </Button>
          ) : (
            <Button
              variant="destructive"
              disabled={!allowed || !matches || setArchived.isPending}
              aria-describedby="archive-hint"
              onClick={() => {
                setArchived.mutate(true, {
                  onSuccess: () => {
                    setTyped('');
                  },
                });
              }}
            >
              Archive project
            </Button>
          )}
          <span id="archive-hint" className="text-muted-foreground text-[12px]">
            {!allowed
              ? 'Only workspace owners and admins can archive a project.'
              : archived
                ? 'Apps are not affected.'
                : matches
                  ? 'Apps are not affected.'
                  : 'Type the project name to continue.'}
          </span>
        </div>
        {setArchived.error !== null && (
          <p role="alert" className="text-destructive m-0 text-[13px]">
            {describeArchiveError(setArchived.error)}
          </p>
        )}
      </Card>
    </>
  );
}
