/**
 * The progress dialog (Translate.dc.html, step `progress`; PDF p. 54), bound to the run document.
 *
 * Closing it any way but Stop — "Keep working, notify me", Escape, the scrim — only closes the
 * dialog: the run continues on the server and the result bar greets the person when it is done.
 */

import { useEffect, useState } from 'react';
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, ProgressBar } from '@/ui';
import { cn } from '@/lib/utils';
import type { TrackedRun } from '@/v2/data/translation-runs';
import { BOTTOM_SHEET, NARROW_QUERY, useMediaQuery } from '../shared';
import { localeName, plural, timeLeft } from './plan';

export interface TranslateProgressProps {
  run: TrackedRun;
  onStop: () => void;
  onKeepWorking: () => void;
  /** Injected in tests. */
  now?: () => number;
}

interface LocaleState {
  locale: string;
  state: 'done' | 'current' | 'waiting';
}

function localeStates(run: TrackedRun): LocaleState[] {
  const per = run.doc?.perLocale ?? {};
  const order =
    run.doc !== null && run.doc.scope.locales.length > 0
      ? run.doc.scope.locales
      : run.quote.locales;
  let currentSeen = false;
  return order.map((locale) => {
    const counters = per[locale];
    const finished =
      counters !== undefined &&
      counters.done + counters.skipped + counters.failed >= counters.total;
    if (finished) return { locale, state: 'done' };
    if (!currentSeen && run.doc !== null) {
      currentSeen = true;
      return { locale, state: 'current' };
    }
    return { locale, state: 'waiting' };
  });
}

/** Up to four languages by name; past that, a count. */
function localeLine(states: readonly LocaleState[]): string {
  if (states.length > 4) {
    const done = states.filter((entry) => entry.state === 'done').length;
    return `${String(done)} of ${plural(states.length, 'language', 'languages')} done`;
  }
  return states
    .map(({ locale, state }) => {
      const name = localeName(locale);
      if (state === 'done') return `${name} ✓`;
      if (state === 'current') return `${name} …`;
      return name;
    })
    .join(' · ');
}

export function TranslateProgress({
  run,
  onStop,
  onKeepWorking,
  now = Date.now,
}: TranslateProgressProps) {
  // Item 7: a bottom sheet under 1024px, like the modal it follows.
  const narrow = useMediaQuery(NARROW_QUERY);
  // Re-render once a second so "about N seconds left" moves between snapshots too.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      tick((value) => value + 1);
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, []);

  // Counted in cells SENT, like the modal's figure: the plural cells skipped at planning are in the
  // document's `total` and `skipped` from the start, and are not work in progress.
  const doc = run.doc;
  const total =
    doc !== null && doc.total > 0 ? Math.max(0, doc.total - doc.skippedPlural) : run.quote.cells;
  const processed =
    doc === null ? 0 : Math.max(0, doc.done + doc.skipped + doc.failed - doc.skippedPlural);
  const pct = total === 0 ? 0 : (processed / total) * 100;
  const states = localeStates(run);
  const current = states.find((entry) => entry.state === 'current');
  const eta = timeLeft(now() - run.startedAt, processed, total - processed);
  const subline = [
    run.quote.engineLabel,
    current === undefined ? undefined : localeName(current.locale),
    doc === null ? 'Starting…' : eta,
  ]
    .filter((part): part is string => part !== undefined)
    .join(' · ');

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onKeepWorking();
      }}
    >
      <DialogContent
        data-layout={narrow ? 'bottom-sheet' : 'dialog'}
        className={cn(
          'w-[480px] gap-[18px]',
          narrow && cn(BOTTOM_SHEET, 'px-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))]'),
        )}
      >
        <div className="flex flex-col gap-0.5">
          <DialogTitle>Translating {plural(run.quote.cells, 'cell', 'cells')}</DialogTitle>
          <DialogDescription className="text-[13px]">{subline}</DialogDescription>
        </div>
        <div className="flex flex-col gap-2">
          <ProgressBar value={pct} label="Translation progress" className="h-1.5 [&>div]:h-1.5" />
          <div className="text-muted-foreground flex justify-between gap-3 text-[12px]">
            <span className="tabular-nums" aria-live="polite">
              {String(processed)} of {String(total)} done
            </span>
            <span className="text-right">{localeLine(states)}</span>
          </div>
        </div>
        <div className={cn('flex justify-end gap-2', narrow && 'flex-wrap [&>button]:flex-1')}>
          <Button variant="secondary" size="lg" disabled={run.stopping} onClick={onStop}>
            {run.stopping ? 'Stopping…' : 'Stop'}
          </Button>
          <Button variant="primary" size="lg" onClick={onKeepWorking}>
            Keep working, notify me
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
