import { describe, expect, it } from 'vitest';
import {
  buildRows,
  cellStatus,
  exportColumnLocales,
  shippableText,
  statusHeader,
  DESCRIPTION_HEADER,
  KEY_HEADER,
} from '@/lib/export/rows';
import { KEYS, LOCALES, keyRecord } from './fixtures';

describe('exportColumnLocales', () => {
  it('prepends the source locale when the caller left it out', () => {
    expect(exportColumnLocales('en', ['tr', 'ar'])).toEqual(['en', 'tr', 'ar']);
  });

  it('never adds a second source column when the source is already there', () => {
    // The dialog's normal paths already begin with the source locale, so the
    // common case must pass the list through untouched -- a duplicated `en`
    // column is two columns the importer would map to the same locale.
    expect(exportColumnLocales('en', ['en', 'tr'])).toEqual(['en', 'tr']);
  });

  it('leaves a source locale that is not first where the caller put it', () => {
    // Column order is the caller's decision; this function only guarantees the
    // source column exists.
    expect(exportColumnLocales('en', ['tr', 'en', 'ar'])).toEqual(['tr', 'en', 'ar']);
  });
});

describe('cellStatus', () => {
  it('reads a stored status', () => {
    expect(cellStatus(KEYS[0]!, 'tr')).toBe('reviewed');
  });

  it('reads an absent map entry as empty', () => {
    // A document written before a locale was added has no entry for it, and the
    // rest of the app -- the shared rollup included -- calls that `empty`.
    expect(cellStatus(KEYS[3]!, 'tr')).toBe('empty');
    expect(cellStatus(KEYS[0]!, 'de')).toBe('empty');
  });
});

describe('shippableText', () => {
  const key = keyRecord(
    'app.home.title',
    { en: 'Today', tr: 'Bugün', ar: '' },
    { en: 'source', tr: 'reviewed', ar: 'empty' },
  );

  it('ships a translated cell', () => {
    expect(shippableText(key, 'tr', 'en')).toBe('Bugün');
  });

  it('drops a cell whose stored status is empty', () => {
    expect(shippableText(key, 'ar', 'en')).toBeNull();
  });

  it('drops a blank cell even when its status claims otherwise', () => {
    // A blank string in an export file comes back through the importer and
    // overwrites a real translation with nothing, so the text test comes first
    // and does not consult the status at all.
    const lying = keyRecord('app.a', { en: 'A', tr: '' }, { en: 'source', tr: 'reviewed' });
    expect(shippableText(lying, 'tr', 'en')).toBeNull();
  });

  it('drops a translated target cell whose status entry is missing', () => {
    // Missing reads as `empty`, and `empty` is not shipped.
    expect(shippableText(KEYS[3]!, 'tr', 'en')).toBeNull();
  });

  it('ships the source cell even when the document has no status entry for it', () => {
    // The source-locale exemption. `app.paywall.cta` carries only an `ar`
    // status, so `en` reads as `empty` -- and dropping it would empty the
    // template every other locale is translated from.
    expect(cellStatus(KEYS[3]!, 'en')).toBe('empty');
    expect(shippableText(KEYS[3]!, 'en', 'en')).toBe('Start free trial');
  });

  it('still drops a blank source cell', () => {
    // The exemption is from the status half of the test only.
    const blankSource = keyRecord('app.b', { en: '' }, {});
    expect(shippableText(blankSource, 'en', 'en')).toBeNull();
  });
});

describe('buildRows headers', () => {
  const base = { keys: [], sourceLocale: 'en', locales: LOCALES } as const;

  it('is Key then the locale codes when nothing extra is asked for', () => {
    const [header] = buildRows({ ...base, includeDescription: false, includeStatus: false });
    expect(header).toEqual([KEY_HEADER, 'en', 'tr', 'ar']);
  });

  it('puts Description directly after Key', () => {
    const [header] = buildRows({ ...base, includeDescription: true, includeStatus: false });
    expect(header).toEqual([KEY_HEADER, DESCRIPTION_HEADER, 'en', 'tr', 'ar']);
  });

  it('puts each status column beside its own locale column, not in a block at the end', () => {
    // The importer maps `tr status` by looking at the header, but a human reads
    // the file left to right; a block of three status columns at the far right
    // is unreadable next to three locale columns.
    const [header] = buildRows({ ...base, includeDescription: false, includeStatus: true });
    expect(header).toEqual([
      KEY_HEADER,
      'en',
      statusHeader('en'),
      'tr',
      statusHeader('tr'),
      'ar',
      statusHeader('ar'),
    ]);
  });

  it('spells a status header as "<code> status"', () => {
    expect(statusHeader('pt-BR')).toBe('pt-BR status');
  });

  it('headers a locale by its code, never by its English name', () => {
    // `Turkish` is a header the importer maps to nothing, so a translator's
    // round trip would silently drop the column.
    const [header] = buildRows({
      ...base,
      locales: ['tr'],
      includeDescription: false,
      includeStatus: false,
    });
    expect(header).toContain('tr');
    expect(header).not.toContain('Turkish');
  });

  it('adds the missing source column to the header too', () => {
    const [header] = buildRows({
      ...base,
      locales: ['tr', 'ar'],
      includeDescription: false,
      includeStatus: false,
    });
    expect(header).toEqual([KEY_HEADER, 'en', 'tr', 'ar']);
  });
});

describe('buildRows body', () => {
  it('writes one row per key under the header, in the order given', () => {
    const rows = buildRows({
      keys: KEYS,
      sourceLocale: 'en',
      locales: LOCALES,
      includeDescription: false,
      includeStatus: false,
    });
    expect(rows).toHaveLength(KEYS.length + 1);
    expect(rows.slice(1).map((row) => row[0])).toEqual(KEYS.map((key) => key.name));
  });

  it('keeps the cells that JSON and ARB omit, blank ones and written ones alike', () => {
    // A translator needs to see which cells are still holes, and a blank cell
    // is what the importer skips -- so the spreadsheet carries what the two
    // structured formats drop. Both of `shippableText`'s reasons for dropping a
    // cell are checked, because a `buildRows` that called it would still write
    // the right thing for the blank one.
    const rows = buildRows({
      keys: KEYS,
      sourceLocale: 'en',
      locales: LOCALES,
      includeDescription: false,
      includeStatus: false,
    });
    const header = rows[0]!;
    const cell = (name: string, locale: string): string | undefined =>
      rows.find((row) => row[0] === name)?.[header.indexOf(locale)];

    // Blank text, status `empty`.
    expect(shippableText(KEYS[2]!, 'ar', 'en')).toBeNull();
    expect(cell('app.stats.rate', 'ar')).toBe('');

    // Real text, but no status entry -- dropped from JSON, kept here.
    expect(shippableText(KEYS[3]!, 'tr', 'en')).toBeNull();
    expect(cell('app.paywall.cta', 'tr')).toBe('Ücretsiz deneyin');
  });

  it('writes the cell text and its status side by side', () => {
    const rows = buildRows({
      keys: [KEYS[0]!],
      sourceLocale: 'en',
      locales: ['en', 'tr'],
      includeDescription: true,
      includeStatus: true,
    });
    expect(rows[1]).toEqual([
      'app.home.title',
      'Home screen large title',
      'Today',
      'source',
      'Bugün',
      'reviewed',
    ]);
  });

  it('writes `empty` in a status column whose map entry is missing', () => {
    const rows = buildRows({
      keys: [KEYS[3]!],
      sourceLocale: 'en',
      locales: ['en', 'tr'],
      includeDescription: false,
      includeStatus: true,
    });
    expect(rows[1]).toEqual([
      'app.paywall.cta',
      'Start free trial',
      'empty',
      'Ücretsiz deneyin',
      'empty',
    ]);
  });

  it('writes an empty string for a locale the key has never been translated into', () => {
    const rows = buildRows({
      keys: [KEYS[0]!],
      sourceLocale: 'en',
      locales: ['en', 'de'],
      includeDescription: false,
      includeStatus: false,
    });
    expect(rows[1]).toEqual(['app.home.title', 'Today', '']);
  });

  it('gives every row the width of the header', () => {
    // A short row is what silently shifts a translator's columns after they
    // paste it somewhere else.
    const rows = buildRows({
      keys: KEYS,
      sourceLocale: 'en',
      locales: LOCALES,
      includeDescription: true,
      includeStatus: true,
    });
    const width = rows[0]!.length;
    expect(width).toBe(2 + LOCALES.length * 2);
    for (const row of rows) expect(row).toHaveLength(width);
  });

  it('is the header alone when there are no keys', () => {
    const rows = buildRows({
      keys: [],
      sourceLocale: 'en',
      locales: LOCALES,
      includeDescription: false,
      includeStatus: false,
    });
    expect(rows).toHaveLength(1);
  });
});
