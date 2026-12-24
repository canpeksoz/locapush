/**
 * The machine-translation dialog: what it counts, what it costs, and what it refuses.
 *
 * WHAT IT REPLACED. `⚡ Machine translate` translated into every target locale with no choice and
 * no figure — at 52 locales, a button whose consequence nobody could see. The tests below are
 * mostly about the NUMBER, because the number is the whole reason the dialog exists: a count of
 * ticks rather than of work would promise a bill for translations that will not happen.
 */

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MT_USAGE_DEFAULT_VARIANT, mtUsageBucketKey, type MtUsageByBucket } from '@locapush/shared';
import { TranslateDialog, resetRememberedTranslateSelection } from '@/routes/keys/TranslateDialog';
import type { KeyRecord } from '@/lib/keys';

const TARGETS = ['tr', 'de', 'ar', 'ja'];

/** One key, with the statuses the estimate reads. */
function key(id: string, source: string, status: Record<string, string>): KeyRecord {
  return {
    id,
    name: id,
    namespace: id.split('.')[0] ?? '',
    description: '',
    tags: [],
    type: 'text',
    placeholders: [],
    translations: { en: source },
    status: { en: 'source', ...status },
    dirty: false,
    updatedBy: 'uid',
    sourceUpdatedAt: { seconds: 0, nanoseconds: 0 },
    updatedAt: { seconds: 0, nanoseconds: 0 },
  } as unknown as KeyRecord;
}

/** Twenty characters of source, so the character arithmetic is checkable by hand. */
const SOURCE = 'abcdefghij' + 'klmnopqrst';

function renderDialog(overrides: Partial<React.ComponentProps<typeof TranslateDialog>> = {}) {
  const onConfirm = vi.fn();
  render(
    <TranslateDialog
      open
      onOpenChange={() => {}}
      keys={[
        // tr is already translated; de, ar and ja are holes.
        key('app.a', SOURCE, { tr: 'reviewed', de: 'empty', ar: 'empty', ja: 'empty' }),
        key('app.b', SOURCE, { tr: 'empty', de: 'empty', ar: 'empty', ja: 'empty' }),
      ]}
      sourceLocale="en"
      targetLocales={TARGETS}
      chain={['claude']}
      model="claude-sonnet-5"
      includeOutdated={false}
      run={null}
      onConfirm={onConfirm}
      onRetryFailed={() => {}}
      onResendNotQueued={() => {}}
      onShowFailed={() => {}}
      {...overrides}
    />,
  );
  return { onConfirm };
}

beforeEach(() => {
  resetRememberedTranslateSelection();
});

describe('the count is the work, not the selection', () => {
  it('subtracts cells that already hold a translation', async () => {
    renderDialog();

    // Two keys x four locales is eight ticks; `app.a` already has Turkish, so seven cells.
    expect(await screen.findByText(/^7 cells/)).toBeInTheDocument();
    expect(screen.getByText(/across 2 keys/)).toBeInTheDocument();
    // The button says the work too, so the number cannot differ between the body and the press.
    expect(screen.getByRole('button', { name: 'Translate 7 cells' })).toBeInTheDocument();
  });

  it('counts characters exactly, once per cell', () => {
    renderDialog();
    // 7 cells x 20 characters. Exact, not sampled: the source string is sent once per locale.
    expect(screen.getByText(/140 characters/)).toBeInTheDocument();
  });

  it('follows the locale selection, and says nothing to do when it empties', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderDialog();

    await user.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(
      screen.getByText(/Nothing to translate — every selected key already has a translation/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Translate/ })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Select all' }));
    expect(screen.getByText(/^7 cells/)).toBeInTheDocument();
  });

  it('drops a locale from the count when it is unticked', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderDialog();

    // German is a hole on both keys, so unticking it removes exactly two cells.
    await user.click(screen.getByRole('checkbox', { name: 'German' }));
    expect(screen.getByText(/^5 cells/)).toBeInTheDocument();
  });
});

describe('what it says before the request', () => {
  it('states which cells are affected rather than leaving it to be inferred', () => {
    // Two renders in one test would leave two dialogs mounted and make every query ambiguous, so
    // each mode is asserted in its own render and the first is unmounted between them.
    const first = render(
      <TranslateDialog
        open
        onOpenChange={() => {}}
        keys={[key('app.a', SOURCE, { tr: 'empty' })]}
        sourceLocale="en"
        targetLocales={['tr']}
        chain={['claude']}
        model="claude-sonnet-5"
        includeOutdated={false}
        run={null}
        onConfirm={() => {}}
        onRetryFailed={() => {}}
        onResendNotQueued={() => {}}
        onShowFailed={() => {}}
      />,
    );
    expect(screen.getByText(/^Fills/)).toHaveTextContent('empty translations only');
    first.unmount();

    render(
      <TranslateDialog
        open
        onOpenChange={() => {}}
        keys={[key('app.a', SOURCE, { tr: 'empty' })]}
        sourceLocale="en"
        targetLocales={['tr']}
        chain={['claude']}
        model="claude-sonnet-5"
        includeOutdated
        run={null}
        onConfirm={() => {}}
        onRetryFailed={() => {}}
        onResendNotQueued={() => {}}
        onShowFailed={() => {}}
      />,
    );
    expect(screen.getByText(/^Fills/)).toHaveTextContent('and replaces');
  });

  it('names a locale the chain cannot serve, with the reason, before the press', async () => {
    resetRememberedTranslateSelection();
    // A chain of character engines cannot produce a plural in any locale.
    render(
      <TranslateDialog
        open
        onOpenChange={() => {}}
        keys={[
          {
            ...key('app.p', SOURCE, { tr: 'empty' }),
            type: 'plural',
          } as unknown as KeyRecord,
        ]}
        sourceLocale="en"
        targetLocales={['tr']}
        chain={['google', 'deepl']}
        model="claude-sonnet-5"
        includeOutdated={false}
        run={null}
        onConfirm={() => {}}
        onRetryFailed={() => {}}
        onResendNotQueued={() => {}}
        onShowFailed={() => {}}
      />,
    );

    // On the row itself...
    const row = screen.getByRole('checkbox', { name: 'Turkish' }).closest('label');
    expect(within(row as HTMLElement).getByText('cannot route')).toBeInTheDocument();
    // ...and as a sentence with the chain's own reason, not the word "unsupported".
    expect(
      await screen.findByText(/cannot be served by this project’s engines/),
    ).toBeInTheDocument();
  });

  it('hedges a TOKEN engine’s figure, and says the characters are exact either way', () => {
    // The chain here is `claude`, which bills per token, so the four-characters-per-token guess is
    // load-bearing and the sentence says so.
    renderDialog();
    const line = screen.getByText(/bills per token/);
    expect(line).toHaveTextContent('about four characters per token');
    expect(line).toHaveTextContent('The character count itself is exact');
    // And it is a figure, not a blank: silently spending is what this dialog exists to stop.
    expect(screen.getByText(/about \$\d/)).toBeInTheDocument();
  });
});

describe('the figure is priced against the engine that will run', () => {
  /**
   * THE BUG THIS REPLACED, and it was not a rounding error. `mt-pricing.ts` knew Claude models
   * only — `docs/mt-providers.md` had recorded that and the note was never closed when Google
   * became the head of the default chain — so 36,440 characters of Google work were priced at
   * Claude's token rates and printed as about $0.05. At Google's per-character rate the same job is
   * about $0.73: fourteen times larger, in the direction that makes a bill look safe.
   */
  function googleDialog(overrides: Record<string, unknown> = {}) {
    render(
      <TranslateDialog
        open
        onOpenChange={() => {}}
        // 50,000 characters, so the arithmetic below is checkable by hand.
        keys={[key('app.a', 'x'.repeat(50_000), { tr: 'empty' })]}
        sourceLocale="en"
        targetLocales={['tr']}
        chain={['google', 'deepl', 'claude']}
        model="claude-sonnet-5"
        includeOutdated={false}
        run={null}
        onConfirm={() => {}}
        onRetryFailed={() => {}}
        onResendNotQueued={() => {}}
        onShowFailed={() => {}}
        {...overrides}
      />,
    );
  }

  it('names the engine, so the reader can see which one is doing the work', () => {
    googleDialog();
    expect(screen.getByText(/via google/)).toBeInTheDocument();
  });

  it('prices a character engine per character, not per token', () => {
    googleDialog();
    // 50,000 characters at $20 per million = $1.00, with no allowance recorded.
    expect(screen.getByText(/\$1\.00/)).toBeInTheDocument();
    // At Claude's token rates the same job would be about $0.07. The old figure is not on screen.
    expect(screen.queryByText(/\$0\.07/)).toBeNull();
  });

  it('says the figure is close to exact, and drops the token hedge entirely', () => {
    googleDialog();
    const line = screen.getByText(/bills per character/);
    expect(line).toHaveTextContent('close to exact');
    // The hedge that was wrongly attached to a per-character bill must not appear at all.
    expect(screen.queryByText(/four characters per token/)).toBeNull();
  });

  it('follows the chain: drop google and the pricing model changes with it', () => {
    // THE CONTROL. A dialog that always priced per character would pass every assertion above.
    googleDialog({ chain: ['claude'] });
    expect(screen.getByText(/via claude/)).toBeInTheDocument();
    expect(screen.getByText(/bills per token/)).toBeInTheDocument();
  });

  it('refuses to invent a figure for an engine whose rate is not verified', () => {
    // DeepL's price depends on whether the key is Free or Pro, so there is no single right number
    // and the dialog prints the reason instead of a plausible one.
    googleDialog({ chain: ['deepl'] });
    expect(screen.getByText(/no verified rate for it/)).toBeInTheDocument();
    expect(screen.queryByText(/\$\d/)).toBeNull();
  });

  it('says the allowance is unknown when nothing has been recorded for this engine', () => {
    // NOT "500,000 remain". A project that spent the allowance before this counter existed, or from
    // another project on the same vendor account, is indistinguishable from here — so the dialog
    // says it has no record rather than promising a balance it cannot see.
    googleDialog();
    expect(screen.getByText(/nothing has been recorded against/)).toBeInTheDocument();
    expect(screen.getByText(/500,000 characters a month at no cost/)).toBeInTheDocument();
    expect(screen.queryByText(/our own record/)).toBeNull();
  });

  /**
   * THE ALLOWANCE, SUBTRACTED FROM WHAT WE RECORDED SENDING.
   *
   * The bucket key is built with the shipped `mtUsageBucketKey` rather than spelled out, because
   * the dialog reads the current month from the clock; the month and provider segments themselves
   * are pinned against fixed dates in `packages/shared/test/mt-usage.test.ts`.
   */
  function googleUsage(charactersSent: number): MtUsageByBucket {
    return {
      [mtUsageBucketKey(new Date(), 'google', MT_USAGE_DEFAULT_VARIANT)]: {
        inputTokens: 0,
        outputTokens: 0,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        cells: 10,
        charactersSent,
      },
    };
  }

  it('subtracts what this project has already sent, and charges nothing inside the allowance', () => {
    // 450,000 sent leaves 50,000, which is exactly this job. It costs nothing.
    googleDialog({ usage: googleUsage(450_000) });
    expect(screen.getByText(/50,000 of 500,000 characters/)).toBeInTheDocument();
    expect(screen.getByText(/· free/)).toBeInTheDocument();
  });

  it('charges the full rate once the allowance is gone', () => {
    // 500,000 sent leaves none, so all 50,000 characters are billable: $20 per million → $1.00.
    googleDialog({ usage: googleUsage(500_000) });
    expect(screen.getByText(/\$1\.00/)).toBeInTheDocument();
  });

  it('reads the provider segment: a Claude bucket is not a Google balance', () => {
    // THE SEGMENT THIS MONTH ADDED, tested through the dialog. Under the old two-part key a Claude
    // model's bucket and a per-character engine's shared a namespace, and this would have reported
    // a balance made of tokens.
    googleDialog({
      usage: {
        [mtUsageBucketKey(new Date(), 'claude', 'claude-sonnet-5')]: {
          inputTokens: 400_000,
          outputTokens: 100_000,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
          cells: 40,
          charactersSent: 0,
        },
      },
    });
    expect(screen.getByText(/nothing has been recorded against/)).toBeInTheDocument();
  });

  it('says whose count the balance is, and names the billing console as the authority', () => {
    // The two figures drift by construction. A screen that shows a balance without saying whose it
    // is invites the reader to reconcile two numbers that were never meant to agree.
    googleDialog({ usage: googleUsage(450_000) });
    const provenance = screen.getByText(/our own record/);
    expect(provenance).toHaveTextContent(/not google/i);
    expect(provenance).toHaveTextContent(/billing console as the authority/);
  });
});

describe('what pressing it does', () => {
  it('says the work starts now and that a remainder stays queued', () => {
    // BOTH HALVES. The callable drains what fits inside a 300-second budget and leaves the rest to
    // the scheduled worker, so a dialog that promised only the first half would describe a finished
    // job, and one that promised only the second would describe the five-minute wait this replaced.
    renderDialog();
    const said = screen.getByText(/Translation starts in this request/);
    expect(said).toHaveTextContent(/rather than on a schedule/);
    expect(said).toHaveTextContent(/stays queued/);
    expect(said).toHaveTextContent(/within five minutes/);
  });

  it('promises nothing when there is nothing to do', () => {
    renderDialog({
      keys: [
        key('app.a', SOURCE, { tr: 'reviewed', de: 'reviewed', ar: 'reviewed', ja: 'reviewed' }),
      ],
    });
    expect(screen.queryByText(/Translation starts in this request/)).toBeNull();
  });
});

describe('the selection', () => {
  it('searches by name and by code without changing what is selected', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderDialog();

    await user.type(screen.getByRole('searchbox', { name: 'Search locales' }), 'german');
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    // Filtering is not unselecting: the count is still the whole selection.
    expect(screen.getByText(/^7 cells/)).toBeInTheDocument();
  });

  it('is remembered for the session, and confirms in the project’s order', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const { onConfirm } = renderDialog();

    await user.click(screen.getByRole('button', { name: 'Clear all' }));
    // Clicked out of order on purpose; the confirmed list must not be click order.
    await user.click(screen.getByRole('checkbox', { name: 'Japanese' }));
    await user.click(screen.getByRole('checkbox', { name: 'German' }));
    await user.click(screen.getByRole('button', { name: /^Translate/ }));

    // The plan carries the CELLS, in the project's locale order: what the dialog counted is what
    // is sent, and the click order never leaks into it.
    const plan = (onConfirm.mock.calls[0] as [{ cells: { locale: string }[]; label: string }])[0];
    expect([...new Set(plan.cells.map((cell) => cell.locale))]).toEqual(['de', 'ja']);
    expect(plan.label).toMatch(/cells? across/);

    // A second dialog in the same session opens on that selection rather than on all targets —
    // and names the codes, because two of 52 rows is a selection nobody can see without scrolling.
    renderDialog();
    expect(screen.getAllByText(/de, ja \(2 of 4\)/).length).toBeGreaterThan(0);
  });

  it('starts from every target in a fresh session', () => {
    renderDialog();
    expect(screen.getByText(/tr, de, ar, ja \(4 of 4\)/)).toBeInTheDocument();
  });

  it('falls back to a count once the selection is too long to read', () => {
    // Six codes fit in the caption; seven do not, and a caption that wrapped to three lines would
    // push the list itself off the card.
    const many = ['tr', 'de', 'ar', 'ja', 'fr', 'es', 'it'];
    render(
      <TranslateDialog
        open
        onOpenChange={() => {}}
        keys={[key('app.a', SOURCE, Object.fromEntries(many.map((c) => [c, 'empty'])))]}
        sourceLocale="en"
        targetLocales={many}
        chain={['claude']}
        model="claude-sonnet-5"
        includeOutdated={false}
        run={null}
        onConfirm={() => {}}
        onRetryFailed={() => {}}
        onResendNotQueued={() => {}}
        onShowFailed={() => {}}
      />,
    );
    expect(screen.getByText(/7 selected of 7/)).toBeInTheDocument();
  });
});
