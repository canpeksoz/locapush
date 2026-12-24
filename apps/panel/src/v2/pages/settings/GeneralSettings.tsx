import { useState, type ReactNode } from 'react';
import type { ProjectDoc } from '@locapush/shared';
import { Button, Input } from '@/ui';
import { platformLabel } from '@/project/project-identity';
import { Card, localeName } from '../overview/parts';
import { SettingsHeading } from './heading';

/**
 * General: what the project is. Read-only in this release: renaming has no write path in the panel
 * yet, and changing the source language needs a server pass over every key that does not exist.
 */
export function GeneralSettings({
  projectId,
  project,
}: {
  projectId: string;
  project: ProjectDoc;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <SettingsHeading title="General" description="The basics of this project." />
      <Card className="flex flex-col gap-4 p-4">
        <Field label="Name" id="settings-name">
          <Input id="settings-name" readOnly value={project.name} />
        </Field>
        <Field label="Platform" id="settings-platform">
          <Input id="settings-platform" readOnly value={platformLabel(project.platform)} />
        </Field>
        <Field
          label="Source language"
          id="settings-source"
          hint="Every key is written in this language first. Changing it is not available yet."
        >
          <Input
            id="settings-source"
            readOnly
            value={`${project.sourceLocale} · ${localeName(project.sourceLocale)}`}
          />
        </Field>
        <Field
          label="Project ID"
          id="settings-project-id"
          hint="Your app uses this to find its strings."
        >
          <div className="flex gap-2">
            <Input
              id="settings-project-id"
              mono
              readOnly
              value={projectId}
              className="min-w-0 flex-1"
            />
            <Button
              aria-label="Copy project ID"
              onClick={() => {
                void navigator.clipboard?.writeText(projectId).then(() => {
                  setCopied(true);
                });
              }}
            >
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </Field>
      </Card>
    </>
  );
}

function Field({
  label,
  id,
  hint,
  children,
}: {
  label: string;
  id: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">
        {label}
      </label>
      {children}
      {hint === undefined ? null : <p className="text-muted-foreground text-[12px]">{hint}</p>}
    </div>
  );
}
