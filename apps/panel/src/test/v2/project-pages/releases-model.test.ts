import { describe, expect, it } from 'vitest';
import type { HistoryEntry } from '@/lib/keys';
import { relativeDate } from '@/v2/pages/overview/parts';
import {
  liveContentPublishedAt,
  publishBlockReason,
  publishedSourceText,
  releaseTargetCount,
  stayInHistory,
  wordDiff,
} from '@/v2/pages/releases/model';

function join(parts: ReturnType<typeof wordDiff>, keep: 'removed' | 'added'): string {
  return parts
    .filter((part) => part.kind === 'same' || part.kind === keep)
    .map((part) => part.text)
    .join('');
}

describe('wordDiff', () => {
  it('marks only the words that changed', () => {
    const parts = wordDiff('Start your free trial', 'Start free trial now');
    expect(parts).toEqual([
      { kind: 'same', text: 'Start ' },
      { kind: 'removed', text: 'your ' },
      { kind: 'same', text: 'free trial' },
      { kind: 'added', text: ' now' },
    ]);
  });

  it('rebuilds both sides exactly', () => {
    const before = 'Remove  account, {count} left';
    const after = 'Delete account, {count} left today';
    const parts = wordDiff(before, after);
    expect(join(parts, 'removed')).toBe(before);
    expect(join(parts, 'added')).toBe(after);
  });

  it('treats an empty before as one addition', () => {
    expect(wordDiff('', 'Cancel anytime.')).toEqual([{ kind: 'added', text: 'Cancel anytime.' }]);
  });
});

function entry(overrides: Partial<HistoryEntry>): HistoryEntry {
  return {
    id: Math.random().toString(36),
    kind: 'edited',
    before: '',
    after: '',
    status: 'source',
    by: 'u1',
    ...overrides,
  };
}

describe('publishedSourceText', () => {
  const publishedAt = new Date(1_000_000 * 1000);
  const at = (seconds: number) => ({ seconds, nanoseconds: 0 });

  it('takes the before of the OLDEST source edit after the publish', () => {
    const history = [
      entry({ locale: 'en', before: 'middle', after: 'now', at: at(1_000_300) }),
      entry({ locale: 'en', before: 'live', after: 'middle', at: at(1_000_200) }),
      entry({ locale: 'en', before: 'older', after: 'live', at: at(999_000) }),
    ];
    expect(publishedSourceText(history, 'en', publishedAt, false)).toEqual({
      kind: 'changed',
      before: 'live',
    });
  });

  it('ignores translation edits and reports a created key as new', () => {
    expect(
      publishedSourceText(
        [entry({ locale: 'tr', before: 'a', after: 'b', at: at(1_000_100) })],
        'en',
        publishedAt,
        false,
      ),
    ).toEqual({ kind: 'unknown' });
    expect(
      publishedSourceText(
        [entry({ kind: 'created', at: at(1_000_100) })],
        'en',
        publishedAt,
        false,
      ),
    ).toEqual({ kind: 'new' });
  });

  it('calls everything new before the first publish', () => {
    expect(publishedSourceText([], 'en', null, true)).toEqual({ kind: 'new' });
  });

  // Production, 2026-11-12: a key a CSV import created was listed as "Changed".
  it('reports a key an import created as new, and an import into an existing key as not new', () => {
    // An import that CREATED the key writes `imported` with no `localeCount` (`KeyHistoryDoc`).
    expect(
      publishedSourceText(
        [entry({ kind: 'imported', after: 'Hello', at: at(1_000_100) })],
        'en',
        publishedAt,
        false,
      ),
    ).toEqual({ kind: 'new' });
    // Control: an import into a key that already existed carries the count, and is not a creation.
    expect(
      publishedSourceText(
        [entry({ kind: 'imported', localeCount: 2, at: at(1_000_100) })],
        'en',
        publishedAt,
        false,
      ),
    ).toEqual({ kind: 'unknown' });
    // Control: a creation BEFORE the publish is not new.
    expect(
      publishedSourceText(
        [entry({ kind: 'imported', after: 'Hello', at: at(999_000) })],
        'en',
        publishedAt,
        false,
      ),
    ).toEqual({ kind: 'unknown' });
  });
});

describe('liveContentPublishedAt', () => {
  const day = (n: number) => new Date(Date.UTC(2026, 10, n));
  const rel = (version: number, rolledBackTo: number | null = null) => ({
    version,
    publishedAt: day(version),
    rolledBackTo,
  });

  it('is the live release itself for an ordinary publish', () => {
    expect(liveContentPublishedAt([rel(2), rel(1)], 2)).toEqual(day(2));
  });

  it('follows a rollback to the release whose content is live', () => {
    // v3 = rollback to v1: the live bundle is v1's, so "since the publish" means since v1.
    expect(liveContentPublishedAt([rel(3, 1), rel(2), rel(1)], 3)).toEqual(day(1));
    // A rollback to a rollback is followed to the end.
    expect(liveContentPublishedAt([rel(4, 3), rel(3, 1), rel(2), rel(1)], 4)).toEqual(day(1));
  });

  it('is null when the chain cannot be read, never a guess', () => {
    expect(liveContentPublishedAt(undefined, 3)).toBeNull();
    expect(liveContentPublishedAt([rel(2)], 3)).toBeNull();
    expect(liveContentPublishedAt([rel(3, 1), rel(2)], 3)).toBeNull();
  });

  // Production, 2026-11-11: project at v3 = rollback to v1; `walk.farewell` was created after v1,
  // shipped in v2 and is not in the live bundle, yet it was listed as "Changed".
  it('makes a key created after the restored release new again', () => {
    const releases = [rel(3, 1), rel(2), rel(1)];
    const createdBetweenV1AndV2 = [
      entry({ kind: 'created', at: { seconds: day(1).getTime() / 1000 + 3600, nanoseconds: 0 } }),
    ];
    expect(
      publishedSourceText(createdBetweenV1AndV2, 'en', liveContentPublishedAt(releases, 3), false),
    ).toEqual({ kind: 'new' });
    // Control: the same key is NOT new against v2, which shipped it.
    expect(
      publishedSourceText(createdBetweenV1AndV2, 'en', liveContentPublishedAt(releases, 2), false),
    ).toEqual({ kind: 'unknown' });
  });
});

describe('releaseTargetCount', () => {
  it('counts the languages a release shipped without the source language, like Overview', () => {
    expect(releaseTargetCount(['en', 'tr'], 'en')).toBe(1);
    expect(releaseTargetCount(['en', 'tr', 'de'], 'en')).toBe(2);
    expect(releaseTargetCount(['tr', 'de'], 'en')).toBe(2);
    expect(releaseTargetCount([], 'en')).toBe(0);
  });
});

describe('relativeDate: calendar days, the way a person reads them', () => {
  // Local-time constructors, so the test holds in any time zone.
  it('says 2 days ago for the 10th seen on the 12th, whatever the hours (production, 2026-11-12)', () => {
    const now = new Date(2026, 10, 12, 10, 50);
    expect(relativeDate(new Date(2026, 10, 10, 17, 50), now)).toBe('2 days ago');
    expect(relativeDate(new Date(2026, 10, 11, 23, 59), now)).toBe('yesterday');
    expect(relativeDate(new Date(2026, 10, 12, 0, 1), now)).toBe('today');
    expect(relativeDate(new Date(2026, 10, 6, 23, 0), now)).toBe('6 days ago');
    expect(relativeDate(new Date(2026, 10, 5, 23, 0), now)).toBe('Nov 5');
    expect(relativeDate(null, now)).toBe('Date unknown');
  });
});

describe('publishBlockReason', () => {
  const base = {
    counting: false,
    keyCount: 5,
    unpublishedCount: 2,
    publishedVersion: 8,
    busy: false,
    canPublish: true,
    roleLoading: false,
  };

  it("refuses a role that cannot publish, in the topbar's words (2026-11-11)", () => {
    expect(publishBlockReason({ ...base, canPublish: false })).toBe(
      "Your role can't publish. Ask an admin or developer.",
    );
    // Not while the role is still being read: everyone is a viewer until it answers.
    expect(publishBlockReason({ ...base, canPublish: false, roleLoading: true })).toBe(
      'Counting changes…',
    );
  });

  it('is null when there is something to publish', () => {
    expect(publishBlockReason(base)).toBeNull();
  });

  it('says why when nothing changed', () => {
    expect(publishBlockReason({ ...base, unpublishedCount: 0 })).toBe('No changes since v8.');
  });

  it('allows the first publish with no dirty keys, but not of an empty project', () => {
    expect(publishBlockReason({ ...base, unpublishedCount: 0, publishedVersion: 0 })).toBeNull();
    expect(publishBlockReason({ ...base, keyCount: 0, publishedVersion: 0 })).toBe(
      'Add a key before you publish.',
    );
  });

  it('blocks while counting or publishing', () => {
    expect(publishBlockReason({ ...base, counting: true })).toBe('Counting changes…');
    expect(publishBlockReason({ ...base, busy: true })).toBe('A release is being published.');
  });
});

describe('stayInHistory', () => {
  it('agrees with one version, and joins several with "and"', () => {
    expect(stayInHistory(['v3'])).toBe(' v3 stays in history.');
    expect(stayInHistory(['v7', 'v8'])).toBe(' v7 and v8 stay in history.');
    expect(stayInHistory(['v2', 'v3', 'v4'])).toBe(' v2, v3 and v4 stay in history.');
  });

  it('says nothing when no version sits in between', () => {
    expect(stayInHistory([])).toBe('');
  });
});
