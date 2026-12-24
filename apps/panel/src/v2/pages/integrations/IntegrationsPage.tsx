import { useMemo, useState, type ReactNode } from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';
import {
  SDK_GIT_URL,
  type ProjectDoc,
  type ServingProblem,
  type ServingReport,
} from '@locapush/shared';
import {
  Button,
  CodeBlock,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Input,
  Pill,
  Skeleton,
  SkeletonGroup,
} from '@/ui';
import { cn } from '@/lib/utils';
import { platformDoc } from '@/integration/content';
import { integrationValues, substitute, type IntegrationValues } from '@/integration/values';
import type { Block } from '@/integration/types';
import {
  useConnectionTest,
  useCurrentUser,
  useJoinWaitlist,
  useProjectDoc,
  useProjectId,
  type ConnectionResult,
} from '@/v2/data/project';
import {
  Card,
  PageBody,
  TechnicalDetails,
  localeName,
  relativeDate,
  useTopbar,
} from '../overview/parts';
import { renderCustomerSetupPrompt } from './setup-prompt';

/** The platforms on the page. The ones without an SDK collect waitlist sign-ups. */
export const PLATFORMS = [
  { id: 'flutter', name: 'Flutter', available: true },
  { id: 'react_native', name: 'React Native / Expo', available: false },
  { id: 'ios', name: 'iOS', available: true },
  { id: 'android', name: 'Android', available: false },
] as const;

type Platform = (typeof PLATFORMS)[number];

/** The quick start below is Flutter's; the Swift package has its own guide. */
const SWIFT_GUIDE_URL = SDK_GIT_URL.replace(/\.git$/, '/tree/main/packages/locapush_swift');

function writeClipboard(text: string): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.clipboard) {
    return Promise.reject(new Error('Clipboard unavailable'));
  }
  return navigator.clipboard.writeText(text);
}

/** The first code block of a content section in `lang`, with this project's values filled in. */
function sectionCode(sectionId: string, values: IntegrationValues, lang: 'yaml' | 'dart'): string {
  const section = platformDoc('flutter').sections.find((entry) => entry.id === sectionId);
  const block = section?.blocks.find(
    (entry): entry is Extract<Block, { kind: 'code' }> =>
      entry.kind === 'code' && entry.lang === lang,
  );
  return block === undefined ? '' : substitute(block.text, values);
}

export default function IntegrationsPage() {
  useTopbar({ title: 'Integrations' });
  const projectId = useProjectId();
  const projectQuery = useProjectDoc(projectId);

  if (projectQuery.error !== null) {
    return (
      <PageBody label="Integrations">
        <EmptyState
          title="This project could not be opened"
          description="Reload the page."
          role="alert"
        />
      </PageBody>
    );
  }
  if (projectQuery.data === undefined) {
    return (
      <PageBody label="Integrations">
        <SkeletonGroup label="Reading this project">
          <Skeleton className="h-[200px] w-full" />
        </SkeletonGroup>
      </PageBody>
    );
  }
  return <IntegrationsContent projectId={projectId} project={projectQuery.data} />;
}

function IntegrationsContent({ projectId, project }: { projectId: string; project: ProjectDoc }) {
  const values = useMemo(() => integrationValues(projectId, project), [projectId, project]);
  const [waitlistFor, setWaitlistFor] = useState<Platform | null>(null);
  const [promptCopied, setPromptCopied] = useState<'idle' | 'copied' | 'failed'>('idle');

  const copyPrompt = () => {
    writeClipboard(renderCustomerSetupPrompt(platformDoc('flutter'), values)).then(
      () => {
        setPromptCopied('copied');
      },
      () => {
        setPromptCopied('failed');
      },
    );
  };

  return (
    <PageBody label="Integrations" className="flex flex-col gap-5">
      <ul aria-label="Platforms" className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {PLATFORMS.map((platform) => (
          <li
            key={platform.id}
            className={cn(
              'rounded-card flex items-center justify-between gap-2 border px-4 py-3 text-[13px]',
              platform.available ? 'border-primary bg-card' : 'border-border-strong border-dashed',
            )}
          >
            <span className="font-medium">{platform.name}</span>
            {platform.id === 'ios' ? (
              <a
                className="text-primary-ink text-[12px] hover:underline"
                aria-label={`Setup guide for ${platform.name}`}
                href={SWIFT_GUIDE_URL}
                target="_blank"
                rel="noreferrer"
              >
                Setup guide
              </a>
            ) : platform.available ? (
              <Pill tone="success">Available</Pill>
            ) : (
              <Button
                variant="link"
                size="sm"
                className="px-0"
                // Starts with the visible text (WCAG 2.5.3, label in name).
                aria-label={`Join waitlist for ${platform.name}`}
                onClick={() => {
                  setWaitlistFor(platform);
                }}
              >
                Join waitlist
              </Button>
            )}
          </li>
        ))}
      </ul>

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[1fr_300px]">
        <section aria-labelledby="quick-start" className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="quick-start" className="text-[14px] font-semibold">
              Quick start
            </h2>
            <div className="flex items-center gap-2">
              {promptCopied === 'idle' ? null : (
                <span role="status" className="text-muted-foreground text-[12px]">
                  {promptCopied === 'copied' ? 'Copied' : 'Copy failed. Try again.'}
                </span>
              )}
              <Button onClick={copyPrompt}>Copy setup prompt for AI</Button>
            </div>
          </div>
          <ol className="flex flex-col gap-5">
            <Step
              n={1}
              title="Install the package"
              hint="Add it to your pubspec, then run flutter pub get."
            >
              <CodeBlock
                files={[
                  { name: 'pubspec.yaml', code: sectionCode('flutter-depend', values, 'yaml') },
                ]}
              />
            </Step>
            <Step n={2} title="Start it with your project ID" hint="Call this once before runApp.">
              <CodeBlock
                files={[{ name: 'main.dart', code: sectionCode('flutter-init', values, 'dart') }]}
              />
            </Step>
            <Step
              n={3}
              title="Use your strings"
              hint="Strings update when you publish. No new build needed."
            >
              <CodeBlock
                files={[{ name: 'widget.dart', code: sectionCode('flutter-use', values, 'dart') }]}
              />
            </Step>
            <Step
              n={4}
              title="Check the connection"
              hint="Checks that apps can download your latest release."
            >
              <ConnectionCheck projectId={projectId} />
            </Step>
          </ol>
        </section>

        <aside className="flex flex-col gap-4">
          <Card aria-labelledby="credentials" className="flex flex-col gap-3 p-4">
            <h2 id="credentials" className="text-[13px] font-semibold">
              Credentials
            </h2>
            <CopyField label="Project ID" value={projectId} />
            <CopyField label="Delivery URL" value={values.bundleBaseUrl} />
          </Card>
        </aside>
      </div>

      <WaitlistDialog
        platform={waitlistFor}
        onClose={() => {
          setWaitlistFor(null);
        }}
      />
    </PageBody>
  );
}

function Step({
  n,
  title,
  hint,
  children,
}: {
  n: number;
  title: string;
  hint: string;
  children: ReactNode;
}) {
  return (
    <li className="grid grid-cols-[24px_1fr] gap-3">
      <span
        aria-hidden="true"
        className="border-border-strong flex size-6 items-center justify-center rounded-full border text-[12px]"
      >
        {n}
      </span>
      <div className="flex min-w-0 flex-col gap-2">
        <div>
          <h3 className="text-[13px] font-semibold">{title}</h3>
          <p className="text-muted-foreground text-[12px]">{hint}</p>
        </div>
        {children}
      </div>
    </li>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const id = `copy-${label.replace(/\s+/g, '-').toLowerCase()}`;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[12px] font-medium">
        {label}
      </label>
      <div className="flex gap-2">
        <Input id={id} mono readOnly value={value} className="min-w-0 flex-1" />
        <Button
          aria-label={`Copy ${label}`}
          onClick={() => {
            void writeClipboard(value).then(() => {
              setCopied(true);
            });
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  );
}

/** A problem from the serving check, in product words. The raw detail goes to Technical details. */
export function problemSentence(problem: ServingProblem): string {
  switch (problem.kind) {
    case 'no-such-bucket':
    case 'forbidden':
      return 'Apps cannot reach the delivery address. This needs a fix on our side.';
    case 'missing-locale-file':
    case 'unreadable-locale-file':
      return 'A language file is missing from the live release. Publish again to repair it.';
    case 'hash-mismatch':
      return 'A language file does not match the release, so apps will refuse it. Publish again.';
    case 'bad-manifest':
      return 'The live release is damaged, so apps will ignore it. Publish again.';
    case 'unexpected-status':
      return 'The delivery address answered with an error. Try again in a minute.';
  }
}

/**
 * Product ruling 2026-11-17: the manifest counts the source language too, while Overview and Settings
 * count only the languages translated into. Naming the source keeps both readings: "English + 2
 * languages" for a manifest of three.
 */
export function servedLanguages(report: ServingReport): string {
  const total = report.localeCount ?? 0;
  if (report.sourceLocale === undefined || total === 0) {
    return `${String(total)} ${total === 1 ? 'language' : 'languages'}`;
  }
  const targets = total - 1;
  const source = localeName(report.sourceLocale);
  if (targets <= 0) return source;
  return `${source} + ${String(targets)} ${targets === 1 ? 'language' : 'languages'}`;
}

export function connectionVerdict(result: ConnectionResult): {
  ok: boolean;
  title: string;
  detail: string;
} {
  if (result.kind === 'unavailable') {
    return {
      ok: false,
      title: 'The check is not available yet',
      detail: 'Nothing was measured. Try again later.',
    };
  }
  const report = result.report;
  if (report.state === 'not-published') {
    return {
      ok: false,
      title: 'Nothing published yet',
      detail: 'The address works. Publish once and apps can download your strings.',
    };
  }
  if (report.state === 'published' && report.problems.length === 0 && report.controlOk) {
    const when =
      report.publishedAt === undefined
        ? ''
        : ` · published ${relativeDate(new Date(report.publishedAt), new Date())}`;
    return {
      ok: true,
      title: 'Connected',
      detail: `Apps get v${String(report.version ?? 0)} · ${servedLanguages(report)}${when}`,
    };
  }
  const first = report.problems[0];
  return {
    ok: false,
    title: 'Apps cannot get your strings',
    detail:
      first === undefined
        ? 'The check could not read the result. Try again.'
        : problemSentence(first),
  };
}

function ConnectionCheck({ projectId }: { projectId: string }) {
  const test = useConnectionTest(projectId);
  const result = test.data;
  const verdict = result === undefined ? null : connectionVerdict(result);
  const report: ServingReport | null = result?.kind === 'report' ? result.report : null;

  return (
    <div
      className={cn(
        'rounded-card border px-4 py-3',
        verdict === null
          ? 'border-border bg-card'
          : verdict.ok
            ? 'border-success-tint bg-success-tint'
            : 'border-destructive-border bg-destructive-tint',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2" role="status">
          {verdict === null ? (
            <p className="text-muted-foreground text-[13px]">
              {test.isPending ? 'Checking…' : 'Not checked yet.'}
            </p>
          ) : (
            <>
              {verdict.ok ? (
                <CheckCircle2
                  aria-hidden="true"
                  className="text-success-foreground mt-0.5 size-4"
                />
              ) : (
                <XCircle aria-hidden="true" className="text-destructive mt-0.5 size-4" />
              )}
              <div>
                <p
                  className={cn(
                    'text-[13px] font-semibold',
                    verdict.ok ? 'text-success-foreground' : 'text-destructive',
                  )}
                >
                  {verdict.title}
                </p>
                <p className="text-[12px]">{verdict.detail}</p>
              </div>
            </>
          )}
          {test.error === null ? null : (
            <p role="alert" className="text-destructive text-[13px]">
              The check could not run. Check your connection and try again.
            </p>
          )}
        </div>
        <Button
          disabled={test.isPending}
          aria-busy={test.isPending}
          onClick={() => {
            test.mutate();
          }}
        >
          {result === undefined ? 'Test connection' : 'Test again'}
        </Button>
      </div>
      {report === null ? null : (
        <TechnicalDetails>
          <p className="break-all">{report.manifestUrl}</p>
          {report.problems.map((problem, index) => (
            <p key={index}>{problem.kind}</p>
          ))}
        </TechnicalDetails>
      )}
    </div>
  );
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function WaitlistDialog({ platform, onClose }: { platform: Platform | null; onClose: () => void }) {
  const user = useCurrentUser();
  const join = useJoinWaitlist();
  // null until the person types: the field starts with their sign-in address.
  const [email, setEmail] = useState<string | null>(null);
  const [joined, setJoined] = useState(false);
  const value = email ?? user?.email ?? '';
  const valid = EMAIL.test(value) && value.length <= 320;

  return (
    <Dialog
      open={platform !== null}
      onOpenChange={(open) => {
        if (!open) {
          setJoined(false);
          setEmail(null);
          join.reset();
          onClose();
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Join the {platform?.name} waitlist</DialogTitle>
          <DialogDescription>
            {joined
              ? `You're on the list. We'll email ${value} when it's ready.`
              : `We'll email you when the ${platform?.name ?? ''} SDK is ready.`}
          </DialogDescription>
        </DialogHeader>
        {joined ? null : (
          <form
            id="waitlist-form"
            className="flex flex-col gap-1.5 px-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (platform === null || !valid) return;
              join.mutate(
                { email: value, platform: platform.id },
                {
                  onSuccess: () => {
                    setJoined(true);
                  },
                },
              );
            }}
          >
            <label htmlFor="waitlist-email" className="text-[13px] font-medium">
              Email
            </label>
            <Input
              id="waitlist-email"
              type="email"
              value={value}
              onChange={(event) => {
                setEmail(event.target.value);
              }}
            />
            {join.error === null ? null : (
              <p role="alert" className="text-destructive text-[12px]">
                That did not save. Try again.
              </p>
            )}
          </form>
        )}
        <DialogFooter>
          {joined ? (
            <Button
              variant="primary"
              onClick={() => {
                setJoined(false);
                onClose();
              }}
            >
              Done
            </Button>
          ) : (
            <>
              <Button onClick={onClose}>Cancel</Button>
              <Button
                variant="primary"
                type="submit"
                form="waitlist-form"
                disabled={!valid || join.isPending}
                aria-busy={join.isPending}
              >
                Join waitlist
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
