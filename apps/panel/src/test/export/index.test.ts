import { describe, expect, it } from 'vitest';
import {
  EXPORT_FORMATS,
  arbForLocale,
  buildRows,
  translationTemplate,
  exportTranslations,
  jsonForLocale,
  templateRows,
  toCsv,
  type ExportInput,
} from '@/lib/export';
import { readSpreadsheet } from '@/lib/spreadsheet';
import { KEYS, LOCALES } from './fixtures';
import { blobText, parseObject, zipEntries } from './read-back';

const INPUT: ExportInput = {
  keys: KEYS,
  sourceLocale: 'en',
  locales: LOCALES,
  includeDescription: true,
  includeStatus: true,
};

/**
 * The dialog holds no format logic: it calls these two and gets a Blob back. So
 * what is worth pinning here is the dispatch itself -- that each of the four
 * cases reaches the writer it names, and that none of them reaches a different
 * one, which a `switch` with a copy-pasted case would do silently.
 */
describe('exportTranslations', () => {
  it('writes XLSX through the spreadsheet seam', async () => {
    const back = await readSpreadsheet(await exportTranslations('xlsx', INPUT));
    expect(back.rows).toEqual(buildRows(INPUT));
  });

  it('writes CSV, BOM and all', async () => {
    const text = await blobText(await exportTranslations('csv', INPUT));
    expect(text).toBe(toCsv(buildRows(INPUT)));
    expect(Array.from(new TextEncoder().encode(text).slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
  });

  it('writes a JSON zip, one entry per locale', async () => {
    const entries = await zipEntries(await exportTranslations('json', INPUT));
    expect(Object.keys(entries).sort()).toEqual(['ar.json', 'en.json', 'tr.json']);
    expect(parseObject(entries['tr.json']!)).toEqual(jsonForLocale(KEYS, 'tr', 'en'));
  });

  it('writes an ARB zip, and passes includeDescription through to it', async () => {
    // The flag reaches ARB and nothing else: XLSX and CSV get a `Description`
    // column from it, JSON has nowhere to put one.
    const entries = await zipEntries(await exportTranslations('arb', INPUT));
    expect(Object.keys(entries).sort()).toEqual(['app_ar.arb', 'app_en.arb', 'app_tr.arb']);
    expect(parseObject(entries['app_en.arb']!)).toEqual(arbForLocale(KEYS, 'en', 'en', true));
    expect(entries['app_en.arb']).toContain('"description"');

    const without = await zipEntries(
      await exportTranslations('arb', { ...INPUT, includeDescription: false }),
    );
    expect(without['app_en.arb']).not.toContain('"description"');
  });

  it('answers every format the dialog can offer, with the mime type it declares', async () => {
    // A format whose row promised `application/zip` and whose writer returned a
    // CSV blob would download with the wrong name and open in the wrong app.
    for (const { format, mime } of EXPORT_FORMATS) {
      const blob = await exportTranslations(format, INPUT);
      expect(blob.size).toBeGreaterThan(0);
      // XLSX is written by the seam, which sets the same string from its own
      // constant; the other three set it here.
      expect(blob.type).toBe(mime);
    }
  });

  it('omits the empty cell from the two structured formats and keeps it in the two flat ones', async () => {
    // The one rule that distinguishes the pairs, checked on the actual bytes of
    // all four rather than on the row builder alone.
    const rows = buildRows(INPUT);
    const arColumn = rows[0]!.indexOf('ar');
    const rateRow = rows.find((row) => row[0] === 'app.stats.rate')!;
    expect(rateRow[arColumn]).toBe('');

    const csv = await blobText(await exportTranslations('csv', INPUT));
    expect(csv).toContain('app.stats.rate');

    const json = await zipEntries(await exportTranslations('json', INPUT));
    expect(Object.keys(parseObject(json['ar.json']!))).not.toContain('app.stats.rate');

    const arb = await zipEntries(await exportTranslations('arb', INPUT));
    expect(Object.keys(parseObject(arb['app_ar.arb']!))).not.toContain('app.stats.rate');
  });
});

describe('translationTemplate', () => {
  const input = { sourceLocale: 'en', locales: LOCALES, includeDescription: false };

  it('dispatches to the same four writers with no PROJECT keys', async () => {
    const xlsx = await readSpreadsheet(await translationTemplate('xlsx', input));
    expect(xlsx.rows).toEqual(templateRows(input));

    expect(await blobText(await translationTemplate('csv', input))).toBe(
      toCsv(templateRows(input)),
    );

    const json = await zipEntries(await translationTemplate('json', input));
    expect(json['en.json']).toBe('{}\n');

    const arb = await zipEntries(await translationTemplate('arb', input));
    expect(parseObject(arb['app_en.arb']!)).toEqual({ '@@locale': 'en' });
  });

  it('carries no key rows in any format', async () => {
    // A template that leaked the project's keys would be handed to an outside
    // translator along with every string in the app.
    for (const { format } of EXPORT_FORMATS) {
      const blob = await translationTemplate(format, input);
      const text =
        format === 'json' || format === 'arb' || format === 'xliff'
          ? Object.values(await zipEntries(blob)).join('')
          : await blobText(blob);
      expect(text).not.toContain('app.home.title');
    }
  });
});
