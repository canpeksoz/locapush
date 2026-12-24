/**
 * The bulk-translate modal (Translate.dc.html, step `modal`; PDF p. 52–53).
 *
 * Defaults (brief 3.1): languages = shown now, what = only missing cells, engine = project order.
 *
 * THE QUOTE IS A SNAPSHOT (carried over from the old dialog, 2026-11-04). The rows are frozen when
 * the modal opens; only the person's choices move the figures after that, never cells landing from
 * another run. The figure on the Translate button is what the progress dialog repeats.
 */

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import type { Functions } from 'firebase/functions';
import {
  mtCredentialState,
  resolveMtProviderChain,
  TRANSLATION_RUN_UNDO_WINDOW_MS,
  type MtProvider,
  type ProjectDoc,
  type TranslationRunMode,
} from '@locapush/shared';
import type { KeyRecord } from '@/lib/keys';
import { estimateTranslation } from '@/lib/translation-runs';
import { cn } from '@/lib/utils';
import {
  Button,
  Combobox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Kbd,
  SegmentedControl,
  type ComboboxOption,
} from '@/ui';
import type { TranslationQuote } from '@/v2/data/translation-runs';
import { BOTTOM_SHEET, NARROW_QUERY, useMediaQuery } from '../shared';
import {
  allowanceLeft,
  captureBefore,
  chainLabel,
  clientCounts,
  compactCount,
  configuredEngines,
  ENGINE_NAMES,
  localeName,
  plural,
  pluralCapableFor,
  type CellBefore,
  type CredentialLookup,
  type FlowCounts,
  type ModeCount,
} from './plan';

export type LanguageScope = 'shown' | 'all' | 'pick';

/** What the modal hands over at the press. */
export interface TranslateStart {
  quote: TranslationQuote;
  before: CellBefore[];
  pluralBlocked: string[];
}

export interface TranslateModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  project: ProjectDoc;
  /** Every loaded key; the selection is picked out by `keyIds`. */
  keys: readonly KeyRecord[];
  keyIds: readonly string[];
  /** The target columns on screen. */
  shownLocales: readonly string[];
  /** Every target locale of the project. */
  allLocales: readonly string[];
  functions: Functions;
  onStart: (start: TranslateStart) => void;
  /** Where "Connect Claude" goes. */
  settingsHref?: string;
  /** Injected in tests; production reads the deploy's credential list. */
  credentialState?: CredentialLookup;
  /** Injected in tests. */
  now?: () => Date;
}

const MODES: readonly { id: TranslationRunMode; label: string }[] = [
  { id: 'missing', label: 'Only missing cells' },
  { id: 'missingAndAuto', label: 'Missing, auto translated and source changed' },
  { id: 'everything', label: 'Everything, including reviewed' },
];

function modeDescription(mode: TranslationRunMode, reviewed: number): string {
  if (mode === 'missing') return 'Fills the blanks. Existing text stays.';
  if (mode === 'missingAndAuto') return 'Reviewed text with unchanged source stays.';
  return `Replaces ${plural(reviewed, 'translation', 'translations')} a person approved.`;
}

type EngineChoice = 'project' | MtProvider;

export function TranslateModal({
  open,
  onOpenChange,
  projectId,
  project,
  keys,
  keyIds,
  shownLocales,
  allLocales,
  functions,
  onStart,
  settingsHref,
  credentialState = mtCredentialState,
  now = () => new Date(),
}: TranslateModalProps) {
  const sourceLocale = project.sourceLocale;
  const targets = useMemo(
    () => allLocales.filter((locale) => locale !== sourceLocale),
    [allLocales, sourceLocale],
  );
  const shown = useMemo(
    () => shownLocales.filter((locale) => locale !== sourceLocale && targets.includes(locale)),
    [shownLocales, sourceLocale, targets],
  );

  /* The rows as they were when the modal opened. */
  const liveKeys = useRef(keys);
  liveKeys.current = keys;
  const liveIds = useRef(keyIds);
  liveIds.current = keyIds;
  const [frozen, setFrozen] = useState<readonly KeyRecord[]>([]);
  const [scope, setScope] = useState<LanguageScope>('shown');
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [mode, setMode] = useState<TranslationRunMode>('missing');
  const [confirmed, setConfirmed] = useState(false);
  const [engine, setEngine] = useState<EngineChoice>('project');

  useEffect(() => {
    if (!open) return;
    const wanted = new Set(liveIds.current);
    // Item 3: a deprecated key is never translated, even when it was selected while shown. The
    // server drops it from the run's scope too (`functions/src/runs/runs.ts`, `resolveScope`).
    setFrozen(liveKeys.current.filter((key) => wanted.has(key.id) && key.deprecated !== true));
    setScope('shown');
    setPicked([]);
    setMode('missing');
    setConfirmed(false);
    setEngine('project');
  }, [open]);

  const projectChain = useMemo(
    () => resolveMtProviderChain({ projectChain: project.mtProviderChain }),
    [project.mtProviderChain],
  );
  const chain = useMemo<readonly MtProvider[]>(
    () => (engine === 'project' ? projectChain : [engine]),
    [engine, projectChain],
  );
  const engineLabel = engine === 'project' ? chainLabel(projectChain) : ENGINE_NAMES[engine];
  const pluralCapable = useMemo(
    () => pluralCapableFor(chain, sourceLocale, credentialState),
    [chain, sourceLocale, credentialState],
  );

  const locales = scope === 'shown' ? shown : scope === 'all' ? targets : picked;

  /* Shown now: counted here, from the frozen rows. */
  const local = useMemo<FlowCounts | null>(
    () =>
      scope === 'shown'
        ? clientCounts({ keys: frozen, sourceLocale, locales: shown, pluralCapable })
        : null,
    [frozen, pluralCapable, scope, shown, sourceLocale],
  );

  /* All / Pick: the server's exact numbers. */
  const remote = useQuery({
    queryKey: [
      'translation-estimate',
      projectId,
      scope,
      scope === 'pick' ? picked.join(',') : '',
      mode,
      engine,
      keyIds.join(','),
    ],
    queryFn: () =>
      estimateTranslation(functions, {
        projectId,
        locales: scope === 'all' ? 'all' : [...picked],
        mode,
        overwriteReviewed: mode === 'everything',
        keyIds: [...keyIds],
        ...(engine === 'project' ? {} : { engineOverride: engine }),
      }),
    enabled: open && scope !== 'shown' && (scope === 'all' || picked.length > 0),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
  });

  const counts = useMemo<FlowCounts | null>(() => {
    if (local !== null) return local;
    if (scope === 'pick' && picked.length === 0) {
      const zero: ModeCount = { cells: 0, characters: 0, skippedPlural: 0 };
      return { missing: zero, missingAndAuto: zero, everything: zero, everythingReviewed: 0 };
    }
    const data = remote.data;
    if (data === undefined) return null;
    const of = (id: TranslationRunMode): ModeCount =>
      id === mode
        ? { cells: data.cells, characters: data.characters, skippedPlural: data.skippedPlural }
        : { cells: data.byMode[id], characters: 0, skippedPlural: 0 };
    return {
      missing: of('missing'),
      missingAndAuto: of('missingAndAuto'),
      everything: of('everything'),
      everythingReviewed: data.byMode.everythingReviewed,
    };
  }, [local, mode, picked.length, remote.data, scope]);

  const current = counts?.[mode];
  const reviewed = counts?.everythingReviewed ?? 0;
  const left = allowanceLeft(chain, project.mtUsage, now());
  const needsConfirm = mode === 'everything';
  const canStart =
    current !== undefined && current.cells > 0 && (!needsConfirm || confirmed) && frozen.length > 0;

  const claudeReady = configuredEngines(['claude'], credentialState).length > 0;

  function start(): void {
    if (!canStart) return;
    const overwriteReviewed = mode === 'everything';
    onStart({
      quote: {
        keyIds: frozen.map((key) => key.id),
        locales: [...locales],
        scope,
        mode,
        overwriteReviewed,
        engineOverride: engine === 'project' ? undefined : engine,
        engineLabel,
        cells: current.cells,
        characters: current.characters,
      },
      before: captureBefore({ keys: frozen, sourceLocale, locales, mode, overwriteReviewed }),
      pluralBlocked: locales.filter((locale) => !pluralCapable(locale)),
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      start();
    }
  }

  const engineOptions: ComboboxOption[] = [
    { value: 'project', label: chainLabel(projectChain), keywords: ['project order'] },
    ...(['google', 'deepl', 'claude'] as const).map((id) => {
      const missing = credentialState(id) === 'missing-secret';
      return {
        value: id,
        label: ENGINE_NAMES[id],
        ...(missing ? { badge: 'Needs API key', disabled: true } : {}),
      };
    }),
  ];

  const pickOptions: ComboboxOption[] = targets
    .filter((locale) => !picked.includes(locale))
    .map((locale) => ({ value: locale, label: localeName(locale), code: locale }));

  const titleId = useId();
  // Item 7: under 1024px the same modal is a bottom sheet (container only; content unchanged).
  const narrow = useMediaQuery(NARROW_QUERY);
  const undoMinutes = Math.round(TRANSLATION_RUN_UNDO_WINDOW_MS / 60_000);
  const keyCount = frozen.length;
  const skipped = current?.skippedPlural ?? 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-labelledby={titleId}
        onKeyDown={onKeyDown}
        data-layout={narrow ? 'bottom-sheet' : 'dialog'}
        className={cn('gap-0 p-0', narrow ? BOTTOM_SHEET : 'top-[72px] w-[600px] translate-y-0')}
      >
        <div className={cn('flex items-start gap-2 pt-5', narrow ? 'px-4' : 'px-6')}>
          <div className="flex flex-1 flex-col gap-0.5">
            <DialogTitle id={titleId}>Translate {plural(keyCount, 'key', 'keys')}</DialogTitle>
            <DialogDescription className="text-[13px]">
              From {localeName(sourceLocale)}. Nothing is published until you say so.
            </DialogDescription>
          </div>
          <Button
            variant="ghost"
            icon
            aria-label="Close"
            className="text-muted-foreground -mt-1 -mr-2"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            <X aria-hidden="true" />
          </Button>
        </div>

        <div className={cn('flex flex-col gap-5 py-5', narrow ? 'px-4' : 'px-6')}>
          <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
            <legend className="mb-2 p-0 text-[13px] font-medium">Languages</legend>
            <SegmentedControl<LanguageScope>
              aria-label="Languages"
              className="self-start"
              value={scope}
              onValueChange={setScope}
              options={[
                { value: 'shown', label: `Shown now · ${String(shown.length)}` },
                { value: 'all', label: `All · ${String(targets.length)}` },
                { value: 'pick', label: 'Pick…' },
              ]}
            />
            {scope === 'shown' && (
              <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label="Shown languages">
                {shown.map((locale) => (
                  <li
                    key={locale}
                    className="bg-subtle rounded-control inline-flex h-[26px] items-center gap-1.5 px-2 text-[13px]"
                  >
                    <span className="text-subtle-foreground font-mono text-[12px]">{locale}</span>
                    {localeName(locale)}
                  </li>
                ))}
              </ul>
            )}
            {scope === 'all' && (
              <p className="text-muted-foreground m-0 text-[13px]">
                All {String(targets.length)} languages in this project.
              </p>
            )}
            {scope === 'pick' && (
              <div className="flex flex-col gap-2">
                {picked.length > 0 && (
                  <ul
                    className="m-0 flex list-none flex-wrap gap-1.5 p-0"
                    aria-label="Picked languages"
                  >
                    {picked.map((locale) => (
                      <li
                        key={locale}
                        className="bg-subtle rounded-control inline-flex h-[26px] items-center gap-1.5 pr-1 pl-2 text-[13px]"
                      >
                        <span className="text-subtle-foreground font-mono text-[12px]">
                          {locale}
                        </span>
                        {localeName(locale)}
                        <button
                          type="button"
                          aria-label={`Remove ${localeName(locale)}`}
                          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/40 inline-flex size-5 items-center justify-center rounded-[4px] outline-none focus-visible:ring-2"
                          onClick={() => {
                            setPicked((list) => list.filter((entry) => entry !== locale));
                          }}
                        >
                          <X aria-hidden="true" className="size-3" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <Combobox
                  aria-label="Pick languages"
                  className="w-full"
                  options={pickOptions}
                  value={null}
                  placeholder="Type a language, e.g. Japanese"
                  searchPlaceholder="Type a language, e.g. Japanese"
                  emptyText="No other languages in this project"
                  onValueChange={(locale) => {
                    setPicked((list) =>
                      targets.filter((entry) => entry === locale || list.includes(entry)),
                    );
                  }}
                />
              </div>
            )}
          </fieldset>

          <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
            <legend className="mb-2 p-0 text-[13px] font-medium">What to translate</legend>
            {MODES.map(({ id, label }) => {
              const checked = id === mode;
              const count = counts?.[id].cells;
              return (
                <label
                  key={id}
                  className={cn(
                    'flex cursor-pointer items-start gap-2.5 rounded-[8px] border px-3 py-2.5',
                    checked ? 'border-primary bg-primary-tint' : 'border-border',
                  )}
                >
                  <input
                    type="radio"
                    name={`${titleId}-mode`}
                    value={id}
                    checked={checked}
                    onChange={() => {
                      setMode(id);
                      setConfirmed(false);
                    }}
                    className="accent-primary mt-[3px]"
                  />
                  <span className="flex flex-1 flex-col">
                    <span className="font-medium">{label}</span>
                    <span
                      className={cn(
                        'text-[12px]',
                        id === 'everything'
                          ? 'text-status-attention-foreground'
                          : checked
                            ? 'text-primary-ink'
                            : 'text-muted-foreground',
                      )}
                    >
                      {modeDescription(id, reviewed)}
                    </span>
                  </span>
                  <span
                    className={cn(
                      'text-[12px] whitespace-nowrap tabular-nums',
                      // AA on the selected row's tint (muted-on-tint measured 4.44:1).
                      checked ? 'text-primary-ink' : 'text-muted-foreground',
                    )}
                    data-testid={`mode-count-${id}`}
                  >
                    {count === undefined ? '…' : plural(count, 'cell', 'cells')}
                  </span>
                </label>
              );
            })}
          </fieldset>

          <div className="bg-muted border-border-hairline flex flex-wrap items-center gap-3 rounded-[8px] border px-3.5 py-3 text-[13px]">
            <span className="flex-[1_1_200px]" data-testid="translate-summary">
              {remote.isError && counts === null ? (
                <span className="text-status-attention-foreground">
                  Couldn’t count the cells.{' '}
                  <button
                    type="button"
                    className="text-primary-ink font-medium underline-offset-4 hover:underline"
                    onClick={() => {
                      void remote.refetch();
                    }}
                  >
                    Try again
                  </button>
                </span>
              ) : current === undefined ? (
                <span className="text-muted-foreground">Counting cells…</span>
              ) : (
                <>
                  <span className="font-medium">{plural(current.cells, 'cell', 'cells')}</span>{' '}
                  <span className="text-muted-foreground">
                    · about {compactCount(current.characters)} characters
                    {left === undefined ? '' : ` · ${compactCount(left)} left this month`}
                  </span>
                </>
              )}
            </span>
            <Combobox
              aria-label="Engine for this run"
              className="h-7 w-auto text-[12px]"
              options={engineOptions}
              value={engine}
              onValueChange={(value) => {
                setEngine(value as EngineChoice);
              }}
            />
          </div>

          {skipped > 0 && (
            <div
              role="status"
              className="bg-destructive-tint flex items-start gap-2.5 rounded-[8px] px-3.5 py-2.5 text-[13px]"
            >
              <span
                aria-hidden="true"
                className="bg-status-attention-dot mt-[7px] size-1.5 flex-none rounded-full"
              />
              <span className="flex-1">
                <span className="font-medium">
                  {plural(skipped, 'cell needs', 'cells need')} plural forms
                </span>{' '}
                and only Claude can do those. They’ll be skipped and stay marked for you.
              </span>
              {!claudeReady && settingsHref !== undefined && (
                <Link
                  to={settingsHref}
                  className="text-status-attention-foreground font-medium whitespace-nowrap no-underline hover:underline"
                >
                  Connect Claude
                </Link>
              )}
            </div>
          )}

          {needsConfirm && (
            <label className="text-status-attention-foreground flex items-center gap-2.5 text-[13px]">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(event) => {
                  setConfirmed(event.target.checked);
                }}
                className="accent-destructive size-3.5"
              />
              I understand {plural(reviewed, 'reviewed translation', 'reviewed translations')} will
              be replaced.
            </label>
          )}
        </div>

        <div
          className={cn(
            'border-border flex items-center gap-2 border-t py-3.5',
            narrow ? 'flex-wrap px-4 [&>button]:flex-1' : 'px-6',
          )}
        >
          <span className={cn('text-muted-foreground text-[12px]', narrow && 'basis-full')}>
            You can undo for {String(undoMinutes)} minutes.
          </span>
          {narrow ? null : <span className="flex-1" />}
          <Button
            variant="secondary"
            size="lg"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            size="lg"
            disabled={!canStart}
            onClick={start}
            aria-keyshortcuts="Meta+Enter Control+Enter"
          >
            Translate {current === undefined ? '' : plural(current.cells, 'cell', 'cells')}
            {narrow ? null : (
              <Kbd tone="onPrimary" aria-hidden="true">
                ⌘↵
              </Kbd>
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
