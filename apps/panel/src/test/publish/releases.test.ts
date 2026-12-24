import { describe, expect, it } from 'vitest';
import {
  formatReleaseDate,
  publishedLine,
  releaseLabel,
  toReleaseRecord,
} from '@/routes/publish/releases';

/**
 * The release-history reader, on its own.
 *
 * These are the cases a fixture in the screen suite would never reach: a
 * document written before a field existed, a note that is whitespace, a clock
 * skew. Each one is a shape Firestore can really hand back.
 */

describe('toReleaseRecord', () => {
  it('reads a complete document', () => {
    const record = toReleaseRecord('000014', {
      version: 14,
      publishedAt: { seconds: 1788339600, nanoseconds: 0 },
      publishedBy: 'uid-1',
      keyCount: 1284,
      locales: ['en', 'tr'],
      diff: { added: 3, changed: 6, removed: 1 },
      note: 'Paywall copy pass',
      coverage: {},
    });

    expect(record.version).toBe(14);
    expect(record.publishedAt?.toISOString()).toBe('2026-09-02T09:00:00.000Z');
    expect(record.keyCount).toBe(1284);
    expect(record.diff).toEqual({ added: 3, changed: 6, removed: 1 });
    expect(record.note).toBe('Paywall copy pass');
    expect(record.rolledBackTo).toBeNull();
  });

  it('falls back to the document id when the version field is missing', () => {
    // The id IS the zero-padded version (`releaseDocId`), so it is the second
    // record of the same number — and a row that read `v0` would offer a
    // rollback the callable must refuse.
    expect(toReleaseRecord('000011', { publishedBy: 'uid-1' }).version).toBe(11);
  });

  it('survives a document with nothing in it rather than blanking the history', () => {
    const record = toReleaseRecord('000009', {});
    expect(record.version).toBe(9);
    expect(record.publishedAt).toBeNull();
    expect(record.keyCount).toBe(0);
    expect(record.diff).toEqual({ added: 0, changed: 0, removed: 0 });
    expect(record.note).toBeNull();
  });

  it('treats a whitespace note as no note', () => {
    expect(toReleaseRecord('000009', { version: 9, note: '   ' }).note).toBeNull();
  });

  it('keeps rolledBackTo, which is what makes a rollback readable in the list', () => {
    expect(toReleaseRecord('000016', { version: 16, rolledBackTo: 11 }).rolledBackTo).toBe(11);
  });
});

describe('releaseLabel', () => {
  it('is a single integer version (decision A1), never a two-part v2.14', () => {
    expect(releaseLabel({ version: 15, rolledBackTo: null })).toBe('v15');
  });

  it('explains the forward jump a rollback makes', () => {
    expect(releaseLabel({ version: 16, rolledBackTo: 11 })).toBe('v16 · rollback to v11');
  });
});

describe('publishedLine', () => {
  const at = new Date('2026-09-02T09:00:00Z');

  it('counts whole days, so an hour ago is still today', () => {
    expect(publishedLine(at, new Date('2026-09-02T23:00:00Z'))).toBe(
      'Published Sep 2, 2026 · today',
    );
  });

  it('names yesterday rather than "1 days ago"', () => {
    expect(publishedLine(at, new Date('2026-09-03T10:00:00Z'))).toBe(
      'Published Sep 2, 2026 · yesterday',
    );
  });

  it('counts the days the artboard counts', () => {
    expect(publishedLine(at, new Date('2026-09-09T10:00:00Z'))).toBe(
      'Published Sep 2, 2026 · 7 days ago',
    );
  });

  it('drops the relative half rather than printing a negative one', () => {
    // A browser clock behind the server that stamped the release. "-2 days ago"
    // reads as a bug in the panel; the date alone is still true.
    expect(publishedLine(at, new Date('2026-08-31T10:00:00Z'))).toBe('Published Sep 2, 2026');
  });

  it('says the date is unknown rather than inventing one', () => {
    expect(publishedLine(null, new Date())).toBe('Publish date unknown');
  });
});

describe('formatReleaseDate', () => {
  it('carries the year, because this list runs back through them', () => {
    expect(formatReleaseDate(new Date('2026-07-22T09:00:00Z'))).toBe('Jul 22, 2026');
  });
});
