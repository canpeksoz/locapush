/**
 * Item 5a: the history entry a committed import sends to `recordImport`, built from the plan and
 * the commit's own report. Pure: no Firestore, no callable.
 */

import { describe, expect, it } from 'vitest';
import { buildImportPlan, type ExistingKey } from '@/lib/import/diff';
import type { ImportCommitResult } from '@/lib/import/commit';
import type { MappingEntry } from '@/lib/import/mapping';
import { importHistoryInput } from '@/lib/import/history';

const PROJECT = { sourceLocale: 'en', locales: ['tr', 'de'] };

function column(index: number, header: string, locale?: string): MappingEntry {
  return {
    index,
    header,
    sampleValue: '',
    target: locale === undefined ? { kind: 'key' } : { kind: 'locale', locale },
    badge: 'mapped',
  };
}

const MAPPING = [column(0, 'Key'), column(1, 'en', 'en'), column(2, 'tr', 'tr')];

const STORED: ExistingKey[] = [
  {
    id: 'same',
    name: 'same',
    description: '',
    translations: { en: 'Same', tr: 'Aynı' },
    status: { en: 'source', tr: 'reviewed' },
  },
  {
    id: 'moved',
    name: 'moved',
    description: '',
    translations: { en: 'Moved', tr: '' },
    status: { en: 'source', tr: 'empty' },
  },
];

const GRID = [
  ['Key', 'en', 'tr'],
  ['same', 'Same', 'Aynı'],
  ['moved', 'Moved', 'Taşındı'],
  ['fresh', 'Fresh', ''],
  ['bad name!', 'Nope', ''],
];

function plan() {
  return buildImportPlan({
    rows: GRID,
    mapping: MAPPING,
    project: PROJECT,
    existingKeys: STORED,
    conflictRule: 'keep_reviewed',
    importedStatus: 'reviewed',
  });
}

function result(overrides: Partial<ImportCommitResult> = {}): ImportCommitResult {
  return {
    complete: true,
    chunkCount: 1,
    committedChunks: 1,
    created: 1,
    updated: 1,
    keyCountDelta: 1,
    conflicts: [],
    notAttempted: [],
    machineTranslation: {
      cells: 0,
      keys: 0,
      locales: [],
      cellList: [],
      outdatedCellsHeldBack: 0,
    } as unknown as ImportCommitResult['machineTranslation'],
    ...overrides,
  };
}

const FILE = { fileName: 'app.csv', format: 'csv' as const };

describe('importHistoryInput', () => {
  it('is the plan under test: one new key, one updated, one untouched, one invalid', () => {
    // Liveness control for the counts below.
    expect(
      plan()
        .writes.map((write) => write.keyName)
        .sort(),
    ).toEqual(['fresh', 'moved']);
  });

  it('counts keys, names the file and lists the languages written', () => {
    expect(importHistoryInput('p1', FILE, plan(), result())).toEqual({
      projectId: 'p1',
      fileName: 'app.csv',
      format: 'csv',
      added: 1,
      updated: 1,
      // `same` was named and left alone; `bad name!` is not a key of the project.
      unchanged: 1,
      // `fresh` wrote en, `moved` wrote tr, in file order.
      locales: ['tr', 'en'],
      complete: true,
    });
  });

  it('leaves out the languages of keys that never landed', () => {
    const input = importHistoryInput(
      'p1',
      FILE,
      plan(),
      result({
        complete: false,
        created: 0,
        conflicts: [{ keyName: 'fresh', reason: 'created_elsewhere' }],
      }),
    );
    expect(input.locales).toEqual(['tr']);
    expect(input.complete).toBe(false);
    expect(input.added).toBe(0);
  });
});
