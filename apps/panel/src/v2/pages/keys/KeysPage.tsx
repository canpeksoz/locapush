import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RowSelectionState } from '@tanstack/react-table';
import { FileUp, KeyRound, SearchX } from 'lucide-react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  canEditKeys,
  canWriteLocale,
  coverageByLocale,
  legacyMtProviderFault,
} from '@locapush/shared';
import { useAuth } from '@/auth/auth-context';
import { functions } from '@/lib/firebase';
import type { KeyRecord } from '@/lib/keys';
import { cellsForNewKey, describeEnqueueFailure, useEnqueueMachineTranslation } from '@/lib/mt';
import { ExportDialog } from '@/routes/keys/ExportDialog';
import { DEFAULT_FILTERS, matchesSearch } from '@/routes/keys/filtering';
import type { NewKeyDraft } from '@/routes/keys/NewKeyRow';
import { Button, EmptyState, SkeletonTable } from '@/ui';
import {
  columnsLeadingWith,
  filterByTab,
  missingCells,
  tabCounts,
  useBulkKeyActionV2,
  useCellEditV2,
  useColumnLocales,
  useCreateKeyV2,
  useDeprecateKeys,
  useKeyDetailsSaveV2,
  useKeyMarkReviewedV2,
  useKeysProject,
  useProjectKeys,
  withoutDeprecated,
  type KeysTab,
} from '@/v2/data/keys';
import { BulkBar } from './BulkBar';
import { KeySheet, type KeySheetSave } from './KeySheet';
import { KeysMobile } from './KeysMobile';
import { KeysTable, type CellCommit, type Density, type KeyReveal } from './KeysTable';
import { KeysToolbar } from './KeysToolbar';
import { NewKeyDialog } from './NewKeyDialog';
import {
  NARROW_QUERY,
  isTypingTarget,
  languageName,
  plural,
  useMediaQuery,
  useNotify,
} from './shared';
import { useMyRole } from '@/v2/data/workspace';
import { useTopbar } from '@/v2/shell/topbar-context';
import { saveFailureHint } from './save-failure';
import { TranslateEntry } from './TranslateEntry';
import { TranslationResultBar, useActiveTranslationRun } from './translate';

const NO_KEYS: readonly KeyRecord[] = [];
const NO_SELECTION: RowSelectionState = {};

/**
 * Keys v2 Simplified (`/w/:ws/p/:project/keys`): topbar, one toolbar, the table.
 *
 * Every read and write is the old editor's (`src/lib/keys.ts` through `v2/data/keys.ts`); what is
 * new is the vocabulary (tabs, dots, Auto translated / Needs attention / Source changed), up to five
 * columns, the key sheet, focus mode and the phone layout.
 */
export default function KeysPage() {
  const { ws = '', project: projectId = '' } = useParams();
  const navigate = useNavigate();
  const translateRun = useActiveTranslationRun(projectId);
  const resultShowing =
    translateRun.run?.phase === 'finished' && translateRun.run.dismissed === false;
  const { user } = useAuth();
  const uid = user?.uid ?? '';
  const toast = useNotify();

  const projectQuery = useKeysProject(projectId);
  const keysQuery = useProjectKeys(projectId);
  const project = projectQuery.data;
  const keys = keysQuery.data ?? NO_KEYS;
  const sourceLocale = project?.sourceLocale ?? '';
  const targets = useMemo(
    () => (project === undefined ? [] : project.locales.filter((l) => l !== project.sourceLocale)),
    [project],
  );
  const [columns, setColumns] = useColumnLocales(projectId, project);

  /*
   * Item 3 (ruling): deprecated keys still ship, but the editor hides them by default. `live`
   * is what every count that is not "what is on screen" uses (the topbar, coverage, `Translate N
   * missing`, the phone list); `visible` is the table's set, with them only when the switch is on.
   */
  const [showDeprecated, setShowDeprecated] = useState(false);
  const live = useMemo(() => withoutDeprecated(keys), [keys]);
  const deprecatedCount = keys.length - live.length;
  const visible = showDeprecated ? keys : live;

  const [tab, setTab] = useState<KeysTab>('all');
  const [search, setSearch] = useState('');
  const [density, setDensity] = useState<Density>('compact');
  const [rowSelection, setRowSelection] = useState<RowSelectionState>(NO_SELECTION);
  const [sheet, setSheet] = useState<{ keyId: string; locale: string } | null>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [sheetSaving, setSheetSaving] = useState(false);
  const [newKeyOpen, setNewKeyOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [translate, setTranslate] = useState<{ keyIds: string[]; locales: string[] } | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [reveal, setReveal] = useState<KeyReveal | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const narrow = useMediaQuery(NARROW_QUERY);
  // Role gating (lane A's workspace hook). A legacy project member with no workspace membership
  // acts as admin (`effectiveRole`), as the rules still grant them full access until M7.
  const { effectiveRole, locales: myLocales } = useMyRole(ws === '' ? undefined : ws);
  const canEdit = canEditKeys(effectiveRole);
  // Cell by cell (lane G): a Translator edits and reviews their own languages, never the source;
  // the rest of the page (new key, bulk actions, translate, the key sheet) stays `canEdit`'s.
  const canEditLocale = useCallback(
    (locale: string) =>
      canWriteLocale({ role: effectiveRole, locales: myLocales }, locale, sourceLocale),
    [effectiveRole, myLocales, sourceLocale],
  );

  useTopbar({ title: `Keys ${live.length.toLocaleString('en-US')}` });

  /* Shortcuts: `/` focuses search, ⌘K stays the palette's (lane A), `N` opens New key. */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      if (event.key === '/') {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if ((event.key === 'n' || event.key === 'N') && canEdit && !narrow) {
        event.preventDefault();
        setNewKeyOpen(true);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [canEdit, narrow]);

  /*
   * `?key=<id>` (the palette's Enter): once the keys are loaded, open that key's sheet and scroll
   * its row into view. The parameter is consumed (replaced away) so closing the sheet stays closed
   * and the palette can send the same key again; the view is reset to All with no search so the row
   * is in the table at all. An id the project does not hold just lands on the page.
   */
  const [params, setParams] = useSearchParams();
  const deepKey = params.get('key');
  const keysLoaded = project !== undefined && !keysQuery.isPending;
  useEffect(() => {
    if (deepKey === null || !keysLoaded) return;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('key');
        return next;
      },
      { replace: true },
    );
    const target = keys.find((record) => record.id === deepKey);
    if (target === undefined) return;
    // A link to a deprecated key shows deprecated keys, or its row would not be in the table.
    if (target.deprecated === true) setShowDeprecated(true);
    setTab('all');
    setSearch('');
    setSheetError(null);
    setSheet({ keyId: deepKey, locale: columns[0] ?? '' });
    setReveal((previous) => ({ keyId: deepKey, nonce: (previous?.nonce ?? 0) + 1 }));
  }, [deepKey, keysLoaded, keys, columns, setParams]);

  /*
   * `?locale=<code>` (the Overview's "Open <language> in the editor"): show that language as the
   * first column, then consume the parameter so a later column change is not undone by it.
   */
  const deepLocale = params.get('locale');
  useEffect(() => {
    if (deepLocale === null || project === undefined) return;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('locale');
        return next;
      },
      { replace: true },
    );
    const next = columnsLeadingWith(columns, deepLocale, project);
    if (next.join() !== columns.join()) setColumns(next);
  }, [deepLocale, project, columns, setColumns, setParams]);

  const searchedLocales = useMemo(() => [sourceLocale, ...columns], [sourceLocale, columns]);
  const searched = useMemo(
    () => visible.filter((record) => matchesSearch(record, searchedLocales, search)),
    [visible, searchedLocales, search],
  );
  const counts = useMemo(
    () => tabCounts(searched, columns, sourceLocale),
    [searched, columns, sourceLocale],
  );
  const rows = useMemo(
    () => filterByTab(searched, tab, columns, sourceLocale),
    [searched, tab, columns, sourceLocale],
  );
  // Never a deprecated key, even when they are shown: a bulk translate does not translate them.
  const missing = useMemo(
    () => missingCells(withoutDeprecated(searched), columns, sourceLocale),
    [searched, columns, sourceLocale],
  );
  const coverage = useMemo(
    () => coverageByLocale(live, { sourceLocale, locales: columns }),
    [live, sourceLocale, columns],
  );
  // Every key, deprecated ones included: a retired name is still taken.
  const existingNames = useMemo(() => new Set(keys.map((record) => record.name)), [keys]);

  // A selection acts on what is on screen: ids that left the view are pruned (old grid's rule).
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
      return kept.length === ids.length
        ? current
        : Object.fromEntries(kept.map((id) => [id, true]));
    });
  }, [rows]);
  // The done bar replaces the selection bar (Translate artboard, step `done`): the run's keys are
  // no longer selected once its result is on screen.
  useEffect(() => {
    if (resultShowing) setRowSelection(NO_SELECTION);
  }, [resultShowing]);

  const cellEdit = useCellEditV2({ projectId, sourceLocale, uid });
  const detailsSave = useKeyDetailsSaveV2({ projectId, uid });
  const createKey = useCreateKeyV2({
    projectId,
    sourceLocale,
    locales: project?.locales ?? [],
    uid,
  });
  const bulk = useBulkKeyActionV2({ projectId, sourceLocale, locales: columns, uid });
  const reviewOne = useKeyMarkReviewedV2({ projectId, sourceLocale, locales: columns, uid });
  const deprecate = useDeprecateKeys({ projectId, uid });
  const newKeyTranslate = useEnqueueMachineTranslation(functions, { projectId });

  const onCommit = useCallback(
    (commit: CellCommit) => {
      // Product ruling 2026-11-11: saving a cell whose text did not change is not a review. Without
      // this, Enter on an untouched auto-translated cell wrote it back as `reviewed`
      // (`planCellEdit` counts a status move as a change) and took it out of "To review".
      // Reviewing is its own action: Mark reviewed here, or ⌘↵ in focus mode.
      if ((commit.state.translations[commit.locale] ?? '') === commit.text) return;
      cellEdit.mutate(
        { keyId: commit.keyId, locale: commit.locale, text: commit.text, state: commit.state },
        {
          onError: (error) => {
            toast({
              tone: 'error',
              title: 'That edit did not save',
              description: saveFailureHint(error),
            });
          },
        },
      );
    },
    [cellEdit, toast],
  );

  const onCreate = (draft: NewKeyDraft) => {
    if (project === undefined) return;
    createKey.mutate(draft, {
      onSuccess: () => {
        setNewKeyOpen(false);
        toast({ title: `Created ${draft.name}` });
        // The old screen's promise, kept: a created key asks for its translations, unless the
        // project's auto translation is refused outright.
        const blocked = legacyMtProviderFault(project);
        if (blocked !== undefined) {
          toast({
            tone: 'error',
            title: 'No auto translation was requested',
            description: blocked,
          });
          return;
        }
        const cells = cellsForNewKey({
          keyId: draft.name,
          sourceLocale: project.sourceLocale,
          locales: project.locales,
          sourceText: draft.sourceText,
        });
        if (cells.length === 0) return;
        // The chunked request never rejects for a refused call: it RESOLVES with `failure` (it
        // reports how far it got). Lane G: that case was silent here; both now say so.
        const failed = (error: unknown) => {
          toast({
            tone: 'error',
            title: 'The key was created, but auto translation was not requested',
            description: describeEnqueueFailure(error, 'Auto translation', 'v2'),
          });
        };
        newKeyTranslate.mutate(
          { cells },
          {
            onSuccess: (result) => {
              if (result.failure !== undefined) failed(result.failure.error);
            },
            onError: failed,
          },
        );
      },
    });
  };

  const onSheetSave = async (save: KeySheetSave): Promise<boolean> => {
    setSheetError(null);
    setSheetSaving(true);
    try {
      let state: KeyRecord = save.record;
      const changed = { ...save.translations };
      const sourceText = changed[sourceLocale];
      if (sourceText !== undefined) {
        delete changed[sourceLocale];
        const plan = await cellEdit.mutateAsync({
          keyId: state.id,
          locale: sourceLocale,
          text: sourceText,
          state,
        });
        state = { ...state, translations: plan.next.translations, status: plan.next.status };
      }
      const [first, ...rest] = Object.entries(changed);
      const plan = await detailsSave.mutateAsync({
        keyId: state.id,
        state,
        current: save.record,
        description: save.description,
        tags: save.tags,
        type: save.type,
        placeholders: save.record.placeholders,
        ...(first === undefined ? {} : { translation: { locale: first[0], text: first[1] } }),
      });
      state = { ...state, translations: plan.next.translations, status: plan.next.status };
      for (const [locale, text] of rest) {
        const next = await cellEdit.mutateAsync({ keyId: state.id, locale, text, state });
        state = { ...state, translations: next.next.translations, status: next.next.status };
      }
      toast({ title: 'Saved' });
      return true;
    } catch (error) {
      setSheetError(`That did not save. ${saveFailureHint(error)}`);
      return false;
    } finally {
      setSheetSaving(false);
    }
  };

  const runBulk = (action: Parameters<typeof bulk.mutate>[0], describe: (n: number) => string) => {
    setOutcome(null);
    bulk.mutate(action, {
      onSuccess: (result) => {
        setOutcome(describe(result.keys));
      },
    });
  };

  const onDeprecate = (keyIds: string[], value: boolean) => {
    deprecate.mutate(
      { keyIds, deprecated: value },
      {
        onSuccess: (count) => {
          toast({
            title: value
              ? `Deprecated ${plural(count, 'key', 'keys')}`
              : `Restored ${plural(count, 'key', 'keys')}`,
          });
        },
        onError: (error) => {
          toast({ tone: 'error', title: 'That did not save', description: saveFailureHint(error) });
        },
      },
    );
  };

  /* ---------------------------------------------------------------------------------------------
   * States
   * ------------------------------------------------------------------------------------------ */

  if (projectQuery.error !== null || keysQuery.error !== null) {
    return (
      <div className="p-6">
        <EmptyState
          title="Keys could not be loaded"
          description="Check your connection and try again."
          actions={
            <Button
              onClick={() => {
                void keysQuery.refetch();
                void projectQuery.refetch();
              }}
            >
              Try again
            </Button>
          }
        />
      </div>
    );
  }

  if (project === undefined || keysQuery.isPending) {
    return (
      <div className="flex flex-col gap-3 p-6">
        <SkeletonTable label="Loading keys" rows={8} columns={4} />
      </div>
    );
  }

  const openSheet = (keyId: string, locale = columns[0] ?? '') => {
    setSheetError(null);
    setSheet({ keyId, locale });
  };
  const sheetRecord = sheet === null ? null : (keys.find((k) => k.id === sheet.keyId) ?? null);

  const goImport = () => {
    void navigate(`/w/${ws}/p/${projectId}/import-export`);
  };

  const emptyProject = keys.length === 0;

  const body = emptyProject ? (
    <EmptyState
      icon={KeyRound}
      title="No keys yet"
      description="Bring your app's text in, or start by hand."
      actions={
        canEdit ? (
          <>
            <Button variant="primary" onClick={goImport}>
              <FileUp aria-hidden="true" />
              Import a file
            </Button>
            <Button
              kbd="N"
              onClick={() => {
                setNewKeyOpen(true);
              }}
            >
              New key
            </Button>
          </>
        ) : undefined
      }
    />
  ) : narrow ? (
    <KeysMobile
      // Remounted when the translator's first language arrives, so it opens on that language.
      key={canEdit ? '' : (targets.find(canEditLocale) ?? '')}
      // The phone has no "Show deprecated" switch, so it lists live keys only.
      keys={live}
      sourceLocale={sourceLocale}
      targets={targets}
      canEditLocale={canEditLocale}
      defaultLocale={canEdit ? undefined : targets.find(canEditLocale)}
      isJustTranslated={translateRun.isJustTranslated}
      search={(all) => all.filter((record) => matchesSearch(record, searchedLocales, search))}
      onSave={(record, locale, text) => {
        onCommit({ keyId: record.id, locale, text, state: record });
      }}
      canEdit={canEdit}
      selectionLocked={resultShowing}
      bulkPending={reviewOne.isPending}
      onNewKey={() => {
        setNewKeyOpen(true);
      }}
      onTranslate={(keyIds, locale) => {
        setTranslate({ keyIds, locales: [locale] });
      }}
      onMarkReviewed={async (records, locale) => {
        try {
          const n = await reviewOne.mutateAsync({ keys: records, locales: [locale] });
          toast({
            title:
              n === 0
                ? `Nothing to review in ${languageName(locale)}`
                : `Marked ${plural(n, 'key', 'keys')} reviewed in ${languageName(locale)}`,
          });
          return true;
        } catch (error) {
          toast({
            tone: 'error',
            title: 'That did not save',
            description: saveFailureHint(error),
          });
          return false;
        }
      }}
      onReviewed={(record, locale) => {
        reviewOne.mutate(
          { keys: [record], locales: [locale] },
          {
            onSuccess: () => {
              toast({ title: `Marked ${languageName(locale)} reviewed` });
            },
            onError: (error) => {
              toast({
                tone: 'error',
                title: 'That did not save',
                description: saveFailureHint(error),
              });
            },
          },
        );
      }}
    />
  ) : rows.length === 0 ? (
    <EmptyState
      icon={SearchX}
      title={search.trim() !== '' ? 'No keys match your search' : 'No keys in this view'}
      description={
        search.trim() !== ''
          ? `Nothing in ${languageName(sourceLocale)} or the languages shown matches "${search.trim()}".`
          : tab === 'review'
            ? 'Every translation shown has been reviewed.'
            : tab === 'all'
              ? 'Every key in this project is deprecated.'
              : 'Every language shown has a translation.'
      }
      actions={
        <Button
          onClick={() => {
            setSearch('');
            setTab('all');
            // Only reachable on All with nothing searched when every key is hidden as deprecated.
            if (search.trim() === '' && tab === 'all') setShowDeprecated(true);
          }}
        >
          {search.trim() === '' && tab === 'all' ? 'Show deprecated' : 'Show all keys'}
        </Button>
      }
    />
  ) : (
    <KeysTable
      rows={rows}
      sourceLocale={sourceLocale}
      targets={columns}
      coverage={coverage}
      density={density}
      rowSelection={rowSelection}
      onRowSelectionChange={setRowSelection}
      onCommit={onCommit}
      onOpenKey={(keyId) => {
        openSheet(keyId);
      }}
      onTranslateCell={(keyId, locale) => {
        setTranslate({ keyIds: [keyId], locales: [locale] });
      }}
      canEdit={canEdit}
      canEditLocale={canEditLocale}
      totalKeys={visible.length}
      isJustTranslated={translateRun.isJustTranslated}
      reveal={reveal}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4 md:p-6" data-page="keys">
      {emptyProject ? null : narrow ? (
        <KeysMobileSearch value={search} onChange={setSearch} />
      ) : (
        <KeysToolbar
          tab={tab}
          onTabChange={setTab}
          counts={counts}
          search={search}
          onSearchChange={setSearch}
          searchRef={searchRef}
          targets={targets}
          columns={columns}
          onColumnsChange={setColumns}
          density={density}
          onDensityChange={setDensity}
          missingCells={missing.cells}
          canEdit={canEdit}
          onTranslateMissing={() => {
            setTranslate({ keyIds: missing.keyIds, locales: columns });
          }}
          onNewKey={() => {
            setNewKeyOpen(true);
          }}
          onImport={goImport}
          onExport={() => {
            setExportOpen(true);
          }}
          onFocusMode={() => {
            void navigate(`/w/${ws}/p/${projectId}/keys/focus?locale=${columns[0] ?? ''}`);
          }}
          showDeprecated={showDeprecated}
          onShowDeprecatedChange={setShowDeprecated}
          deprecatedCount={deprecatedCount}
        />
      )}

      {selected.length === 0 || narrow || resultShowing || !canEdit ? null : (
        <BulkBar
          count={selected.length}
          pending={bulk.isPending}
          outcome={outcome}
          failure={bulk.error === null ? null : `That did not save. ${saveFailureHint(bulk.error)}`}
          onMarkReviewed={() => {
            runBulk({ action: 'mark-reviewed', keys: selected }, (n) =>
              n === 0
                ? 'Nothing changed: none of the selected keys had a translation to review.'
                : `Marked ${plural(n, 'key', 'keys')} reviewed.`,
            );
          }}
          onTranslate={() => {
            // A deprecated key in the selection is not sent: bulk translate never translates one.
            setTranslate({
              keyIds: withoutDeprecated(selected).map((record) => record.id),
              locales: columns,
            });
          }}
          onAddTag={(tag) => {
            runBulk({ action: 'add-tag', keys: selected, tag }, (n) =>
              n === 0
                ? `Nothing changed: every selected key already has ${tag}.`
                : `Tagged ${plural(n, 'key', 'keys')} ${tag}.`,
            );
          }}
          onDeprecate={() => {
            onDeprecate(
              selected.map((record) => record.id),
              true,
            );
          }}
          onClear={() => {
            setRowSelection(NO_SELECTION);
            setOutcome(null);
            bulk.reset();
          }}
        />
      )}

      {body}

      <KeySheet
        record={sheetRecord}
        sourceLocale={sourceLocale}
        locales={project.locales}
        initialLocale={sheet?.locale ?? ''}
        projectId={projectId}
        uid={uid}
        canEdit={canEdit}
        saving={sheetSaving}
        error={sheetError}
        onSave={onSheetSave}
        onMarkReviewed={(record, locale) => {
          reviewOne.mutate(
            { keys: [record], locales: [locale] },
            {
              onSuccess: (n) => {
                toast({
                  title:
                    n === 0
                      ? `Nothing to review in ${languageName(locale)}`
                      : `Marked ${languageName(locale)} reviewed`,
                });
              },
            },
          );
        }}
        onDeprecate={(record, value) => {
          onDeprecate([record.id], value);
        }}
        onClose={() => {
          setSheet(null);
        }}
      />

      <NewKeyDialog
        open={newKeyOpen}
        onOpenChange={(open) => {
          setNewKeyOpen(open);
          if (!open) createKey.reset();
        }}
        sourceLocale={sourceLocale}
        existingNames={existingNames}
        pending={createKey.isPending}
        writeError={createKey.error}
        onCreate={onCreate}
        fullScreen={narrow}
      />

      <TranslateEntry
        open={translate !== null}
        onOpenChange={(open) => {
          if (!open) setTranslate(null);
        }}
        keyIds={translate?.keyIds ?? []}
        locales={translate?.locales ?? columns}
      />

      <TranslationResultBar
        projectId={projectId}
        onReviewThem={(_keyIds, locale) => {
          void navigate(`/w/${ws}/p/${projectId}/keys/focus?locale=${locale ?? columns[0] ?? ''}`);
        }}
      />

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        projectName={project.name}
        sourceLocale={sourceLocale}
        filters={{ ...DEFAULT_FILTERS, search }}
        viewKeys={rows}
        viewLocales={columns}
        projectKeys={keys}
        projectLocales={project.locales}
      />
    </div>
  );
}

function KeysMobileSearch({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <input
      type="search"
      value={value}
      aria-label="Search keys and translations"
      placeholder="Search"
      onChange={(event) => {
        onChange(event.target.value);
      }}
      className="border-border-strong bg-card rounded-control h-10 w-full border px-3 text-[15px] outline-none"
    />
  );
}
