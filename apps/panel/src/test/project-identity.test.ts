import { describe, expect, it } from 'vitest';
import {
  formatVersion,
  platformLabel,
  PROJECT_ACCENTS,
  projectAccent,
  projectInitial,
  projectsSubtitle,
  projectSummary,
  publishedLine,
  unpublishedChangesLabel,
  userInitials,
} from '@/project/project-identity';

describe('projectAccent', () => {
  it('is stable for the same name', () => {
    const first = projectAccent('Loop — Habit Tracker');
    const second = projectAccent('Loop — Habit Tracker');
    expect(second).toEqual(first);
    // A colour that changed between renders would make the same project look like two projects,
    // so this is identity, not just equality of values.
    expect(second).toBe(first);
  });

  it('only ever returns a colour from the design palette', () => {
    const names = [
      'Loop — Habit Tracker',
      'Loop Watch',
      'Paywall experiments',
      '',
      'zzzzzzzzzzzzzzzzzzzz',
      'Ünïcödé prôject 🌍',
    ];
    for (const name of names) {
      expect(PROJECT_ACCENTS).toContain(projectAccent(name));
    }
  });

  it('spreads the three palette entries across names rather than collapsing onto one', () => {
    // Liveness control: a hash that returned index 0 for everything would pass both tests above.
    const used = new Set(
      Array.from(
        { length: 60 },
        (_, index) => projectAccent(`project-${String(index)}`).foreground,
      ),
    );
    expect(used.size).toBe(PROJECT_ACCENTS.length);
  });

  it('derives the square from the name only, so two different names may still agree', () => {
    expect(projectAccent('Loop Watch')).toEqual(projectAccent('Loop Watch'));
    expect(PROJECT_ACCENTS.length).toBe(3);
  });
});

describe('projectInitial', () => {
  it('takes the first meaningful character, uppercased', () => {
    expect(projectInitial('Loop — Habit Tracker')).toBe('L');
    expect(projectInitial('  paywall experiments')).toBe('P');
    expect(projectInitial('— 3rd app')).toBe('3');
    expect(projectInitial('')).toBe('?');
  });
});

describe('version and date labels', () => {
  it('shows one monotonic integer, never a two-part version', () => {
    expect(formatVersion(14)).toBe('v14');
    expect(formatVersion(1)).toBe('v1');
    expect(formatVersion(0)).toBe('—');
  });

  it('names the publish date when there is one and says so when there is not', () => {
    expect(publishedLine(0, null)).toBe('never published');
    expect(publishedLine(14, new Date(2026, 8, 2, 12))).toBe('published Sep 2');
    // No release document to read the date from: still honest, never a guessed date.
    expect(publishedLine(14, null)).toBe('published');
  });
});

describe('card copy', () => {
  it('summarises locales, keys and the source locale by its English name', () => {
    expect(
      projectSummary({
        locales: new Array<string>(55).fill('x'),
        keyCount: 1284,
        sourceLocale: 'en',
      }),
    ).toBe('55 locales · 1,284 keys · English source');
    expect(projectSummary({ locales: ['tr'], keyCount: 0, sourceLocale: 'de' })).toBe(
      '1 locales · 0 keys · German source',
    );
  });

  it('agrees with the number it is counting', () => {
    expect(projectsSubtitle(3)).toBe('3 projects · over-the-air publishing enabled');
    expect(projectsSubtitle(1)).toBe('1 project · over-the-air publishing enabled');
    expect(projectsSubtitle(0)).toBe('0 projects · over-the-air publishing enabled');
    // An unknown count drops the count and nothing else: no `0 projects` before the query answers.
    expect(projectsSubtitle(null)).toBe('over-the-air publishing enabled');
    expect(projectsSubtitle(null)).not.toContain('0 projects');
    expect(unpublishedChangesLabel(23)).toBe('23 unpublished changes');
    expect(unpublishedChangesLabel(1)).toBe('1 unpublished change');
  });

  it('spells platforms the way their owners spell them', () => {
    expect(platformLabel('flutter')).toBe('Flutter');
    expect(platformLabel('ios')).toBe('iOS');
    expect(platformLabel('android')).toBe('Android');
    expect(platformLabel('react_native')).toBe('React Native');
  });
});

describe('userInitials', () => {
  it('prefers the display name and falls back to the email', () => {
    expect(userInitials('Cem Peköz', 'cem@locapush.com')).toBe('CP');
    expect(userInitials('Cem van der Berg', 'cem@locapush.com')).toBe('CB');
    expect(userInitials('Cem', 'cem@locapush.com')).toBe('CE');
    expect(userInitials(null, 'cem@locapush.com')).toBe('CE');
    expect(userInitials('', null)).toBe('?');
  });
});
