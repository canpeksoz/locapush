import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { canWriteLocale, isRtlLocale, type MtProvider } from '@locapush/shared';
import { useAuth } from '@/auth/auth-context';
import type { KeyRecord } from '@/lib/keys';
import { historySentence, historyWhen } from '@/routes/keys/KeyHistory';
import { cn } from '@/lib/utils';
import {
  Button,
  Combobox,
  Dot,
  EmptyState,
  Kbd,
  Pill,
  ProgressBar,
  STATUS_META,
  SegmentedControl,
  SkeletonTable,
} from '@/ui';
import {
  cellDot,
  cellUiStatus,
  useCellEditV2,
  useKeyHistoryV2,
  useKeyMarkReviewedV2,
  useKeysProject,
  useProjectKeys,
  trackReviewedByEdit,
} from '@/v2/data/keys';
import { CellEditorV2 } from './editors';
import { saveFailureHint } from './save-failure';
import { AUTO_TRANSLATED, isTypingTarget, languageName, useNotify } from './shared';
import { useTopbar } from '@/v2/shell/topbar-context';
import { useMyRole } from '@/v2/data/workspace';

const NO_KEYS: readonly KeyRecord[] = [];

/** A cell focus mode puts in front of a person: auto translated, or its source changed. */
export function needsReview(record: KeyRecord, locale: string, sourceLocale: string): boolean {
  const status = cellUiStatus(record, locale, sourceLocale);
  return status === 'machine' || status === 'outdated';
}

/**
 * Focus mode (`/w/:ws/p/:project/keys/focus?locale=tr`): one language, a queue of the cells that
 * need review, a big editor, the suggestions the history holds, the other languages and the
 * history. `J`/`K` move, `⌘↵` marks reviewed (saving an edit first) and moves on, `Esc` goes back
 * to the table.
 *
 * THE QUEUE IS FROZEN when it is built, so a reviewed key stays in the list (ticked) instead of
 * jumping the person's place; switching the language rebuilds it.
 */
export default function FocusPage() {
  const { ws = '', project: projectId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const uid = user?.uid ?? '';
  const notify = useNotify();

  const project = useKeysProject(projectId).data;
  const keysQuery = useProjectKeys(projectId);
  const keys = keysQuery.data ?? NO_KEYS;
  const sourceLocale = project?.sourceLocale ?? '';
  const targets = useMemo(
    () => (project === undefined ? [] : project.locales.filter((l) => l !== project.sourceLocale)),
    [project],
  );
  const {
    effectiveRole,
    locales: myLocales,
    isPending: rolePending,
  } = useMyRole(ws === '' ? undefined : ws);
  const mayWrite = (code: string) =>
    canWriteLocale({ role: effectiveRole, locales: myLocales }, code, sourceLocale);
  const requested = params.get('locale') ?? '';
  /*
   * `?key=<id>` (the palette's ⌘Enter): focus mode starts at that key. Without a `?locale=` it
   * picks the first language the key needs review in, so the link lands on work; the key is put at
   * the front of the queue if it has nothing to review in the language shown.
   */
  const deepKey = params.get('key');
  const deepRecord = deepKey === null ? undefined : keys.find((record) => record.id === deepKey);
  const locale = targets.includes(requested)
    ? requested
    : ((deepRecord === undefined
        ? undefined
        : targets.find((code) => needsReview(deepRecord, code, sourceLocale))) ??
      // A translator lands on a language they can work in.
      targets.find(mayWrite) ??
      targets[0] ??
      '');
  const canWrite = locale !== '' && mayWrite(locale);

  const [queue, setQueue] = useState<{ locale: string; ids: string[] } | null>(null);
  const [index, setIndex] = useState(0);
  const [draft, setDraft] = useState<string | null>(null);

  useEffect(() => {
    if (keysQuery.isPending || locale === '' || queue?.locale === locale) return;
    // Item 3: a deprecated key is not queued (only an explicit `?key=` link puts one in front).
    const ids = keys
      .filter((record) => record.deprecated !== true && needsReview(record, locale, sourceLocale))
      .map((r) => r.id);
    if (deepRecord !== undefined && !ids.includes(deepRecord.id)) ids.unshift(deepRecord.id);
    setQueue({ locale, ids });
    setIndex(deepRecord === undefined ? 0 : ids.indexOf(deepRecord.id));
  }, [keys, keysQuery.isPending, locale, queue?.locale, sourceLocale, deepRecord]);

  const byId = useMemo(() => new Map(keys.map((record) => [record.id, record])), [keys]);
  const ids = queue?.ids ?? [];
  const current = byId.get(ids[index] ?? '') ?? null;
  const remaining = ids.filter((id) => {
    const record = byId.get(id);
    return record !== undefined && needsReview(record, locale, sourceLocale);
  }).length;

  const cellEdit = useCellEditV2({ projectId, sourceLocale, uid });
  const review = useKeyMarkReviewedV2({ projectId, sourceLocale, locales: [locale], uid });
  const history = useKeyHistoryV2(projectId, current?.id ?? null);

  useTopbar({ title: `Focus · ${languageName(locale)}` });

  const move = (delta: number) => {
    if (ids.length === 0) return;
    setDraft(null);
    setIndex((at) => Math.min(ids.length - 1, Math.max(0, at + delta)));
  };

  const backToTable = () => {
    void navigate(`/w/${ws}/p/${projectId}/keys`);
  };

  /**
   * Save the cell's text. `asReview` is ⌘↵'s save: the edit marks the cell reviewed, so it is
   * recorded as a review (ruling 2026-11-09 #2a); a plain save (Enter) records nothing.
   * `mutateAsync`, not `mutate` with callbacks: those fire only for the LAST call, and two quick
   * ⌘↵ on two edited cells would drop the first one's event.
   */
  const save = (text: string, asReview = false) => {
    if (current === null) return;
    const statusBefore = current.status[locale];
    void cellEdit.mutateAsync({ keyId: current.id, locale, text, state: current }).then(
      (plan) => {
        if (asReview) trackReviewedByEdit({ projectId, locale, statusBefore, plan });
      },
      (error: unknown) => {
        notify({
          tone: 'error',
          title: 'That edit did not save',
          description: saveFailureHint(error),
        });
      },
    );
    setDraft(null);
  };

  /**
   * ⌘↵: an edited cell is saved (a person's edit IS a review); an untouched one is marked.
   *
   * NOTHING until the role is known (ruling 2026-11-09 #1): before `useMyRole` answers the
   * person counts as a viewer, and ⌘↵ used to move on without reviewing. Now it neither writes nor
   * moves; once the role is in, an editor reviews and moves, and a role that cannot write here (a
   * viewer, a translator outside their languages) moves on as before. `J`/`K` only navigate and are
   * not held.
   */
  const reviewAndNext = () => {
    if (current === null || rolePending) return;
    if (!canWrite) {
      move(1);
      return;
    }
    const stored = current.translations[locale] ?? '';
    if (draft !== null && draft !== stored) {
      save(draft, true);
    } else if (stored !== '') {
      review.mutate(
        { keys: [current], locales: [locale] },
        {
          onError: (error) => {
            notify({
              tone: 'error',
              title: 'That did not save',
              description: saveFailureHint(error),
            });
          },
        },
      );
    }
    move(1);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        reviewAndNext();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      if (event.key === 'j' || event.key === 'J') {
        event.preventDefault();
        move(1);
      } else if (event.key === 'k' || event.key === 'K') {
        event.preventDefault();
        move(-1);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        backToTable();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  });

  if (project === undefined || keysQuery.isPending || queue === null) {
    return (
      <div className="p-6">
        <SkeletonTable label="Loading focus mode" rows={6} columns={2} />
      </div>
    );
  }

  const suggestions = (history.data ?? []).filter(
    (entry) => entry.kind === 'machine' && entry.locale === locale && entry.after !== '',
  );
  const others = targets.filter((code) => code !== locale);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-page="keys-focus">
      <div className="border-border flex flex-wrap items-center gap-3 border-b px-4 py-2.5">
        <SegmentedControl
          aria-label="View"
          value="focus"
          onValueChange={(value) => {
            if (value === 'table') backToTable();
          }}
          options={[
            { value: 'table', label: 'Table' },
            { value: 'focus', label: 'Focus' },
          ]}
        />
        <Combobox
          aria-label="Language"
          value={locale}
          onValueChange={(next) => {
            setParams({ locale: next });
            setDraft(null);
          }}
          options={targets.map((code) => ({ value: code, label: languageName(code), code }))}
          className="w-[200px]"
        />
        <span className="flex-1" />
        <span className="text-muted-foreground text-[13px] tabular-nums">
          {ids.length === 0 ? 0 : index + 1} of {ids.length.toLocaleString('en-US')} to review
        </span>
        <ProgressBar
          value={ids.length === 0 ? 100 : ((ids.length - remaining) / ids.length) * 100}
          label="Reviewed so far"
          tone="success"
          className="w-[140px]"
        />
      </div>

      {ids.length === 0 ? (
        <div className="p-6">
          <EmptyState
            title="Nothing to review"
            description={`Every ${languageName(locale)} translation has been reviewed.`}
            actions={<Button onClick={backToTable}>Back to table</Button>}
          />
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[280px_1fr_280px]">
          <ol
            aria-label="Keys to review"
            className="border-border hidden min-h-0 overflow-y-auto border-r lg:block"
          >
            {ids.map((id, at) => {
              const record = byId.get(id);
              if (record === undefined) return null;
              const done = !needsReview(record, locale, sourceLocale);
              return (
                <li key={id}>
                  <button
                    type="button"
                    aria-current={at === index ? 'true' : undefined}
                    onClick={() => {
                      setDraft(null);
                      setIndex(at);
                    }}
                    className={cn(
                      'border-border-hairline flex w-full flex-col gap-0.5 border-b border-l-[3px] px-3 py-2 text-left outline-none',
                      'focus-visible:ring-ring/40 focus-visible:ring-2 focus-visible:ring-inset',
                      at === index ? 'bg-primary-tint' : 'hover:bg-accent',
                      done ? 'border-l-transparent' : 'border-l-warning',
                    )}
                  >
                    <span
                      className={cn(
                        'truncate font-mono text-[11.5px]',
                        at === index ? 'text-primary-ink' : 'text-muted-foreground',
                      )}
                    >
                      {record.name}
                    </span>
                    <span className={cn('truncate text-[13px]', done && 'text-muted-foreground')}>
                      {done ? '✓ ' : ''}
                      {record.translations[locale] === '' ||
                      record.translations[locale] === undefined
                        ? 'Not translated'
                        : record.translations[locale]}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>

          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-6">
            {current === null ? null : (
              <FocusEditor
                key={`${current.id}:${locale}`}
                record={current}
                locale={locale}
                sourceLocale={sourceLocale}
                canWrite={canWrite}
                onDraftChange={setDraft}
                onSave={save}
                onReviewAndNext={reviewAndNext}
              />
            )}
            <div className="mt-auto flex flex-wrap items-center gap-2">
              <Button
                onClick={() => {
                  move(-1);
                }}
                disabled={index === 0}
              >
                <Kbd>K</Kbd> Previous
              </Button>
              <Button
                onClick={() => {
                  move(1);
                }}
                disabled={index >= ids.length - 1}
              >
                Next <Kbd>J</Kbd>
              </Button>
              <span className="flex-1" />
              <span className="text-muted-foreground font-mono text-[11.5px]">
                esc back to table · ⌘↵ review · J/K move
              </span>
            </div>
          </div>

          <aside className="border-border flex min-h-0 flex-col gap-5 overflow-y-auto border-l p-4">
            <section aria-label="Suggestions" className="flex flex-col gap-2">
              <h2 className="text-[13px] font-semibold">Suggestions</h2>
              {suggestions.length === 0 ? (
                <p className="text-muted-foreground text-[12.5px]">
                  No suggestions for this key yet.
                </p>
              ) : (
                suggestions.slice(0, 3).map((entry) => (
                  <div key={entry.id} className="border-border rounded-card border p-3">
                    <p className="text-muted-foreground mb-1 text-[12px]">
                      {engineName(entry.provider)} · {historyWhen(entry.at)}
                    </p>
                    <p dir={isRtlLocale(locale) ? 'rtl' : 'ltr'} className="text-[13px]">
                      {entry.after}
                    </p>
                  </div>
                ))
              )}
            </section>
            <section aria-label="Other languages" className="flex flex-col gap-2">
              <h2 className="text-[13px] font-semibold">Other languages</h2>
              {current === null
                ? null
                : others.slice(0, 6).map((code) => {
                    const text = current.translations[code] ?? '';
                    return (
                      <p key={code} className="grid grid-cols-[28px_1fr] gap-2 text-[13px]">
                        <span className="text-muted-foreground font-mono text-[12px]">{code}</span>
                        <span
                          dir={isRtlLocale(code) ? 'rtl' : 'ltr'}
                          className={text === '' ? 'text-muted-foreground italic' : undefined}
                        >
                          {text === '' ? 'Not translated' : text}
                        </span>
                      </p>
                    );
                  })}
            </section>
            <section aria-label="History" className="flex flex-col gap-2">
              <h2 className="text-[13px] font-semibold">History</h2>
              {(history.data ?? []).slice(0, 5).map((entry) => (
                <p key={entry.id} className="text-muted-foreground text-[12.5px]">
                  {historySentence(entry, uid, AUTO_TRANSLATED)} · {historyWhen(entry.at)}
                </p>
              ))}
            </section>
          </aside>
        </div>
      )}
    </div>
  );
}

function engineName(provider: MtProvider | undefined): string {
  if (provider === undefined) return 'Auto translation';
  return { claude: 'Claude', deepl: 'DeepL', google: 'Google' }[provider] ?? provider;
}

function FocusEditor({
  record,
  locale,
  sourceLocale,
  canWrite,
  onDraftChange,
  onSave,
  onReviewAndNext,
}: {
  record: KeyRecord;
  locale: string;
  sourceLocale: string;
  /** False for a viewer, or a translator outside their languages: the text reads, no editor. */
  canWrite: boolean;
  onDraftChange: (text: string) => void;
  onSave: (text: string) => void;
  onReviewAndNext: () => void;
}) {
  const status = cellUiStatus(record, locale, sourceLocale);
  const dot = cellDot(status);
  const [length, setLength] = useState((record.translations[locale] ?? '').length);
  return (
    <>
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="font-mono text-[16px] font-medium">{record.name}</h1>
        <span className="flex-1" />
        <Pill
          tone={dot === 'needs-you' ? 'danger' : dot === 'source-changed' ? 'primary' : 'neutral'}
        >
          {dot === null ? null : <Dot status={status} />}
          {STATUS_META[status].label}
        </Pill>
      </header>
      {record.description === '' && record.tags.length === 0 ? null : (
        <p className="text-muted-foreground -mt-2 flex flex-wrap items-center gap-2 text-[13px]">
          {record.tags.map((tag) => (
            <Pill key={tag}>{tag}</Pill>
          ))}
          {record.description}
        </p>
      )}
      <section className="border-border rounded-card border p-4" aria-label="Source">
        <p className="text-muted-foreground mb-2 text-[12px]">
          {languageName(sourceLocale)} · source
        </p>
        <p className="text-[16px] leading-[1.5]">{record.translations[sourceLocale] ?? ''}</p>
      </section>
      <section className="flex flex-col gap-2" aria-label={languageName(locale)}>
        <p className="text-muted-foreground flex text-[12px]">
          <span className="flex-1">{languageName(locale)}</span>
          <span className="tabular-nums">{length} characters</span>
        </p>
        {canWrite ? (
          <>
            <CellEditorV2
              value={record.translations[locale] ?? ''}
              locale={locale}
              sourceText={record.translations[sourceLocale] ?? ''}
              type={record.type}
              size="large"
              commitOnBlur={false}
              autoFocus={false}
              onDraftChange={(text) => {
                setLength(text.length);
                onDraftChange(text);
              }}
              onSave={onSave}
              onCancel={() => {
                (document.activeElement as HTMLElement | null)?.blur();
              }}
            />
            <div className="flex justify-end">
              <Button variant="primary" onClick={onReviewAndNext} kbd="⌘↵">
                Mark reviewed and next
              </Button>
            </div>
          </>
        ) : (
          <p
            dir={isRtlLocale(locale) ? 'rtl' : 'ltr'}
            className="border-border rounded-card border p-4 text-[16px] leading-[1.5]"
          >
            {record.translations[locale] ?? ''}
          </p>
        )}
      </section>
    </>
  );
}
