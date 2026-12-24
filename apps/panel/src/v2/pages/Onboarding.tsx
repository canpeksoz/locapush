import { useMemo, useState, type ReactNode } from 'react';
import { Check, FileUp, Pencil } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  DEFAULT_WORKSPACE_ID,
  NEVER_PUBLISHED_VERSION,
  resolveLocale,
  type ProjectDoc,
} from '@locapush/shared';
import { sdkSnippetLines, type SnippetLine } from '@/routes/settings/sdk-snippet';
import { cn } from '@/lib/utils';
import { Button, CodeBlock, EmptyState, Pill, Skeleton, SkeletonGroup } from '@/ui';
import { trackOnboardingStep } from '@/v2/telemetry';
import { useProjectDoc, useUpdateOnboarding } from '../data/workspace';
import { paths } from '../shell/nav';
import { LAST_STEP, ONBOARDING_STEPS, startingStep, stepsDone } from './OnboardingSteps';

/** The SDK snippet split at its blank line into the board's two tabs. */
export function snippetFiles(projectId: string, sourceLocale: string) {
  const lines = sdkSnippetLines({ projectId, sourceLocale });
  const split = lines.findIndex((line) => line.length === 0);
  const text = (part: readonly SnippetLine[]) =>
    part
      .filter((line, index) => !(index === 0 && line[0]?.tone === 'comment'))
      .map((line) => line.map((span) => span.text).join(''))
      .join('\n');
  return [
    { name: 'pubspec.yaml', code: text(lines.slice(0, split)) },
    { name: 'main.dart', code: text(lines.slice(split + 1)) },
  ];
}

function localeName(code: string): string {
  return resolveLocale(code)?.englishName ?? code;
}

function StepHeading({ step, title, lead }: { step: number; title: string; lead: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-muted-foreground m-0 text-[12px]">
        Step {step} of {LAST_STEP}
      </p>
      <h1 className="m-0 text-[20px] leading-7 font-semibold">{title}</h1>
      <p className="text-muted-foreground m-0 text-[14px]">{lead}</p>
    </div>
  );
}

const PLATFORMS = [
  { id: 'flutter', label: 'Flutter', available: true },
  { id: 'react_native', label: 'React Native', available: false },
  { id: 'ios', label: 'iOS', available: true },
  { id: 'android', label: 'Android', available: false },
] as const;

function StepBody({
  ws,
  step,
  projectId,
  project,
}: {
  ws: string;
  step: number;
  projectId: string;
  project: ProjectDoc;
}) {
  const files = useMemo(
    () => snippetFiles(projectId, project.sourceLocale),
    [projectId, project.sourceLocale],
  );
  switch (step) {
    case 1:
      return (
        <>
          <StepHeading
            step={1}
            title="Name your project"
            lead="One project per app. You can add more later."
          />
          <dl className="m-0 flex flex-col gap-1.5 text-[13px]">
            <dt className="font-medium">Project name</dt>
            <dd className="m-0 text-[14px]">{project.name}</dd>
          </dl>
          <div className="flex flex-col gap-2">
            <h2 className="m-0 text-[13px] font-medium">Platform</h2>
            <ul className="m-0 grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-4">
              {PLATFORMS.map((platform) => (
                <li
                  key={platform.id}
                  aria-current={platform.id === project.platform ? 'true' : undefined}
                  className={cn(
                    'border-border rounded-card flex flex-col gap-1.5 border p-3 text-[13px]',
                    platform.id === project.platform && 'border-primary bg-primary-tint',
                  )}
                >
                  <span className="font-medium">{platform.label}</span>
                  {platform.available ? (
                    <Pill tone="success">Available</Pill>
                  ) : (
                    <Pill tone="neutral">Coming soon</Pill>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </>
      );
    case 2:
      return (
        <>
          <StepHeading
            step={2}
            title="Pick your languages"
            lead="The source language is what your team writes in. You can't change it later."
          />
          <dl className="m-0 flex flex-col gap-1.5 text-[13px]">
            <dt className="font-medium">Source language</dt>
            <dd className="m-0">
              <span className="text-muted-foreground mr-1.5 font-mono text-[12px]">
                {project.sourceLocale}
              </span>
              {localeName(project.sourceLocale)}
            </dd>
          </dl>
          <div className="flex flex-col gap-2 text-[13px]">
            <div className="flex items-center justify-between">
              <h2 className="m-0 text-[13px] font-medium">
                Target languages{' '}
                <span className="text-muted-foreground font-normal">
                  {project.locales.length} selected
                </span>
              </h2>
              <Button asChild size="sm">
                <Link to={`${paths.settings(ws, projectId)}/languages`}>Edit languages</Link>
              </Button>
            </div>
            {project.locales.length === 0 ? (
              <p className="text-muted-foreground m-0">No target languages yet.</p>
            ) : (
              <ul className="border-border rounded-card m-0 flex list-none flex-wrap gap-1.5 border p-2.5">
                {project.locales.map((code) => (
                  <li key={code} className="bg-subtle rounded-control px-2 py-0.5 text-[13px]">
                    <span className="text-muted-foreground mr-1 font-mono text-[12px]">{code}</span>
                    {localeName(code)}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      );
    case 3:
      return (
        <>
          <StepHeading
            step={3}
            title="Add your strings"
            lead="Bring the text your app already has."
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <Link
              to={paths.importExport(ws, projectId)}
              className="border-border rounded-card hover:border-border-strong text-foreground flex flex-col gap-1 border p-4 no-underline hover:no-underline"
            >
              <FileUp aria-hidden="true" className="text-primary mb-1 size-5" strokeWidth={1.5} />
              <span className="font-medium">Import a file</span>
              <span className="text-muted-foreground text-[13px]">ARB, JSON, CSV, XLSX, XLIFF</span>
            </Link>
            <Link
              to={paths.keys(ws, projectId)}
              className="border-border rounded-card hover:border-border-strong text-foreground flex flex-col gap-1 border p-4 no-underline hover:no-underline"
            >
              <Pencil aria-hidden="true" className="text-primary mb-1 size-5" strokeWidth={1.5} />
              <span className="font-medium">Start empty</span>
              <span className="text-muted-foreground text-[13px]">Add keys by hand</span>
            </Link>
          </div>
          {project.keyCount > 0 && (
            <p className="text-success-foreground m-0 inline-flex items-center gap-1.5 text-[13px]">
              <Check aria-hidden="true" className="size-4" />
              {project.keyCount} {project.keyCount === 1 ? 'key' : 'keys'} added
            </p>
          )}
        </>
      );
    case 4:
      return (
        <>
          <StepHeading
            step={4}
            title="Install the Flutter SDK"
            lead="Add the package and your project ID. That's all the setup."
          />
          <CodeBlock files={files} label="SDK setup" />
        </>
      );
    default:
      return (
        <>
          <StepHeading
            step={5}
            title="Publish your first release"
            lead="Your app picks it up on next launch. No store review."
          />
          {project.publishedVersion !== NEVER_PUBLISHED_VERSION && (
            <p className="text-success-foreground m-0 inline-flex items-center gap-1.5 text-[13px]">
              <Check aria-hidden="true" className="size-4" />
              Live v{project.publishedVersion}
            </p>
          )}
        </>
      );
  }
}

function Steps({
  current,
  done,
  onGo,
}: {
  current: number;
  done: boolean[];
  onGo: (step: number) => void;
}) {
  return (
    <ol className="m-0 flex list-none flex-col gap-1 p-0">
      {ONBOARDING_STEPS.map((item) => {
        const isCurrent = item.step === current;
        const isDone = done[item.step - 1] === true && !isCurrent;
        return (
          <li key={item.step}>
            <button
              type="button"
              onClick={() => onGo(item.step)}
              aria-current={isCurrent ? 'step' : undefined}
              className={cn(
                'rounded-control focus-visible:ring-ring/30 flex w-full items-center gap-3 px-2 py-2 text-left outline-none focus-visible:ring-[3px]',
                isCurrent ? 'bg-secondary' : 'hover:bg-accent',
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'flex size-6 shrink-0 items-center justify-center rounded-full border text-[12px]',
                  isDone
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border-strong',
                  isCurrent && 'border-foreground',
                )}
              >
                {isDone ? '✓' : item.step}
              </span>
              <span className="flex flex-col">
                <span
                  className={cn(
                    'text-[14px] font-medium',
                    !isCurrent && !isDone && 'text-subtle-foreground',
                  )}
                >
                  {item.label}
                  {isDone && <span className="sr-only">, done</span>}
                </span>
                <span
                  className={cn(
                    'text-[12px]',
                    isCurrent ? 'text-subtle-foreground' : 'text-muted-foreground',
                  )}
                >
                  {item.hint}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function Frame({ aside, children }: { aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="bg-card text-foreground flex min-h-dvh flex-col md:flex-row">
      <aside className="bg-background border-border flex flex-col gap-6 border-b px-4 py-5 md:w-[280px] md:border-r md:border-b-0">
        <div className="flex items-center gap-2.5 px-2">
          <img
            src="/locapush-icon.png"
            alt=""
            aria-hidden="true"
            className="size-6 shrink-0 rounded-[22%]"
          />
          <span className="text-[14px] font-semibold">Set up your first project</span>
        </div>
        {aside}
        <p className="text-muted-foreground m-0 mt-auto hidden px-2 text-[12px] md:block">
          Most teams finish in under 10 minutes. You can skip and come back from the sidebar.
        </p>
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">{children}</main>
    </div>
  );
}

function Wizard({ projectId, project }: { projectId: string; project: ProjectDoc }) {
  const navigate = useNavigate();
  const ws = project.workspaceId ?? DEFAULT_WORKSPACE_ID;
  const save = useUpdateOnboarding(projectId);
  const [step, setStep] = useState(() => startingStep(project));
  // The furthest step reached this visit, so a slow save or refetch never rewinds it.
  const [furthest, setFurthest] = useState(() => project.onboarding?.step ?? 1);
  const done = stepsDone(project);

  const go = (next: number) => {
    const clamped = Math.min(LAST_STEP, Math.max(1, next));
    setStep(clamped);
    // Remember the furthest point reached; going back never rewinds the saved step.
    const saved = Math.max(furthest, project.onboarding?.step ?? 1);
    if (clamped > saved) {
      setFurthest(clamped);
      save.mutate({ step: clamped, done: false });
      // One event per step completed (the one being left).
      trackOnboardingStep({ projectId, step: clamped - 1, done: false });
    }
  };

  const skip = () => {
    save.mutate({ step, done: false });
    void navigate(paths.project(ws, projectId));
  };

  const finish = () => {
    save.mutate({ step: LAST_STEP, done: true });
    trackOnboardingStep({ projectId, step: LAST_STEP, done: true });
    void navigate(paths.releases(ws, projectId));
  };

  return (
    <Frame aside={<Steps current={step} done={done} onGo={go} />}>
      <div className="flex w-full max-w-[560px] flex-1 flex-col gap-6 px-6 py-10 md:px-10 md:py-16">
        <StepBody ws={ws} step={step} projectId={projectId} project={project} />
      </div>
      <div className="border-border mx-6 flex max-w-[560px] items-center gap-2 border-t py-4 md:mx-10">
        <Button disabled={step === 1} onClick={() => go(step - 1)}>
          Back
        </Button>
        <span className="flex-1" />
        <Button variant="ghost" onClick={skip}>
          Skip for now
        </Button>
        {step < LAST_STEP ? (
          <Button variant="primary" onClick={() => go(step + 1)}>
            Continue
          </Button>
        ) : (
          <Button variant="primary" onClick={finish}>
            Review and publish
          </Button>
        )}
      </div>
      {save.isError && (
        <p role="alert" className="text-destructive m-0 mx-6 text-[13px] md:mx-10">
          We couldn&apos;t save your progress. You can keep going.
        </p>
      )}
    </Frame>
  );
}

/** `/onboarding/:project` (Onboarding artboard, PDF p13-14). */
export default function Onboarding() {
  const { project: projectId = '' } = useParams();
  const query = useProjectDoc(projectId);

  if (query.isPending) {
    return (
      <Frame>
        <SkeletonGroup label="Opening setup" className="flex max-w-[560px] flex-col gap-3 p-10">
          <Skeleton className="h-6 w-1/2" />
          <Skeleton className="h-4 w-3/4" />
        </SkeletonGroup>
      </Frame>
    );
  }
  if (query.isError) {
    return (
      <Frame>
        <div className="p-10">
          <h1 className="sr-only">Setup</h1>
          <EmptyState
            headingLevel={2}
            title="We couldn't open this project"
            description="It may not exist, or you may not have access to it."
            actions={
              <Button asChild>
                <Link to="/">Go home</Link>
              </Button>
            }
          />
        </div>
      </Frame>
    );
  }
  return <Wizard projectId={projectId} project={query.data} />;
}
