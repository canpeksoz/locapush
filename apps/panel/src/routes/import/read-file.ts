/**
 * A dropped file, turned into the one shape the rest of the screen understands.
 *
 * Five formats arrive and exactly one thing leaves: a {@link SheetGrid}. That is
 * `lib/import/parse`'s decision, not this module's — `gridFromEntries` exists so
 * a single-locale JSON or ARB file becomes a grid with a key column and one
 * locale column, and the mapping table, the diff and the commit then have one
 * code path instead of two. Nothing here parses anything itself.
 *
 * The one judgement this module makes is what to call a JSON/ARB file's single
 * value column, and it refuses to guess: `detectLocale` either recognises the
 * `@@locale` header or the file name, or it does not, and when it does not the
 * column is headed {@link UNDETECTED_LOCALE_HEADER} — a name the locale registry
 * cannot resolve, so `proposeMapping` leaves it on _Ignore column_ and
 * `validateMapping` tells the user to pick the locale. Naming it after the file
 * (`strings_v2` → the language "v2") is exactly the mistake `detect-locale.ts`
 * was written to avoid.
 */

import { detectLocale, type DetectedLocale } from '@/lib/import/detect-locale';
import {
  detectFormat,
  gridFromEntries,
  parseArb,
  parseCsv,
  parseJson,
  parseXlsx,
  type ImportFormat,
  type ParseNote,
} from '@/lib/import/parse';
import { parseXliff } from '@/lib/import/xliff';
import type { SheetGrid } from '@/lib/spreadsheet';

/** Every format this screen accepts, for the file picker's `accept` attribute. */
export const ACCEPTED_EXTENSIONS = '.json,.arb,.csv,.xlsx,.xlsm,.xliff,.xlf';

/**
 * The header a single-locale file gets when its locale could not be detected.
 *
 * Deliberately not a locale code and not the file name: `localeForHeader` must
 * NOT resolve it, so the column arrives unmapped and the user is asked.
 */
export const UNDETECTED_LOCALE_HEADER = 'Translation';

/** A format that actually parsed; `unknown` never reaches the screen. */
export type LoadedFormat = Exclude<ImportFormat, 'unknown'>;

export interface LoadedImportFile {
  fileName: string;
  /** Bytes, as the browser reports them; {@link formatFileSize} prints it. */
  size: number;
  format: LoadedFormat;
  grid: SheetGrid;
  /**
   * How the locale of a single-locale file was decided — `null` for CSV and
   * XLSX, whose locales are in their own header row and are the mapping table's
   * business, not this module's.
   */
  detected: DetectedLocale | null;
  /** Values that were coerced or dropped while parsing; shown under the file. */
  notes: readonly ParseNote[];
}

/** Data rows, i.e. everything under the header row. */
export function dataRowCount(grid: SheetGrid): number {
  return Math.max(0, grid.rows.length - 1);
}

export function columnCount(grid: SheetGrid): number {
  return grid.rows[0]?.length ?? 0;
}

/** `96 KB`, as the artboard prints it next to the file name. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${String(Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Read one file.
 *
 * Throws with a sentence the screen shows verbatim. A file that cannot be
 * identified, and a file with a header row and nothing under it, are both
 * failures worth saying out loud: the alternative is an empty preview that
 * looks like "this file changes nothing", which is a different claim entirely.
 */
export async function readImportFile(file: File): Promise<LoadedImportFile> {
  // The extension is asked first and on its own. XLSX is a zip, so decoding its
  // bytes as UTF-8 produces mojibake — and `detectFormat` ignores the text for
  // that extension anyway, which is why passing '' here is not a shortcut.
  const byExtension = detectFormat(file.name, '');
  const text = byExtension === 'xlsx' ? '' : await file.text();
  const format = byExtension === 'xlsx' ? 'xlsx' : detectFormat(file.name, text);

  const loaded = await load(file, format, text);

  if (dataRowCount(loaded.grid) === 0) {
    throw new Error(`${file.name} has no rows under its header. Nothing to import.`);
  }
  return loaded;
}

async function load(file: File, format: ImportFormat, text: string): Promise<LoadedImportFile> {
  switch (format) {
    case 'xlsx': {
      return { ...common(file, 'xlsx'), grid: await parseXlsx(file), detected: null, notes: [] };
    }
    case 'csv': {
      return { ...common(file, 'csv'), grid: parseCsv(text), detected: null, notes: [] };
    }
    case 'json':
    case 'arb': {
      // Both are key/value documents, and both become the same grid; the ARB
      // parser differs only in reading `@@locale` and the `@key` descriptions.
      const parsed = format === 'arb' ? parseArb(text) : parseJson(text);
      const detected = detectLocale({
        fileName: file.name,
        ...(parsed.arbLocale === undefined ? {} : { arbLocale: parsed.arbLocale }),
      });
      return {
        ...common(file, format),
        grid: gridFromEntries(parsed.entries, detected.locale ?? UNDETECTED_LOCALE_HEADER),
        detected,
        notes: parsed.notes,
      };
    }
    case 'xliff': {
      // A source and a target language at once: a grid like a two-language CSV, so the locale
      // columns are the mapping table's business and `detected` stays null, as it does for CSV.
      const parsed = parseXliff(text, {
        fileName: file.name,
        undetectedHeader: UNDETECTED_LOCALE_HEADER,
      });
      return { ...common(file, 'xliff'), grid: parsed.grid, detected: null, notes: parsed.notes };
    }
    case 'unknown': {
      throw new Error(
        `${file.name} is not a JSON, ARB, CSV, XLSX or XLIFF file the panel can read. Nothing was read.`,
      );
    }
  }
}

function common(
  file: File,
  format: LoadedFormat,
): { fileName: string; size: number; format: LoadedFormat } {
  return { fileName: file.name, size: file.size, format };
}
