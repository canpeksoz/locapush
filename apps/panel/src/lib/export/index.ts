/**
 * The export lane: one row model, five writers, and the two names a download
 * needs.
 *
 * Nothing here reads Firestore or React state. The dialog hands these functions
 * the keys it was given as props and gets a Blob back, which is what makes
 * every rule in this directory — the BOM, the omitted `empty` cell, the column
 * order — testable on bytes instead of on a mock.
 */

import { csvBlob, toCsv } from './csv';
import type { ExportFormat } from './formats';
import { buildRows, exportableKeys, type BuildRowsInput } from './rows';
import { toXlsx } from './xlsx';
import { toXliffZip } from './xliff';
import { toArbZip, toJsonZip } from './zip';

export type { ExportFormat, ExportFormatInfo } from './formats';
export { EXPORT_FORMATS, DEFAULT_EXPORT_FORMAT, formatInfo, CSV_MIME, ZIP_MIME } from './formats';
export type { BuildRowsInput } from './rows';
export {
  buildRows,
  cellStatus,
  exportableKeys,
  exportColumnLocales,
  shippableText,
  statusHeader,
  DESCRIPTION_HEADER,
  KEY_HEADER,
} from './rows';
export { toCsv, csvBlob, UTF8_BOM } from './csv';
export { toXlsx, SHEET_NAME } from './xlsx';
export { toArbZip, toJsonZip, arbForLocale, jsonForLocale, type ZipExportInput } from './zip';
export {
  toXliffZip,
  xliffForLocale,
  xliffState,
  escapeXmlText,
  escapeXmlAttribute,
  xmlLegal,
  XLIFF_NAMESPACE,
  XLIFF_DEFAULT_ORIGINAL,
  type XliffInput,
  type XliffZipInput,
} from './xliff';
export {
  translationTemplate,
  templateRows,
  TEMPLATE_EXAMPLES,
  EXAMPLE_MARKER,
  EXAMPLE_KEY_PREFIX,
  type TemplateExample,
  type TemplateInput,
} from './template';
export { downloadBlob, exportFileName, isoDate, slugify, templateFileName } from './download';
export { localeCodeList, localeNameList, orderLocales } from './locales';

/** Everything a full export needs, whichever format is chosen. */
export interface ExportInput extends BuildRowsInput {
  /** XLIFF's `original` attribute. Absent, the file says `translations`. */
  projectName?: string;
}

/**
 * The chosen format's bytes. One switch, so the dialog holds no format logic.
 *
 * Item 3: deprecated keys are dropped HERE, once, for every format (the rows for XLSX and CSV, the
 * zips for JSON, ARB and XLIFF), unless `includeDeprecated` is set.
 */
export function exportTranslations(format: ExportFormat, input: ExportInput): Promise<Blob> {
  const keys = exportableKeys(input.keys, input.includeDeprecated);
  switch (format) {
    case 'xlsx':
      return toXlsx(buildRows(input));
    case 'csv':
      return Promise.resolve(csvBlob(toCsv(buildRows(input))));
    case 'json':
      return toJsonZip({
        keys,
        sourceLocale: input.sourceLocale,
        locales: input.locales,
      });
    case 'arb':
      return toArbZip({
        keys,
        sourceLocale: input.sourceLocale,
        locales: input.locales,
        includeDescription: input.includeDescription,
      });
    case 'xliff':
      return toXliffZip({
        keys,
        sourceLocale: input.sourceLocale,
        locales: input.locales,
        original: input.projectName ?? '',
        includeDescription: input.includeDescription,
      });
  }
}
