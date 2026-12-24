import { describe, expect, it } from 'vitest';
import { mtUsageMonth } from '@locapush/shared';
import {
  describeTeamError,
  sortMembers,
  toPendingInvite,
  toTeamMember,
  type WorkspaceProjectUsage,
} from '@/lib/team';
import { initials, parseEmails, relativeTime } from '@/v2/pages/team/format';
import { firstOfNextMonthUtc, summariseWorkspaceUsage } from '@/v2/data/usage';

describe('toTeamMember', () => {
  it('narrows a member document', () => {
    expect(
      toTeamMember('u', {
        role: 'translator',
        locales: ['tr', 5, 'de'],
        email: 'a@b.co',
        lastActiveAt: { seconds: 10, nanoseconds: 0 },
        joinedAt: null,
      }),
    ).toEqual({
      uid: 'u',
      email: 'a@b.co',
      role: 'translator',
      locales: ['tr', 'de'],
      lastActiveAt: new Date(10_000),
      joinedAt: null,
      unknownRole: false,
    });
  });

  it('reads an unknown role as a flagged viewer, never as its stored value', () => {
    const member = toTeamMember('u', { role: 'superadmin', email: 'x@y.co', locales: ['tr'] });
    expect(member.role).toBe('viewer');
    expect(member.unknownRole).toBe(true);
    expect(member.locales).toEqual([]);
  });

  it('drops locales on a non-translator', () => {
    expect(toTeamMember('u', { role: 'admin', locales: ['tr'] }).locales).toEqual([]);
  });
});

describe('toPendingInvite', () => {
  it('drops accepted invites and owner invites', () => {
    expect(
      toPendingInvite('i', { role: 'viewer', email: 'a@b.co', acceptedAt: { seconds: 1 } }),
    ).toBeUndefined();
    expect(toPendingInvite('i', { role: 'owner', email: 'a@b.co' })).toBeUndefined();
    expect(toPendingInvite('i', { role: 'viewer', email: 'a@b.co', token: 't' })?.token).toBe('t');
  });
});

describe('sortMembers', () => {
  it('orders by role, then address', () => {
    const m = (uid: string, role: string) => toTeamMember(uid, { role, email: `${uid}@x.co` });
    expect(
      sortMembers([m('z', 'viewer'), m('b', 'owner'), m('a', 'viewer')]).map((x) => x.uid),
    ).toEqual(['b', 'a', 'z']);
  });
});

describe('describeTeamError', () => {
  it('shows the server sentence for the codes the callables raise on purpose', () => {
    const error = Object.assign(new Error('A workspace needs at least one owner.'), {
      code: 'functions/failed-precondition',
    });
    expect(describeTeamError(error)).toBe('A workspace needs at least one owner.');
  });

  // Production, 2026-11-11: a toast read "That invite no longer exists. [404]". The Functions
  // client appends the HTTP status to every callable error's message.
  it('drops the HTTP status the Functions client appends to the server sentence', () => {
    const error = Object.assign(new Error('That invite no longer exists. [404]'), {
      code: 'functions/not-found',
    });
    expect(describeTeamError(error)).toBe('That invite no longer exists.');
    // Control: brackets the server wrote itself, anywhere but a trailing status, are kept.
    const kept = Object.assign(new Error('Use [tr] or [de]. [400]'), {
      code: 'functions/invalid-argument',
    });
    expect(describeTeamError(kept)).toBe('Use [tr] or [de].');
  });

  it('hides developer text behind a generic sentence', () => {
    const error = Object.assign(new Error('INTERNAL stack trace'), { code: 'functions/internal' });
    expect(describeTeamError(error)).toBe(
      'That change did not go through. Check your connection and try again.',
    );
    expect(describeTeamError(new TypeError('x'))).toMatch(/did not go through/);
  });
});

describe('summariseWorkspaceUsage', () => {
  const now = new Date('2026-11-05T12:00:00Z');
  const month = mtUsageMonth(now);
  const totals = (cells: number, charactersSent: number) => ({
    inputTokens: 1,
    outputTokens: 1,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    cells,
    charactersSent,
  });
  const project = (over: Partial<WorkspaceProjectUsage>): WorkspaceProjectUsage => ({
    id: 'p',
    name: 'P',
    keyCount: 0,
    locales: [],
    sourceLocale: 'en',
    mtUsage: undefined,
    ...over,
  });

  it('sums keys and this month’s characters, counts Claude cells apart, ignores other months', () => {
    const usage = summariseWorkspaceUsage(
      [
        project({
          keyCount: 544,
          locales: ['en', 'tr'],
          mtUsage: {
            [`${month}#google#default`]: totals(10, 1_000),
            '2026-10#google#default': totals(10, 99_999),
            [`${month}#claude#claude-sonnet-5`]: totals(7, 0),
            [`${month}#claude-opus-5`]: totals(3, 0), // legacy two-part key: Claude
            garbage: totals(1, 5),
          },
        }),
        project({
          keyCount: 6,
          locales: ['de'],
          mtUsage: { [`${month}#deepl#default`]: totals(1, 250) },
        }),
      ],
      [{ role: 'owner' }, { role: 'developer' }, { role: 'translator' }, { role: 'viewer' }],
      now,
    );
    expect(usage).toMatchObject({
      projectCount: 2,
      keys: 550,
      paidSeats: 2,
      freeSeats: 2,
      autoTranslationCharacters: 1_250,
      tokenBilledCells: 10,
      appRequests: null,
      locales: ['en', 'tr', 'de'],
    });
  });

  it('resets on the first of next month, UTC', () => {
    expect(firstOfNextMonthUtc(new Date('2026-12-31T23:59:00Z')).toISOString()).toBe(
      '2027-01-01T00:00:00.000Z',
    );
  });
});

describe('team formatters', () => {
  const now = new Date('2026-11-05T12:00:00Z');
  it('relative under 7 days, absolute after', () => {
    expect(relativeTime(null, now)).toBe('—');
    expect(relativeTime(new Date(now.getTime() - 10_000), now)).toBe('Now');
    expect(relativeTime(new Date(now.getTime() - 2 * 3600_000), now)).toBe('2 hours ago');
    expect(relativeTime(new Date(now.getTime() - 86400_000), now)).toBe('Yesterday');
    expect(relativeTime(new Date(now.getTime() - 3 * 86400_000), now)).toBe('3 days ago');
    expect(relativeTime(new Date('2026-10-24T12:00:00Z'), now)).toBe('Oct 24');
    expect(relativeTime(new Date('2025-10-24T12:00:00Z'), now)).toBe('Oct 24, 2025');
  });

  it('counts days by the calendar past the first 24 hours, as Home and Releases do', () => {
    const seen = new Date(2026, 10, 12, 10, 50);
    // 41 hours earlier, two calendar days back: not "Yesterday".
    expect(relativeTime(new Date(2026, 10, 10, 17, 50), seen)).toBe('2 days ago');
    expect(relativeTime(new Date(2026, 10, 11, 9, 0), seen)).toBe('Yesterday');
    // Control: under 24 hours stays in hours even across midnight.
    expect(relativeTime(new Date(2026, 10, 11, 23, 0), seen)).toBe('11 hours ago');
  });

  it('initials and email parsing', () => {
    expect(initials('ana.harbor@x.co')).toBe('AH');
    expect(initials('ops@x.co')).toBe('OP');
    expect(initials('x@y.co', 'Cem Pekoz')).toBe('CP');
    expect(parseEmails(' A@b.co, a@b.co;\nc@d.co ')).toEqual(['a@b.co', 'c@d.co']);
  });
});
