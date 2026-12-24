/**
 * `writeMarkReviewedCounted` reports the CELLS it reviewed as well as the keys it wrote (the product
 * rulings 2026-11-09 #2b: the "% reviewed" metric counts cells, so two keys reviewed in three
 * languages is up to six, never two). Each case pairs the cell count with the key count, so a
 * count that merely echoed the keys could not pass the multi-language case.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranslationStatus } from '@locapush/shared';

const mocks = vi.hoisted(() => ({
  collection: vi.fn(),
  doc: vi.fn(),
  serverTimestamp: vi.fn(),
  writeBatch: vi.fn(),
  batchUpdate: vi.fn(),
  batchSet: vi.fn(),
  batchCommit: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  collection: mocks.collection,
  doc: mocks.doc,
  getDocs: vi.fn(),
  increment: vi.fn(),
  limit: vi.fn(),
  onSnapshot: vi.fn(),
  orderBy: vi.fn(),
  query: vi.fn(),
  runTransaction: vi.fn(),
  serverTimestamp: mocks.serverTimestamp,
  writeBatch: mocks.writeBatch,
}));

const { countReviewedCells, writeMarkReviewed, writeMarkReviewedCounted } =
  await import('@/lib/keys');
type KeyRecord = Parameters<typeof writeMarkReviewed>[1]['keys'][number];

const db = {} as never;

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.collection.mockImplementation((...path: unknown[]) => ({ path }));
  mocks.doc.mockImplementation((...path: unknown[]) => ({ path }));
  mocks.serverTimestamp.mockImplementation(() => '<serverTimestamp>');
  mocks.batchCommit.mockResolvedValue(undefined);
  mocks.writeBatch.mockImplementation(() => ({
    update: mocks.batchUpdate,
    set: mocks.batchSet,
    commit: mocks.batchCommit,
  }));
});

/** A key with an English source and the given target cells: locale to [text, status]. */
function row(id: string, cells: Record<string, [string, TranslationStatus]>): KeyRecord {
  const translations: Record<string, string> = { en: 'Source' };
  const status: Record<string, TranslationStatus> = { en: 'source' };
  for (const [locale, [text, cellStatus]] of Object.entries(cells)) {
    translations[locale] = text;
    status[locale] = cellStatus;
  }
  return {
    id,
    name: id,
    namespace: id.split('.')[0] ?? id,
    description: '',
    tags: [],
    type: 'text',
    placeholders: [],
    translations,
    status,
    dirty: false,
    updatedBy: 'uid',
  };
}

const input = (keys: KeyRecord[], locales: string[]) => ({
  projectId: 'p',
  uid: 'uid',
  keys,
  locales,
});

describe('writeMarkReviewedCounted', () => {
  it('two keys over three languages: five cells reviewed, two keys written', async () => {
    const keys = [
      row('a.one', { tr: ['Bir', 'machine'], es: ['Uno', 'machine'], de: ['Eins', 'outdated'] }),
      row('a.two', { tr: ['İki', 'machine'], es: ['Dos', 'reviewed'], de: ['Zwei', 'machine'] }),
    ];
    const counts = await writeMarkReviewedCounted(db, input(keys, ['tr', 'es', 'de']));
    expect(counts).toEqual({ keys: 2, cells: 5 });
    // The old return value is the key count, unchanged for the old UI's message.
    mocks.batchUpdate.mockClear();
    expect(await writeMarkReviewed(db, input(keys, ['tr', 'es', 'de']))).toBe(2);
  });

  it('one language: cells equal keys (control for the case above)', async () => {
    const keys = [
      row('a.one', { tr: ['Bir', 'machine'] }),
      row('a.two', { tr: ['İki', 'outdated'] }),
    ];
    expect(await writeMarkReviewedCounted(db, input(keys, ['tr']))).toEqual({ keys: 2, cells: 2 });
  });

  it('a blanked whitespace cell, an empty hole and a reviewed cell are not counted', async () => {
    const keys = [
      row('a.one', { tr: ['   ', 'machine'], es: ['', 'empty'], de: ['Eins', 'reviewed'] }),
    ];
    // The key IS written (the whitespace cell is blanked to `empty`), but no cell became reviewed.
    expect(await writeMarkReviewedCounted(db, input(keys, ['tr', 'es', 'de']))).toEqual({
      keys: 1,
      cells: 0,
    });
  });

  it('nothing to change: zero of each and no write', async () => {
    const keys = [row('a.one', { tr: ['Bir', 'reviewed'] })];
    expect(await writeMarkReviewedCounted(db, input(keys, ['tr']))).toEqual({ keys: 0, cells: 0 });
    expect(mocks.batchCommit).not.toHaveBeenCalled();
  });

  it('countReviewedCells counts a locale named twice once', () => {
    const before = row('a', { tr: ['Bir', 'machine'], es: ['Uno', 'machine'] });
    const after = row('a', { tr: ['Bir', 'reviewed'], es: ['Uno', 'reviewed'] });
    expect(countReviewedCells(before, after, ['tr', 'tr', 'es'])).toBe(2);
    expect(countReviewedCells(before, before, ['tr', 'es'])).toBe(0);
  });
});
