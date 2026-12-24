/**
 * Which locales to machine-translate into, and what that will cost, before anything is sent.
 *
 * WHAT IT REPLACES. `⚡ Machine translate` translated into EVERY target locale with no choice and
 * no figure. At 52 locales that is a button whose consequence nobody can see — and this product
 * already decided once that an edit must not silently spend, which is why
 * `autoRetranslateOutdated` defaults to off. A dialog at the moment of pressing is the same
 * principle at the other end of the same lane.
 *
 * IT IS THE EXPORT DIALOG'S SHAPE, deliberately. `fieldset`/`legend` captions, the same checkbox,
 * the same footer, the same 480px card from `components/ui/dialog`. Nothing here is a new
 * interaction: the only element this panel did not already have is a scrolling list of locales,
 * and that is a `<label>` per row inside an `overflow-y-auto` div, which is what the key drawer and
 * the column picker already do.
 *
 * THE COUNT IS THE WORK, NOT THE SELECTION. Ticking 300 keys and 52 locales is 15,600 cells only if
 * every one of them is empty; `estimateMachineTranslation` subtracts what is already translated,
 * through the same function the enqueue path uses. A dialog that counted ticks would promise a bill
 * for work that will not happen.
 *
 * THE SELECTION IS REMEMBERED FOR THE SESSION AND NOT BEYOND IT. Somebody translating one locale at
 * a time should not re-tick 51 boxes each time; a new session should start from "all targets",
 * because that is the common case and a remembered narrow selection is the kind of state that
 * silently skips a locale for weeks. Module scope is exactly that lifetime — it dies with the tab,
 * and it is deliberately not `localStorage`.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  isRtlLocale,
  resolveLocale,
  type MtModel,
  type MtProvider,
  type MtUsageByBucket,
} from '@locapush/shared';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Pill } from '@/components/ui/pill';
import { estimateMachineTranslation, type MtEstimate } from '@/lib/mt-estimate';
import type { KeyRecord } from '@/lib/keys';
import { TranslationRunPanel } from '@/routes/keys/TranslationRunPanel';
import type { RunPlan, TranslationRunView } from '@/routes/keys/use-translation-run';

const CAPTION_CLASS =
  'text-subtle-foreground mb-1.5 block text-[10.5px] font-semibold tracking-[.5px] uppercase';

function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
}

/**
 * How much to trust the figure, in the words of the engine that produced it.
 *
 * ONE HEDGE FOR ALL THREE ENGINES WAS THE BUG. "About four characters per token" was printed beside
 * a Google figure, which is a token model's caveat attached to a per-character bill — and the
 * number it was hedging was fourteen times too small because it had been priced with a token rate.
 */
function caveat(estimate: MtEstimate): string {
  if (estimate.billing === undefined) {
    return 'None of this project’s engines can take this work, so there is nothing to price.';
  }
  if (estimate.billing.kind === 'unpriced') return estimate.billing.why;
  if (estimate.billing.kind === 'characters') {
    return `The character count is exact and ${estimate.engine ?? 'this engine'} bills per character, so this figure is close to exact — it moves only with the free allowance below.`;
  }
  return `${estimate.engine ?? 'This engine'} bills per token, so the dollar figure is an estimate: it assumes about four characters per token, which runs high for Japanese and Chinese. The character count itself is exact.`;
}

/** The figure as it was agreed to, carried into the progress view unchanged. */
function planLabel(estimate: MtEstimate): string {
  const parts = [
    `${plural(estimate.cells.length, 'cell', 'cells')} across ${plural(estimate.keysAffected, 'key', 'keys')}`,
  ];
  if (estimate.engine !== undefined) parts.push(`via ${estimate.engine}`);
  if (estimate.estimatedCostUsd !== undefined) {
    parts.push(
      estimate.estimatedCostUsd === 0
        ? 'free'
        : `${estimate.billing?.kind === 'characters' ? '' : 'about '}$${estimate.estimatedCostUsd.toFixed(2)}`,
    );
  }
  return parts.join(' · ');
}

/**
 * The last selection, for this tab only.
 *
 * `null` means "never chosen in this session", which is what makes the default `all targets`
 * distinguishable from a deliberate empty selection.
 */
let rememberedSelection: string[] | null = null;

/** Exported so a test can start from a known state; nothing else may call it. */
export function resetRememberedTranslateSelection(): void {
  rememberedSelection = null;
}

export interface TranslateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The keys the request is about: the bulk bar's selection, or the drawer's one key. */
  keys: readonly KeyRecord[];
  sourceLocale: string;
  /** Every target locale of the project, in the project's own order. */
  targetLocales: readonly string[];
  /**
   * The target columns the grid is showing — the locales its status filter is counted over.
   *
   * Passed so the dialog can say when a column on screen is NOT ticked. The status chips roll up
   * over those columns only, so a run that skips one leaves every key still reading Empty there:
   * found 2026-11-04 behind "some translate and some do not", because the remembered selection
   * outlives the column picker and nothing said the two disagreed.
   */
  gridLocales?: readonly string[];
  chain: readonly MtProvider[];
  model: MtModel;
  /**
   * The project's `mtUsage` counters, for the free-allowance line.
   *
   * Passed whole and undefined when the project has none: a project whose worker has never run and
   * one that has spent nothing are the same document, and only one of them is safe to describe as
   * having a full allowance left.
   */
  usage?: MtUsageByBucket;
  /**
   * True when the request should also replace translations the source has outgrown.
   *
   * It arrives decided rather than as a checkbox: the Keys screen sets it from the outdated filter,
   * which is the gesture that already means "I am looking at stale translations". The dialog's job
   * is to SAY which it is, not to offer a fifth control.
   */
  includeOutdated: boolean;
  /**
   * The run this dialog is showing, or `null` while it is still a plan.
   *
   * Once set, the dialog stops being a question and becomes the run's progress view — the same
   * place the person pressed, so the answer to "did it work?" appears where they are looking.
   */
  run: TranslationRunView | null;
  /**
   * Called with exactly the cells the dialog counted and the figure it printed.
   *
   * THE DIALOG SENDS WHAT IT SHOWED. The cells are the frozen estimate's, not a list recomputed by
   * the screen at the press, so "Translate 300 cells" is 300 cells on the wire.
   */
  onConfirm: (plan: RunPlan) => void;
  onRetryFailed: () => void;
  onResendNotQueued: () => void;
  onShowFailed: () => void;
}

export function TranslateDialog({
  open,
  onOpenChange,
  keys,
  sourceLocale,
  targetLocales,
  gridLocales = [],
  chain,
  model,
  usage,
  includeOutdated,
  run,
  onConfirm,
  onRetryFailed,
  onResendNotQueued,
  onShowFailed,
}: TranslateDialogProps) {
  const [selected, setSelected] = useState<readonly string[]>(
    () => rememberedSelection ?? targetLocales,
  );
  const [query, setQuery] = useState('');

  /*
   * A locale the project has since dropped must not stay selected, and one it has since ADDED
   * should not be silently excluded by a memory from before it existed. Both are the same guard:
   * intersect what is remembered with what the project has, and fall back to all targets when the
   * intersection is empty — which is what happens on the first open of a session.
   */
  /*
   * THE KEYS AS THEY WERE WHEN THE DIALOG OPENED, held until it closes.
   *
   * Found 2026-11-04: the count and the price were recomputed from the live keys, so while a run
   * was landing — or while another run was — the figure the person was about to agree to kept
   * shrinking under their cursor. A quote is a snapshot; it is taken once, on open, and only the
   * locale ticks move it after that.
   */
  const liveKeys = useRef(keys);
  liveKeys.current = keys;
  const [frozenKeys, setFrozenKeys] = useState<readonly KeyRecord[]>(keys);

  useEffect(() => {
    if (!open) return;
    setFrozenKeys(liveKeys.current);
    setSelected((current) => {
      const allowed = current.filter((locale) => targetLocales.includes(locale));
      return allowed.length > 0 ? allowed : targetLocales;
    });
    setQuery('');
  }, [open, targetLocales]);

  const estimate = useMemo(
    () =>
      estimateMachineTranslation({
        keys: frozenKeys,
        sourceLocale,
        locales: selected,
        chain,
        model,
        includeOutdated,
        ...(usage === undefined ? {} : { usage }),
      }),
    [frozenKeys, sourceLocale, selected, chain, model, includeOutdated, usage],
  );

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === '') return targetLocales;
    return targetLocales.filter((code) => {
      const info = resolveLocale(code);
      return (
        code.toLowerCase().includes(needle) ||
        (info?.englishName.toLowerCase().includes(needle) ?? false) ||
        (info?.nativeName.toLowerCase().includes(needle) ?? false)
      );
    });
  }, [query, targetLocales]);

  const toggle = (code: string): void => {
    setSelected((current) =>
      current.includes(code) ? current.filter((entry) => entry !== code) : [...current, code],
    );
  };

  const confirm = (): void => {
    // Stored in the project's order rather than the click order, so a remembered selection reads
    // the same way the list does on the next open.
    const ordered = targetLocales.filter((code) => selected.includes(code));
    rememberedSelection = [...ordered];
    onConfirm({ cells: estimate.cells, label: planLabel(estimate) });
  };

  const nothingToDo = estimate.cells.length === 0;
  const unticked = gridLocales.filter(
    (code) => targetLocales.includes(code) && !selected.includes(code),
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Auto translate</DialogTitle>
        </DialogHeader>

        {run !== null ? (
          <TranslationRunPanel
            run={run}
            onRetryFailed={onRetryFailed}
            onResendNotQueued={onResendNotQueued}
            onShowFailed={onShowFailed}
            onClose={() => {
              onOpenChange(false);
            }}
          />
        ) : (
          <>
            <DialogBody>
              {/*
            WHAT WILL BE TOUCHED, said rather than inferred. `includeOutdated` is not a control here
            and the reader has no way to guess it from a locale list, so it is the first sentence.
          */}
              <p className="text-[12.5px] leading-relaxed">
                {includeOutdated ? (
                  <>
                    Fills empty translations <b className="font-semibold">and replaces</b> ones the
                    source has outgrown.
                  </>
                ) : (
                  <>
                    Fills <b className="font-semibold">empty translations only</b>. Existing
                    translations are left alone, including outdated ones.
                  </>
                )}{' '}
                Across {plural(frozenKeys.length, 'selected key', 'selected keys')}.
              </p>

              <fieldset>
                <div className="mb-1.5 flex items-baseline justify-between">
                  {/*
                THE CODES, WHEN THERE ARE FEW ENOUGH TO READ. The list shows seven rows of 52, so
                after picking three locales the selection is off screen and only a scroll confirms
                it. Floating the selected rows to the top was the other option and was refused: the
                list would reorder under the cursor on every click, which makes ticking four
                locales in a row an exercise in chasing them.
              */}
                  <legend className={`${CAPTION_CLASS} mb-0`}>
                    Target locales —{' '}
                    {selected.length > 0 && selected.length <= 6
                      ? `${targetLocales.filter((code) => selected.includes(code)).join(', ')} (${String(selected.length)} of ${String(targetLocales.length)})`
                      : `${plural(selected.length, 'selected', 'selected')} of ${String(targetLocales.length)}`}
                  </legend>
                  <span className="flex gap-2.5 text-[11.5px]">
                    <button
                      type="button"
                      onClick={() => {
                        setSelected(targetLocales);
                      }}
                      className="text-primary-ink cursor-pointer hover:underline"
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelected([]);
                      }}
                      className="cursor-pointer text-[#7a82b8] hover:underline"
                    >
                      Clear all
                    </button>
                  </span>
                </div>

                <Input
                  type="search"
                  value={query}
                  aria-label="Search locales"
                  placeholder="Search by name or code…"
                  autoComplete="off"
                  onChange={(event) => {
                    setQuery(event.target.value);
                  }}
                  className="mb-1.5"
                />

                {/* A scrolling list of checkboxes — the shape the column picker and the key drawer
                already use. 52 rows do not fit in a glance, and a fixed height is what keeps the
                dialog one size whatever the project targets. */}
                <div className="border-input max-h-[210px] overflow-y-auto rounded-md border">
                  {shown.length === 0 ? (
                    <p className="text-muted-foreground px-2.5 py-3 text-[12px]">
                      No target locale matches &ldquo;{query.trim()}&rdquo;.
                    </p>
                  ) : (
                    shown.map((code) => {
                      const info = resolveLocale(code);
                      const refusal = estimate.refusals.find((entry) => entry.locale === code);
                      return (
                        <label
                          key={code}
                          className="hover:bg-muted flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-[12.5px]"
                        >
                          <input
                            type="checkbox"
                            checked={selected.includes(code)}
                            aria-label={info?.englishName ?? code}
                            onChange={() => {
                              toggle(code);
                            }}
                            className="accent-primary focus-visible:ring-primary/40 size-[13px] focus-visible:ring-2"
                          />
                          <span className="font-mono text-[11px] font-medium text-[#3e3e45]">
                            {code}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-[#55555c]">
                            {info?.englishName ?? code}
                          </span>
                          {isRtlLocale(code) ? (
                            <Pill tone="rtl" className="px-1.5 py-0 text-[9.5px] tracking-[.4px]">
                              RTL
                            </Pill>
                          ) : null}
                          {/* NAMED BEFORE THE REQUEST, not reported after it. The chain's own reason,
                          on the row it is about. */}
                          {refusal === undefined ? null : (
                            <span
                              title={refusal.reason}
                              className="text-destructive shrink-0 text-[10.5px]"
                            >
                              cannot route
                            </span>
                          )}
                        </label>
                      );
                    })
                  )}
                </div>
                {unticked.length === 0 ? null : (
                  <p role="note" className="mt-1.5 text-[11.5px] text-[#8a6d3b]">
                    {unticked.join(', ')} {unticked.length === 1 ? 'is' : 'are'} shown in the grid
                    but not ticked here, so these keys keep their status in{' '}
                    {unticked.length === 1 ? 'that column' : 'those columns'}.
                  </p>
                )}
              </fieldset>

              {/* THE FIGURE. Cells are the work; characters are exact; the money is an estimate and
              says so in the same breath rather than in a tooltip. */}
              <div className="border-border-hairline bg-muted rounded-md border px-3 py-2.5">
                {nothingToDo ? (
                  <p className="text-muted-foreground text-[12px]">
                    Nothing to translate — every selected key already has a translation in every
                    selected locale.
                  </p>
                ) : (
                  <>
                    <p className="font-mono text-[15px] font-semibold">
                      {plural(estimate.cells.length, 'cell', 'cells')}
                      <span className="text-muted-foreground text-[12px] font-normal">
                        {' '}
                        across {plural(estimate.keysAffected, 'key', 'keys')}
                      </span>
                    </p>
                    <p className="text-muted-foreground mt-1 text-[11.5px]">
                      {estimate.characters.toLocaleString('en-US')} characters
                      {estimate.engine === undefined ? null : <> · via {estimate.engine}</>}
                      {estimate.estimatedCostUsd === undefined
                        ? null
                        : estimate.estimatedCostUsd === 0
                          ? ' · free'
                          : ` · ${estimate.billing?.kind === 'characters' ? '' : 'about '}$${estimate.estimatedCostUsd.toFixed(2)}`}
                      {estimate.outdatedCells === 0
                        ? ''
                        : ` · ${plural(estimate.outdatedCells, 'cell replaces an outdated translation', 'cells replace outdated translations')}`}
                    </p>

                    {/* THE CAVEAT IS THE BILLING MODEL'S, not one hedge for all three. A per-character
                    engine is billed on exactly the quantity counted exactly above; only a token
                    engine needs the four-characters-per-token guess. */}
                    <p className="text-faint mt-1 text-[11px] leading-relaxed">
                      {caveat(estimate)}
                    </p>

                    {estimate.billing?.kind !== 'characters' ? null : (
                      <p className="text-faint mt-1 text-[11px] leading-relaxed">
                        {estimate.freeCharactersRemaining === undefined ? (
                          <>
                            {estimate.engine} includes{' '}
                            {estimate.billing.freeCharactersPerMonth.toLocaleString('en-US')}{' '}
                            characters a month at no cost, so this job may well be free — but
                            nothing has been recorded against this month&rsquo;s allowance for{' '}
                            {estimate.engine} yet, and an allowance already spent elsewhere would
                            look the same from here. The figure above assumes none of it is left;
                            the billing console is the authority.
                          </>
                        ) : estimate.freeCharactersUsedByJob >= estimate.characters ? (
                          <>
                            Inside this month&rsquo;s free allowance:{' '}
                            {estimate.freeCharactersRemaining.toLocaleString('en-US')} of{' '}
                            {estimate.billing.freeCharactersPerMonth.toLocaleString('en-US')}{' '}
                            characters remain, and this job uses{' '}
                            {estimate.characters.toLocaleString('en-US')} of them.
                          </>
                        ) : (
                          <>
                            {estimate.freeCharactersRemaining.toLocaleString('en-US')} free
                            characters remain this month; this job uses them and{' '}
                            {(
                              estimate.characters - estimate.freeCharactersUsedByJob
                            ).toLocaleString('en-US')}{' '}
                            billable ones.
                          </>
                        )}
                      </p>
                    )}

                    {/* WHOSE NUMBER IT IS. The balance above is counted by this project as it makes
                    each call, and it is not the vendor's ledger: work done outside this project
                    never passes through the counter, vendors round and batch their own way, and the
                    month rolls over in their timezone rather than in UTC. Saying this is cheaper
                    than a support thread about why two figures disagree -- they are supposed to. */}
                    {estimate.billing?.kind !== 'characters' ||
                    estimate.freeCharactersRemaining === undefined ? null : (
                      <p className="text-faint mt-1 text-[11px] leading-relaxed">
                        That balance is our own record of what this project has sent, not{' '}
                        {estimate.engine}&rsquo;s. The two drift — calls made outside this project,
                        rounding, and a month that rolls over in the vendor&rsquo;s timezone — so
                        treat the billing console as the authority on what is owed.
                      </p>
                    )}
                  </>
                )}
              </div>

              {/* WHAT PRESSING IT DOES, in the two halves it really has. The request translates as much
              as the server can finish inside its own time budget and leaves the rest queued — no
              threshold is named here because this build has not measured cells per second, and a
              made-up cut-off would be a promise about a rate nobody timed. */}
              {nothingToDo ? null : (
                <p className="text-muted-foreground text-[11.5px] leading-relaxed">
                  Translation starts in this request rather than on a schedule. Whatever the server
                  cannot finish inside its time budget stays queued and is translated in the
                  background within five minutes.
                </p>
              )}

              {estimate.refusals.length === 0 ? null : (
                <p className="text-destructive text-[11.5px] leading-relaxed">
                  {plural(estimate.refusals.length, 'selected locale', 'selected locales')} cannot
                  be served by this project’s engines (
                  {estimate.refusals.map((entry) => entry.locale).join(', ')}):{' '}
                  {[...new Set(estimate.refusals.map((entry) => entry.reason))].join(' ')} Those{' '}
                  {plural(estimate.unroutableCells, 'cell', 'cells')} will be queued and marked as
                  needing attention.
                </p>
              )}
            </DialogBody>

            <DialogFooter>
              <div className="flex-1" />
              <button
                type="button"
                onClick={() => {
                  onOpenChange(false);
                }}
                className="border-input bg-card text-foreground hover:bg-accent cursor-pointer rounded-md border px-3.5 py-1.5 text-[12.5px] font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirm}
                disabled={nothingToDo}
                className="bg-primary text-primary-foreground hover:bg-primary-hover cursor-pointer rounded-md px-3.5 py-1.5 text-[12.5px] font-semibold disabled:opacity-50"
              >
                {`Translate ${plural(estimate.cells.length, 'cell', 'cells')}`}
              </button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
