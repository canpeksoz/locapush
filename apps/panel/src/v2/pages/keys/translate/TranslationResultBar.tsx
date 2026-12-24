/**
 * The done bar (Translate.dc.html, step `done`; PDF p. 55): "N cells translated · M skipped" with
 * Review them / Mark all reviewed / Undo. A bar, not a toast (brief 3.1): it stays until the person
 * acts, dismisses it, or navigates away after seeing it.
 *
 * Keys renders it; it shows itself only when this tab's latest run in the project has finished.
 */

import { useEffect, useId, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CircleCheck, X } from 'lucide-react';
import type { Firestore } from 'firebase/firestore';
import type { Functions } from 'firebase/functions';
import { db as defaultDb, functions as defaultFunctions } from '@/lib/firebase';
import { translationRunRefusal, undoTranslationRun } from '@/lib/translation-runs';
import { cn } from '@/lib/utils';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui';
import {
  dismissResult,
  invalidateAfterRun,
  markResultShown,
  useMarkCellsReviewed,
} from '@/v2/data/translation-runs';
import { useOptionalToast, useRouteProjectId, useUid } from './flow-context';
import {
  attentionKeys,
  localeName,
  plural,
  resultLine,
  splitCellId,
  undoRefusalMessage,
} from './plan';
import { useActiveTranslationRun, useCachedKeys } from './use-active-translation-run';

export interface TranslationResultBarProps {
  /** Defaults to the route's project. */
  projectId?: string;
  /** "Review them": the keys the run filled, and the locale when they are all one locale. */
  onReviewThem?: (keyIds: string[], locale?: string) => void;
  /** Positioning; defaults to fixed, bottom centre. */
  className?: string;
  /** Injected in tests. */
  db?: Firestore;
  functions?: Functions;
}

const BAR_BUTTON =
  'inline-flex h-[30px] items-center rounded-control px-2.5 text-[13px] font-medium outline-none transition-colors hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50 [[data-theme=dark]_&]:hover:bg-black/5';

export function TranslationResultBar({
  projectId: projectIdProp,
  onReviewThem,
  className,
  db = defaultDb,
  functions = defaultFunctions,
}: TranslationResultBarProps) {
  const routeProjectId = useRouteProjectId();
  const projectId = projectIdProp ?? routeProjectId;
  const { run, justTranslated } = useActiveTranslationRun(projectId, { db });
  const keys = useCachedKeys(db, projectId);
  const queryClient = useQueryClient();
  const toast = useOptionalToast();
  const uid = useUid();
  const markReviewed = useMarkCellsReviewed(db, projectId, uid);
  const [undoing, setUndoing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [attentionOpen, setAttentionOpen] = useState(false);
  const listId = useId();

  const visible =
    run !== undefined && run.phase === 'finished' && !run.dismissed && run.doc !== null;

  useEffect(() => {
    if (visible) markResultShown(projectId);
  }, [projectId, visible]);

  const attention = useMemo(() => {
    if (run === undefined || keys === undefined) return [];
    const blocked = new Set(run.pluralBlocked);
    return attentionKeys(
      run.before,
      new Map(keys.map((key) => [key.id, key])),
      (locale) => !blocked.has(locale),
    );
  }, [keys, run]);

  if (!visible) return null;
  const doc = run.doc;
  if (doc === null) return null;

  const cells = [...justTranslated].map(splitCellId);
  const translatedKeyIds = [...new Set(cells.map((cell) => cell.keyId))];
  const onlyLocale = new Set(cells.map((cell) => cell.locale));
  const attentionCount = attention.reduce((sum, key) => sum + key.cells.length, 0);

  function say(title: string, tone: 'success' | 'error', description?: string): void {
    if (toast !== null) {
      toast.toast({ title, tone, ...(description === undefined ? {} : { description }) });
    } else {
      setNotice(description === undefined ? title : `${title} ${description}`);
    }
  }

  async function undo(): Promise<void> {
    if (run === undefined) return;
    setUndoing(true);
    try {
      const result = await undoTranslationRun(functions, projectId, run.runId);
      invalidateAfterRun(queryClient, projectId);
      say(
        'Translation undone',
        'success',
        result.kept > 0
          ? `${plural(result.restored, 'cell', 'cells')} restored · ${String(result.kept)} kept because they changed since`
          : `${plural(result.restored, 'cell', 'cells')} restored`,
      );
      dismissResult(projectId, { undone: true });
    } catch (error) {
      say(undoRefusalMessage(translationRunRefusal(error).reason), 'error');
    } finally {
      setUndoing(false);
    }
  }

  function markAll(): void {
    if (keys === undefined) return;
    markReviewed.mutate(
      { keys, cells },
      {
        onSuccess: (count) => {
          say(`${plural(count, 'cell', 'cells')} marked reviewed`, 'success');
          dismissResult(projectId);
        },
        onError: () => {
          say('Couldn’t mark them reviewed. Try again in a moment.', 'error');
        },
      },
    );
  }

  const stopped = doc.status === 'stopped';

  return (
    <>
      <div
        role="status"
        aria-label="Translation result"
        className={cn(
          'bg-inverse text-inverse-foreground shadow-toast fixed bottom-6 left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-wrap items-center gap-1 rounded-[10px] py-1.5 pr-1.5 pl-3.5 text-[13px]',
          // Item 7: on a phone it spans the width above the home indicator and wraps its buttons.
          'max-lg:right-4 max-lg:bottom-[calc(1rem+env(safe-area-inset-bottom))] max-lg:left-4 max-lg:max-w-none max-lg:translate-x-0',
          className,
        )}
      >
        <CircleCheck aria-hidden="true" className="text-inverse-success size-4" />
        <span className="px-2 pl-1.5 font-medium whitespace-nowrap" data-testid="result-line">
          {stopped ? 'Stopped · ' : ''}
          {resultLine(doc)}
        </span>
        <span aria-hidden="true" className="bg-inverse-muted/40 mr-1 h-[18px] w-px" />
        <button
          type="button"
          className={cn(
            BAR_BUTTON,
            'bg-primary text-primary-foreground hover:bg-primary-hover px-3',
          )}
          disabled={translatedKeyIds.length === 0}
          onClick={() => {
            const [locale] = [...onlyLocale];
            onReviewThem?.(translatedKeyIds, onlyLocale.size === 1 ? locale : undefined);
          }}
        >
          Review them
        </button>
        <button
          type="button"
          className={BAR_BUTTON}
          disabled={cells.length === 0 || markReviewed.isPending}
          onClick={markAll}
        >
          Mark all reviewed
        </button>
        <button
          type="button"
          className={BAR_BUTTON}
          disabled={undoing}
          onClick={() => {
            void undo();
          }}
        >
          {undoing ? 'Undoing…' : 'Undo'}
        </button>
        {attentionCount > 0 && (
          <button
            type="button"
            className={cn(BAR_BUTTON, 'text-inverse-link')}
            aria-haspopup="dialog"
            onClick={() => {
              setAttentionOpen(true);
            }}
          >
            {String(attentionCount)} need attention
          </button>
        )}
        <button
          type="button"
          aria-label="Dismiss"
          className={cn(BAR_BUTTON, 'text-inverse-muted w-[30px] justify-center px-0')}
          onClick={() => {
            dismissResult(projectId);
          }}
        >
          <X aria-hidden="true" className="size-4" />
        </button>
        {notice !== null && (
          <span role="alert" className="text-inverse-muted basis-full px-1.5 pb-1 text-[12px]">
            {notice}
          </span>
        )}
      </div>

      <Dialog open={attentionOpen} onOpenChange={setAttentionOpen}>
        <DialogContent showClose aria-describedby={`${listId}-desc`}>
          <DialogHeader>
            <DialogTitle>Needs attention</DialogTitle>
            <DialogDescription id={`${listId}-desc`}>
              These cells were not translated. They stay marked in the table for you to fix.
            </DialogDescription>
          </DialogHeader>
          <ul className="m-0 flex list-none flex-col gap-3 p-0 text-[13px]">
            {attention.map((key) => (
              <li key={key.keyId} className="flex flex-col gap-1">
                <span className="font-mono text-[13px]">{key.name}</span>
                <ul className="text-muted-foreground m-0 list-none p-0">
                  {key.cells.map((cell) => (
                    <li key={cell.locale}>
                      {localeName(cell.locale)}: {cell.reason}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </>
  );
}
