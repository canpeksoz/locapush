import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUp } from 'lucide-react';
import {
  BYO_ENGINES,
  MT_PROVIDERS,
  isByoEngine,
  mtCredentialState,
  type MtProvider,
  type ProjectDoc,
} from '@locapush/shared';
import { Button, Dot, Pill } from '@/ui';
import { cn } from '@/lib/utils';
import { summariseMtUsage, monthLabel } from '@/routes/settings/mt-usage-summary';
import { summariseMtChain } from '@/routes/settings/mt-chain-summary';
import type { MtEngineReadiness } from '@/routes/settings/mt-readiness';
import {
  useAutoRetranslate,
  useEngineKeyStatus,
  useEngineOrder,
  useProjectKeys,
} from '@/v2/data/project';
import { EngineKeyField } from './EngineKeyField';
import { engineReadiness, localeStats, projectTotals, targetLocales } from '../overview/model';
import {
  Card,
  ENGINE_NAMES,
  TechnicalDetails,
  formatCount,
  localeName,
  plural,
} from '../overview/parts';
import { SettingsHeading } from './heading';

/** One line on what each engine is good at (SettingsMT artboard). */
export const ENGINE_BLURBS: Readonly<Record<MtProvider, string>> = {
  google: 'Covers the most languages.',
  deepl: 'Best for European languages.',
  claude: 'Handles plural forms and tone.',
};

/** An engine's status, in words a person can act on (brief 3.1: human status text). */
export function engineStatus(
  engine: MtEngineReadiness,
  ownKey = false,
): {
  label: string;
  tone: 'success' | 'warning' | 'neutral';
  detail: string;
} {
  if (ownKey) return { label: 'Active', tone: 'success', detail: 'Uses your own key.' };
  switch (engine.state) {
    case 'configured':
      return { label: 'Active', tone: 'success', detail: 'Connected and ready.' };
    case 'missing-secret':
      return {
        label: 'Needs API key',
        tone: 'warning',
        detail: 'Skipped until a key is added.',
      };
    default:
      return {
        label: 'Managed by us',
        tone: 'neutral',
        detail: 'Set up on our side. Translate a string to check it works.',
      };
  }
}

/** Move `chain[index]` by `delta` places, or return the chain unchanged at an edge. */
export function moveEngine(
  chain: readonly MtProvider[],
  index: number,
  delta: -1 | 1,
): MtProvider[] {
  const next = [...chain];
  const target = index + delta;
  if (target < 0 || target >= next.length) return next;
  const [moved] = next.splice(index, 1);
  if (moved !== undefined) next.splice(target, 0, moved);
  return next;
}

export function AutoTranslationSettings({
  projectId,
  project,
  base,
}: {
  projectId: string;
  project: ProjectDoc;
  base: string;
}) {
  const keysQuery = useProjectKeys(projectId);
  const autoRetranslate = useAutoRetranslate(projectId);
  const order = useEngineOrder(projectId);

  const keyStatus = useEngineKeyStatus(projectId).data;
  const ownKeys = useMemo(
    () =>
      new Set<MtProvider>(
        keyStatus === undefined ? [] : BYO_ENGINES.filter((e) => keyStatus.engines[e].set),
      ),
    [keyStatus],
  );
  const { chain, readiness } = useMemo(() => engineReadiness(project, ownKeys), [project, ownKeys]);
  const unused = MT_PROVIDERS.filter((provider) => !chain.includes(provider));
  const usage = useMemo(() => summariseMtUsage(project.mtUsage, new Date()), [project.mtUsage]);
  const verdicts = useMemo(
    () => summariseMtChain({ chain, sourceLocale: project.sourceLocale, locales: project.locales }),
    [chain, project.locales, project.sourceLocale],
  );
  const totals = useMemo(() => {
    if (keysQuery.data === undefined) return null;
    return projectTotals(keysQuery.data, localeStats(keysQuery.data, project));
  }, [keysQuery.data, project]);

  const sourceName = localeName(project.sourceLocale);
  const pluralRefused = verdicts.find((verdict) => verdict.type === 'plural')?.refused ?? [];
  const needs: {
    tone: 'danger' | 'warning';
    title: string;
    detail: string;
    link?: { to: string; label: string };
  }[] = [];
  if (readiness.noneConfigured && !readiness.anyUnknown) {
    needs.push({
      tone: 'danger',
      title: 'No engine is connected',
      detail: `New strings stay in ${sourceName} until one is.`,
    });
  }
  if (totals !== null && totals.pluralKeys > 0 && readiness.pluralBlockedBy.length > 0) {
    const names = readiness.pluralBlockedBy
      .map((engine) => ENGINE_NAMES[engine.provider])
      .join(', ');
    needs.push({
      tone: 'danger',
      title: `${plural(totals.pluralKeys, 'plural string has', 'plural strings have')} no engine`,
      detail: `Only ${names} can write plural forms. They stay in ${sourceName} until it is connected.`,
    });
  } else if (totals !== null && totals.pluralKeys > 0 && pluralRefused.length > 0) {
    needs.push({
      tone: 'warning',
      title: `Plural strings can't be auto translated in ${plural(pluralRefused.length, 'language', 'languages')}`,
      detail: `${pluralRefused
        .slice(0, 4)
        .map((refusal) => localeName(refusal.locale))
        .join(
          ', ',
        )}${pluralRefused.length > 4 ? ' and more' : ''}. Open Keys to translate them by hand.`,
    });
  }
  if (totals !== null && totals.attention > 0) {
    needs.push({
      tone: 'danger',
      title: `${plural(totals.attention, 'translation needs', 'translations need')} attention`,
      detail: 'Auto translation could not do these.',
      link: { to: `${base}/keys`, label: 'Fix in Keys' },
    });
  }

  const charactersThisMonth =
    usage.kind === 'spent'
      ? usage.characters.reduce((sum, entry) => sum + entry.charactersSent, 0)
      : 0;

  return (
    <>
      <SettingsHeading
        title="Auto translation"
        description="We try engines from top to bottom. The first one that can translate a string does it."
      />

      {needs.length === 0 ? null : (
        <Card aria-labelledby="needs-you" className="mb-4">
          <div className="border-border flex items-center gap-2 border-b px-4 py-3">
            <h2 id="needs-you" className="text-[13px] font-semibold">
              Needs you
            </h2>
            <Pill tone="danger" shape="round">
              {needs.length}
            </Pill>
          </div>
          <ul>
            {needs.map((item) => (
              <li
                key={item.title}
                className="border-border flex items-start gap-2 border-b px-4 py-3 last:border-b-0"
              >
                <Dot tone={item.tone} className="mt-1.5" />
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-medium">{item.title}</p>
                  <p className="text-muted-foreground text-[12px]">{item.detail}</p>
                </div>
                {item.link === undefined ? null : (
                  <Link to={item.link.to} className="text-primary-ink text-[13px] hover:underline">
                    {item.link.label}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <ol aria-label="Engine order" className="flex flex-col gap-2">
        {readiness.engines.map((engine, index) => {
          const status = engineStatus(engine, ownKeys.has(engine.provider));
          const name = ENGINE_NAMES[engine.provider];
          return (
            <li key={engine.provider}>
              <Card className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span className="text-muted-foreground w-4 text-[13px]">{index + 1}</span>
                <div className="min-w-[180px] flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[14px] font-semibold">{name}</span>
                    <Pill
                      tone={status.tone}
                      dot={status.tone === 'neutral' ? 'faint' : status.tone}
                    >
                      {status.label}
                    </Pill>
                  </div>
                  <p className="text-muted-foreground text-[12px]">
                    {ENGINE_BLURBS[engine.provider]} {status.detail}
                  </p>
                </div>
                {isByoEngine(engine.provider) && keyStatus !== undefined ? (
                  <EngineKeyField
                    projectId={projectId}
                    engine={engine.provider}
                    name={name}
                    status={keyStatus.engines[engine.provider]}
                    available={keyStatus.available}
                    canManage={keyStatus.canManage}
                    managedByUs={
                      !keyStatus.engines[engine.provider].set &&
                      mtCredentialState(engine.provider) === 'configured'
                    }
                  />
                ) : null}
                {engine.provider === 'google' ? (
                  <p className="text-muted-foreground w-full text-[11.5px] sm:w-[260px]">
                    Google runs on our account, so it doesn&rsquo;t take your own key.
                  </p>
                ) : null}
                <div className="flex gap-1">
                  <Button
                    icon
                    size="sm"
                    variant="ghost"
                    aria-label={`Move ${name} up`}
                    disabled={index === 0 || order.isPending}
                    onClick={() => {
                      order.mutate(moveEngine(chain, index, -1));
                    }}
                  >
                    <ArrowUp aria-hidden="true" />
                  </Button>
                  <Button
                    icon
                    size="sm"
                    variant="ghost"
                    aria-label={`Move ${name} down`}
                    disabled={index === chain.length - 1 || order.isPending}
                    onClick={() => {
                      order.mutate(moveEngine(chain, index, 1));
                    }}
                  >
                    <ArrowDown aria-hidden="true" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={chain.length === 1 || order.isPending}
                    onClick={() => {
                      order.mutate(chain.filter((provider) => provider !== engine.provider));
                    }}
                  >
                    Don&rsquo;t use
                  </Button>
                </div>
              </Card>
            </li>
          );
        })}
      </ol>
      {unused.length === 0 ? null : (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px]">
          <span className="text-muted-foreground">Not used:</span>
          {unused.map((provider) => (
            <Button
              key={provider}
              size="sm"
              disabled={order.isPending}
              onClick={() => {
                order.mutate([...chain, provider]);
              }}
            >
              Add {ENGINE_NAMES[provider]}
            </Button>
          ))}
        </div>
      )}
      {chain.some((provider) => isByoEngine(provider)) ? (
        <p className="text-muted-foreground mt-2 text-[12px]">
          Keys you add are stored encrypted and only used for this project.
        </p>
      ) : null}
      {order.error === null ? null : (
        <p role="alert" className="text-destructive mt-2 text-[13px]">
          The engine order did not save. Try again.
        </p>
      )}

      <Card className="mt-4 flex flex-col gap-3 p-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p id="retranslate-label" className="text-[13px] font-semibold">
              Translate again when the source changes
            </p>
            <p id="retranslate-hint" className="text-muted-foreground text-[12px]">
              Reviewed strings are kept. Every source edit then uses characters in every language.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={project.autoRetranslateOutdated}
            aria-labelledby="retranslate-label"
            aria-describedby="retranslate-hint"
            disabled={autoRetranslate.isPending}
            onClick={() => {
              autoRetranslate.mutate(!project.autoRetranslateOutdated);
            }}
            className={cn(
              'focus-visible:ring-ring/30 relative h-5 w-9 shrink-0 rounded-full outline-none focus-visible:ring-[3px] disabled:opacity-60',
              project.autoRetranslateOutdated ? 'bg-primary' : 'bg-border-strong',
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'bg-card absolute top-0.5 size-4 rounded-full transition-[left]',
                project.autoRetranslateOutdated ? 'left-[18px]' : 'left-0.5',
              )}
            />
          </button>
        </div>
        {autoRetranslate.error === null ? null : (
          <p role="alert" className="text-destructive text-[12px]">
            That setting did not save. Try again.
          </p>
        )}
        <div className="border-border border-t pt-3 text-[13px]">
          <p className="font-medium">This month</p>
          <p className="text-muted-foreground text-[12px]">
            {usage.kind === 'never'
              ? 'Nothing has been auto translated yet.'
              : usage.kind === 'other-months'
                ? `Nothing auto translated this month. Last used in ${monthLabel(usage.latestMonth)}.`
                : `${plural(usage.cells, 'string', 'strings')} translated${
                    charactersThisMonth > 0
                      ? ` · ${formatCount(charactersThisMonth)} characters`
                      : ''
                  }${usage.tokens > 0 ? ` · ${formatCount(usage.tokens)} tokens` : ''}`}
          </p>
        </div>
      </Card>

      <TechnicalDetails>
        <p>mtProviderChain: [{chain.join(', ')}]</p>
        {readiness.engines.map((engine) => (
          <p key={engine.provider}>
            {engine.provider}: {engine.state}
            {engine.secret === null ? '' : ` (${engine.secret})`}
          </p>
        ))}
        <p>mtModel: {project.mtModel}</p>
        <p>targets: {targetLocales(project).join(', ') || '—'}</p>
      </TechnicalDetails>
    </>
  );
}
