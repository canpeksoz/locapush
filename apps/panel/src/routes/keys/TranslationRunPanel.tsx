/**
 * The machine-translate dialog after the press: what is happening, what went wrong, and which keys
 * are finished and which are not.
 *
 * Every number here is derived from the live keys (`translation-run.ts`), so the bar, the counts and
 * the list are three views of one classification and cannot disagree. The figure the person
 * agreed to — cells and cost — is shown as it was at the press and never recomputed: a price that
 * shrinks while the work happens reads as a refund, which it is not.
 */

import { useState } from 'react';
import { DialogBody, DialogFooter } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import type { KeyRunOutcome, KeyRunState } from '@/routes/keys/translation-run';
import { MAX_RUN_ATTEMPTS, type TranslationRunView } from '@/routes/keys/use-translation-run';

/** More rows than this and the list says how many it is not showing. */
const MAX_LISTED = 200;

function n(count: number): string {
  return count.toLocaleString('en-US');
}

function cells(count: number): string {
  return `${n(count)} ${count === 1 ? 'cell' : 'cells'}`;
}

function Spinner() {
  return (
    <span
      aria-hidden="true"
      className="border-primary/25 border-t-primary inline-block size-[14px] shrink-0 animate-spin rounded-full border-2"
    />
  );
}

/** The one sentence at the top, in the phase's own words. */
function headline(run: TranslationRunView): string {
  const { summary } = run;
  const stuck = summary.failed + summary.unroutable;
  switch (run.phase) {
    case 'sending':
      return run.chunk === null
        ? `Sending ${cells(run.lastSent)} to the translation engine…`
        : `Queueing ${n(run.chunk.done)} of ${cells(run.chunk.total)}…`;
    case 'retrying':
      return `Retrying ${cells(run.lastSent)} that failed (attempt ${String(run.attempt)} of ${String(MAX_RUN_ATTEMPTS)})…`;
    case 'translating':
      return `Translating… ${n(summary.landed)} of ${cells(summary.total)} done`;
    case 'retry-scheduled':
      return `${cells(summary.failed)} failed — retrying automatically in a few seconds (attempt ${String(run.attempt + 1)} of ${String(MAX_RUN_ATTEMPTS)})`;
    case 'stopped':
      return 'The request stopped before every cell was queued.';
    case 'finished':
      return stuck === 0
        ? `Done — all ${cells(summary.total)} translated.`
        : `Finished: ${n(summary.landed)} of ${cells(summary.total)} translated, ${n(stuck)} could not be.`;
  }
}

const TAB_LABEL: Record<KeyRunState, string> = {
  incomplete: 'Needs attention',
  working: 'In progress',
  done: 'Done',
};

export function TranslationRunPanel({
  run,
  onRetryFailed,
  onResendNotQueued,
  onShowFailed,
  onClose,
}: {
  run: TranslationRunView;
  onRetryFailed: () => void;
  onResendNotQueued: () => void;
  onShowFailed: () => void;
  onClose: () => void;
}) {
  const { summary } = run;
  const groups: Record<KeyRunState, KeyRunOutcome[]> = { incomplete: [], working: [], done: [] };
  for (const outcome of run.outcomes) groups[outcome.state].push(outcome);
  const firstNonEmpty: KeyRunState =
    groups.incomplete.length > 0 ? 'incomplete' : groups.working.length > 0 ? 'working' : 'done';
  const [chosenTab, setTab] = useState<KeyRunState | null>(null);
  // Follows the run until the person picks a tab: the list opens on whatever is most worth seeing
  // NOW, which changes as the run goes from in-progress to done-with-problems.
  const tab = chosenTab ?? firstNonEmpty;
  const listed = groups[tab];

  const pct = (count: number): string =>
    summary.total === 0 ? '0%' : `${String((count / summary.total) * 100)}%`;
  const finishedWithFailures =
    run.phase === 'finished' && summary.failed > 0 && run.attempt >= MAX_RUN_ATTEMPTS;
  const tone =
    run.phase === 'finished'
      ? summary.failed + summary.unroutable === 0
        ? 'text-status-reviewed-foreground'
        : 'text-destructive'
      : run.phase === 'stopped'
        ? 'text-destructive'
        : 'text-foreground';

  return (
    <>
      <DialogBody>
        <div role="status" aria-label="Translation progress" className="flex flex-col gap-2">
          <p className={cn('flex items-center gap-2 text-[13px] font-semibold', tone)}>
            {run.active ? <Spinner /> : null}
            {headline(run)}
          </p>

          {/* One bar, four segments, the same classification as the counts beside it. */}
          <div
            className="bg-muted flex h-2 w-full overflow-hidden rounded-full"
            role="progressbar"
            aria-label="Cells translated"
            aria-valuemin={0}
            aria-valuemax={summary.total}
            aria-valuenow={summary.landed}
          >
            <span
              className="bg-status-reviewed-foreground h-full"
              style={{ width: pct(summary.landed) }}
            />
            <span className="bg-destructive h-full" style={{ width: pct(summary.failed) }} />
            <span className="h-full bg-[#d9a441]" style={{ width: pct(summary.unroutable) }} />
            <span
              className={cn('bg-primary/30 h-full', run.active ? 'animate-pulse' : '')}
              style={{ width: pct(summary.waiting) }}
            />
          </div>

          <dl className="flex flex-wrap gap-x-4 gap-y-1 text-[11.5px]">
            <Stat label="Translated" value={summary.landed} dot="bg-status-reviewed-foreground" />
            <Stat label="Queued" value={summary.waiting} dot="bg-primary/40" />
            <Stat label="Failed" value={summary.failed} dot="bg-destructive" />
            {summary.unroutable === 0 ? null : (
              <Stat label="No engine can translate" value={summary.unroutable} dot="bg-[#d9a441]" />
            )}
          </dl>

          <p className="text-faint text-[11px]">
            Requested: {run.plan.label}
            {run.attempt > 1
              ? ` · ${String(run.attempt - 1)} automatic retry${run.attempt > 2 ? 'ies' : ''} so far`
              : ''}
          </p>
        </div>

        {run.enqueueFailure === null ? null : (
          <div
            role="alert"
            className="text-destructive bg-destructive-tint rounded-md px-3 py-2 text-[12px]"
          >
            <p>{run.enqueueFailure.message}</p>
            <button
              type="button"
              onClick={onResendNotQueued}
              className="mt-1 cursor-pointer font-semibold underline"
            >
              Send the remaining {cells(run.enqueueFailure.remaining.length)}
            </button>
          </div>
        )}

        {finishedWithFailures ? (
          <div className="bg-destructive-tint text-destructive rounded-md px-3 py-2 text-[12px]">
            <p>
              {cells(summary.failed)} still failed after {String(MAX_RUN_ATTEMPTS)} attempts. The
              reason is on each key below; fix the source string or try a different engine, then
              retry.
            </p>
            <button
              type="button"
              onClick={onRetryFailed}
              className="mt-1 cursor-pointer font-semibold underline"
            >
              Retry {cells(summary.failed)} now
            </button>
          </div>
        ) : null}

        {/* THE LIST. Which keys are done and which are not — the question the totals cannot answer. */}
        <div>
          <div role="tablist" aria-label="Keys in this run" className="mb-1.5 flex gap-1">
            {(['incomplete', 'working', 'done'] as const).map((state) => (
              <button
                key={state}
                type="button"
                role="tab"
                aria-selected={tab === state}
                onClick={() => {
                  setTab(state);
                }}
                className={cn(
                  'cursor-pointer rounded-md px-2 py-1 text-[11.5px]',
                  tab === state
                    ? 'bg-secondary text-foreground font-semibold'
                    : 'text-muted-foreground hover:bg-accent',
                )}
              >
                {TAB_LABEL[state]}{' '}
                <span className="font-mono text-[10.5px]">{n(groups[state].length)}</span>
              </button>
            ))}
          </div>
          <ul
            role="tabpanel"
            aria-label={TAB_LABEL[tab]}
            className="border-input max-h-[220px] overflow-y-auto rounded-md border"
          >
            {listed.length === 0 ? (
              <li className="text-muted-foreground px-2.5 py-3 text-[12px]">
                {tab === 'incomplete'
                  ? 'Nothing needs attention.'
                  : tab === 'working'
                    ? 'Nothing is still queued.'
                    : 'No key is finished yet.'}
              </li>
            ) : (
              listed
                .slice(0, MAX_LISTED)
                .map((outcome) => <KeyRow key={outcome.keyId} outcome={outcome} />)
            )}
            {listed.length > MAX_LISTED ? (
              <li className="text-muted-foreground px-2.5 py-2 text-[11.5px]">
                and {n(listed.length - MAX_LISTED)} more
              </li>
            ) : null}
          </ul>
        </div>
      </DialogBody>

      <DialogFooter>
        {run.active ? (
          <span className="text-muted-foreground flex-1 text-[11.5px]">
            You can close this — the run continues and the strip above the grid follows it.
          </span>
        ) : (
          <div className="flex-1" />
        )}
        {summary.failed > 0 ? (
          <button
            type="button"
            onClick={onShowFailed}
            className="border-input bg-card text-foreground hover:bg-accent cursor-pointer rounded-md border px-3.5 py-1.5 text-[12.5px] font-medium"
          >
            Show failed in grid
          </button>
        ) : null}
        <button
          type="button"
          onClick={onClose}
          className="bg-primary text-primary-foreground hover:bg-primary-hover cursor-pointer rounded-md px-3.5 py-1.5 text-[12.5px] font-semibold"
        >
          {run.active ? 'Run in background' : 'Close'}
        </button>
      </DialogFooter>
    </>
  );
}

function Stat({ label, value, dot }: { label: string; value: number; dot: string }) {
  return (
    <div className="flex items-center gap-1.5">
      <span aria-hidden="true" className={cn('size-2 rounded-full', dot)} />
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-mono font-semibold">{n(value)}</dd>
    </div>
  );
}

function KeyRow({ outcome }: { outcome: KeyRunOutcome }) {
  return (
    <li className="border-border-hairline flex flex-wrap items-center gap-1.5 border-b px-2.5 py-1.5 text-[12px] last:border-b-0">
      <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] font-medium">
        {outcome.name}
      </span>
      {outcome.state === 'done' ? (
        <span className="text-status-reviewed-foreground text-[11px]">
          ✓ {n(outcome.landed.length)} {outcome.landed.length === 1 ? 'locale' : 'locales'}
        </span>
      ) : null}
      {outcome.failed.map((entry) => (
        <Chip key={`f${entry.locale}`} tone="failed" title={entry.reason}>
          {entry.locale} failed
        </Chip>
      ))}
      {outcome.unroutable.map((entry) => (
        <Chip key={`u${entry.locale}`} tone="attention" title={entry.reason}>
          {entry.locale} no engine
        </Chip>
      ))}
      {outcome.waiting.length === 0 ? null : (
        <Chip tone="waiting" title={outcome.waiting.join(', ')}>
          {n(outcome.waiting.length)} queued
        </Chip>
      )}
      {outcome.state !== 'done' && outcome.landed.length > 0 ? (
        <span className="text-faint text-[11px]">{n(outcome.landed.length)} done</span>
      ) : null}
    </li>
  );
}

function Chip({
  tone,
  title,
  children,
}: {
  tone: 'failed' | 'attention' | 'waiting';
  title: string;
  children: React.ReactNode;
}) {
  return (
    <span
      title={title}
      className={cn(
        'rounded-full px-1.5 py-px font-mono text-[10.5px]',
        tone === 'failed' && 'bg-destructive-tint text-destructive',
        tone === 'attention' && 'bg-[#fbf1dc] text-[#8a6d3b]',
        tone === 'waiting' && 'bg-muted text-muted-foreground',
      )}
    >
      {children}
    </span>
  );
}
