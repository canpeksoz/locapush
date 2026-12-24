import { describe, expect, it, vi } from 'vitest';
import { toKeyRecord } from '@/lib/keys';
import { editorKeyAction } from '@/routes/keys/cell-editor-keys';
import { KEY_NAME_RULE, validateNewKeyDraft } from '@/routes/keys/new-key';
import {
  MAX_LOCALE_COLUMNS,
  cellDot,
  cellUiStatus,
  clampColumns,
  filterByTab,
  missingCells,
  searchKeys,
  tabCounts,
} from '@/v2/data/keys';
import { SIMPLE_KEYS, v2KeyDoc } from './harness';

vi.mock('@/lib/firebase', () => ({ app: {}, auth: {}, db: {}, storage: {}, functions: {} }));

const records = SIMPLE_KEYS.map((fixture) => toKeyRecord(fixture.name, v2KeyDoc(fixture)));
const byName = (name: string) => records.find((record) => record.name === name)!;
const SHOWN = ['tr', 'es', 'de'];

describe('data status to UI status', () => {
  it('maps every stored status to the redesign vocabulary', () => {
    const migration = byName('auth.migration.failed');
    expect(cellUiStatus(migration, 'en', 'en')).toBe('source');
    expect(cellUiStatus(migration, 'tr', 'en')).toBe('outdated');
    expect(cellUiStatus(migration, 'es', 'en')).toBe('reviewed');
    expect(cellUiStatus(migration, 'de', 'en')).toBe('empty');
    expect(cellUiStatus(byName('auth.keep_it.dismiss_action'), 'tr', 'en')).toBe('machine');
    // A hole with a live worker mark needs a person.
    expect(cellUiStatus(byName('credits.remaining'), 'tr', 'en')).toBe('attention');
  });

  it('reads a worker mark as spent once a person filled the cell', () => {
    const filled = toKeyRecord(
      'k',
      v2KeyDoc({
        name: 'k',
        en: 'Hi',
        cells: { tr: ['Selam', 'reviewed'] },
        mtFailed: { tr: 'x' },
      }),
    );
    expect(cellUiStatus(filled, 'tr', 'en')).toBe('reviewed');
  });

  it('puts a dot only on source changed and needs attention', () => {
    expect(cellDot('outdated')).toBe('source-changed');
    expect(cellDot('attention')).toBe('needs-you');
    for (const quiet of ['source', 'empty', 'machine', 'reviewed'] as const) {
      expect(cellDot(quiet)).toBeNull();
    }
  });
});

describe('tabs', () => {
  it('counts To review and Missing over the shown columns, overlapping', () => {
    expect(tabCounts(records, SHOWN, 'en')).toEqual({ all: 5, review: 2, missing: 2 });
    // Narrowing to Spanish leaves nothing to do: every es cell is reviewed.
    expect(tabCounts(records, ['es'], 'en')).toEqual({ all: 5, review: 0, missing: 0 });
    // A key can be in both tabs: migration has an outdated tr and an empty de.
    const migration = byName('auth.migration.failed');
    expect(filterByTab(records, 'review', SHOWN, 'en')).toContain(migration);
    expect(filterByTab(records, 'missing', SHOWN, 'en')).toContain(migration);
  });

  it('counts the empty cells the Translate N missing button promises', () => {
    expect(missingCells(records, SHOWN, 'en')).toEqual({
      keyIds: ['auth.migration.failed', 'credits.remaining'],
      cells: 3,
    });
  });
});

describe('columns', () => {
  const project = { sourceLocale: 'en', locales: ['tr', 'es', 'de', 'ar', 'fr', 'ja', 'it'] };

  it('defaults to three targets, drops the source and unknowns, caps at five', () => {
    expect(clampColumns(null, project)).toEqual(['tr', 'es', 'de']);
    expect(clampColumns(['en', 'xx', 'fr'], project)).toEqual(['fr']);
    expect(clampColumns(project.locales, project)).toHaveLength(MAX_LOCALE_COLUMNS);
  });
});

describe('searchKeys (command palette)', () => {
  it('never offers a deprecated key (item 3), and offers it again once it is live', () => {
    const retired = toKeyRecord('paywall.cta.restore', {
      ...v2KeyDoc(SIMPLE_KEYS.find((k) => k.name === 'paywall.cta.restore')!),
      deprecated: true,
    });
    const others = records.filter((record) => record.name !== 'paywall.cta.restore');
    expect(searchKeys('restore', [...others, retired])).toEqual([]);
    // Control: the same query finds the same key without the flag.
    expect(searchKeys('restore', records).map((r) => r.id)).toEqual(['paywall.cta.restore']);
  });

  it('ranks a name prefix over a name match over a text match, and ignores an empty query', () => {
    expect(searchKeys('', records)).toEqual([]);
    expect(searchKeys('auth.keep', records).map((r) => r.id)).toEqual([
      'auth.keep_it.dismiss_action',
    ]);
    const hits = searchKeys('restore', records, { sourceLocale: 'en' });
    expect(hits).toEqual([
      { id: 'paywall.cta.restore', name: 'paywall.cta.restore', source: 'Restore purchases' },
    ]);
    // A translation hit counts too, and comes after name hits.
    expect(searchKeys('te quedan', records).map((r) => r.id)).toEqual(['credits.remaining']);
    expect(searchKeys('a', records, { limit: 2 })).toHaveLength(2);
    // Prefix beats substring even when the substring hit sorts first alphabetically.
    const pair = ['a.auth', 'auth.zz'].map((name) => toKeyRecord(name, { name }));
    expect(searchKeys('auth', pair).map((r) => r.id)).toEqual(['auth.zz', 'a.auth']);
  });
});

describe('shared editor rules (extracted from the old UI)', () => {
  it('maps Enter, Shift+Enter, Esc, Tab and Shift+Tab', () => {
    expect(editorKeyAction({ key: 'Enter', shiftKey: false })).toEqual({ kind: 'save' });
    expect(editorKeyAction({ key: 'Enter', shiftKey: true })).toBeNull();
    expect(editorKeyAction({ key: 'Escape', shiftKey: false })).toEqual({ kind: 'cancel' });
    expect(editorKeyAction({ key: 'Tab', shiftKey: false })).toEqual({
      kind: 'advance',
      direction: 1,
    });
    expect(editorKeyAction({ key: 'Tab', shiftKey: true })).toEqual({
      kind: 'advance',
      direction: -1,
    });
  });

  it('refuses the same new-key drafts the old row refused', () => {
    const base = { existingNames: new Set(['a.b']), sourceName: 'English' };
    expect(validateNewKeyDraft({ ...base, name: ' ', sourceText: 'x' })).toBe(
      'A key needs a name.',
    );
    expect(validateNewKeyDraft({ ...base, name: 'A..b', sourceText: 'x' })).toBe(KEY_NAME_RULE);
    expect(validateNewKeyDraft({ ...base, name: 'a.b', sourceText: 'x' })).toMatch(
      /already exists/,
    );
    expect(validateNewKeyDraft({ ...base, name: 'a.c', sourceText: ' ' })).toMatch(/English text/);
    expect(validateNewKeyDraft({ ...base, name: 'a.c', sourceText: 'x' })).toBeNull();
  });

  it('carries deprecated on a record only when it is true', () => {
    expect(toKeyRecord('k', { deprecated: true }).deprecated).toBe(true);
    expect('deprecated' in toKeyRecord('k', { deprecated: false })).toBe(false);
    expect('deprecated' in toKeyRecord('k', {})).toBe(false);
  });
});
