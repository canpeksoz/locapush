import { describe, expect, it } from 'vitest';
import {
  EXAMPLE_KEY_PREFIX,
  EXAMPLE_MARKER,
  TEMPLATE_EXAMPLES,
  translationTemplate,
  templateRows,
} from '@/lib/export/template';
import { toCsv, UTF8_BOM } from '@/lib/export/csv';
import { EXPORT_FORMATS } from '@/lib/export/formats';
import { buildRows, DESCRIPTION_HEADER, KEY_HEADER } from '@/lib/export/rows';
import { readSpreadsheet } from '@/lib/spreadsheet';
import { LOCALES } from './fixtures';
import { blobText, parseObject, zipEntries } from './read-back';

const INPUT = { sourceLocale: 'en', locales: LOCALES, includeDescription: true };

describe('templateRows', () => {
  it('is the header row, then one row per example', () => {
    const rows = templateRows(INPUT);
    expect(rows).toHaveLength(1 + TEMPLATE_EXAMPLES.length);
    expect(rows[0]).toEqual([KEY_HEADER, DESCRIPTION_HEADER, 'en', 'tr', 'ar']);
  });

  it('marks every example row twice, because one mark is skipped past', () => {
    // The key prefix is the mark that survives a spreadsheet with the description column hidden,
    // which is how these files usually come back.
    for (const row of templateRows(INPUT).slice(1)) {
      expect(row[0]).toMatch(new RegExp(`^${EXAMPLE_KEY_PREFIX.replace('.', '\\.')}`));
      expect(row[1]).toContain(EXAMPLE_MARKER);
    }
  });

  it('puts the demonstration in the source cell and leaves every target blank', () => {
    // A filled target would have to be written in a language this project may not have. Blank is
    // also the state the importer reads as "no translation offered", which is worth demonstrating.
    for (const [index, row] of templateRows(INPUT).slice(1).entries()) {
      expect(row[2]).toBe(TEMPLATE_EXAMPLES[index]?.sourceText);
      expect(row.slice(3)).toEqual(['', '']);
    }
  });

  it('teaches the five cases an agency gets wrong, and none of them broken', () => {
    const sources = TEMPLATE_EXAMPLES.map((example) => example.sourceText);
    expect(sources.filter((text) => /\{[a-z]+\}/.test(text)).length).toBeGreaterThanOrEqual(3);
    // A plural, with a category English does not have the right to decide for other languages.
    expect(sources.some((text) => text.includes(', plural,'))).toBe(true);
    // THE ONE THAT MUST NOT BE WRONG. A template is copied from, so the apostrophe example carries
    // the DOUBLED form; a lone `'` before a brace is the mistake it exists to warn about, and
    // shipping it here would teach the defect.
    const quoted = sources.find((text) => text.includes("''"));
    expect(quoted).toBeDefined();
    expect(quoted).not.toMatch(/(^|[^'])'\{/);
  });

  it('is the same header the real export writes', () => {
    // The point of a template is that what comes back fits the importer's
    // mapping, which it only does if the two headers are the same string.
    expect(templateRows(INPUT)[0]).toEqual(
      buildRows({ keys: [], ...INPUT, includeStatus: false })[0],
    );
  });

  it('never carries a status column, whatever the caller asks for', () => {
    // Nobody types a status by hand; the import lane assigns one. A status
    // column here would be four hundred cells of busywork the importer ignores.
    for (const includeDescription of [true, false]) {
      const header = templateRows({ ...INPUT, includeDescription })[0]!;
      expect(header.filter((cell) => cell.includes('status'))).toEqual([]);
    }
  });

  it('drops Description when the caller does not want it', () => {
    expect(templateRows({ ...INPUT, includeDescription: false })[0]).toEqual([
      KEY_HEADER,
      'en',
      'tr',
      'ar',
    ]);
  });

  it('adds the source column when the caller left it out', () => {
    expect(templateRows({ ...INPUT, locales: ['tr'] })[0]).toEqual([
      KEY_HEADER,
      DESCRIPTION_HEADER,
      'en',
      'tr',
    ]);
  });
});

describe('translationTemplate', () => {
  it('writes the grid as CSV, BOM and all', async () => {
    const blob = await translationTemplate('csv', INPUT);
    expect(await blobText(blob)).toBe(toCsv(templateRows(INPUT)));
    const text = await blobText(blob);
    expect(text.startsWith(`${UTF8_BOM}Key,Description,en,tr,ar\r\n`)).toBe(true);
    // The example rows are in the bytes, not only in the row model.
    expect(text).toContain(`${EXAMPLE_KEY_PREFIX}plural`);
  });

  it('writes the header row as a real workbook', async () => {
    const back = await readSpreadsheet(await translationTemplate('xlsx', INPUT));
    expect(back.rows).toEqual(templateRows(INPUT));
  });

  it('writes JSON as the empty containers, one per locale', async () => {
    // JSON has no header row, so the useful thing to hand someone is the file
    // layout and the file names their tooling expects.
    const entries = await zipEntries(await translationTemplate('json', INPUT));
    expect(Object.keys(entries).sort()).toEqual(['ar.json', 'en.json', 'tr.json']);
    expect(entries['tr.json']).toBe('{}\n');
  });

  it('writes ARB as the empty containers, each already naming its locale', async () => {
    const entries = await zipEntries(await translationTemplate('arb', INPUT));
    expect(Object.keys(entries).sort()).toEqual(['app_ar.arb', 'app_en.arb', 'app_tr.arb']);
    expect(parseObject(entries['app_ar.arb']!)).toEqual({ '@@locale': 'ar' });
  });

  it('carries no descriptions into the ARB template, because there are no keys', async () => {
    // `includeDescription` is passed through, and this pins that passing it
    // cannot conjure an `@key` block out of an empty key list.
    const entries = await zipEntries(
      await translationTemplate('arb', { ...INPUT, includeDescription: true }),
    );
    expect(entries['app_en.arb']).not.toContain('description');
  });

  it('answers every format the dialog can offer', async () => {
    // The link follows the selected format, so a format with no template would
    // be a dead link rather than a missing feature.
    for (const { format } of EXPORT_FORMATS) {
      const blob = await translationTemplate(format, INPUT);
      expect(blob.size).toBeGreaterThan(0);
    }
  });
});
