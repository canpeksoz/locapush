import { useState } from 'react';
import { cn } from '@/lib/utils';

/**
 * The bulk bar of `1b` and `2c`, between the toolbar and the grid.
 *
 * It is contextual, and the one thing that changes is the translation action:
 * with the outdated filter on, the selection is by definition translations the
 * source has outgrown, so the design replaces `⚡ Machine translate` with
 * `⟳ Re-run machine translation` — see `docs/design-conflict-report.md` B9. The
 * two are the same call with `includeOutdated` flipped, so the label is not
 * decoration: it says which cells are about to be queued.
 *
 * The bar knows nothing about Firestore or callables. Every action is a
 * callback, and the two counters it renders (`plannedCells`, `count`) are
 * computed by the screen from the rows it is already showing — which is what
 * lets the same bar narrate a local batch write and a server-side enqueue.
 */
export function BulkBar({
  count,
  outdatedFilterActive,
  pending,
  translating,
  outcome,
  failure,
  plannedCells,
  unroutableCells,
  unroutableReasons,
  chainLabel,
  blocked,
  onTranslate,
  onMarkReviewed,
  onAddTag,
  onDelete,
  onClear,
}: {
  count: number;
  /** True while the status filter is `outdated`; it swaps the translation action. */
  outdatedFilterActive: boolean;
  pending: boolean;
  /** True while the enqueue callable is in flight; it is a separate call from the writes. */
  translating: boolean;
  /** What the last bulk action did, in the design's units. */
  outcome: string | null;
  /**
   * Why the last bulk action failed, as a whole sentence.
   *
   * A sentence rather than an `Error`, because the two actions fail in
   * different vocabularies: a Firestore write failing is a write failing, while
   * a refused callable has a code that decides what the user should DO about it
   * (`describeEnqueueFailure` in `lib/mt.ts`). A bar that prefixed both with the
   * same "that bulk action failed" would bury the actionable half.
   */
  failure: string | null;
  /** How many cells this selection would queue; it decides whether translating is possible at all. */
  plannedCells: number;
  /**
   * How many of `plannedCells` the chosen chain cannot take.
   *
   * STATED BEFORE THE PRESS, not reported after it — the product owner's first
   * ruling of 2026-09-11. An override is a chain of exactly one engine with no
   * fallback ("explicit means explicit"), so the cells it cannot serve are cells
   * nothing will translate; the answer to that is not to route around the
   * override silently, it is to say how many there are while the user can still
   * change their mind.
   *
   * It is a PREDICTION and the wording says so. The panel can compute the key
   * type half of routing exactly — `chainKeyTypeCapability`, the same function
   * every provider's `capabilities` begins with — and cannot see credentials or
   * an engine's locale catalogue at all, so the real figure can only be larger.
   */
  unroutableCells: number;
  /** Why, in the capability rule's own words; one line per distinct reason. */
  unroutableReasons: readonly string[];
  /** The chain these cells would be offered to, e.g. `google > deepl > claude`. */
  chainLabel: string;
  /**
   * Why machine translation is refused for this project entirely, or `null`.
   *
   * Today there is one: the project document still carries the removed
   * `mtProvider` field, which the worker refuses to interpret
   * (`legacyMtProviderFault`). The button is disabled rather than left to fail
   * later, because the enqueue itself would SUCCEED — the callable writes the
   * queue and answers "queued 34 cells" — and the worker would then refuse the
   * project. Cells that nothing will ever drain, reported as queued, is exactly
   * the failure this panel has shipped before.
   */
  blocked: string | null;
  onTranslate: () => void;
  onMarkReviewed: () => void;
  /** Called with the trimmed tag; the bar has already refused an empty one. */
  onAddTag: (tag: string) => void;
  onDelete: () => void;
  onClear: () => void;
}) {
  /**
   * The tag being typed, or null when the action is showing as a button.
   *
   * The ONE piece of state this bar owns, and it is here rather than in the
   * screen for the same reason the bar knows nothing about Firestore: a
   * half-typed word is not a fact about the selection, it is the shape of this
   * control. It resets itself on apply, so a second tag starts from empty.
   */
  const [tagDraft, setTagDraft] = useState<string | null>(null);

  const applyTag = () => {
    const tag = (tagDraft ?? '').trim();
    // An empty tag is not an error to report, it is nothing to do: the write
    // would plan zero keys and the bar would announce "tagged 0 keys" for a
    // press that asked for nothing.
    if (tag === '') {
      setTagDraft(null);
      return;
    }
    onAddTag(tag);
    setTagDraft(null);
  };

  return (
    <div
      role="region"
      aria-label="Bulk actions"
      className="border-primary-tint-strong bg-primary-tint border-b"
    >
      <div className="flex flex-wrap items-center gap-2.5 px-4 py-1.5 text-[12.5px]">
        <span className="text-primary-ink font-semibold">
          {count.toLocaleString('en-US')} selected
        </span>
        <span aria-hidden="true" className="text-[#c3c8e8]">
          |
        </span>

        {/*
          LIVE SINCE M3, and the route it takes is the reason it took this long.
          The panel still may not write the queue — firestore.rules denies every
          client write to `mtQueue`, measured: a member's create comes back
          `403 false for 'create'` — so this button calls the deployed
          `enqueueMachineTranslation` callable with the cell list
          `planMachineTranslation` computed, and the server writes the documents.

          It is disabled only when there is genuinely nothing to send. An empty
          `cells` array is `invalid-argument` at the callable
          (`parseEnqueuePayload` refuses it), so a button that fired on a
          selection needing nothing would turn "nothing to do" into an error
          message.
        */}
        <BarAction
          onClick={onTranslate}
          disabled={plannedCells === 0 || translating || blocked !== null}
          title={
            blocked ??
            (plannedCells === 0
              ? 'Nothing to translate — every selected key already holds a translation in every locale.'
              : `Queues ${plannedCells.toLocaleString('en-US')} ${plannedCells === 1 ? 'translation' : 'translations'} on the server. They are translated in the background, usually within a minute.`)
          }
        >
          {outdatedFilterActive ? '⟳ Re-run auto translation' : '⚡ Auto translate'}
        </BarAction>
        <BarAction onClick={onMarkReviewed} disabled={pending}>
          ✓ Mark reviewed
        </BarAction>

        {/*
          TAGGING IS THE ONE BULK ACTION THAT NEEDS A WORD FROM THE USER, so the
          action turns into its own input rather than opening a dialog: the
          selection is the subject and a modal over it would hide what is about
          to be tagged. The input is the drawer's, in the bar's own row — the
          same `+ tag` gesture, so the two places tags are typed behave alike.

          It does not publish anything, and nothing here says it will. Tags are
          absent from the bundle, so a tagged key is not an unpublished change.
        */}
        {tagDraft === null ? (
          <BarAction
            onClick={() => {
              setTagDraft('');
            }}
            disabled={pending}
            title="Adds one tag to every selected key. Tags are not published — they organise the keys in this panel."
          >
            ⌗ Add tag
          </BarAction>
        ) : (
          <span className="flex items-center gap-1.5">
            <input
              autoFocus
              type="text"
              value={tagDraft}
              aria-label="Tag to add"
              placeholder="tag name"
              onChange={(event) => {
                setTagDraft(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  applyTag();
                  return;
                }
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setTagDraft(null);
                }
              }}
              className="border-input bg-card focus-visible:border-primary w-28 rounded-full border px-2.5 py-px text-[11.5px] outline-none"
            />
            <BarAction onClick={applyTag} disabled={pending || tagDraft.trim() === ''}>
              Apply
            </BarAction>
          </span>
        )}
        <BarAction onClick={onDelete} disabled={pending} tone="danger">
          Delete
        </BarAction>

        <div className="flex-1" />
        <button
          type="button"
          onClick={onClear}
          className="cursor-pointer text-[11.5px] text-[#7a82b8] hover:underline"
        >
          Clear selection
        </button>
      </div>

      {/*
        WHAT THIS SELECTION CANNOT DO, said before the button is pressed.

        Drawn, not only in a `title`: a tooltip is not something a user reads
        before deciding, and the ruling was that the count must not be silent. It
        sits above the outcome line so the order on screen is the order in time —
        what will happen, then what happened.
      */}
      {blocked !== null ? (
        <p role="alert" className="text-destructive px-4 pb-1.5 text-[11.5px]">
          {blocked}
        </p>
      ) : unroutableCells > 0 ? (
        <p className="px-4 pb-1.5 text-[11.5px] text-[#8a6d3b]">
          {unroutableCells.toLocaleString('en-US')} of {plannedCells.toLocaleString('en-US')}{' '}
          {unroutableCells === 1 ? 'cell cannot' : 'cells cannot'} be translated by {chainLabel}
          {': '}
          {unroutableReasons.join(' ')} {unroutableCells === 1 ? 'It' : 'They'} will be queued and
          marked as needing attention; add an engine that can do it in Settings and re-run.
        </p>
      ) : null}

      {/* Announced rather than only drawn: an enqueue has no visible effect on
          the grid at all — the queue is unreadable by clients and the translated
          strings arrive minutes later — so this line is the only evidence the
          call happened. */}
      <p
        aria-live="polite"
        className={cn(
          'px-4 text-[11.5px]',
          failure === null ? 'text-primary-ink' : 'text-destructive',
          outcome === null && failure === null ? 'sr-only' : 'pb-1.5',
        )}
        {...(failure === null ? {} : { role: 'alert' })}
      >
        {failure ?? outcome}
      </p>
    </div>
  );
}

function BarAction({
  onClick,
  disabled,
  title,
  tone = 'primary',
  children,
}: {
  onClick?: () => void;
  disabled: boolean;
  /** Why an action is unavailable, when it is. */
  title?: string;
  tone?: 'primary' | 'danger';
  children: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={cn(
        'cursor-pointer font-medium whitespace-nowrap disabled:opacity-50',
        tone === 'danger'
          ? 'text-destructive bg-destructive-tint rounded-[5px] px-2 py-px'
          : 'text-primary-ink',
      )}
    >
      {children}
    </button>
  );
}
