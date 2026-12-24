// FIRST — see the note in `publish-screen.test.tsx`.
import { callable, renderPublishScreen, type KeyFixture } from './harness';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { callableErrorCode } from '@/lib/callables';
import { describeCallableError, landingCheckApplies } from '@/routes/publish/publish-callables';

/**
 * Every way the two callables can refuse, rendered as something a person can act
 * on.
 *
 * The codes are not invented here: they are exactly `PublishErrorCode` in
 * `functions/src/publish/errors.ts` — the subset of `FunctionsErrorCode` this
 * lane can raise — plus the two the transport itself produces. Each case below
 * names the call site in `functions/` that raises it, so a code that stops being
 * reachable, or a new one that starts, shows up here as a test with no
 * counterpart rather than as a silent fallthrough to "something went wrong".
 */

const KEYS: KeyFixture[] = [
  { name: 'app.home.title', dirty: true, status: { tr: 'reviewed', ar: 'machine', de: 'empty' } },
];
const RELEASES = [{ version: 14, publishedAt: new Date('2026-09-02T09:00:00Z') }];

/** A `FunctionsError` as the client builds one: the code carries the product prefix. */
function functionsError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code: `functions/${code}` });
}

describe('callableErrorCode', () => {
  it('strips the product prefix the Functions client adds', () => {
    expect(callableErrorCode(functionsError('permission-denied', 'x'))).toBe('permission-denied');
  });

  it('answers undefined for anything that is not a callable refusal', () => {
    // A `TypeError` from a broken bundle, an aborted fetch, `null`: none of
    // these is a decision the server took, and treating one as such would print
    // a sentence telling the user to ask for access.
    expect(callableErrorCode(new TypeError('fetch failed'))).toBeUndefined();
    expect(callableErrorCode({ code: 'auth/invalid-user' })).toBeUndefined();
    expect(callableErrorCode(null)).toBeUndefined();
  });
});

describe('describeCallableError', () => {
  it('keeps the server sentence and adds what to do — permission-denied', () => {
    // `membership.ts`: "You are not a member of this project."
    const text = describeCallableError(
      functionsError('permission-denied', 'You are not a member of this project.'),
      'publish',
    );
    expect(text).toContain('You are not a member of this project.');
    expect(text).toContain('Nothing was published.');
    expect(text).toContain('ask an admin of the project to add you');
  });

  it('names the region as the other reading of not-found', () => {
    // `publish.ts` raises it for a missing project — but the client also maps a
    // bare HTTP 404 onto it, which is what a wrong region looks like.
    const text = describeCallableError(
      functionsError('not-found', 'There is no release document for v11.'),
      'rollback',
    );
    expect(text).toContain('There is no release document for v11.');
    expect(text).toContain('Nothing was rolled back.');
    expect(text).toContain('FUNCTIONS_REGION');
  });

  it('passes a failed-precondition straight through, because it already says what to do', () => {
    // `rollback.ts`, the "not older than the published version" refusal.
    expect(
      describeCallableError(
        functionsError('failed-precondition', 'v14 is not older than the published version, v14.'),
        'rollback',
      ),
    ).toBe('v14 is not older than the published version, v14. Nothing was rolled back.');
  });

  it('tells a signed-out user to sign in, and does not mention membership', () => {
    const text = describeCallableError(
      functionsError('unauthenticated', 'Sign in to publish.'),
      'publish',
    );
    expect(text).toContain('You are signed out');
    expect(text).toContain('Sign in again');
    expect(text).not.toContain('member');
  });

  it('reports an invalid argument without inventing advice', () => {
    expect(
      describeCallableError(
        functionsError('invalid-argument', 'A release note must be under 1,000 characters.'),
        'publish',
      ),
    ).toBe('A release note must be under 1,000 characters. Nothing was published.');
  });

  it('asks for a retry on aborted', () => {
    const text = describeCallableError(
      functionsError('aborted', 'The write was contended.'),
      'publish',
    );
    expect(text).toContain('Press Publish again.');
  });

  it('never claims nothing happened when the outcome is unknown', () => {
    // THE CASE THAT MATTERS MOST. `callables.ts` maps every unexpected throw to
    // `internal` with a message that says nothing, and a publish that died can
    // have got as far as step 2 — at which point the release IS live. Telling
    // someone "nothing was published, press it again" would land a second copy
    // of the same content under a new version.
    //
    // It no longer tells them to go and look either: the sentence shrank to the CAUSE on
    // 2026-09-15, and `landingCheckApplies` sends these codes to the bundle URL for the OUTCOME.
    for (const code of ['internal', 'unknown', 'data-loss']) {
      const error = functionsError(code, 'The release could not be completed.');
      const text = describeCallableError(error, 'publish');
      expect(text).toContain('could not be completed');
      expect(text).not.toContain('Nothing was published');
      expect(text).not.toContain('reload this screen');
      expect(landingCheckApplies(error)).toBe(true);
    }
  });

  it('says the same about a timeout, which the raised client budget makes meaningful', () => {
    const error = functionsError('deadline-exceeded', 'deadline-exceeded');
    expect(describeCallableError(error, 'publish')).toContain('ran out of time on the server');
    expect(landingCheckApplies(error)).toBe(true);
  });

  it('does not tell a user to ask for access when the network simply failed', () => {
    const text = describeCallableError(new TypeError('Failed to fetch'), 'publish');
    expect(text).toContain('could not be completed');
    expect(landingCheckApplies(new TypeError('Failed to fetch'))).toBe(true);
  });
});

describe('which failures are worth asking the bundle URL about', () => {
  /*
   * THE DEFAULT IS TO CHECK. A code this list has not met is unknown by definition, and assuming an
   * unmet code is harmless is the assumption that produced "It may have landed anyway" in the first
   * place. Only the codes raised by the callable's OWN refusal path — before any write — are
   * excluded, and each is named here with where it is raised.
   */
  it('does not ask when the server refused before writing anything', () => {
    for (const code of [
      'unauthenticated', // `callables.ts` identity guard
      'permission-denied', // `membership.ts`
      'invalid-argument', // payload parsing
      'failed-precondition', // nothing to publish / no such release
      'aborted', // the version race, inside the transaction
      'not-found', // missing project, or a wrong region — nothing ran either way
    ]) {
      expect(landingCheckApplies(functionsError(code, 'x'))).toBe(false);
    }
  });

  it('asks about anything else, including a code nobody has met', () => {
    expect(landingCheckApplies(functionsError('resource-exhausted', 'x'))).toBe(true);
    expect(landingCheckApplies(functionsError('unavailable', 'x'))).toBe(true);
    expect(landingCheckApplies(null)).toBe(true);
  });
});

describe('a refusal on the screen', () => {
  it('replaces nothing and interrupts, and leaves the button pressable again', async () => {
    const user = userEvent.setup();
    renderPublishScreen({
      keys: KEYS,
      releases: RELEASES,
      callableError: functionsError('permission-denied', 'You are not a member of this project.'),
    });

    await user.click(await screen.findByRole('button', { name: 'Publish v15' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('You are not a member of this project.');
    expect(alert).toHaveTextContent('Nothing was published.');
    // No success banner beside the failure, and the button is live again: a
    // refusal is not a state you have to reload out of.
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish v15' })).toBeEnabled();
    expect(callable()).toHaveBeenCalledTimes(1);
  });

  it('renders a rollback refusal in the rollback vocabulary', async () => {
    const user = userEvent.setup();
    renderPublishScreen({
      keys: KEYS,
      releases: [...RELEASES, { version: 11, publishedAt: new Date('2026-07-22T09:00:00Z') }],
      callableError: functionsError('failed-precondition', 'v11 has no locale files in Storage.'),
    });

    await user.click(await screen.findByRole('button', { name: 'Roll back to v11' }));
    await user.click(document.activeElement as HTMLElement);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('v11 has no locale files in Storage. Nothing was rolled back.');
  });
});
