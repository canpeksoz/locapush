import { describe, expect, it } from 'vitest';
import {
  attentionKeys,
  captureBefore,
  cellId,
  chainLabel,
  clientCounts,
  compactCount,
  humanReason,
  pluralCapableFor,
  resultLine,
  timeLeft,
  undoRefusalMessage,
  UNDO_REFUSAL_COPY,
  justTranslatedCells,
} from '@/v2/pages/keys/translate/plan';
import { designKeys, keysAfterRun, SELECTED, SHOWN } from './fixtures';

const selected = () => designKeys().filter((key) => SELECTED.includes(key.id));
const noPlurals = () => false;

describe('clientCounts: the three radios, from the loaded rows', () => {
  it('counts the artboard selection per mode, plural cells skipped not sent', () => {
    const counts = clientCounts({
      keys: selected(),
      sourceLocale: 'en',
      locales: SHOWN,
      pluralCapable: noPlurals,
    });
    expect(counts.missing).toMatchObject({ cells: 7, skippedPlural: 2 });
    expect(counts.missing.characters).toBeGreaterThan(0);
    expect(counts.missingAndAuto.cells).toBe(8);
    expect(counts.missingAndAuto.skippedPlural).toBe(3);
    expect(counts.everything.cells).toBe(9);
    expect(counts.everythingReviewed).toBe(1);
  });

  it('leaves a deprecated key out of every count (item 3), as the server leaves it out of the run', () => {
    const keys = selected();
    const input = { sourceLocale: 'en', locales: SHOWN, pluralCapable: noPlurals };
    const live = clientCounts({ keys, ...input });
    const retired = clientCounts({
      keys: [...keys, ...keys.map((key) => ({ ...key, id: `${key.id}-old`, deprecated: true }))],
      ...input,
    });
    expect(retired).toEqual(live);
    // Control: the same copies, live, double every count.
    const doubled = clientCounts({
      keys: [...keys, ...keys.map((key) => ({ ...key, id: `${key.id}-old` }))],
      ...input,
    });
    expect(doubled.missing.cells).toBe(live.missing.cells * 2);
  });

  it('sends the plural cells when a configured engine can write them', () => {
    const counts = clientCounts({
      keys: selected(),
      sourceLocale: 'en',
      locales: SHOWN,
      pluralCapable: () => true,
    });
    expect(counts.missing).toMatchObject({ cells: 9, skippedPlural: 0 });
  });

  it('only counts the locales asked for', () => {
    const counts = clientCounts({
      keys: selected(),
      sourceLocale: 'en',
      locales: ['de'],
      pluralCapable: noPlurals,
    });
    // r1 de, r4 de (r2 de is plural, skipped; r5 de is reviewed)
    expect(counts.missing).toMatchObject({ cells: 2, skippedPlural: 1 });
  });
});

describe('pluralCapableFor: credentials decide, like the server', () => {
  it('Claude without a key cannot write plurals; with one it can', () => {
    expect(pluralCapableFor(['google', 'claude'], 'en', () => 'missing-secret')('tr')).toBe(false);
    expect(pluralCapableFor(['google', 'claude'], 'en', () => 'configured')('tr')).toBe(true);
    expect(pluralCapableFor(['google', 'deepl'], 'en', () => 'configured')('tr')).toBe(false);
  });
});

describe('what the run touched', () => {
  const before = captureBefore({
    keys: selected(),
    sourceLocale: 'en',
    locales: SHOWN,
    mode: 'missing',
    overwriteReviewed: false,
  });
  const after = new Map(keysAfterRun().map((key) => [key.id, key]));

  it('justTranslated is exactly the cells that turned into auto translated text', () => {
    const set = justTranslatedCells(before, after);
    expect([...set].sort()).toEqual(
      [
        cellId('r1', 'es'),
        cellId('r1', 'de'),
        cellId('r4', 'tr'),
        cellId('r4', 'es'),
        cellId('r4', 'de'),
        cellId('r5', 'tr'),
        cellId('r5', 'es'),
      ].sort(),
    );
  });

  it('a cell put back by undo or reviewed since loses its dot', () => {
    const undone = new Map(designKeys().map((key) => [key.id, key]));
    expect(justTranslatedCells(before, undone).size).toBe(0);
    const reviewed = keysAfterRun().map((key) =>
      key.id === 'r4' ? { ...key, status: { ...key.status, tr: 'reviewed' as const } } : key,
    );
    const set = justTranslatedCells(before, new Map(reviewed.map((key) => [key.id, key])));
    expect(set.has(cellId('r4', 'tr'))).toBe(false);
    expect(set.size).toBe(6);
  });

  it('lists the cells left behind, per key, with a human reason', () => {
    const marked = keysAfterRun().map((key) =>
      key.id === 'r5'
        ? {
            ...key,
            translations: { ...key.translations, es: '' },
            status: { ...key.status, es: 'empty' as const },
            mtFailed: { es: 'placeholder {count} missing in output' },
          }
        : key,
    );
    const list = attentionKeys(before, new Map(marked.map((key) => [key.id, key])), noPlurals);
    expect(list).toEqual([
      {
        keyId: 'r2',
        name: 'credits.remaining',
        cells: [
          { locale: 'tr', reason: 'Plural forms needed' },
          { locale: 'de', reason: 'Plural forms needed' },
        ],
      },
      {
        keyId: 'r5',
        name: 'paywall.trial.badge',
        cells: [{ locale: 'es', reason: 'Placeholders did not come back intact' }],
      },
    ]);
  });
});

describe('copy', () => {
  it('the result line is the design sentence', () => {
    expect(resultLine({ done: 7, skipped: 2, failed: 0 })).toBe('7 cells translated · 2 skipped');
    expect(resultLine({ done: 1, skipped: 0, failed: 0 })).toBe('1 cell translated');
    expect(resultLine({ done: 5, skipped: 0, failed: 2 })).toBe(
      '5 cells translated · 2 need attention',
    );
  });

  it('chain label and compact counts read like the artboard', () => {
    expect(chainLabel(['deepl', 'google'])).toBe('DeepL, then Google');
    expect(compactCount(342)).toBe('342');
    expect(compactCount(88_000)).toBe('88k');
    expect(compactCount(4_120)).toBe('4.1k');
  });

  it('time left is rounded, and absent until there is a rate', () => {
    expect(timeLeft(10_000, 0, 9)).toBeUndefined();
    expect(timeLeft(10_000, 5, 4)).toBe('about 10 seconds left');
    expect(timeLeft(60_000, 1, 10)).toBe('about 10 minutes left');
  });

  it('every undo refusal the brief names has its own sentence', () => {
    for (const reason of [
      'undo-window-expired',
      'published-since',
      'already-undone',
      'run-in-progress',
      'no-engine',
    ]) {
      expect(UNDO_REFUSAL_COPY[reason]).toBeDefined();
      expect(undoRefusalMessage(reason)).toBe(UNDO_REFUSAL_COPY[reason]);
    }
    expect(undoRefusalMessage(undefined)).toMatch(/Try again/);
  });

  it('never prints the machinery (copy rules)', () => {
    const banned =
      /Secret Manager|service account|functions:secrets|\bPAT\b|ls-remote|bundle manifest|worker|chain|routing|Unroutable|Machine|Loading\.\.\./;
    const strings = [
      ...Object.values(UNDO_REFUSAL_COPY),
      humanReason('failed', 'worker gave up: routing chain exhausted'),
      humanReason('no-engine', 'no engine in google > deepl can translate'),
      humanReason('plural'),
    ];
    for (const text of strings) expect(text).not.toMatch(banned);
  });
});
