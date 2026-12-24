/**
 * The one place XLSX is read and written.
 *
 * It is a seam, and the reason is worth keeping. The build document names
 * SheetJS, and SheetJS could not be installed here safely:
 *
 * - its npm package has been frozen at 0.18.5 since 2022, and that release
 *   carries unpatched parser advisories (prototype pollution, ReDoS) fixed only
 *   in 0.19.3+. An importer feeds it a file a human just received from a
 *   translator, which is exactly untrusted input;
 * - its own channel (`cdn.sheetjs.com`) serves the patched build, but
 *   `pnpm add <url>.tgz` writes a lockfile entry with no `integrity` field and
 *   every later install then fails with ERR_PNPM_MISSING_TARBALL_INTEGRITY.
 *   Measured: it broke `pnpm install --frozen-lockfile` here until the
 *   dependency was removed again.
 *
 * So this uses exceljs, which is maintained, on npm, and declares a `browser`
 * entry point (`dist/exceljs.min.js`) that carries its own dependencies — no
 * node polyfills in the bundle. Everything else in the import and export paths
 * is written against the two functions below rather than against a library, so
 * changing this decision is one file.
 *
 * CSV, JSON and ARB do not come through here. They are text, parsed by our own
 * code.
 *
 * exceljs is loaded with a dynamic import so it lands in its own chunk.
 * Measured: importing it statically took the panel's bundle from 1,173 kB to
 * 2,104 kB (353 to 609 kB gzipped) — nearly double the first load, for a
 * feature nobody uses until they open Import or Export.
 */

import type { ImportedStatus } from '@locapush/shared';

/** Loaded on first use, then reused. */
let excelModule: Promise<typeof import('exceljs')> | null = null;

function loadExcel(): Promise<typeof import('exceljs')> {
  excelModule ??= import('exceljs');
  return excelModule;
}

/** A sheet as a rectangle of strings. Row 0 is the header row. */
export interface SheetGrid {
  rows: string[][];
  /**
   * The status the file states for each cell, aligned with `rows` (same row and column), when
   * the format carries one: only XLIFF does (`state`). `undefined` where the file says nothing,
   * and the whole field absent for CSV, XLSX, JSON and ARB.
   */
  statuses?: (ImportedStatus | undefined)[][];
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * Every cell becomes a string.
 *
 * A key, a locale code and a translation are all text, and a spreadsheet will
 * hand back numbers, dates, formula results and rich text runs regardless of
 * what a column is for — a translation reading `2024` must not arrive as the
 * number 2024 and then be written back as `2024.0`.
 */
function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    const record: { text?: unknown; result?: unknown; richText?: { text?: unknown }[] } = value;
    if (Array.isArray(record.richText)) {
      return record.richText.map((run) => cellText(run.text)).join('');
    }
    // A hyperlink cell carries `text`; a formula cell carries `result`.
    if (record.text !== undefined) return cellText(record.text);
    if (record.result !== undefined) return cellText(record.result);
    // An unrecognised cell object is not text. `String(value)` here would write
    // the literal "[object Object]" into somebody's translation, which is worse
    // than an empty cell: an empty cell is skipped by the importer, and
    // "[object Object]" would ship to an app.
    return '';
  }
  return '';
}

export async function readSpreadsheet(file: Blob): Promise<SheetGrid> {
  const { Workbook } = await loadExcel();
  const workbook = new Workbook();
  await workbook.xlsx.load(await file.arrayBuffer());

  const sheet = workbook.worksheets[0];
  if (!sheet) return { rows: [] };

  // `rowCount`/`columnCount` describe the used range, and eachRow skips empty
  // rows — which would silently shift every row after a blank one. Index
  // explicitly so a blank row stays a blank row.
  const rows: string[][] = [];
  const width = sheet.columnCount;
  for (let r = 1; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r);
    const cells: string[] = [];
    for (let c = 1; c <= width; c += 1) {
      cells.push(cellText(row.getCell(c).value).trim());
    }
    rows.push(cells);
  }
  return { rows };
}

export async function writeSpreadsheet(sheetName: string, rows: string[][]): Promise<Blob> {
  const { Workbook } = await loadExcel();
  const workbook = new Workbook();
  const sheet = workbook.addWorksheet(sheetName);
  for (const row of rows) sheet.addRow(row);

  // The header row is the only formatting worth carrying: a translator opening
  // this needs to know which column is which after scrolling.
  if (rows.length > 0) {
    sheet.getRow(1).font = { bold: true };
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Blob([buffer], { type: XLSX_MIME });
}

/** True because a real implementation is wired in; callers no longer hide XLSX. */
export const XLSX_AVAILABLE = true;
