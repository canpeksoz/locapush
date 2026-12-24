/**
 * JSON and ARB: one file per locale, zipped.
 *
 * jszip is loaded with a dynamic import for the same reason exceljs is — it is
 * ~100 kB that nobody needs until they pick one of these two formats, and a
 * static import here would put it in the panel's first load.
 *
 * Both writers omit a cell whose status is `empty`. See `shippableText`: an
 * exported file that carried a blank string would come back through the
 * importer and overwrite a real translation with nothing.
 */

import type { KeyRecord } from '@/lib/keys';
import { ZIP_MIME } from './formats';
import { exportColumnLocales, shippableText } from './rows';

/**
 * jszip declares `export = JSZip`, so `typeof import('jszip')` is the class
 * itself and carries no `default` — while the value `import('jszip')` actually
 * produces is a synthesized namespace whose `default` IS that class. Annotating
 * the promise with `typeof import('jszip')` therefore compiles nowhere and the
 * destructure below fails to typecheck, which is what happened here.
 *
 * The shape is named once, and it is the reason `lib/spreadsheet.ts` can
 * destructure `{ Workbook }` straight out of exceljs and this cannot: exceljs
 * publishes named exports, jszip publishes one.
 */
interface JsZipModule {
  default: typeof import('jszip');
}

/** Loaded on first use, then reused. */
let zipModule: Promise<JsZipModule> | null = null;

function loadZip(): Promise<JsZipModule> {
  zipModule ??= import('jszip');
  return zipModule;
}

export interface ZipExportInput {
  keys: readonly KeyRecord[];
  sourceLocale: string;
  /** The locales to write a file for; the source locale is always one of them. */
  locales: readonly string[];
  /** ARB only: whether each key gets an `@key` entry carrying its description. */
  includeDescription?: boolean;
}

export interface ZipEntry {
  name: string;
  content: string;
}

/** Exported for XLIFF (`./xliff.ts`), the third one-file-per-language format. */
export async function zipOf(entries: readonly ZipEntry[]): Promise<Blob> {
  const { default: JSZip } = await loadZip();
  const zip = new JSZip();
  for (const entry of entries) zip.file(entry.name, entry.content);
  return zip.generateAsync({ type: 'blob', mimeType: ZIP_MIME });
}

/** Pretty-printed with a trailing newline: these files get read and edited by hand. */
function jsonText(value: Record<string, unknown>): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** One flat `{ "app.home.title": "Bugün" }` object for a locale. */
export function jsonForLocale(
  keys: readonly KeyRecord[],
  locale: string,
  sourceLocale: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const text = shippableText(key, locale, sourceLocale);
    if (text !== null) out[key.name] = text;
  }
  return out;
}

export function toJsonZip({ keys, sourceLocale, locales }: ZipExportInput): Promise<Blob> {
  const columns = exportColumnLocales(sourceLocale, locales);
  return zipOf(
    columns.map((locale) => ({
      name: `${locale}.json`,
      content: jsonText(jsonForLocale(keys, locale, sourceLocale)),
    })),
  );
}

/**
 * One locale's ARB document.
 *
 * `@@locale` comes first because that is where every ARB tool and every example
 * puts it, and a translator opening the file should see which locale it is
 * before the first string. A key's metadata goes in an `@<key>` object directly
 * after the key, which is the layout `flutter gen-l10n` writes and reads.
 */
export function arbForLocale(
  keys: readonly KeyRecord[],
  locale: string,
  sourceLocale: string,
  includeDescription: boolean,
): Record<string, unknown> {
  const out: Record<string, unknown> = { '@@locale': locale };
  for (const key of keys) {
    const text = shippableText(key, locale, sourceLocale);
    if (text === null) continue;
    out[key.name] = text;
    if (includeDescription && key.description !== '') {
      out[`@${key.name}`] = { description: key.description };
    }
  }
  return out;
}

export function toArbZip({
  keys,
  sourceLocale,
  locales,
  includeDescription = false,
}: ZipExportInput): Promise<Blob> {
  const columns = exportColumnLocales(sourceLocale, locales);
  return zipOf(
    columns.map((locale) => ({
      name: `app_${locale}.arb`,
      content: jsonText(arbForLocale(keys, locale, sourceLocale, includeDescription)),
    })),
  );
}
