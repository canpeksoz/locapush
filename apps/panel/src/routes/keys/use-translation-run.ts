/**
 * One bulk machine-translation run, from the press until every cell has an outcome.
 *
 * WHAT IT REPLACES, from the product owner on 2026-11-04: the dialog's count and price shrank while
 * the run was going (they were recomputed from keys that were filling in), there was no sign that
 * anything was happening, failures and retries were invisible, nothing was retried, and nobody
 * could see which keys were finished and which were left. This hook is the state behind the
 * dialog's progress view and the strip under the toolbar; everything it shows is derived from the
 * live keys (`translation-run.ts`), so it moves on the same snapshot that moves the rows.
 *
 * AUTOMATIC RETRY, AND ITS LIMITS. When nothing is still queued and some cells carry a failure
 * mark, the failed cells are sent again — at most {@link MAX_RUN_ATTEMPTS} sends in all — after a
 * short settle delay, so a snapshot still in transit cannot trigger a retry of a cell that has in
 * fact landed. The worker already retries retryable errors three times inside one send; this is
 * the outer loop, for what the worker gave up on. Unroutable cells are never retried: no engine in
 * the chain can take them, and sending them again only buys the same answer.
 *
 * Each retry is a new request and is charged like one. That is why the number is small and why
 * the dialog says, in so many words, that it is happening.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Functions } from 'firebase/functions';
import {
  describeEnqueueOutcome,
  enqueueMachineTranslationChunked,
  type EnqueueMtFailure,
  type EnqueueMtResult,
  type MtCell,
} from '@/lib/mt';
import type { KeyRecord } from '@/lib/keys';
import {
  failedCellsOf,
  keyOutcomes,
  summarizeTranslationRun,
  type KeyRunOutcome,
  type TranslationRunSummary,
} from '@/routes/keys/translation-run';

/** The first send plus two automatic retries. */
export const MAX_RUN_ATTEMPTS = 3;

/** How long the screen waits, after the queue looks empty, before retrying what failed. */
export const RETRY_SETTLE_MS = 4_000;

/** What the dialog said the run would be, frozen at the press. */
export interface RunPlan {
  cells: readonly MtCell[];
  /** "300 cells across 52 keys · about $0.73" — the figure the person agreed to. */
  label: string;
}

interface RunRecord {
  id: number;
  plan: RunPlan;
  /** 1 for the first send; each retry adds one. */
  attempt: number;
  sending: boolean;
  /** How far the current send's chunks have got. */
  chunk: { done: number; total: number } | null;
  /** The cells of the latest send — what "retrying N cells" counts. */
  lastSent: number;
  /** A send the server refused part of; the remainder never reached the queue. */
  enqueueFailure: EnqueueMtFailure | null;
  /** The server's own sentence about the latest send. */
  serverLine: string | null;
}

export type RunPhase =
  'sending' | 'retrying' | 'translating' | 'retry-scheduled' | 'finished' | 'stopped';

export interface TranslationRunView {
  plan: RunPlan;
  attempt: number;
  phase: RunPhase;
  summary: TranslationRunSummary;
  outcomes: readonly KeyRunOutcome[];
  chunk: { done: number; total: number } | null;
  lastSent: number;
  enqueueFailure: EnqueueMtFailure | null;
  serverLine: string | null;
  /** True while a send is in flight or cells are still queued or a retry is pending. */
  active: boolean;
}

export function useTranslationRun(options: {
  functions: Functions;
  projectId: string;
  keys: readonly KeyRecord[];
  /** Told about every send's result, so the bulk bar can keep narrating it as it always has. */
  onSent?: (result: EnqueueMtResult & { failure?: EnqueueMtFailure }) => void;
}) {
  const { functions, projectId, keys, onSent } = options;
  const [run, setRun] = useState<RunRecord | null>(null);
  const nextId = useRef(1);
  const currentId = useRef<number | null>(null);

  const keysById = useMemo(() => new Map(keys.map((record) => [record.id, record])), [keys]);
  const keysRef = useRef(keysById);
  keysRef.current = keysById;
  const onSentRef = useRef(onSent);
  onSentRef.current = onSent;

  /** Cells the server never accepted are not part of what the run is waiting for. */
  const trackedCells = useMemo(() => {
    if (run === null) return [];
    const notQueued = new Set(
      (run.enqueueFailure?.remaining ?? []).map((cell) => `${cell.keyId}\0${cell.locale}`),
    );
    return run.plan.cells.filter((cell) => !notQueued.has(`${cell.keyId}\0${cell.locale}`));
  }, [run]);

  const summary = useMemo(
    () => summarizeTranslationRun(trackedCells, keysById),
    [keysById, trackedCells],
  );
  const outcomes = useMemo(() => keyOutcomes(trackedCells, keysById), [keysById, trackedCells]);

  const send = useCallback(
    async (id: number, cells: readonly MtCell[], attempt: number) => {
      setRun((current) =>
        current === null || current.id !== id
          ? current
          : { ...current, attempt, sending: true, chunk: null, lastSent: cells.length },
      );
      const result = await enqueueMachineTranslationChunked(
        functions,
        { projectId, cells },
        {
          onProgress: (done, total) => {
            setRun((current) =>
              current === null || current.id !== id
                ? current
                : { ...current, chunk: { done, total } },
            );
          },
        },
      );
      // A newer run replaced this one while the request was out; its answer is not news.
      if (currentId.current !== id) return;
      onSentRef.current?.(result);
      setRun((current) =>
        current === null || current.id !== id
          ? current
          : {
              ...current,
              sending: false,
              chunk: null,
              serverLine: describeEnqueueOutcome(result),
              enqueueFailure: result.failure ?? null,
            },
      );
    },
    [functions, projectId],
  );

  const start = useCallback(
    (plan: RunPlan) => {
      const id = nextId.current;
      nextId.current += 1;
      currentId.current = id;
      setRun({
        id,
        plan,
        attempt: 1,
        sending: true,
        chunk: null,
        lastSent: plan.cells.length,
        enqueueFailure: null,
        serverLine: null,
      });
      void send(id, plan.cells, 1);
    },
    [send],
  );

  /** Send the failed cells again now, whatever the attempt count says. */
  const retryFailed = useCallback(() => {
    if (run === null || run.sending) return;
    const cells = failedCellsOf(trackedCells, keysRef.current);
    if (cells.length === 0) return;
    void send(run.id, cells, run.attempt + 1);
  }, [run, send, trackedCells]);

  /** Send again the cells a refused request never queued. */
  const resendNotQueued = useCallback(() => {
    if (run === null || run.sending || run.enqueueFailure === null) return;
    const remaining = run.enqueueFailure.remaining;
    setRun((current) =>
      current === null || current.id !== run.id ? current : { ...current, enqueueFailure: null },
    );
    void send(run.id, remaining, run.attempt);
  }, [run, send]);

  const dismiss = useCallback(() => {
    currentId.current = null;
    setRun(null);
  }, []);

  const retryDue =
    run !== null &&
    !run.sending &&
    run.enqueueFailure === null &&
    summary.waiting === 0 &&
    summary.failed > 0 &&
    run.attempt < MAX_RUN_ATTEMPTS;

  // THE AUTOMATIC RETRY. Re-armed on every snapshot, so a cell that lands inside the settle window
  // cancels it; at the moment it fires, the failed cells are read from the keys as they are then.
  useEffect(() => {
    if (!retryDue || run === null) return undefined;
    const id = run.id;
    const attempt = run.attempt;
    const timer = setTimeout(() => {
      if (currentId.current !== id) return;
      const cells = failedCellsOf(trackedCells, keysRef.current);
      if (cells.length === 0) return;
      void send(id, cells, attempt + 1);
    }, RETRY_SETTLE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [retryDue, run, send, trackedCells, keysById]);

  const view: TranslationRunView | null = useMemo(() => {
    if (run === null) return null;
    let phase: RunPhase;
    if (run.sending) phase = run.attempt > 1 ? 'retrying' : 'sending';
    else if (run.enqueueFailure !== null) phase = 'stopped';
    else if (summary.waiting > 0) phase = 'translating';
    else if (retryDue) phase = 'retry-scheduled';
    else phase = 'finished';
    return {
      plan: run.plan,
      attempt: run.attempt,
      phase,
      summary,
      outcomes,
      chunk: run.chunk,
      lastSent: run.lastSent,
      enqueueFailure: run.enqueueFailure,
      serverLine: run.serverLine,
      active: phase !== 'finished' && phase !== 'stopped',
    };
  }, [outcomes, retryDue, run, summary]);

  return { run: view, start, retryFailed, resendNotQueued, dismiss };
}
