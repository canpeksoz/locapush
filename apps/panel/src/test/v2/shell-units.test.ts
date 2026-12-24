import { describe, expect, it, vi } from 'vitest';
import { parseProject } from '@/lib/projects';
import { liveKeyCount, mergeWorkspaceProjects, splitArchived } from '@/v2/data/workspace';
import { greeting, mtCharactersThisMonth, relativeTime } from '@/v2/pages/Home';
import { returnPath } from '@/v2/pages/SignIn';
import { splitKeyName } from '@/v2/palette/key-search';
import { matches, registerPaletteSource } from '@/v2/palette/palette-registry';
import { CHORD_MS, commandFor } from '@/v2/palette/shortcuts';
import { legacyProjectTarget } from '@/v2/routes';
import { currentLabel, isCurrent, paths, projectNav } from '@/v2/shell/nav';
import { releaseState } from '@/v2/shell/Topbar';
import { LOOP, COBALT, projectDoc } from './fixtures';

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, storage: {}, functions: {} }));

describe('parseProject: archive fields (item 5b)', () => {
  it('carries archived, archivedAt and archivedBy, and leaves them absent when not stored', () => {
    const stored = parseProject({
      name: 'X',
      archived: true,
      archivedAt: { seconds: 5, nanoseconds: 0 },
      archivedBy: 'u1',
    });
    expect(stored.archived).toBe(true);
    expect(stored.archivedAt).toEqual({ seconds: 5, nanoseconds: 0 });
    expect(stored.archivedBy).toBe('u1');
    const bare = parseProject({ name: 'X' });
    expect('archived' in bare).toBe(false);
    expect('archivedAt' in bare).toBe(false);
    expect('archivedBy' in bare).toBe(false);
    expect('archived' in parseProject({ archived: 'yes' })).toBe(false);
  });
});

describe('splitArchived (item 5b)', () => {
  it('keeps active and archived apart, each in the order given', () => {
    const gone = { ...COBALT, id: 'gone', project: projectDoc({ name: 'Gone', archived: true }) };
    const kept = { ...LOOP, project: projectDoc({ name: 'Loop', archived: false }) };
    const { active, archived } = splitArchived([gone, LOOP, kept, COBALT]);
    expect(active.map((item) => item.id)).toEqual(['loop', 'loop', 'cobalt']);
    expect(archived.map((item) => item.id)).toEqual(['gone']);
  });
});

describe('parseProject', () => {
  it('keeps workspaceId and onboarding, and leaves them absent when the document has none', () => {
    const stored = parseProject({
      name: 'X',
      workspaceId: 'operator',
      onboarding: { step: 3, done: false },
    });
    expect(stored.workspaceId).toBe('operator');
    expect(stored.onboarding).toEqual({ step: 3, done: false });
    const bare = parseProject({ name: 'X' });
    expect('workspaceId' in bare).toBe(false);
    expect('onboarding' in bare).toBe(false);
    expect('onboarding' in parseProject({ onboarding: { step: 'x' } })).toBe(false);
  });
});

const key = (k: string, extra: Partial<KeyboardEvent> = {}) =>
  ({
    key: k,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    target: document.body,
    ...extra,
  }) as KeyboardEvent;

describe('release state text', () => {
  it('draft wins over a count; pending counts keys; clean says Live vN', () => {
    expect(releaseState({ publishedVersion: 0 }, 40)).toEqual({ kind: 'draft', text: 'Draft' });
    expect(releaseState({ publishedVersion: 8 }, 12)).toEqual({
      kind: 'pending',
      text: '12 changes not published',
    });
    expect(releaseState({ publishedVersion: 8 }, 1)?.text).toBe('1 change not published');
    expect(releaseState({ publishedVersion: 8 }, 1234)?.text).toBe('1,234 changes not published');
    expect(releaseState({ publishedVersion: 8 }, 0)).toEqual({ kind: 'live', text: 'Live v8' });
    expect(releaseState({ publishedVersion: 8 }, undefined)).toBeNull();
  });
});

describe('legacy redirects', () => {
  it('maps every old tab to its new page and keeps the query', () => {
    expect(legacyProjectTarget('v', '')).toBe('/w/operator/p/v');
    expect(legacyProjectTarget('v', 'publish')).toBe('/w/operator/p/v/releases');
    expect(legacyProjectTarget('v', 'import')).toBe('/w/operator/p/v/import-export');
    expect(legacyProjectTarget('v', 'docs')).toBe('/w/operator/p/v/integrations');
    expect(legacyProjectTarget('v', 'keys', '?q=x')).toBe('/w/operator/p/v/keys?q=x');
    expect(legacyProjectTarget('v', 'unknown/deeper')).toBe('/w/operator/p/v');
  });
});

describe('shell shortcuts', () => {
  it('⌘K and Ctrl+K open the palette even while typing', () => {
    const input = document.createElement('input');
    expect(commandFor(key('k', { metaKey: true, target: input }), null, 0)).toEqual({
      kind: 'palette',
    });
    expect(commandFor(key('K', { ctrlKey: true }), null, 0)).toEqual({ kind: 'palette' });
  });

  it('leaves page keys alone and ignores typing targets', () => {
    for (const k of ['n', 'N', 'Enter', 'Tab', 'Escape', '/', 'j', 'k', 'x']) {
      expect(commandFor(key(k), null, 0)).toBeNull();
    }
    const area = document.createElement('textarea');
    expect(commandFor(key('[', { target: area }), null, 0)).toBeNull();
    expect(commandFor(key('?', { target: area }), null, 0)).toBeNull();
    const box = document.createElement('input');
    box.type = 'checkbox';
    expect(commandFor(key('[', { target: box }), null, 0)).toEqual({ kind: 'rail' });
  });

  it('G chords expire', () => {
    expect(commandFor(key('g'), null, 0)).toBe('chord-start');
    expect(commandFor(key('r'), 0, CHORD_MS)).toEqual({ kind: 'go', section: 'releases' });
    expect(commandFor(key('o'), 0, 10)).toEqual({ kind: 'go', section: 'overview' });
    expect(commandFor(key('k'), 0, CHORD_MS + 1)).toBeNull();
    expect(commandFor(key('p', { metaKey: true }), null, 0)).toEqual({ kind: 'publish' });
  });
});

describe('navigation', () => {
  it('Settings is not current on its auto translation sub page; Auto translate is', () => {
    const nav = projectNav('m', 'v');
    const at = '/w/m/p/v/settings/auto-translation';
    expect(currentLabel(nav, at)).toBe('Auto translate');
    expect(
      isCurrent(
        nav.find((i) => i.id === 'settings')!,
        at,
      ),
    ).toBe(false);
    expect(
      isCurrent(
        nav.find((i) => i.id === 'settings')!,
        '/w/m/p/v/settings/general',
      ),
    ).toBe(true);
    expect(
      isCurrent(
        nav.find((i) => i.id === 'overview')!,
        '/w/m/p/v/keys',
      ),
    ).toBe(false);
    expect(paths.focus('m', 'v')).toBe('/w/m/p/v/keys/focus');
  });
});

describe('workspace projects', () => {
  it('keeps unfiled legacy projects only under the default workspace, and merges by id', () => {
    const filed = { ...COBALT, project: projectDoc({ workspaceId: 'other' }) };
    expect(mergeWorkspaceProjects('operator', [LOOP, filed], []).map((p) => p.id)).toEqual([
      'loop',
    ]);
    expect(mergeWorkspaceProjects('other', [LOOP, filed], []).map((p) => p.id)).toEqual(['cobalt']);
    expect(mergeWorkspaceProjects('operator', [LOOP], [COBALT, LOOP]).map((p) => p.id)).toEqual([
      'cobalt',
      'loop',
    ]);
  });
});

describe('sign in return path', () => {
  it('returns to the requested route, never off-site or to /signin', () => {
    expect(returnPath({ from: { pathname: '/w/m/p/v', search: '?a=1', hash: '#x' } })).toBe(
      '/w/m/p/v?a=1#x',
    );
    expect(returnPath({ from: { pathname: '//evil.com' } })).toBe('/');
    expect(returnPath({ from: { pathname: 'https://evil.com' } })).toBe('/');
    expect(returnPath({ from: { pathname: '/signin' } })).toBe('/');
    expect(returnPath(null)).toBe('/');
  });
});

describe('home helpers', () => {
  it('greets by time of day and first name', () => {
    expect(greeting(9, 'Cem Pekoz')).toBe('Good morning, Cem');
    expect(greeting(14, 'Cem')).toBe('Good afternoon, Cem');
    expect(greeting(20, null)).toBe('Good evening');
  });

  it('says relative dates under 7 days, absolute after', () => {
    const now = new Date('2026-11-05T12:00:00Z');
    expect(relativeTime(new Date('2026-11-05T10:00:00Z'), now)).toBe('2 hours ago');
    expect(relativeTime(new Date('2026-11-03T12:00:00Z'), now)).toBe('2 days ago');
    expect(relativeTime(new Date('2026-10-24T12:00:00Z'), now)).toBe('Oct 24');
  });

  // Releases and the feed disagreed about the same release ("yesterday" against "2 days ago").
  it('counts days by the calendar past the first 24 hours, like Releases', () => {
    const now = new Date(2026, 10, 12, 10, 50);
    expect(relativeTime(new Date(2026, 10, 10, 17, 50), now)).toBe('2 days ago');
    // 35 hours ago, but two calendar days back: rounding the hours used to say "1 days ago".
    expect(relativeTime(new Date(2026, 10, 10, 23, 50), now)).toBe('2 days ago');
    expect(relativeTime(new Date(2026, 10, 11, 9, 0), now)).toBe('1 day ago');
    // Control: under 24 hours stays in hours, even across midnight.
    expect(relativeTime(new Date(2026, 10, 11, 23, 0), now)).toBe('12 hours ago');
  });

  it('sums characters sent this month across projects and engines; null when none recorded', () => {
    const now = new Date('2026-11-05T12:00:00Z');
    expect(mtCharactersThisMonth([LOOP, COBALT], now)).toBeNull();
    const used = {
      ...COBALT,
      project: projectDoc({
        mtUsage: {
          '2026-11#google#default': { charactersSent: 1000 } as never,
          '2026-11#deepl#default': { charactersSent: 500 } as never,
          '2026-10#google#default': { charactersSent: 9999 } as never,
        },
      }),
    };
    expect(mtCharactersThisMonth([used, LOOP], now)).toBe(1500);
  });
});

describe('palette registry', () => {
  it('matches prefix, label, meta and keywords, case-insensitively', () => {
    const item = {
      id: 'b',
      label: 'Billing & usage',
      meta: 'Operator',
      keywords: 'pay plan',
      perform: () => {},
    };
    expect(matches(item, 'PAY')).toBe(true);
    expect(matches(item, 'oper')).toBe(true);
    expect(matches(item, 'zzz')).toBe(false);
  });

  it('unregisters only its own source', () => {
    const a = { id: 'same', group: 'Keys', search: () => [] };
    const off = registerPaletteSource(a);
    off();
    off();
  });

  it('splits a key name at its first dot', () => {
    expect(splitKeyName('paywall.cta.start_trial')).toEqual({
      prefix: 'paywall.',
      label: 'cta.start_trial',
    });
    expect(splitKeyName('plain')).toEqual({ prefix: '', label: 'plain' });
    expect(splitKeyName('.hidden')).toEqual({ prefix: '', label: '.hidden' });
  });
});

describe('liveKeyCount (item 3)', () => {
  it('takes the deprecated keys off the stored count, never below zero', () => {
    expect(liveKeyCount(544, 4)).toBe(540);
    expect(liveKeyCount(544, undefined)).toBe(544);
    // A count that arrived before keyCount caught up never shows a negative number.
    expect(liveKeyCount(2, 5)).toBe(0);
  });
});
