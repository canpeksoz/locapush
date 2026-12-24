/**
 * The "N of M locales" figure on every unpublished-change row.
 *
 * WHAT THIS ROW CLAIMS, and why it needs its own suite. It is the only number on
 * the Publish screen that predicts what the publish will WRITE: how many of the
 * project's target locales this key will actually carry a string in once the
 * bundle is built. Every other number on the screen counts something the panel
 * already holds -- dirty keys, coverage buckets, release versions -- and would
 * be wrong only if the panel misread its own documents. This one is a promise
 * about a Cloud Function's output, so it is right only while it asks the
 * function's own rule.
 *
 * It was not asking it. The row counted the key's `status` map through
 * `statusCounts` and never looked at `translations`, while the publisher's
 * `shipsString` requires a non-blank string as well; and it counted over the
 * KEY's locales while printing the PROJECT's locale count as the denominator.
 * Measured 2026-09-15 against all 428 key documents of the live project, the two
 * rules agreed on every key -- 417 count 1 and ship 1, nine count 0 and ship 0,
 * two count 51 and ship 51 -- so no number on screen was ever wrong. These cases
 * are the shapes that would have made one wrong, and there was no test that
 * could tell the two rules apart.
 *
 * Driven through the real screen rather than the component, because the call
 * site is half of what went wrong: the denominator came from a different array
 * than the numerator, and only the screen passes both.
 */

// FIRST, and it has to be: `./harness` holds the `vi.mock` calls.
import { renderPublishScreen, type KeyFixture } from './harness';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

/** The project fixture's targets: `en` is the source and is not among them. */
const TARGETS = 3;

/** The locale sentence on one key's row, found by the key name beside it. */
async function localeLine(keyName: string): Promise<string> {
  const row = (await screen.findByText(keyName)).closest('li');
  if (row === null) throw new Error(`No row for ${keyName}`);
  const line = row.textContent?.match(/\d+ of \d+ locales/);
  if (line === null || line === undefined) throw new Error(`No locale line on ${keyName}'s row`);
  return line[0];
}

/** One dirty key, so the screen lists it, with whatever cells the case is about. */
function only(fixture: Omit<KeyFixture, 'dirty'>): KeyFixture[] {
  return [{ ...fixture, dirty: true }];
}

describe('how many locales a waiting key will ship into', () => {
  it('counts the locales that will carry a string, against the project’s locale count', async () => {
    renderPublishScreen({
      keys: only({
        name: 'app.home.title',
        // Two shipping targets out of the project's three: `de` is `empty`, which
        // is the one status a bundle omits.
        status: { tr: 'reviewed', ar: 'machine', de: 'empty' },
      }),
    });

    expect(await localeLine('app.home.title')).toBe(`2 of ${TARGETS} locales`);
  });

  it('does not count a `reviewed` status sitting over a blank string', async () => {
    renderPublishScreen({
      keys: only({
        name: 'app.paywall.cta',
        status: { tr: 'reviewed', ar: 'empty', de: 'empty' },
        // The malformed document `shipsString` exists to refuse: an app handed
        // `''` draws a blank box, so the publisher omits the key and the locale
        // falls back to English. A row reading 1 here would promise a string
        // that no locale file will contain.
        translations: { tr: '' },
      }),
    });

    expect(await localeLine('app.paywall.cta')).toBe(`0 of ${TARGETS} locales`);
  });

  it('does not count a `source` status found on a target locale', async () => {
    renderPublishScreen({
      keys: only({
        name: 'app.stats.rate',
        // Malformed in the same direction, and read as absent by `rollup.ts`,
        // `coverage.ts` and the publisher alike: `tr` is not the source locale.
        status: { tr: 'source', ar: 'reviewed', de: 'empty' },
      }),
    });

    expect(await localeLine('app.stats.rate')).toBe(`1 of ${TARGETS} locales`);
  });

  it('does not count a locale the key carries but the project no longer lists', async () => {
    renderPublishScreen({
      keys: only({
        name: 'common.save',
        // `fr` is a locale removed from the project with the cell left behind on
        // the key. The publish iterates the PROJECT's locales, so `fr` gets no
        // file; counting it here would print a numerator drawn from one set
        // above a denominator drawn from another.
        status: { tr: 'reviewed', ar: 'empty', de: 'empty', fr: 'reviewed' },
      }),
    });

    expect(await localeLine('common.save')).toBe(`1 of ${TARGETS} locales`);
  });

  it('counts a locale the project lists and the key has never grown as a hole', async () => {
    renderPublishScreen({
      project: { locales: ['tr', 'ar', 'de'] },
      keys: only({ name: 'app.home.subtitle', status: { tr: 'reviewed' } }),
    });

    // `ar` and `de` are absent from the key's map entirely, which is the same
    // outcome as `empty`: no entry in the locale file, so the app falls back.
    expect(await localeLine('app.home.subtitle')).toBe(`1 of ${TARGETS} locales`);
  });
});
