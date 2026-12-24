/**
 * Item 3: an export leaves deprecated keys out unless `includeDeprecated` is set, in every format.
 * The published bundle is not an export: it carries them whatever this says (the bundle contract
 * tests pin that).
 */
import { describe, expect, it } from 'vitest';
import {
  EXPORT_FORMATS,
  buildRows,
  exportTranslations,
  exportableKeys,
  type ExportFormat,
  type ExportInput,
} from '@/lib/export';
import type { KeyRecord } from '@/lib/keys';
import { readSpreadsheet } from '@/lib/spreadsheet';
import { KEYS, LOCALES, keyRecord } from './fixtures';
import { blobText, zipEntries } from './read-back';

const RETIRED: KeyRecord = {
  ...keyRecord(
    'app.legacy.banner',
    { en: 'Old banner', tr: 'Eski afiş', ar: 'لافتة قديمة' },
    { en: 'source', tr: 'reviewed', ar: 'reviewed' },
    'Retired in 2.0',
  ),
  deprecated: true,
};

const INPUT: ExportInput = {
  keys: [...KEYS, RETIRED],
  sourceLocale: 'en',
  locales: LOCALES,
  includeDescription: true,
  includeStatus: true,
};

/** Every byte of the file as text, whatever the format: the spreadsheet as its cells. */
async function fileText(format: ExportFormat, input: ExportInput): Promise<string> {
  const blob = await exportTranslations(format, input);
  if (format === 'xlsx') return JSON.stringify((await readSpreadsheet(blob)).rows);
  if (format === 'csv') return blobText(blob);
  return Object.values(await zipEntries(blob)).join('\n');
}

describe('exporting deprecated keys', () => {
  it.each(EXPORT_FORMATS.map((info) => info.format))(
    '%s: left out by default, in when includeDeprecated is set',
    async (format) => {
      const without = await fileText(format, INPUT);
      // Liveness control: the file is about real keys, so the absence below means something.
      expect(without).toContain('app.home.title');
      expect(without).not.toContain('app.legacy.banner');
      expect(without).not.toContain('Eski afiş');

      const withIt = await fileText(format, { ...INPUT, includeDeprecated: true });
      expect(withIt).toContain('app.legacy.banner');
      expect(withIt).toContain('Eski afiş');
    },
  );

  it('an explicit false is the same as leaving it out', () => {
    expect(buildRows({ ...INPUT, includeDeprecated: false })).toEqual(buildRows(INPUT));
    expect(buildRows(INPUT)).toHaveLength(KEYS.length + 1);
    expect(buildRows({ ...INPUT, includeDeprecated: true })).toHaveLength(KEYS.length + 2);
  });

  it('exportableKeys keeps the order, and treats deprecated: false as live', () => {
    const live = { ...RETIRED, deprecated: false };
    expect(exportableKeys([RETIRED, ...KEYS, live], false)).toEqual([...KEYS, live]);
    expect(exportableKeys([RETIRED, ...KEYS], true)).toEqual([RETIRED, ...KEYS]);
  });
});
