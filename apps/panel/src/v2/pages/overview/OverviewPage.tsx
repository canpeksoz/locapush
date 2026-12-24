import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { NEVER_PUBLISHED_VERSION, type ProjectDoc } from '@locapush/shared';
import { Button, Dot, EmptyState, ProgressBar, SkeletonGroup, Skeleton, SkeletonTable } from '@/ui';
import { withoutDeprecated, type KeyRecord } from '@/lib/keys';
import { isProjectMissing } from '@/lib/projects';
import { useProjectDoc, useProjectId, useProjectKeys, useWorkspaceId } from '@/v2/data/project';
import { useReleaseHistory } from '@/v2/data/releases';
import { trackReviewCoverage } from '@/v2/telemetry';
import { engineReadiness, localeStats, projectTotals, type LocaleStats } from './model';
import {
  Card,
  CardHeading,
  ENGINE_NAMES,
  PageBody,
  formatCount,
  localeName,
  percent,
  plural,
  relativeDate,
  useTopbar,
} from './parts';

/** Rows shown before "Show all N languages". */
export const OVERVIEW_LOCALE_ROWS = 8;

/** Project landing page (brief M5.1, Overview artboard). */
export default function OverviewPage() {
  useTopbar({ title: 'Overview' });
  const projectId = useProjectId();
  const ws = useWorkspaceId();
  const projectQuery = useProjectDoc(projectId);
  const keysQuery = useProjectKeys(projectId);

  const base = `/w/${ws}/p/${projectId}`;

  // A project that does not exist (or is not mine) is not a connection problem. The keys listener
  // is refused for the same reason and often first, so it is asked too.
  if (isProjectMissing(projectQuery.error) || isProjectMissing(keysQuery.error)) {
    return (
      <PageBody label="Overview">
        <EmptyState
          title="Project not found"
          description="This project doesn't exist, or you don't have access to it."
          role="alert"
          actions={
            <Button asChild>
              <Link to={`/w/${ws}`}>Back to Home</Link>
            </Button>
          }
        />
      </PageBody>
    );
  }
  if (projectQuery.error !== null || keysQuery.error !== null) {
    return (
      <PageBody label="Overview">
        <EmptyState
          title="This project could not be opened"
          description="Check your connection and reload the page."
          role="alert"
        />
      </PageBody>
    );
  }
  if (projectQuery.data === undefined || keysQuery.data === undefined) {
    return (
      <PageBody label="Overview">
        <div className="flex flex-col gap-4">
          <SkeletonGroup label="Counting this project's strings">
            <Skeleton className="h-[84px] w-full" />
          </SkeletonGroup>
          <SkeletonTable label="Counting languages" rows={6} columns={4} />
        </div>
      </PageBody>
    );
  }
  return (
    <OverviewContent
      base={base}
      projectId={projectId}
      project={projectQuery.data}
      keys={keysQuery.data}
    />
  );
}

function OverviewContent({
  base,
  projectId,
  project,
  keys,
}: {
  base: string;
  projectId: string;
  project: ProjectDoc;
  keys: readonly KeyRecord[];
}) {
  const releases = useReleaseHistory(projectId);
  const stats = useMemo(() => localeStats(keys, project), [keys, project]);
  const totals = useMemo(() => projectTotals(keys, stats), [keys, stats]);
  // Item 3: the Languages table's denominator, like every progress number, leaves deprecated out.
  const liveKeyCount = useMemo(() => withoutDeprecated(keys).length, [keys]);
  const neverPublished = project.publishedVersion === NEVER_PUBLISHED_VERSION;
  const live = releases.data?.find((release) => release.version === project.publishedVersion);
  const now = new Date();
  const languageCount = stats.length;
  const needsYou = totals.missing + totals.attention;

  // The "% reviewed" metric's snapshot half (DECISIONS M6 lane D #8; wired in M7 fixes #2): once
  // per project per mount, with the counts this page shows, not again on every live key update.
  const coverageSentFor = useRef<string | null>(null);
  useEffect(() => {
    if (coverageSentFor.current === projectId) return;
    coverageSentFor.current = projectId;
    trackReviewCoverage({ projectId, reviewedCells: totals.reviewed, totalCells: totals.cells });
  }, [projectId, totals]);

  return (
    <PageBody label="Overview" className="flex flex-col gap-4">
      <Card aria-label="Project summary">
        <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5">
          <Kpi
            label="Translated"
            value={`${String(percent(totals.translated, totals.cells))}%`}
            hint={`across ${plural(languageCount, 'language', 'languages')}`}
          />
          <Kpi
            label="Reviewed"
            value={`${String(percent(totals.reviewed, totals.cells))}%`}
            hint="by a person"
          />
          <Kpi
            label="Not published"
            value={formatCount(totals.unpublished)}
            hint={
              neverPublished
                ? 'nothing published yet'
                : `changes since v${String(project.publishedVersion)}`
            }
          />
          <Kpi
            label="Live version"
            value={neverPublished ? '—' : `v${String(project.publishedVersion)}`}
            hint={
              neverPublished
                ? 'not published yet'
                : live === undefined
                  ? 'published'
                  : relativeDate(live.publishedAt, now)
            }
          />
          <Kpi
            label="Needs you"
            value={formatCount(needsYou)}
            hint="missing or can't auto translate"
            danger={needsYou > 0}
          />
        </dl>
      </Card>

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[1fr_300px]">
        <LanguagesCard base={base} stats={stats} keyCount={liveKeyCount} />
        <div className="flex flex-col gap-4">
          <ReadyCard
            base={base}
            unpublished={totals.unpublished}
            neverPublished={neverPublished}
            publishedVersion={project.publishedVersion}
            hasKeys={keys.length > 0}
            languages={languageCount}
            missing={totals.missing}
          />
          <HealthCard
            base={base}
            project={project}
            neverPublished={neverPublished}
            hasPluralKeys={totals.pluralKeys > 0}
          />
        </div>
      </div>
    </PageBody>
  );
}

function Kpi({
  label,
  value,
  hint,
  danger = false,
}: {
  label: string;
  value: string;
  hint: string;
  danger?: boolean;
}) {
  return (
    <div className="border-border flex flex-col gap-1 border-r border-b px-4 py-3.5 last:border-r-0">
      <dt className="text-muted-foreground text-[12px]">{label}</dt>
      <dd
        className={
          danger ? 'text-destructive text-[20px] font-semibold' : 'text-[20px] font-semibold'
        }
      >
        {value}
      </dd>
      <dd className="text-muted-foreground text-[12px]">{hint}</dd>
    </div>
  );
}

function LanguagesCard({
  base,
  stats,
  keyCount,
}: {
  base: string;
  stats: readonly LocaleStats[];
  keyCount: number;
}) {
  const [showAll, setShowAll] = useState(false);
  // Least translated first: the languages that need attention lead.
  const sorted = useMemo(
    () =>
      [...stats].sort((a, b) => a.translated - b.translated || a.locale.localeCompare(b.locale)),
    [stats],
  );
  const shown = showAll ? sorted : sorted.slice(0, OVERVIEW_LOCALE_ROWS);

  return (
    <Card aria-labelledby="overview-languages">
      <CardHeading
        id="overview-languages"
        aside={
          <span className="text-muted-foreground text-[12px]">Sorted by least translated</span>
        }
      >
        Languages <span className="text-muted-foreground font-normal">{stats.length}</span>
      </CardHeading>
      {stats.length === 0 ? (
        <EmptyState
          bare
          headingLevel={3}
          title="No languages yet"
          description="Add the languages your app ships in."
          actions={
            <Button asChild size="sm">
              <Link to={`${base}/settings/languages`}>Add languages</Link>
            </Button>
          }
        />
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[560px] text-[13px]">
            <thead>
              <tr className="text-muted-foreground border-border border-b text-left text-[12px]">
                <th scope="col" className="px-4 py-2 font-medium">
                  Language
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  Translated
                </th>
                <th scope="col" className="px-4 py-2 text-right font-medium">
                  To review
                </th>
                <th scope="col" className="px-4 py-2 text-right font-medium">
                  Missing
                </th>
                <th scope="col" className="px-4 py-2">
                  <span className="sr-only">Open</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => {
                const pct = percent(row.translated, keyCount);
                return (
                  <tr
                    key={row.locale}
                    className="border-border even:bg-muted border-b last:border-b-0"
                  >
                    <td className="px-4 py-2">
                      <span className="text-muted-foreground mr-3 inline-block w-10 font-mono text-[12px]">
                        {row.locale}
                      </span>
                      {localeName(row.locale)}
                    </td>
                    <td className="px-4 py-2">
                      <div className="flex items-center gap-3">
                        <ProgressBar
                          value={pct}
                          label={`${localeName(row.locale)} translated`}
                          tone={pct < 60 ? 'warning' : 'primary'}
                          className="w-28"
                        />
                        <span className="text-muted-foreground w-10 text-[12px]">{pct}%</span>
                      </div>
                    </td>
                    <td className="px-4 py-2 text-right">{formatCount(row.toReview)}</td>
                    <td
                      className={
                        row.missing > 0
                          ? 'text-destructive px-4 py-2 text-right'
                          : 'px-4 py-2 text-right'
                      }
                    >
                      {row.missing > 0 ? formatCount(row.missing) : '—'}
                    </td>
                    <td className="px-4 py-2 text-right">
                      <Link
                        to={`${base}/keys?locale=${encodeURIComponent(row.locale)}`}
                        aria-label={`Open ${localeName(row.locale)} in the editor`}
                        className="text-primary-ink text-[12px] hover:underline"
                      >
                        Open
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {sorted.length > OVERVIEW_LOCALE_ROWS && !showAll ? (
            <div className="border-border border-t px-4 py-2.5">
              <Button
                variant="link"
                size="sm"
                className="px-0"
                onClick={() => {
                  setShowAll(true);
                }}
              >
                Show all {stats.length} languages
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </Card>
  );
}

function ReadyCard({
  base,
  unpublished,
  neverPublished,
  publishedVersion,
  hasKeys,
  languages,
  missing,
}: {
  base: string;
  unpublished: number;
  neverPublished: boolean;
  publishedVersion: number;
  hasKeys: boolean;
  languages: number;
  missing: number;
}) {
  const nothing = !neverPublished && unpublished === 0;
  return (
    <Card aria-labelledby="overview-ready" className="p-4">
      <h2 id="overview-ready" className="text-[13px] font-semibold">
        Ready to publish?
      </h2>
      {!hasKeys ? (
        <p className="text-muted-foreground mt-1 text-[12px]">Add a key before you publish.</p>
      ) : nothing ? (
        <p className="text-muted-foreground mt-1 text-[12px]">
          No changes since v{publishedVersion}. Apps have everything.
        </p>
      ) : (
        <>
          <p className="text-muted-foreground mt-1 text-[12px]">
            These changes are not in your app yet.
          </p>
          <dl className="mt-3 flex flex-col gap-1.5 text-[13px]">
            <div className="flex justify-between">
              <dt>Changed keys</dt>
              <dd>{formatCount(unpublished)}</dd>
            </div>
            <div className="flex justify-between">
              <dt>Languages</dt>
              <dd>{formatCount(languages)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="flex items-center gap-1.5">
                {missing > 0 ? <Dot tone="danger" /> : null}Missing translations
              </dt>
              <dd className={missing > 0 ? 'text-destructive' : undefined}>
                {formatCount(missing)}
              </dd>
            </div>
          </dl>
          <Button asChild variant="primary" className="mt-3 w-full">
            <Link to={`${base}/releases?review=1`}>Review and publish</Link>
          </Button>
        </>
      )}
    </Card>
  );
}

function HealthCard({
  base,
  project,
  neverPublished,
  hasPluralKeys,
}: {
  base: string;
  project: ProjectDoc;
  neverPublished: boolean;
  hasPluralKeys: boolean;
}) {
  const { readiness } = useMemo(() => engineReadiness(project), [project]);
  const usable = readiness.engines.filter((engine) => engine.state !== 'missing-secret');
  const sourceName = localeName(project.sourceLocale);

  return (
    <Card aria-labelledby="overview-health" className="p-4">
      <h2 id="overview-health" className="text-[13px] font-semibold">
        Health
      </h2>
      <ul className="mt-3 flex flex-col gap-3 text-[13px]">
        <HealthItem
          tone={neverPublished ? 'faint' : 'success'}
          title={
            neverPublished
              ? 'Nothing published yet'
              : `Apps can get v${String(project.publishedVersion)}`
          }
          detail={
            neverPublished
              ? 'Your first publish makes strings available to apps.'
              : 'Test the connection to check what apps receive.'
          }
          link={{ to: `${base}/integrations`, label: 'Test connection' }}
        />
        {usable.length === 0 ? (
          <HealthItem
            tone="danger"
            title="Auto translation is off"
            detail="No engine is connected, so new strings stay untranslated."
            link={{ to: `${base}/settings/auto-translation`, label: 'Connect an engine' }}
          />
        ) : (
          <HealthItem
            tone="success"
            title="Auto translation is on"
            detail={usable.map((engine) => ENGINE_NAMES[engine.provider]).join(', then ')}
          />
        )}
        {hasPluralKeys && readiness.pluralBlockedBy.length > 0 ? (
          <HealthItem
            tone="danger"
            title={`${readiness.pluralBlockedBy.map((engine) => ENGINE_NAMES[engine.provider]).join(', ')} isn't connected, so plural strings stay in ${sourceName}.`}
            link={{ to: `${base}/settings/auto-translation`, label: 'Add API key' }}
          />
        ) : null}
      </ul>
    </Card>
  );
}

function HealthItem({
  tone,
  title,
  detail,
  link,
}: {
  tone: 'success' | 'danger' | 'faint';
  title: string;
  detail?: string;
  link?: { to: string; label: string };
}) {
  return (
    <li className="flex gap-2">
      <Dot tone={tone} className="mt-1.5" />
      <div>
        <p>{title}</p>
        {detail === undefined ? null : (
          <p className="text-muted-foreground text-[12px]">{detail}</p>
        )}
        {link === undefined ? null : (
          <Link to={link.to} className="text-primary-ink text-[12px] hover:underline">
            {link.label}
          </Link>
        )}
      </div>
    </li>
  );
}
