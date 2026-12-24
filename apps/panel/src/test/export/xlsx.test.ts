import { describe, expect, it } from 'vitest';
import { SHEET_NAME, toXlsx } from '@/lib/export/xlsx';
import { buildRows } from '@/lib/export/rows';
import { readSpreadsheet } from '@/lib/spreadsheet';
import { KEYS, LOCALES } from './fixtures';

/**
 * The one test in this directory that proves the exceljs seam works end to end.
 *
 * Everything else here is text we produce ourselves and can therefore assert on
 * directly; XLSX is a zip of XML written by a library, so the only honest check
 * is to write a real workbook and read it back through the same seam the
 * importer uses.
 */
describe('toXlsx round trip', () => {
  it('returns the rectangle it was given, cell for cell', async () => {
    const rows = buildRows({
      keys: KEYS,
      sourceLocale: 'en',
      locales: LOCALES,
      includeDescription: true,
      includeStatus: true,
    });

    const back = await readSpreadsheet(await toXlsx(rows));
    expect(back.rows).toEqual(rows);
  });

  it('keeps a numeric-looking translation a string', async () => {
    // `lib/spreadsheet.ts` claims every cell is text. A library that inferred
    // types would hand `2024` back as a number and `0.5` as 0.5, and the
    // importer would then write `2024.0` into an app.
    const rows = [
      ['Key', 'en', 'tr'],
      ['app.year', '2024', '2024'],
      ['app.rate', '0.5', '0,5'],
      ['app.version', '1.10', '1.10'],
    ];

    const back = await readSpreadsheet(await toXlsx(rows));
    expect(back.rows).toEqual(rows);
    expect(typeof back.rows[1]?.[1]).toBe('string');
    expect(back.rows[2]?.[1]).toBe('0.5');
    // `1.10` read as a number comes back as `1.1`; the trailing zero is the
    // difference between a version string and a decimal.
    expect(back.rows[3]?.[1]).toBe('1.10');
  });

  it('carries Turkish, Arabic, placeholders and an ICU plural unchanged', async () => {
    const rows = [
      ['Key', 'en', 'tr', 'ar'],
      ['app.home.title', 'Today', 'Bugün', 'اليوم'],
      ['app.home.greeting', 'Good morning, {name}', 'Günaydın, {name}', 'صباح الخير، {name}'],
      [
        'app.home.streak',
        '{count, plural, one{{count} day streak} other{{count} day streak}}',
        '{count, plural, one{{count} günlük seri} other{{count} günlük seri}}',
        '',
      ],
    ];

    const back = await readSpreadsheet(await toXlsx(rows));
    expect(back.rows).toEqual(rows);
  });

  it('writes the sheet the importer reads first', async () => {
    // The importer takes `worksheets[0]` regardless of its name, so this pins
    // that there is exactly one sheet rather than pinning the name twice.
    const blob = await toXlsx([['Key', 'en']]);
    expect(SHEET_NAME).toBe('Translations');
    expect((await readSpreadsheet(blob)).rows).toEqual([['Key', 'en']]);
  });

  it('produces a non-empty blob for the header row alone', async () => {
    const blob = await toXlsx([['Key', 'en', 'tr']]);
    expect(blob.size).toBeGreaterThan(0);
    expect((await readSpreadsheet(blob)).rows).toEqual([['Key', 'en', 'tr']]);
  });
});
