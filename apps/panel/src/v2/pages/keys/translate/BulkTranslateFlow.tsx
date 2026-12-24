/**
 * The bulk-translate flow Keys v2 opens from its bulk bar: modal, then progress dialog. The done
 * bar is {@link TranslationResultBar}, rendered by Keys on its own so it survives this flow closing.
 *
 * Props are Keys' `TranslateEntry` placeholder's — `{open, onOpenChange, keyIds, locales}` — plus
 * optional extras. The project comes from the route; the project document and the keys from the
 * same cache entries the shell and the grid fill (`['project', id]`, `keysQueryKey(id)`), so the
 * flow adds no read of its own.
 */

import { useQueryClient } from '@tanstack/react-query';
import type { Firestore } from 'firebase/firestore';
import type { Functions } from 'firebase/functions';
import { db as defaultDb, functions as defaultFunctions } from '@/lib/firebase';
import { useKeys } from '@/lib/keys';
import { newTranslationRunId } from '@/lib/translation-runs';
import {
  getTrackedRun,
  invalidateAfterRun,
  setProgressOpen,
  startTrackedRun,
  stopTrackedRun,
  useTrackedRun,
} from '@/v2/data/translation-runs';
import {
  useFlowProject,
  useOptionalToast,
  useRouteProjectId,
  useSettingsHref,
} from './flow-context';
import { resultLine, runRefusalMessage, type CredentialLookup } from './plan';
import { TranslateModal, type TranslateStart } from './TranslateModal';
import { TranslateProgress } from './TranslateProgress';

export interface BulkTranslateFlowProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The selected keys. */
  keyIds: readonly string[];
  /** The target locales on screen (Keys' visible columns). */
  locales: readonly string[];
  /** Overrides `locales` as "Shown now". */
  shownLocales?: readonly string[];
  /** Every target locale; defaults to the project's. */
  allLocales?: readonly string[];
  /** Forwarded to nothing here; accepted so Keys can pass one prop bag to both exports. */
  onReviewThem?: (keyIds: string[], locale?: string) => void;
  /** Defaults to the route's project. */
  projectId?: string;
  /** Injected in tests. */
  db?: Firestore;
  functions?: Functions;
  credentialState?: CredentialLookup;
}

export function BulkTranslateFlow({
  open,
  onOpenChange,
  keyIds,
  locales,
  shownLocales,
  allLocales,
  projectId: projectIdProp,
  db = defaultDb,
  functions = defaultFunctions,
  credentialState,
}: BulkTranslateFlowProps) {
  const routeProjectId = useRouteProjectId();
  const projectId = projectIdProp ?? routeProjectId;
  const projectQuery = useFlowProject(db, projectId);
  const keysQuery = useKeys(db, projectId);
  const run = useTrackedRun(projectId);
  const queryClient = useQueryClient();
  const toast = useOptionalToast();
  const settingsHref = useSettingsHref(projectId);

  const project = projectQuery.data;
  const keys = keysQuery.data;

  function start({ quote, before, pluralBlocked }: TranslateStart): void {
    const runId = newTranslationRunId(db, projectId);
    onOpenChange(false);
    void startTrackedRun({
      db,
      functions,
      projectId,
      runId,
      quote,
      before,
      pluralBlocked,
      onSettled: () => {
        invalidateAfterRun(queryClient, projectId);
        // "Notify me": the dialog was closed while it ran, so say it is done.
        const settled = getTrackedRun(projectId);
        if (settled?.runId === runId && settled.doc !== null && toast !== null) {
          const wasHidden = !settled.progressOpenAtFinish;
          if (wasHidden) {
            toast.toast({ title: 'Translation finished', description: resultLine(settled.doc) });
          }
        }
      },
      onRefused: (refusal) => {
        const message = runRefusalMessage(refusal.code, refusal.reason);
        toast?.toast({ title: message, tone: 'error' });
      },
    });
  }

  return (
    <>
      {project !== undefined && keys !== undefined && (
        <TranslateModal
          open={open}
          onOpenChange={onOpenChange}
          projectId={projectId}
          project={project}
          keys={keys}
          keyIds={keyIds}
          shownLocales={shownLocales ?? locales}
          allLocales={allLocales ?? project.locales}
          functions={functions}
          onStart={start}
          settingsHref={settingsHref}
          {...(credentialState === undefined ? {} : { credentialState })}
        />
      )}
      {run !== undefined &&
        run.progressOpen &&
        (run.phase === 'starting' || run.phase === 'running') && (
          <TranslateProgress
            run={run}
            onStop={() => {
              void stopTrackedRun(functions, projectId).catch(() => {
                toast?.toast({ title: 'Couldn’t stop the translation. Try again.', tone: 'error' });
              });
            }}
            onKeepWorking={() => {
              setProgressOpen(projectId, false);
            }}
          />
        )}
    </>
  );
}
