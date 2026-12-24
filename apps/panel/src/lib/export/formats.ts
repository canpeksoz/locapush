/**
 * The five export formats, with the one-line descriptions the design gives them.
 *
 * The list is data rather than four hard-coded cards so the dialog, the button
 * label and the template link all read the same row: the design's `Export XLSX`
 * button and its `Download template` link must never disagree about which
 * format is selected.
 */

export type ExportFormat = 'xlsx' | 'csv' | 'json' | 'arb' | 'xliff';

export interface ExportFormatInfo {
  format: ExportFormat;
  /** As the card is labelled, and as the primary button spells it. */
  label: string;
  /** The design's one-liner under the label. */
  description: string;
  /** File extension, without the dot. JSON and ARB are both delivered zipped. */
  extension: string;
  /** What a download of this format is; used for the accessible description. */
  mime: string;
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const CSV_MIME = 'text/csv;charset=utf-8';
export const ZIP_MIME = 'application/zip';

/** Reading order of the format cards (two per row). */
export const EXPORT_FORMATS: readonly ExportFormatInfo[] = [
  {
    format: 'xlsx',
    label: 'XLSX',
    description: 'One sheet, one column per language',
    extension: 'xlsx',
    mime: XLSX_MIME,
  },
  {
    format: 'csv',
    label: 'CSV',
    description: 'Same layout, plain text',
    extension: 'csv',
    mime: CSV_MIME,
  },
  {
    format: 'json',
    label: 'JSON',
    description: 'One file per language, zipped',
    extension: 'zip',
    mime: ZIP_MIME,
  },
  {
    format: 'arb',
    label: 'ARB',
    description: 'One file per language, zipped',
    extension: 'zip',
    mime: ZIP_MIME,
  },
  // Product ruling 2026-11-17. Last, so the four cards above keep their places;
  // the v2 page's two-column grid puts it alone on a third row.
  {
    format: 'xliff',
    label: 'XLIFF',
    description: 'One file per language, zipped',
    extension: 'zip',
    mime: ZIP_MIME,
  },
];

/** XLSX is preselected; it is the format a translator is most likely to open. */
export const DEFAULT_EXPORT_FORMAT: ExportFormat = 'xlsx';

export function formatInfo(format: ExportFormat): ExportFormatInfo {
  const found = EXPORT_FORMATS.find((entry) => entry.format === format);
  // Unreachable while `ExportFormat` and `EXPORT_FORMATS` agree, which a test
  // pins; the throw is here so a fifth format added to the union cannot ship a
  // silently unlabelled button.
  if (found === undefined) throw new Error(`Unknown export format: ${String(format)}`);
  return found;
}
