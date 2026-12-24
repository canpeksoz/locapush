/**
 * CSV, RFC 4180, with a UTF-8 BOM.
 *
 * The BOM is not decoration. Excel on Windows opens a `.csv` with no byte-order
 * mark using the system code page — cp1252 in Western Europe, cp1254 in Turkey
 * — so `Bugün` arrives as `BugÃ¼n` and `اليوم` as a row of question marks. The
 * three bytes `EF BB BF` are what make Excel read the file as UTF-8, and this
 * export exists to be opened in Excel by a translator we cannot configure. A
 * test asserts those three bytes come first.
 */

import { CSV_MIME } from './formats';

/** U+FEFF; encoded as UTF-8 this is the three bytes EF BB BF. */
export const UTF8_BOM = '\uFEFF';

/** RFC 4180: records are separated by CRLF. */
const RECORD_SEPARATOR = '\r\n';

/** A field must be quoted if it contains a comma, a quote or a line break. */
const NEEDS_QUOTING = /["\r\n,]/;

function csvField(value: string): string {
  if (!NEEDS_QUOTING.test(value)) return value;
  // RFC 4180 escapes a quote by doubling it, inside a quoted field.
  return `"${value.replaceAll('"', '""')}"`;
}

/**
 * The rows as CSV text, BOM first and a trailing CRLF.
 *
 * RFC 4180 makes the final CRLF optional; it is written because a text file
 * ending mid-line is what makes some editors and `git diff` report a change
 * that is not there.
 */
export function toCsv(rows: readonly (readonly string[])[]): string {
  if (rows.length === 0) return UTF8_BOM;
  const body = rows.map((row) => row.map(csvField).join(',')).join(RECORD_SEPARATOR);
  return `${UTF8_BOM}${body}${RECORD_SEPARATOR}`;
}

/** The same text as a downloadable Blob. */
export function csvBlob(csv: string): Blob {
  return new Blob([csv], { type: CSV_MIME });
}
