import { describe, expect, it } from 'vitest';
import { readSpreadsheet, writeSpreadsheet } from '@/lib/spreadsheet';

describe('spreadsheet round trip', () => {
  it('survives Turkish, Arabic, placeholders and ICU plurals', async () => {
    const rows = [
      ['Key', 'Description', 'en', 'tr', 'ar'],
      ['app.home.title', 'Home title', 'Today', 'Bugün', 'اليوم'],
      [
        'app.home.greeting',
        'Under title',
        'Good morning, {name}',
        'Günaydın, {name}',
        'صباح الخير، {name}',
      ],
      [
        'app.home.streak',
        'Plural',
        '{count, plural, one{{count} day streak} other{{count} day streak}}',
        '{count, plural, one{{count} günlük seri} other{{count} günlük seri}}',
        '',
      ],
    ];

    const blob = await writeSpreadsheet('Translations', rows);
    expect(blob.size).toBeGreaterThan(0);

    const back = await readSpreadsheet(blob);
    expect(back.rows).toEqual(rows);
  });

  it('reads a numeric-looking translation as text, not as a number', async () => {
    // A translation of "2024" must not come back as 2024 and go out as "2024.0".
    const blob = await writeSpreadsheet('S', [
      ['Key', 'en'],
      ['app.year', '2024'],
    ]);
    const back = await readSpreadsheet(blob);
    expect(back.rows[1]?.[1]).toBe('2024');
    expect(typeof back.rows[1]?.[1]).toBe('string');
  });

  it('keeps a blank row blank instead of shifting the rows after it', async () => {
    // exceljs's eachRow skips empty rows; indexing explicitly is what stops a
    // gap in a translator's file from silently misaligning everything below it.
    const rows = [
      ['Key', 'en'],
      ['a.one', 'One'],
      ['', ''],
      ['a.two', 'Two'],
    ];
    const back = await readSpreadsheet(await writeSpreadsheet('S', rows));
    expect(back.rows).toHaveLength(4);
    expect(back.rows[2]).toEqual(['', '']);
    expect(back.rows[3]).toEqual(['a.two', 'Two']);
  });
  it('reads an unrecognised cell object as empty, never as "[object Object]"', async () => {
    // Reached by writing a cell exceljs models as an object we do not know —
    // the importer skips an empty cell, whereas "[object Object]" would be
    // imported as a translation and published to an app.
    const { readSpreadsheet: read } = await import('@/lib/spreadsheet');
    const { Workbook } = await import('exceljs');
    const workbook = new Workbook();
    const sheet = workbook.addWorksheet('S');
    sheet.addRow(['Key', 'en']);
    const row = sheet.addRow(['a.one', '']);
    // A hyperlink-less object with neither `text` nor `result` nor `richText`.
    row.getCell(2).value = { formula: 'A1', date1904: false };
    const blob = new Blob([await workbook.xlsx.writeBuffer()]);

    const back = await read(blob);
    expect(back.rows[1]?.[1]).toBe('');
  });
});
