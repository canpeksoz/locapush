import { useEffect, useMemo, useRef, useState } from 'react';
import type { RowSelectionState } from '@tanstack/react-table';
import { Link } from 'react-router-dom';
import {
  coverageByLocale,
  resolveLocale,
  legacyMtProviderFault,
  resolveMtProviderChain,
  rollupCounts,
} from '@locapush/shared';
import { useAuth } from '@/auth/auth-context';
import { Button } from '@/components/ui/button';
import { useProject } from '@/project/project-context';
import { BulkBar } from '@/routes/keys/BulkBar';
import { DeleteKeysDialog } from '@/routes/keys/DeleteKeysDialog';
import { ExportDialog } from '@/routes/keys/ExportDialog';
import { KeyDrawer } from '@/routes/keys/KeyDrawer';
import { KeysGrid, type CellCommit } from '@/routes/keys/KeysGrid';
import { KeysToolbar } from '@/routes/keys/KeysToolbar';
import { NewKeyRow, type NewKeyDraft } from '@/routes/keys/NewKeyRow';
import { TranslateDialog } from '@/routes/keys/TranslateDialog';
import {
  DEFAULT_FILTERS,
  collectNamespacePrefixes,
  collectNamespaces,
  collectTags,
  filterByFacets,
  filterByStatus,
  hasActiveFilters,
  countFailedKeys,
  countUnrenderableKeys,
  countUnroutableKeys,
  failedReasons,
  unroutableReasons,
  type KeyFilters,
} from '@/routes/keys/filtering';
import { describeTranslationRun } from '@/routes/keys/translation-run';
import { useTranslationRun, type RunPlan } from '@/routes/keys/use-translation-run';
import { DEFAULT_DENSITY, MAX_VISIBLE_LOCALES } from '@/routes/keys/layout';
// The app's one Firestore handle, imported here and handed to `lib/keys.ts`
// rather than reached for inside it. This screen is the composition root for the
// keys layer; see that module's header for why the seam is a parameter.
import { db, functions } from '@/lib/firebase';
import {
  deletionSummary,
  planMachineTranslation,
  useBulkKeyAction,
  useCellEdit,
  useCreateKey,
  useKeys,
  type BulkOutcome,
  type KeyRecord,
} from '@/lib/keys';
// The other half of machine translation: `planMachineTranslation` above decides
// WHICH cells are owed and writes nothing, and this sends that list to the
// deployed callable, which is the only thing allowed to write `mtQueue`.
import {
  cellsForNewKey,
  describeEnqueueFailure,
  describeEnqueueOutcome,
  useEnqueueMachineTranslation,
} from '@/lib/mt';

/** A stable empty array, so a pending query does not invalidate every memo each render. */
const NO_KEYS: readonly KeyRecord[] = [];

const NO_SELECTION: RowSelectionState = {};

/** Element types that own the keystroke, so the `N` shortcut must keep its hands off it. */
const TYPING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
}

function languageList(locales: readonly string[]): string {
  return locales.map((locale) => resolveLocale(locale)?.englishName ?? locale).join(', ');
}

/** What the bulk bar says after a run: the design's units, and never a promise of speed. */
function describeOutcome(outcome: BulkOutcome, locales: readonly string[]): string {
  if (outcome.action === 'mark-reviewed') {
    if (outcome.keys === 0) {
      return `Nothing changed — none of the selected keys had an unreviewed translation in ${languageList(locales)}.`;
    }
    return `Marked ${String(outcome.keys)} ${outcome.keys === 1 ? 'key' : 'keys'} reviewed in ${languageList(locales)}.`;
  }
  if (outcome.action === 'add-tag') {
    if (outcome.keys === 0) {
      return `Nothing changed — every selected key already carries ${outcome.tag}.`;
    }
    // It says what it did NOT do as well: a tag never reaches a bundle, and a
    // line that only counted keys would leave the user waiting for a publish.
    return `Tagged ${String(outcome.keys)} ${outcome.keys === 1 ? 'key' : 'keys'} ${outcome.tag}. Tags are not published.`;
  }
  return `Deleted ${String(outcome.keys)} ${outcome.keys === 1 ? 'key' : 'keys'}.`;
}

export function KeysScreen() {
  const { projectId, project, visibleLocales, setVisibleLocales } = useProject();
  const { user } = useAuth();
  const { data, isPending, error } = useKeys(db, projectId);
  const keys = data ?? NO_KEYS;
  const uid = user?.uid ?? '';

  const [filters, setFilters] = useState<KeyFilters>(DEFAULT_FILTERS);
  const [newKeyOpen, setNewKeyOpen] = useState(false);
  const [rowSelection, setRowSelection] = useState<RowSelectionState>(NO_SELECTION);
  const [openKeyId, setOpenKeyId] = useState<string | null>(null);
  const [drawerLocale, setDrawerLocale] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<readonly KeyRecord[] | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [translateOpen, setTranslateOpen] = useState(false);
  /**
   * Which face the translate dialog shows: the plan (a question with a frozen price), or the run
   * it started (progress, failures, the key list). The run itself lives in `useTranslationRun`
   * below, HERE and not in the bulk bar, because the bar disappears with the selection — and the
   * selection empties itself as translated rows leave the filter.
   */
  const [translateView, setTranslateView] = useState<'plan' | 'run'>('plan');
  const [outcome, setOutcome] = useState<string | null>(null);
  /**
   * Why the translations a newly created key was promised were not asked for.
   *
   * Separate from `newKeyTranslate.error` because they are different facts: that
   * one is a call the server refused, this one is a call the panel did not make.
   * "Machine translation starts on create" is written on the new-key row, and a
   * promise the screen makes in writing must not fail silently either way.
   */
  const [newKeyNote, setNewKeyNote] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // ⌘K (and ctrl+K, for the same reason the shortcut exists on Linux) focuses
  // the search field from anywhere on the screen.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'k' || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  /**
   * `N` opens the new-key row — but never while something is being typed into.
   *
   * The grid is full of text fields: the inline cell editor, the drawer's own
   * inputs, the search box. A bare letter shortcut that fired inside them would
   * make the letter `n` unusable, so the guard is on what has focus rather than
   * on a list of screens the shortcut is allowed on.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'n' && event.key !== 'N') return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        (TYPING_TAGS.has(active.tagName) || active.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      setNewKeyOpen(true);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  /**
   * The columns actually rendered: the project's own targets, never the source
   * locale, and never more than two. The context is provided by the project
   * shell and could in principle hold a locale the project has since dropped,
   * so the grid narrows it rather than trusting it.
   */
  const targets = useMemo(() => {
    const allowed = visibleLocales.filter(
      (locale) => locale !== project.sourceLocale && project.locales.includes(locale),
    );
    const fallback = allowed.length > 0 ? allowed : project.locales.slice(0, MAX_VISIBLE_LOCALES);
    return fallback.slice(0, MAX_VISIBLE_LOCALES);
  }, [project.locales, project.sourceLocale, visibleLocales]);

  const searchedLocales = useMemo(
    () => [project.sourceLocale, ...targets],
    [project.sourceLocale, targets],
  );

  // Search, tag and namespace first. The chips are counted over THIS set, which
  // is what makes the four buckets sum to the number of rows while no status is
  // selected — the invariant the design's numbers rest on.
  const faceted = useMemo(
    () => filterByFacets(keys, filters, searchedLocales, targets, project.sourceLocale),
    [keys, filters, searchedLocales, targets, project.sourceLocale],
  );

  const counts = useMemo(
    () => rollupCounts(faceted, { sourceLocale: project.sourceLocale, visibleLocales: targets }),
    [faceted, project.sourceLocale, targets],
  );

  const rows = useMemo(
    () =>
      filterByStatus(faceted, filters.status, {
        sourceLocale: project.sourceLocale,
        visibleLocales: targets,
      }),
    [faceted, filters.status, project.sourceLocale, targets],
  );

  // Coverage is over every LOADED key, not the filtered set: the header answers
  // "how much of this locale ships", which a filter must not appear to change.
  const coverage = useMemo(
    () => coverageByLocale(keys, { sourceLocale: project.sourceLocale, locales: targets }),
    [keys, project.sourceLocale, targets],
  );

  const tags = useMemo(() => collectTags(keys), [keys]);
  const namespaces = useMemo(() => collectNamespaces(keys), [keys]);
  const namespacePrefixes = useMemo(() => collectNamespacePrefixes(keys), [keys]);
  const existingNames = useMemo(() => new Set(keys.map((record) => record.name)), [keys]);

  /**
   * The selection, resolved against the keys that are actually loaded.
   *
   * Ids are kept rather than records so a refetch cannot leave the bulk bar
   * acting on a stale copy of a row; a key that has been deleted simply stops
   * resolving and drops out of the count.
   */
  /*
   * SCOPED TO THE ROWS ON SCREEN, since 2026-11-04 — and that is a fix, not a refactor.
   *
   * It used to resolve against every LOADED key, so a selection outlived the filter that made it.
   * The product owner's report: filter Empty, select all, translate — the keys that translated
   * left the grid as they should, and stayed SELECTED anyway, invisible, still counted in
   * "N selected" and still the subject of the next Delete or Mark reviewed. A bulk action must
   * act on what the person can see; anything else is a delete of rows nobody is looking at.
   *
   * The effect below prunes the stored ids as well, so the header checkbox and the count agree,
   * and so a filter switched back on does not resurrect a selection the person never re-made.
   */
  const selected = useMemo(
    () => rows.filter((record) => rowSelection[record.id] === true),
    [rows, rowSelection],
  );

  useEffect(() => {
    setRowSelection((current) => {
      const ids = Object.keys(current);
      if (ids.length === 0) return current;
      const shown = new Set(rows.map((record) => record.id));
      const kept = ids.filter((id) => current[id] === true && shown.has(id));
      if (kept.length === ids.length) return current;
      return Object.fromEntries(kept.map((id) => [id, true]));
    });
  }, [rows]);

  const opened = useMemo(
    () => keys.find((record) => record.id === openKeyId) ?? null,
    [keys, openKeyId],
  );

  // The drawer shows one of the columns on screen. If the column picker drops
  // that locale, fall back to the first one that is still visible rather than
  // showing a locale the rest of the screen is not talking about.
  const activeDrawerLocale =
    drawerLocale !== null && targets.includes(drawerLocale) ? drawerLocale : (targets[0] ?? '');

  /**
   * The engines this project's cells are offered to, in order.
   *
   * Resolved with the SAME function the worker resolves it with, so the chain
   * the bar names is the chain that will actually be walked — including the
   * sanitising, which is what makes a project document holding a typo read here
   * exactly as it reads there.
   */
  const chain = useMemo(
    () => resolveMtProviderChain({ projectChain: project.mtProviderChain }),
    [project.mtProviderChain],
  );

  /**
   * Why machine translation is refused for this project entirely, or `null`.
   *
   * The panel half of "fail loudly": the worker refuses this project and says so
   * in its own logs, which nobody reads. Here it disables the button, because an
   * enqueue would otherwise SUCCEED and report cells queued that nothing will
   * ever drain.
   */
  const mtBlocked = legacyMtProviderFault(project) ?? null;

  /**
   * What a bulk translate would queue — the count the bar prints AND the payload
   * it sends, from one call.
   *
   * They are deliberately not computed twice. The bar's title says "queues 34
   * translations" and the button then sends `cellList`; deriving those from two
   * separate passes is how a UI ends up promising one number and doing another.
   * The outdated filter is the design's signal for a re-run (B9), so when it is
   * on the rows on screen ARE the outdated ones and the plan includes them.
   *
   * SO IS THE UNROUTABLE FILTER, for the same reason and it is the half that
   * makes "Re-run machine translation picks it up again" true: a cell that went
   * unroutable while it was `outdated` is not owed by
   * `localesNeedingMachineTranslation` unless outdated cells are included, so a
   * re-run from this filter would silently queue only the empty ones.
   */
  // The FAILED filter joins the other two for the same reason the unroutable one did: a cell that
  // failed while `outdated` is not owed unless outdated cells are included, so a re-run from that
  // filter would silently skip exactly the cells the person is looking at.
  const reRunFilterActive = filters.status === 'outdated' || filters.unroutable || filters.failed;

  const translationPlan = useMemo(
    () =>
      planMachineTranslation({
        projectId,
        keys: selected,
        sourceLocale: project.sourceLocale,
        chain,
        includeOutdated: reRunFilterActive,
      }),
    [chain, reRunFilterActive, project.sourceLocale, projectId, selected],
  );

  /*
   * THE ALARM, counted over every loaded key rather than the filtered set.
   *
   * This is what a cell in the queue's terminal `unroutable` state looks like
   * from a browser that may not read the queue at all: the worker mirrors the
   * reason onto the key (`KeyDoc.mtUnroutable`), and these two numbers are how
   * somebody finds out it happened without having gone looking.
   */
  const unroutableKeys = useMemo(() => countUnroutableKeys(keys, targets), [keys, targets]);
  // Counted over ALL loaded keys, like the line above, not over the filtered set:
  // the button's number is what tells someone the filter is worth pressing, so it
  // has to be the project's count and not the current view's.
  const unrenderableKeys = useMemo(
    () => countUnrenderableKeys(keys, targets, project.sourceLocale),
    [keys, targets, project.sourceLocale],
  );
  const unroutableWhy = useMemo(() => unroutableReasons(keys, targets), [keys, targets]);
  const failedKeys = useMemo(() => countFailedKeys(keys, targets), [keys, targets]);
  const failedWhy = useMemo(() => failedReasons(keys, targets), [keys, targets]);

  const cellEdit = useCellEdit(db, {
    projectId,
    sourceLocale: project.sourceLocale,
    uid,
  });

  const createKey = useCreateKey(db, {
    projectId,
    sourceLocale: project.sourceLocale,
    locales: project.locales,
    uid,
  });

  const bulk = useBulkKeyAction(db, {
    projectId,
    sourceLocale: project.sourceLocale,
    locales: targets,
    uid,
  });

  /*
   * TWO INSTANCES OF ONE MUTATION, and the split is not tidiness.
   *
   * The bulk bar and the new-key row report in different places — the bar's own
   * aria-live line, and the strip at the foot of the screen — and each has to
   * narrate its OWN call. Sharing one instance would make creating a key
   * overwrite the sentence describing the 300 cells somebody just queued, and
   * would make a failed create-time enqueue light up the bulk bar for a
   * selection that had nothing to do with it.
   */
  const translation = useTranslationRun({
    functions,
    projectId,
    keys,
    // What landed is still reported as landed on the bar. A partial failure is not a rollback:
    // the chunks before it are queued and the worker will drain them.
    onSent: (result) => {
      setOutcome(
        result.failure === undefined
          ? describeEnqueueOutcome(result)
          : `${describeEnqueueOutcome(result)} ${plural(result.failure.keysNotQueued, 'key was', 'keys were')} not queued — retrying sends only those.`,
      );
    },
  });
  const run = translation.run;
  const newKeyTranslate = useEnqueueMachineTranslation(functions, { projectId });

  const onCommit = (commit: CellCommit) => {
    cellEdit.mutate({
      keyId: commit.keyId,
      locale: commit.locale,
      text: commit.text,
      state: commit.state,
    });
  };

  const runBulk = (action: Parameters<typeof bulk.mutate>[0]) => {
    setOutcome(null);
    // The bar has one status line and two mutations can feed it. Clearing the
    // other one is what stops a stale "machine translation was not queued" from
    // sitting over the result of a delete that just succeeded.
    if (run !== null && !run.active) translation.dismiss();
    bulk.mutate(action, {
      onSuccess: (result) => {
        setOutcome(describeOutcome(result, targets));
        if (result.action === 'delete') setRowSelection(NO_SELECTION);
      },
    });
  };

  /**
   * Translate now asks WHICH locales before it sends anything.
   *
   * The bulk bar's button opens the dialog; the dialog computes its own cell list from the
   * locales that are ticked, so `translationPlan` is no longer the payload — it is only what the
   * bar counts to decide whether the button is pressable at all.
   */
  const runTranslate = (plan: RunPlan) => {
    setOutcome(null);
    bulk.reset();
    translation.start(plan);
    // The dialog stays open and turns into the run's progress view.
    setTranslateView('run');
  };

  /**
   * Creating a key, then asking for its translations.
   *
   * THE NEW-KEY ROW PROMISES THIS IN SO MANY WORDS — "Machine translation starts
   * on create", the hint under the first target column — and until now nothing
   * in the panel made the promise true. The enqueue is deliberately AFTER the
   * write and not part of it: the key document is the thing that must exist, and
   * a refused callable must leave a created key behind rather than roll it back.
   * That is why the failure below is reported as its own line instead of as the
   * create failing.
   *
   * The cells are derived from the same `createKeyState` the write used, so what
   * is queued is the holes the document actually has. A project whose only
   * locale is its source has none, and an empty `cells` array is
   * `invalid-argument` at the callable — so nothing is sent.
   */
  const onCreate = (draft: NewKeyDraft) => {
    setNewKeyNote(null);
    createKey.mutate(draft, {
      onSuccess: () => {
        setNewKeyOpen(false);
        // The same refusal the bulk bar makes, on the path that does not go
        // through it. The worker will not translate for this project, so asking
        // it to would write queue documents nothing drains and report success.
        if (mtBlocked !== null) {
          setNewKeyNote(mtBlocked);
          return;
        }
        const cells = cellsForNewKey({
          keyId: draft.name,
          sourceLocale: project.sourceLocale,
          locales: project.locales,
          sourceText: draft.sourceText,
        });
        if (cells.length === 0) return;
        newKeyTranslate.mutate({ cells });
      },
    });
  };

  const confirmDelete = () => {
    const doomed = pendingDelete ?? [];
    const ids = doomed.map((record) => record.id);
    setPendingDelete(null);
    if (openKeyId !== null && ids.includes(openKeyId)) setOpenKeyId(null);
    runBulk({ action: 'delete', keyIds: ids });
  };

  /**
   * The one sentence the bar prints when something failed.
   *
   * A Firestore write and a refused callable are not the same kind of failure,
   * so they are not worded the same way: a write's `message` is all there is,
   * while a callable's error CODE is what says whether to sign in again, ask for
   * access, or file a bug (`describeEnqueueFailure`). The write is checked first
   * because it is the one that left the project in an unknown state.
   */
  /*
   * A CHUNKED ENQUEUE REPORTS ITS FAILURE AS A VALUE, NOT AS A THROW, and this line is where that
   * became visible. `enqueueMachineTranslationChunked` catches so it can report what DID land
   * alongside what did not — so `bulkTranslate.error` stays null on a partial failure, and a screen
   * that only read the error would have shown a success line for a request that stopped halfway.
   * Caught by the existing refusal tests, which went looking for an alert and found none.
   */
  /*
   * The same value-not-throw shape as `bulkFailure` below, on the path that creates one key. A
   * new key asks for at most `locales` cells, so it never chunks — but it goes through the same
   * function, so it reports the same way, and reading only `.error` here would have made a refused
   * enqueue silent on exactly the path whose promise is written on screen.
   */
  const newKeyFailure =
    newKeyTranslate.error !== null
      ? describeEnqueueFailure(newKeyTranslate.error)
      : (newKeyTranslate.data?.failure?.message ?? null);

  const bulkFailure =
    bulk.error !== null
      ? `That bulk action failed: ${bulk.error.message}`
      : (run?.enqueueFailure?.message ?? null);

  if (isPending) {
    return <p className="text-muted-foreground p-6 text-sm">Loading keys…</p>;
  }

  if (error !== null) {
    return (
      <p className="text-destructive p-6 text-sm" role="alert">
        Could not load keys: {error.message}
      </p>
    );
  }

  const newKeyRow = newKeyOpen ? (
    <NewKeyRow
      sourceLocale={project.sourceLocale}
      targets={targets}
      namespacePrefixes={namespacePrefixes}
      existingNames={existingNames}
      pending={createKey.isPending}
      writeError={createKey.error}
      onCreate={onCreate}
      onCancel={() => {
        setNewKeyOpen(false);
        createKey.reset();
      }}
    />
  ) : null;

  // With the row open, the grid is rendered even when the project holds nothing
  // and even when the filters match nothing: the row lives inside the grid, and
  // an empty state that swallowed it would make `+ New key` do nothing at all.
  const body =
    keys.length === 0 && !newKeyOpen ? (
      <EmptyProject
        projectId={projectId}
        onNewKey={() => {
          setNewKeyOpen(true);
        }}
      />
    ) : rows.length === 0 && !newKeyOpen ? (
      <NoMatches
        onClear={() => {
          setFilters(DEFAULT_FILTERS);
        }}
        active={hasActiveFilters(filters)}
      />
    ) : (
      <KeysGrid
        rows={rows}
        totalKeys={keys.length}
        sourceLocale={project.sourceLocale}
        targets={targets}
        coverage={coverage}
        density={DEFAULT_DENSITY}
        onCommit={onCommit}
        rowSelection={rowSelection}
        onRowSelectionChange={setRowSelection}
        openKeyId={openKeyId}
        onOpenKey={setOpenKeyId}
        newKeyRow={newKeyRow}
      />
    );

  return (
    <section className="border-border-strong bg-background flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border shadow-[0_1px_3px_rgba(0,0,0,.05)]">
      <KeysToolbar
        filters={filters}
        onFiltersChange={setFilters}
        counts={counts}
        unroutableKeys={unroutableKeys}
        unrenderableKeys={unrenderableKeys}
        unroutableReasons={unroutableWhy}
        failedKeys={failedKeys}
        failedReasons={failedWhy}
        tags={tags}
        namespaces={namespaces}
        targetLocales={project.locales}
        visibleLocales={targets}
        onVisibleLocalesChange={setVisibleLocales}
        searchRef={searchRef}
        onNewKey={() => {
          setNewKeyOpen(true);
        }}
        onExport={() => {
          setExportOpen(true);
        }}
      />

      {selected.length === 0 ? null : (
        <BulkBar
          count={selected.length}
          outdatedFilterActive={filters.status === 'outdated'}
          pending={bulk.isPending}
          translating={run?.phase === 'sending' || run?.phase === 'retrying'}
          outcome={outcome}
          failure={bulkFailure}
          plannedCells={translationPlan.cells}
          unroutableCells={translationPlan.unroutableCells}
          unroutableReasons={translationPlan.unroutableReasons}
          chainLabel={chain.join(' > ')}
          blocked={mtBlocked}
          onTranslate={() => {
            setTranslateView('plan');
            setTranslateOpen(true);
          }}
          onMarkReviewed={() => {
            runBulk({ action: 'mark-reviewed', keys: selected });
          }}
          // The selection is deliberately NOT cleared afterwards, unlike a
          // delete: the keys still exist and the usual next move is a second
          // tag on the same rows.
          onAddTag={(tag) => {
            runBulk({ action: 'add-tag', keys: selected, tag });
          }}
          onDelete={() => {
            setPendingDelete(selected);
          }}
          onClear={() => {
            setRowSelection(NO_SELECTION);
            setOutcome(null);
            bulk.reset();
          }}
        />
      )}

      {run === null || run.summary.total === 0 ? null : (
        <div
          role="status"
          aria-label="Auto translation progress"
          className="bg-muted/40 flex flex-wrap items-center gap-2.5 border-b px-4 py-1.5 text-[11.5px]"
        >
          {run.active ? (
            <span
              aria-hidden="true"
              className="border-primary/25 border-t-primary inline-block size-3 animate-spin rounded-full border-2"
            />
          ) : null}
          <span
            className={
              run.summary.failed + run.summary.unroutable > 0 && !run.active
                ? 'text-destructive'
                : 'text-foreground'
            }
          >
            {run.phase === 'retry-scheduled' || run.phase === 'retrying'
              ? `${describeTranslationRun(run.summary)} Retrying the failed cells automatically.`
              : describeTranslationRun(run.summary)}
          </span>
          <button
            type="button"
            onClick={() => {
              setTranslateView('run');
              setTranslateOpen(true);
            }}
            className="text-primary-ink cursor-pointer hover:underline"
          >
            Details
          </button>
          {run.summary.failed > 0 && !filters.failed ? (
            <button
              type="button"
              onClick={() => {
                // Status `all`, because a failed cell can be `outdated` as well as `empty`, and the
                // Empty segment this run was probably launched from would hide those.
                setFilters({ ...filters, status: 'all', failed: true });
              }}
              className="text-primary-ink cursor-pointer hover:underline"
            >
              Show failed
            </button>
          ) : null}
          <div className="flex-1" />
          {/* Not while it is running: dismissing stops the automatic retry along with the strip. */}
          {run.active ? null : (
            <button
              type="button"
              onClick={translation.dismiss}
              className="cursor-pointer text-[#7a82b8] hover:underline"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 flex-col">
        {body}
        {opened === null || activeDrawerLocale === '' ? null : (
          <KeyDrawer
            key={opened.id}
            record={opened}
            projectId={projectId}
            sourceLocale={project.sourceLocale}
            targets={targets}
            uid={uid}
            locale={activeDrawerLocale}
            onLocaleChange={setDrawerLocale}
            blockEscape={pendingDelete !== null}
            onClose={() => {
              setOpenKeyId(null);
            }}
            onRequestDelete={(record) => {
              setPendingDelete([record]);
            }}
          />
        )}
      </div>

      {cellEdit.error === null ? null : (
        <p className="text-destructive bg-destructive-tint px-4 py-2 text-xs" role="alert">
          That edit did not save: {cellEdit.error.message}
        </p>
      )}

      {/* The key WAS created; only the request for its translations was refused.
          Its own line, at the foot of the screen, because the new-key row has
          closed by now and the bulk bar is narrating a different selection —
          and because a promise the screen made in writing ("Machine translation
          starts on create") must not fail silently. */}
      {newKeyNote !== null ? (
        <p className="text-destructive bg-destructive-tint px-4 py-2 text-xs" role="alert">
          The key was created, but no machine translation was requested: {newKeyNote}
        </p>
      ) : newKeyFailure === null ? null : (
        <p className="text-destructive bg-destructive-tint px-4 py-2 text-xs" role="alert">
          {newKeyFailure}
        </p>
      )}

      {/* Both scopes are handed the keys this screen already holds: `rows` is the
          filtered set the grid is showing and `keys` is every key of the project,
          so the dialog's two counts are the numbers the grid itself is showing and
          no export reads Firestore again. */}
      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        projectName={project.name}
        sourceLocale={project.sourceLocale}
        filters={filters}
        viewKeys={rows}
        viewLocales={targets}
        projectKeys={keys}
        projectLocales={project.locales}
      />

      <TranslateDialog
        open={translateOpen}
        onOpenChange={setTranslateOpen}
        keys={selected}
        sourceLocale={project.sourceLocale}
        targetLocales={project.locales}
        gridLocales={targets}
        chain={chain}
        model={project.mtModel}
        {...(project.mtUsage === undefined ? {} : { usage: project.mtUsage })}
        /*
         * THE SAME CONDITION `translationPlan` USES, and not a second reading of it.
         *
         * The outdated filter is the design's signal for a re-run — and so is the unroutable
         * filter, for the reason written above `translationPlan`: a cell that went unroutable while
         * it was `outdated` is not owed unless outdated cells are included, so a re-run from that
         * filter would silently queue only the empty ones. The dialog counts and the plan sends, so
         * the two conditions being one expression is what keeps the number it shows equal to the
         * work it does.
         */
        includeOutdated={reRunFilterActive}
        run={translateView === 'run' ? run : null}
        onConfirm={runTranslate}
        onRetryFailed={translation.retryFailed}
        onResendNotQueued={translation.resendNotQueued}
        onShowFailed={() => {
          setFilters({ ...filters, status: 'all', failed: true });
          setTranslateOpen(false);
        }}
      />

      <DeleteKeysDialog
        open={pendingDelete !== null}
        summary={deletionSummary(pendingDelete ?? [], project.sourceLocale)}
        pending={bulk.isPending}
        onCancel={() => {
          setPendingDelete(null);
        }}
        onConfirm={confirmDelete}
      />
    </section>
  );
}

function EmptyProject({ projectId, onNewKey }: { projectId: string; onNewKey: () => void }) {
  return (
    <div className="bg-card flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      <span aria-hidden="true" className="text-placeholder font-mono text-2xl">
        {'{ }'}
      </span>
      <h2 className="text-base font-semibold tracking-tight">No keys yet</h2>
      <p className="text-muted-foreground max-w-sm text-sm">
        Add your first key by hand, or import an existing ARB, JSON, CSV, XLSX or XLIFF file. Auto
        translation starts on create and fills the other locales in shortly.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button size="sm" onClick={onNewKey} className="gap-[7px] px-3.5 text-[12.5px]">
          + New key
          <kbd className="rounded-[4px] bg-white/20 px-[5px] py-px font-mono text-[10px] font-medium">
            N
          </kbd>
        </Button>
        {/* The Import tab, not a dialog: the design makes import a full page with
            three numbered steps (conflict report B2), so the empty state's job
            is to get someone there rather than to open anything itself. */}
        <Button asChild variant="outline" size="sm" className="px-3.5 text-[12.5px]">
          <Link to={`/p/${projectId}/import`} className="no-underline hover:no-underline">
            Import a file
          </Link>
        </Button>
      </div>
    </div>
  );
}

function NoMatches({ onClear, active }: { onClear: () => void; active: boolean }) {
  return (
    <div className="bg-card flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      <h2 className="text-base font-semibold tracking-tight">No keys match</h2>
      <p className="text-muted-foreground max-w-sm text-sm">
        Nothing in this project matches the search and filters above.
      </p>
      {active ? (
        <Button variant="outline" size="sm" onClick={onClear}>
          Clear filters
        </Button>
      ) : null}
    </div>
  );
}
