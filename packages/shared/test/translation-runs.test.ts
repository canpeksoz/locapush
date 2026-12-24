import { describe, expect, it } from 'vitest';
import {
  cellInRunScope,
  fillMachine,
  planTranslationCells,
  replacePermission,
  type PlannableKey,
  type TranslationStatus,
} from '../src/index';

const STATUSES: (TranslationStatus | undefined)[] = [
  'source',
  'empty',
  'machine',
  'reviewed',
  'outdated',
  undefined,
];

describe('cellInRunScope — the status mapping', () => {
  it('missing touches only empty cells', () => {
    expect(STATUSES.filter((s) => cellInRunScope(s, 'missing', true))).toEqual(['empty']);
  });

  it('missingAndAuto adds auto translated and source changed, never reviewed', () => {
    expect(STATUSES.filter((s) => cellInRunScope(s, 'missingAndAuto', true))).toEqual([
      'empty',
      'machine',
      'outdated',
    ]);
  });

  it('everything adds reviewed only with overwriteReviewed', () => {
    expect(STATUSES.filter((s) => cellInRunScope(s, 'everything', false))).toEqual([
      'empty',
      'machine',
      'outdated',
    ]);
    expect(STATUSES.filter((s) => cellInRunScope(s, 'everything', true))).toEqual([
      'empty',
      'machine',
      'reviewed',
      'outdated',
    ]);
  });
});

describe('replacePermission', () => {
  it('grants reviewed only to an opted-in everything run', () => {
    expect(replacePermission('missing', true)).toBeUndefined();
    expect(replacePermission('missingAndAuto', true)).toBe('machine');
    expect(replacePermission('everything', false)).toBe('machine');
    expect(replacePermission('everything', true)).toBe('reviewed');
  });
});

describe('fillMachine — the M4 permissions', () => {
  const state = {
    translations: { en: 'Hi', tr: 'Selam', de: 'Hallo', es: '' },
    status: { en: 'source', tr: 'machine', de: 'reviewed', es: 'empty' } as Record<
      string,
      TranslationStatus
    >,
  };

  it('without them, refuses machine and reviewed cells exactly as before M4', () => {
    expect(fillMachine(state, { locale: 'tr', text: 'X' })).toBe(state);
    expect(fillMachine(state, { locale: 'de', text: 'X' })).toBe(state);
    // Control: the hole is still filled.
    expect(fillMachine(state, { locale: 'es', text: 'Hola' }).translations.es).toBe('Hola');
  });

  it('allowMachine redoes machine text and still refuses reviewed text', () => {
    expect(
      fillMachine(state, { locale: 'tr', text: 'X', allowMachine: true }).translations.tr,
    ).toBe('X');
    expect(fillMachine(state, { locale: 'de', text: 'X', allowMachine: true })).toBe(state);
  });

  it('allowReviewed replaces reviewed text and marks it machine; never the source', () => {
    const next = fillMachine(state, { locale: 'de', text: 'X', allowReviewed: true });
    expect(next.translations.de).toBe('X');
    expect(next.status.de).toBe('machine');
    expect(
      fillMachine(state, { locale: 'en', text: 'X', allowReviewed: true, allowMachine: true }),
    ).toBe(state);
  });
});

describe('planTranslationCells', () => {
  const keys: PlannableKey[] = [
    {
      id: 'a.text',
      type: 'text',
      translations: { en: 'Hello {name}', tr: '', de: 'Hallo {name}', fr: 'Bonjour {name}' },
      status: { en: 'source', tr: 'empty', de: 'machine', fr: 'reviewed' },
    },
    {
      id: 'b.plural',
      type: 'plural',
      translations: { en: '{count, plural, one{# item} other{# items}}', tr: '', de: '', fr: '' },
      status: { en: 'source', tr: 'empty', de: 'empty', fr: 'empty' },
    },
    {
      id: 'c.blank',
      type: 'text',
      translations: { en: '  ', tr: '', de: '', fr: '' },
      status: { en: 'source', tr: 'empty', de: 'empty', fr: 'empty' },
    },
  ];

  const base = {
    keys,
    sourceLocale: 'en',
    locales: ['tr', 'de', 'fr'],
    pluralCapable: () => true,
  };

  it('counts only the cells its mode touches, and skips a blank source', () => {
    const missing = planTranslationCells({ ...base, mode: 'missing', overwriteReviewed: false });
    expect(missing.cells.map((c) => `${c.keyId}:${c.locale}`)).toEqual([
      'a.text:tr',
      'b.plural:tr',
      'b.plural:de',
      'b.plural:fr',
    ]);
    const auto = planTranslationCells({
      ...base,
      mode: 'missingAndAuto',
      overwriteReviewed: false,
    });
    expect(auto.cells).toHaveLength(5);
    expect(auto.reviewedCells).toBe(0);
    const all = planTranslationCells({ ...base, mode: 'everything', overwriteReviewed: true });
    expect(all.cells).toHaveLength(6);
    expect(all.reviewedCells).toBe(1);
  });

  it('item 2: a source changed cell is never planned by missing, always by the other two modes', () => {
    // 2026-11-05: `outdated` is in mode 2 whatever it held before the source moved (an
    // outdated cell may carry text a person once reviewed), and it never counts as reviewed.
    const outdated: PlannableKey[] = [
      {
        id: 'o.once-reviewed',
        type: 'text',
        translations: { en: 'Save changes', tr: 'Kaydet', de: '' },
        status: { en: 'source', tr: 'outdated', de: 'empty' },
      },
    ];
    const plan = (mode: 'missing' | 'missingAndAuto' | 'everything', overwrite = false) =>
      planTranslationCells({
        keys: outdated,
        sourceLocale: 'en',
        locales: ['tr', 'de'],
        mode,
        overwriteReviewed: overwrite,
        pluralCapable: () => true,
      });
    expect(plan('missing').cells.map((c) => c.locale)).toEqual(['de']);
    expect(plan('missingAndAuto').cells.map((c) => `${c.locale}:${c.status}`)).toEqual([
      'tr:outdated',
      'de:empty',
    ]);
    expect(plan('missingAndAuto').reviewedCells).toBe(0);
    expect(plan('everything').cells).toHaveLength(2);
    expect(plan('everything', true).reviewedCells).toBe(0);
  });

  it('orders cells locale by locale, so a batch is one locale', () => {
    const all = planTranslationCells({ ...base, mode: 'everything', overwriteReviewed: true });
    expect(all.cells.map((c) => c.locale)).toEqual(['tr', 'tr', 'de', 'de', 'fr', 'fr']);
  });

  it('skips and counts plural cells when no capable engine, without sending them', () => {
    const plan = planTranslationCells({
      ...base,
      mode: 'missing',
      overwriteReviewed: false,
      pluralCapable: () => false,
    });
    expect(plan.cells.map((c) => c.keyId)).toEqual(['a.text']);
    expect(plan.skippedPlural).toHaveLength(3);
    expect(plan.pluralKeys).toBe(1);
    // perLocale counts every cell in scope, sent or skipped.
    expect(plan.perLocale).toEqual({ tr: 2, de: 1, fr: 1 });
    expect(plan.characters).toBe('Hello {name}'.length);
  });
});
