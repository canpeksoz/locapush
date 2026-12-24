import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { NEVER_PUBLISHED_VERSION, shipsString, type ProjectDoc } from '@locapush/shared';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Input,
  Pill,
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  Skeleton,
  SkeletonGroup,
  SkeletonTable,
} from '@/ui';
import { callableErrorCode, callableErrorMessage } from '@/lib/callables';
import type { KeyRecord } from '@/lib/keys';
import { landingCheckApplies } from '@/routes/publish/publish-callables';
import { useCurrentUser, useProjectDoc, useProjectId, useProjectKeys } from '@/v2/data/project';
import { trackPublishSucceeded } from '@/v2/telemetry';
import {
  useKeyChangeHistory,
  usePublish,
  useReleaseHistory,
  useRollback,
  type ReleaseRecord,
} from '@/v2/data/releases';
import {
  Card,
  CardHeading,
  OverflowMenu,
  PageBody,
  formatCount,
  localeName,
  plural,
  relativeDate,
  useTopbar,
} from '../overview/parts';
import { targetLocales } from '../overview/model';
import {
  liveContentPublishedAt,
  publishBlockReason,
  publishedSourceText,
  releaseTargetCount,
  stayInHistory,
  wordDiff,
  type PublishedText,
} from './model';
import { canPublish } from '@locapush/shared';
import { useWorkspaceId } from '../../data/project';
import { useMyRole } from '../../data/workspace';

/** Pending rows shown before "Show all N changes". */
export const PENDING_ROWS = 5;
/** The callable's own cap on a note (`optionalNote`). */
const NOTE_MAX = 1000;

const NO_KEYS: readonly KeyRecord[] = [];

/** A release failure in product words, plus whether the outcome is unknown and worth checking. */
export function releaseErrorMessage(error: unknown, action: 'publish' | 'rollback'): string {
  const nothing = action === 'publish' ? 'Nothing was published.' : 'Nothing was rolled back.';
  switch (callableErrorCode(error)) {
    case 'unauthenticated':
      return `You are signed out. ${nothing} Sign in again and retry.`;
    case 'permission-denied':
      return `Your role cannot publish this project. ${nothing} Ask an admin.`;
    case 'failed-precondition':
    case 'invalid-argument': {
      const message = callableErrorMessage(error);
      return `${message === '' ? 'The server refused this release.' : message} ${nothing}`;
    }
    case 'aborted':
      return `Someone else published at the same moment. ${nothing} Try again.`;
    default:
      return landingCheckApplies(error)
        ? 'The release did not confirm. It may still have gone live: check History before you try again.'
        : `${nothing} Try again.`;
  }
}

export default function ReleasesPage() {
  useTopbar({ title: 'Releases' });
  const projectId = useProjectId();
  const projectQuery = useProjectDoc(projectId);
  const keysQuery = useProjectKeys(projectId);
  const releasesQuery = useReleaseHistory(projectId);

  if (projectQuery.error !== null) {
    return (
      <PageBody label="Releases">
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
      <PageBody label="Releases">
        <SkeletonGroup label="Reading releases">
          <Skeleton className="h-[88px] w-full" />
        </SkeletonGroup>
      </PageBody>
    );
  }
  return (
    <ReleasesContent
      projectId={projectId}
      project={projectQuery.data}
      keys={keysQuery.data ?? NO_KEYS}
      keysCounting={keysQuery.data === undefined}
      keysError={keysQuery.error}
      releases={releasesQuery.data}
      releasesError={releasesQuery.error}
    />
  );
}

function ReleasesContent({
  projectId,
  project,
  keys,
  keysCounting,
  keysError,
  releases,
  releasesError,
}: {
  projectId: string;
  project: ProjectDoc;
  keys: readonly KeyRecord[];
  keysCounting: boolean;
  keysError: Error | null;
  releases: readonly ReleaseRecord[] | undefined;
  releasesError: Error | null;
}) {
  const [params, setParams] = useSearchParams();
  const publish = usePublish(projectId);
  const rollback = useRollback(projectId);
  const user = useCurrentUser();
  const [notice, setNotice] = useState<string | null>(null);

  const reviewOpen = params.get('review') === '1';
  const setReviewOpen = (open: boolean) => {
    const next = new URLSearchParams(params);
    if (open) next.set('review', '1');
    else next.delete('review');
    setParams(next, { replace: true });
  };

  const pending = useMemo(
    () => keys.filter((key) => key.dirty).sort((a, b) => a.name.localeCompare(b.name)),
    [keys],
  );
  const neverPublished = project.publishedVersion === NEVER_PUBLISHED_VERSION;
  const live = releases?.find((release) => release.version === project.publishedVersion) ?? null;
  // "Since the publish" is since the live CONTENT was published: after a rollback, the restored
  // release's date, not the rollback's.
  const contentPublishedAt = liveContentPublishedAt(releases, project.publishedVersion);
  const busy = publish.isPending || rollback.isPending;
  const myRole = useMyRole(useWorkspaceId());
  const mayPublish = canPublish(myRole.effectiveRole);
  const blockReason = publishBlockReason({
    counting: keysCounting,
    keyCount: keys.length,
    unpublishedCount: pending.length,
    publishedVersion: project.publishedVersion,
    busy,
    canPublish: mayPublish,
    roleLoading: myRole.isPending,
  });
  const nextVersion = project.publishedVersion + 1;
  const warnings = useMemo(() => pluralWarnings(pending, project), [pending, project]);

  return (
    <PageBody label="Releases" className="flex flex-col gap-4">
      {notice === null ? null : (
        <p
          role="status"
          className="bg-success-tint text-success-foreground rounded-card px-4 py-2.5 text-[13px]"
        >
          {notice}
        </p>
      )}
      {publish.error === null && rollback.error === null ? null : (
        <p
          role="alert"
          className="bg-destructive-tint text-destructive rounded-card px-4 py-2.5 text-[13px]"
        >
          {publish.error !== null
            ? releaseErrorMessage(publish.error, 'publish')
            : releaseErrorMessage(rollback.error, 'rollback')}
        </p>
      )}

      <LiveCard
        project={project}
        live={live}
        neverPublished={neverPublished}
        mine={live !== null && user !== null && live.publishedBy === user.uid}
      />

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[1fr_340px]">
        <Card aria-labelledby="releases-pending">
          <CardHeading
            id="releases-pending"
            aside={
              warnings.length > 0 ? (
                <span className="text-destructive text-[12px]">
                  {plural(warnings.length, 'needs you', 'need you')}
                </span>
              ) : undefined
            }
          >
            Not published yet{' '}
            <span className="text-muted-foreground font-normal">{formatCount(pending.length)}</span>
          </CardHeading>
          {keysError !== null ? (
            <p role="alert" className="text-destructive px-4 py-3 text-[13px]">
              Changes could not be counted. Reload the page.
            </p>
          ) : keysCounting ? (
            <SkeletonTable label="Counting changes" rows={4} columns={2} className="p-4" />
          ) : pending.length === 0 && publish.isPending ? (
            // Production, 2026-11-13: the keys' published marks stream in before the callable
            // returns, so for a moment the list emptied and said "Apps have all 2 keys in v1"
            // (on a first publish, "in v0") while v2 was still being written.
            <EmptyState
              bare
              headingLevel={3}
              title={`Publishing v${String(nextVersion)}…`}
              description="Apps get it on next launch."
            />
          ) : pending.length === 0 ? (
            <EmptyState
              bare
              headingLevel={3}
              title={keys.length === 0 ? 'No keys yet' : 'Everything is published'}
              description={
                keys.length === 0
                  ? 'Add keys, then publish them to your app.'
                  : `Apps have all ${plural(keys.length, 'key', 'keys')} in v${String(project.publishedVersion)}.`
              }
            />
          ) : (
            <PendingList
              projectId={projectId}
              keys={pending}
              project={project}
              publishedAt={contentPublishedAt}
              neverPublished={neverPublished}
              warnings={warnings}
            />
          )}
          <div className="border-border flex flex-wrap items-center gap-3 border-t px-4 py-3">
            <Button
              variant="primary"
              disabled={blockReason !== null}
              aria-describedby={blockReason === null ? undefined : 'publish-block-reason'}
              onClick={() => {
                setReviewOpen(true);
              }}
            >
              Review and publish
            </Button>
            {blockReason === null ? null : (
              <span id="publish-block-reason" className="text-muted-foreground text-[12px]">
                {blockReason}
              </span>
            )}
          </div>
        </Card>

        <HistoryCard
          releases={releases}
          error={releasesError}
          publishedVersion={project.publishedVersion}
          uid={user?.uid ?? null}
          busy={busy}
          canRollBack={mayPublish}
          onRollback={(toVersion, note) => {
            setNotice(null);
            publish.reset();
            rollback.mutate(
              { toVersion, ...(note.trim() === '' ? {} : { note }) },
              {
                onSuccess: (outcome) => {
                  setNotice(
                    `v${String(toVersion)} was copied forward as v${String(outcome.version)}. Apps get it on next launch.`,
                  );
                },
              },
            );
          }}
          nextVersion={nextVersion}
        />
      </div>

      <ReviewSheet
        open={reviewOpen && blockReason === null}
        onOpenChange={setReviewOpen}
        projectId={projectId}
        project={project}
        pending={pending}
        publishedAt={contentPublishedAt}
        neverPublished={neverPublished}
        nextVersion={nextVersion}
        warnings={warnings}
        busy={publish.isPending}
        onPublish={(note) => {
          setNotice(null);
          rollback.reset();
          publish.mutate(note.trim() === '' ? {} : { note }, {
            onSuccess: (outcome) => {
              trackPublishSucceeded({
                projectId,
                version: outcome.version,
                previousVersion: project.publishedVersion,
                projectCreatedAt:
                  project.createdAt.seconds > 0 ? new Date(project.createdAt.seconds * 1000) : null,
              });
              setReviewOpen(false);
              setNotice(`Published v${String(outcome.version)}. Apps get it on next launch.`);
            },
          });
        }}
      />
    </PageBody>
  );
}

/* ------------------------------------------------------------------ live card */

function LiveCard({
  project,
  live,
  neverPublished,
  mine,
}: {
  project: ProjectDoc;
  live: ReleaseRecord | null;
  neverPublished: boolean;
  mine: boolean;
}) {
  if (neverPublished) {
    return (
      <Card className="px-5 py-4" aria-label="Live version">
        <p className="text-[18px] font-semibold">Nothing published yet</p>
        <p className="text-muted-foreground mt-1 text-[13px]">Your first publish creates v1.</p>
      </Card>
    );
  }
  const parts = [
    live === null
      ? 'Published'
      : `Published ${relativeDate(live.publishedAt, new Date())}${mine ? ' by you' : ''}`,
  ];
  if (live !== null) {
    parts.push(plural(live.keyCount, 'key', 'keys'));
    parts.push(
      plural(releaseTargetCount(live.locales, project.sourceLocale), 'language', 'languages'),
    );
  }
  return (
    <Card className="px-5 py-4" aria-label="Live version">
      <div className="flex items-center gap-2">
        <span className="text-[18px] font-semibold">v{project.publishedVersion}</span>
        <Pill tone="success" dot="success">
          Live
        </Pill>
      </div>
      <p className="text-muted-foreground mt-1 text-[13px]">{parts.join(' · ')}</p>
    </Card>
  );
}

/* ------------------------------------------------------------------ pending */

interface PluralWarning {
  keyId: string;
  locales: string[];
}

/** Plural keys that will ship without forms in some targets (they fall back to the source). */
function pluralWarnings(pending: readonly KeyRecord[], project: ProjectDoc): PluralWarning[] {
  const targets = project.locales.filter((locale) => locale !== project.sourceLocale);
  return pending
    .filter((key) => key.type === 'plural')
    .map((key) => ({
      keyId: key.id,
      locales: targets.filter((locale) => !shipsString(key, locale, project.sourceLocale)),
    }))
    .filter((warning) => warning.locales.length > 0);
}

function KeyName({ name }: { name: string }) {
  const dot = name.indexOf('.');
  return (
    <span className="font-mono text-[12.5px] break-all">
      {dot === -1 ? null : <span className="text-muted-foreground">{name.slice(0, dot + 1)}</span>}
      {dot === -1 ? name : name.slice(dot + 1)}
    </span>
  );
}

function DiffText({ before, after }: { before: string | null; after: string }) {
  if (before === null) {
    return (
      <ins className="bg-success-tint text-success-foreground rounded-sm no-underline">{after}</ins>
    );
  }
  return (
    <>
      {wordDiff(before, after).map((part, index) =>
        part.kind === 'same' ? (
          <span key={index}>{part.text}</span>
        ) : part.kind === 'removed' ? (
          <del key={index} className="text-destructive">
            <span className="sr-only">removed: </span>
            {part.text}
          </del>
        ) : (
          <ins
            key={index}
            className="bg-success-tint text-success-foreground rounded-sm no-underline"
          >
            <span className="sr-only">added: </span>
            {part.text}
          </ins>
        ),
      )}
    </>
  );
}

function PendingRow({
  projectId,
  keyRecord,
  project,
  publishedAt,
  neverPublished,
  warning,
}: {
  projectId: string;
  keyRecord: KeyRecord;
  project: ProjectDoc;
  publishedAt: Date | null;
  neverPublished: boolean;
  warning: PluralWarning | undefined;
}) {
  const history = useKeyChangeHistory(projectId, neverPublished ? null : keyRecord.id);
  const published: PublishedText =
    history.data === undefined && !neverPublished
      ? { kind: 'unknown' }
      : publishedSourceText(history.data ?? [], project.sourceLocale, publishedAt, neverPublished);
  const after = keyRecord.translations[project.sourceLocale] ?? '';
  const languages = project.locales.filter((locale) =>
    shipsString(keyRecord, locale, project.sourceLocale),
  ).length;
  const kind = published.kind === 'new' ? 'New' : 'Changed';

  return (
    <li className="border-border flex flex-col gap-1 border-b px-4 py-3 last:border-b-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <KeyName name={keyRecord.name} />
        <span className="text-muted-foreground text-[12px]">
          {kind} ·{' '}
          {keyRecord.type === 'plural' ? 'plural' : plural(languages, 'language', 'languages')}
        </span>
      </div>
      <p className="text-[13px]">
        <DiffText before={published.kind === 'changed' ? published.before : null} after={after} />
      </p>
      {warning === undefined ? null : (
        <p className="text-destructive text-[12px]">
          Plural forms needed in {warning.locales.slice(0, 4).join(', ')}
          {warning.locales.length > 4 ? ` and ${String(warning.locales.length - 4)} more` : ''}
        </p>
      )}
    </li>
  );
}

function PendingList({
  projectId,
  keys,
  project,
  publishedAt,
  neverPublished,
  warnings,
  limit = PENDING_ROWS,
}: {
  projectId: string;
  keys: readonly KeyRecord[];
  project: ProjectDoc;
  publishedAt: Date | null;
  neverPublished: boolean;
  warnings: readonly PluralWarning[];
  limit?: number;
}) {
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? keys : keys.slice(0, limit);
  return (
    <>
      <ul aria-label="Changes not published yet">
        {shown.map((key) => (
          <PendingRow
            key={key.id}
            projectId={projectId}
            keyRecord={key}
            project={project}
            publishedAt={publishedAt}
            neverPublished={neverPublished}
            warning={warnings.find((warning) => warning.keyId === key.id)}
          />
        ))}
      </ul>
      {keys.length > shown.length ? (
        <div className="border-border border-t px-4 py-2.5">
          <Button
            variant="link"
            size="sm"
            className="px-0"
            onClick={() => {
              setShowAll(true);
            }}
          >
            Show all {formatCount(keys.length)} changes
          </Button>
        </div>
      ) : null}
    </>
  );
}

/* ------------------------------------------------------------------ review sheet */

function ReviewSheet({
  open,
  onOpenChange,
  projectId,
  project,
  pending,
  publishedAt,
  neverPublished,
  nextVersion,
  warnings,
  busy,
  onPublish,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  project: ProjectDoc;
  pending: readonly KeyRecord[];
  publishedAt: Date | null;
  neverPublished: boolean;
  nextVersion: number;
  warnings: readonly PluralWarning[];
  busy: boolean;
  onPublish: (note: string) => void;
}) {
  const [note, setNote] = useState('');
  const warnedLocales = [...new Set(warnings.flatMap((warning) => warning.locales))];
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent width={480}>
        <SheetHeader>
          <SheetTitle>Review and publish</SheetTitle>
          <SheetDescription>
            This becomes v{nextVersion}. Apps get it on next launch.
          </SheetDescription>
        </SheetHeader>
        <SheetBody className="flex flex-col gap-4 overflow-y-auto px-4 py-4">
          <dl className="grid grid-cols-2 gap-2">
            <div className="border-border bg-muted rounded-card border px-3 py-2.5">
              <dt className="text-muted-foreground text-[12px]">Keys changed</dt>
              <dd className="text-[18px] font-semibold">{formatCount(pending.length)}</dd>
            </div>
            <div className="border-border bg-muted rounded-card border px-3 py-2.5">
              <dt className="text-muted-foreground text-[12px]">Languages</dt>
              <dd className="text-[18px] font-semibold">
                {formatCount(targetLocales(project).length)}
              </dd>
            </div>
          </dl>
          {warnings.length === 0 ? null : (
            <p className="bg-destructive-tint text-destructive rounded-card px-3 py-2.5 text-[13px]">
              {plural(warnings.length, 'plural string', 'plural strings')} will show{' '}
              {localeName(project.sourceLocale)} in{' '}
              {warnedLocales.slice(0, 3).map(localeName).join(', ')}
              {warnedLocales.length > 3 ? ` and ${String(warnedLocales.length - 3)} more` : ''}. You
              can still publish.
            </p>
          )}
          <div>
            <h3 className="mb-1 text-[13px] font-semibold">Changes</h3>
            <PendingList
              projectId={projectId}
              keys={pending}
              project={project}
              publishedAt={publishedAt}
              neverPublished={neverPublished}
              warnings={warnings}
              limit={20}
            />
          </div>
          <label className="flex flex-col gap-1.5 text-[13px] font-medium">
            Release note
            <Input
              value={note}
              maxLength={NOTE_MAX}
              placeholder="What changed, for your team"
              onChange={(event) => {
                setNote(event.target.value);
              }}
            />
          </label>
        </SheetBody>
        <SheetFooter>
          <Button
            onClick={() => {
              onOpenChange(false);
            }}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            aria-busy={busy}
            onClick={() => {
              onPublish(note);
            }}
          >
            {busy ? 'Publishing…' : 'Publish'}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ history */

function HistoryCard({
  releases,
  error,
  publishedVersion,
  uid,
  busy,
  canRollBack,
  onRollback,
  nextVersion,
}: {
  releases: readonly ReleaseRecord[] | undefined;
  error: Error | null;
  publishedVersion: number;
  uid: string | null;
  busy: boolean;
  /** A role that cannot publish cannot roll back either, and is not offered the menu. */
  canRollBack: boolean;
  onRollback: (toVersion: number, note: string) => void;
  nextVersion: number;
}) {
  const [confirming, setConfirming] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const now = new Date();
  const intermediate =
    confirming === null
      ? []
      : (releases ?? [])
          .filter((release) => release.version > confirming)
          .map((release) => `v${String(release.version)}`);

  return (
    <Card aria-labelledby="releases-history">
      <CardHeading id="releases-history">History</CardHeading>
      {error !== null ? (
        <p role="alert" className="text-destructive px-4 py-3 text-[13px]">
          History could not be read, so no rollback can be offered. Reload the page.
        </p>
      ) : releases === undefined ? (
        <SkeletonTable label="Reading history" rows={3} columns={1} className="p-4" />
      ) : releases.length === 0 ? (
        <EmptyState
          bare
          headingLevel={3}
          title="No releases yet"
          description="Published versions appear here."
        />
      ) : (
        <ol aria-label="Release history">
          {releases.map((release) => {
            const isLive = release.version === publishedVersion;
            return (
              <li
                key={release.id}
                className="border-border flex gap-3 border-b px-4 py-3 last:border-b-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-[13px]">
                    <span className="font-semibold">v{release.version}</span>
                    <span className="text-muted-foreground text-[12px]">
                      {relativeDate(release.publishedAt, now)}
                      {uid !== null && release.publishedBy === uid ? ' · you' : ''}
                    </span>
                    {isLive ? (
                      <Pill tone="success" dot="success">
                        Live
                      </Pill>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-[13px]">
                    {release.note ?? <span className="text-muted-foreground">No note</span>}
                  </p>
                  {release.rolledBackTo === null ? null : (
                    <p className="text-muted-foreground text-[12px]">
                      Rollback to v{release.rolledBackTo}
                    </p>
                  )}
                  <p className="text-muted-foreground mt-0.5 font-mono text-[12px]">
                    <span
                      className="text-success-foreground"
                      aria-label={`${String(release.diff.added)} added`}
                    >
                      +{release.diff.added}
                    </span>{' '}
                    <span aria-label={`${String(release.diff.changed)} changed`}>
                      ~{release.diff.changed}
                    </span>{' '}
                    <span aria-label={`${String(release.diff.removed)} removed`}>
                      −{release.diff.removed}
                    </span>
                  </p>
                </div>
                {isLive || !canRollBack ? null : (
                  <OverflowMenu
                    label={`More actions for v${String(release.version)}`}
                    items={[
                      {
                        label: `Roll back to v${String(release.version)}`,
                        disabled: busy,
                        onSelect: () => {
                          setNote('');
                          setConfirming(release.version);
                        },
                      },
                    ]}
                  />
                )}
              </li>
            );
          })}
        </ol>
      )}

      <Dialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Roll back to v{confirming}?</DialogTitle>
            <DialogDescription>
              We copy v{confirming} forward as v{nextVersion}. Apps get v{confirming}&rsquo;s
              strings on next launch.
              {stayInHistory(intermediate)} Nothing is deleted, and your unpublished edits are kept.
            </DialogDescription>
          </DialogHeader>
          <label className="flex flex-col gap-1.5 px-5 text-[13px] font-medium">
            Note (optional)
            <Input
              value={note}
              maxLength={NOTE_MAX}
              onChange={(event) => {
                setNote(event.target.value);
              }}
            />
          </label>
          <DialogFooter>
            <Button
              onClick={() => {
                setConfirming(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                if (confirming === null) return;
                onRollback(confirming, note);
                setConfirming(null);
              }}
            >
              Roll back to v{confirming}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
