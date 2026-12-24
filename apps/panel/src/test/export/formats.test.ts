import { describe, expect, it } from 'vitest';
import {
  CSV_MIME,
  DEFAULT_EXPORT_FORMAT,
  EXPORT_FORMATS,
  ZIP_MIME,
  formatInfo,
  type ExportFormat,
} from '@/lib/export/formats';

/**
 * Every member of the `ExportFormat` union, written out.
 *
 * `Record<ExportFormat, true>` is what makes this list a compiler error the day
 * a fifth format joins the union: the object below stops typechecking until the
 * new member is added here, and the test then fails until `EXPORT_FORMATS` has
 * a row for it too. That pairing is what `formatInfo`'s unreachable throw
 * refers to.
 */
const UNION_MEMBERS: Record<ExportFormat, true> = {
  xlsx: true,
  csv: true,
  json: true,
  arb: true,
  xliff: true,
};

describe('EXPORT_FORMATS and the ExportFormat union', () => {
  it('has exactly one row per union member', () => {
    const rows = EXPORT_FORMATS.map((entry) => entry.format).sort();
    expect(rows).toEqual(Object.keys(UNION_MEMBERS).sort());
    expect(new Set(rows).size).toBe(rows.length);
  });

  it('resolves every union member through formatInfo', () => {
    for (const format of Object.keys(UNION_MEMBERS) as ExportFormat[]) {
      expect(formatInfo(format).format).toBe(format);
    }
  });

  it('throws rather than returning an unlabelled row for a format it does not know', () => {
    // Reached only by a union member with no row, which is the case the test
    // above forbids -- but a silently unlabelled `Export undefined` button is
    // what would ship if this returned `undefined` instead.
    expect(() => formatInfo('yaml' as unknown as ExportFormat)).toThrow(
      'Unknown export format: yaml',
    );
  });
});

describe('the format rows themselves', () => {
  it('is in the reading order of the format cards, XLIFF last so the first four keep their places', () => {
    expect(EXPORT_FORMATS.map((entry) => entry.format)).toEqual([
      'xlsx',
      'csv',
      'json',
      'arb',
      'xliff',
    ]);
  });

  it('gives every row a label, a description, an extension and a mime type', () => {
    // A blank string in any of these is a card with a hole in it; the dialog
    // reads all four.
    for (const entry of EXPORT_FORMATS) {
      expect(entry.label).not.toBe('');
      expect(entry.description).not.toBe('');
      expect(entry.extension).not.toBe('');
      expect(entry.mime).not.toBe('');
      expect(entry.extension.startsWith('.')).toBe(false);
    }
  });

  it('delivers JSON, ARB and XLIFF zipped, and says so in both the extension and the mime', () => {
    expect(formatInfo('json').extension).toBe('zip');
    expect(formatInfo('arb').extension).toBe('zip');
    expect(formatInfo('xliff').extension).toBe('zip');
    expect(formatInfo('json').mime).toBe(ZIP_MIME);
    expect(formatInfo('arb').mime).toBe(ZIP_MIME);
    expect(formatInfo('xliff').mime).toBe(ZIP_MIME);
  });

  it('gives CSV the mime type that names its charset', () => {
    expect(formatInfo('csv').mime).toBe(CSV_MIME);
    expect(CSV_MIME).toBe('text/csv;charset=utf-8');
  });

  it('labels a format the way the primary button spells it', () => {
    // The button reads `Export XLSX`, so the label is the word alone.
    expect(EXPORT_FORMATS.map((entry) => entry.label)).toEqual([
      'XLSX',
      'CSV',
      'JSON',
      'ARB',
      'XLIFF',
    ]);
  });

  it('preselects a format that has a row', () => {
    expect(formatInfo(DEFAULT_EXPORT_FORMAT).format).toBe('xlsx');
  });
});
