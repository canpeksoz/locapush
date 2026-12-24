/**
 * XLSX, through the seam.
 *
 * `lib/spreadsheet.ts` is the only place exceljs is named, and it imports the
 * library dynamically so XLSX lands in its own chunk. Going through
 * `writeSpreadsheet` rather than reaching for exceljs here is what keeps that
 * true: a static import anywhere in this directory would pull ~900 kB into the
 * panel's first load, for a feature nobody uses until they open this dialog.
 */

import { writeSpreadsheet } from '@/lib/spreadsheet';

/** What the single sheet is called; the importer reads the first sheet regardless. */
export const SHEET_NAME = 'Translations';

export function toXlsx(rows: readonly (readonly string[])[]): Promise<Blob> {
  return writeSpreadsheet(
    SHEET_NAME,
    rows.map((row) => [...row]),
  );
}
