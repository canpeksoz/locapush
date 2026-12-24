/**
 * A file a translator sent back, turned into rows.
 *
 * Five formats arrive here and two shapes leave. JSON and ARB are key/value
 * documents, so they parse to {@link ParsedEntry} lists. CSV and XLSX are
 * grids, and a grid may hold many locales at once, so they parse to a
 * {@link SheetGrid}; so does XLIFF (`./xliff.ts`), which carries a source and a
 * target language at once and so is the multi-column case, not the one-locale
 * one. {@link module:lib/import/mapping} then maps the grid column by column. {@link gridFromEntries} bridges the two, so the diff has exactly one
 * code path regardless of what was uploaded.
 *
 * XLSX is read through `lib/spreadsheet`, which is the one place the workbook
 * library is allowed to be touched. CSV is parsed here, by hand, and that is a
 * decision: RFC 4180 is a few dozen lines of state machine, and the file being
 * parsed is untrusted input a human just received by email. The tests in
 * `test/import/parse-csv.test.ts` are what justify not adding a dependency —
 * quoted commas, escaped quotes, an embedded newline, CRLF, a BOM and a short
 * row are all pinned there.
 *
 * Nothing in this file guesses. A format it cannot identify comes back as
 * `unknown` so the caller can say so, and a value it cannot turn into a string
 * is recorded in {@link ParsedFile.notes} rather than dropped in silence.
 */

import { readSpreadsheet, type SheetGrid } from '@/lib/spreadsheet';
import { looksLikeXliff } from './xliff';

/** The formats the importer accepts, plus the verdict "I could not tell". */
export type ImportFormat = 'json' | 'arb' | 'csv' | 'xlsx' | 'xliff' | 'unknown';

/** One key/value pair out of a JSON or ARB file. */
export interface ParsedEntry {
  key: string;
  value: string;
  /** ARB `@key` metadata, or a description column; absent when the file has none. */
  description?: string;
}

/**
 * What happened to a value that was not a string.
 *
 * Numbers and booleans are stringified, matching `lib/spreadsheet`'s rule that
 * every cell is text — a translation reading `2024` must import the same way
 * whether it arrived in a spreadsheet or in a JSON file. `null` and anything
 * structural (an array, an empty object) carries no translation and is dropped.
 */
export type ParseNoteKind =
  | 'coerced-number'
  | 'coerced-boolean'
  | 'dropped-null'
  | 'dropped-unsupported'
  /** XLIFF: a unit holding `<x/>`, `<ph>` or other native-code markup, not read at all. */
  | 'refused-inline-code'
  /** XLIFF: a key repeated with different text for the same language; the first was kept. */
  | 'duplicate-key';

export interface ParseNote {
  key: string;
  kind: ParseNoteKind;
}

export interface ParsedFile {
  entries: ParsedEntry[];
  notes: ParseNote[];
  /** An ARB's `@@locale` header, when it has one. */
  arbLocale?: string;
}

/**
 * A UTF-8 BOM is a byte-order mark, not part of the first key.
 *
 * Kept deliberately, and worth knowing that NO test can distinguish it: U+FEFF
 * is in the spec's WhiteSpace set, so `String.prototype.trim` already removes
 * it, and both callers trim before they look at anything (`parseCsv` trims
 * every cell, `asJsonObject` trims before testing for `{`). Deleting the body
 * of this function leaves the whole suite green — measured. It stays because
 * the two trims are there for other reasons and could reasonably move, and
 * because a BOM in the middle of a decision about the first character should
 * be handled where it is named rather than by accident somewhere else.
 */
function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot === -1 ? '' : fileName.slice(dot + 1).toLowerCase();
}

/** The parsed object, or null when the text is not a JSON object at all. */
function asJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = stripBom(text).trim();
  if (!trimmed.startsWith('{')) return null;
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * An ARB is JSON, so the extension cannot settle it: `@@locale` and the `@key`
 * description blocks are the only difference, and they are what an importer
 * needs to read differently.
 */
function hasArbMetadata(object: Record<string, unknown>): boolean {
  return Object.keys(object).some((key) => key.startsWith('@'));
}

/** Two columns on the first line is the weakest honest evidence of a CSV. */
function looksLikeCsv(text: string): boolean {
  const body = stripBom(text).trim();
  if (body === '') return false;
  const firstLine = body.split(/\r?\n/, 1)[0] ?? '';
  return firstLine.includes(',');
}

/**
 * The extension first, then the content — and `unknown` rather than a guess.
 *
 * The content overrules the extension in the two cases where the extension is
 * known to lie: a `.json` file that is really an ARB, and a `.csv` or
 * extensionless file whose body is a JSON object (a translator saving from the
 * wrong menu). `text` is ignored for XLSX, which is a zip and has no useful
 * text form; the caller passes whatever it has, including an empty string.
 */
export function detectFormat(fileName: string, text: string): ImportFormat {
  const extension = extensionOf(fileName);
  if (extension === 'xlsx' || extension === 'xlsm') return 'xlsx';
  // XLIFF is believed by its extension; a malformed one is refused by the parser with a sentence
  // that says so, which is more use than "not a file the panel can read".
  if (extension === 'xliff' || extension === 'xlf') return 'xliff';

  const object = asJsonObject(text);

  if (extension === 'arb') return object === null ? 'unknown' : 'arb';
  if (extension === 'json' || extension === 'csv' || extension === '') {
    if (object !== null) return hasArbMetadata(object) ? 'arb' : 'json';
    if (extension === 'json') return 'unknown';
    if (extension === 'csv') return 'csv';
    if (looksLikeXliff(text)) return 'xliff';
    return looksLikeCsv(text) ? 'csv' : 'unknown';
  }

  // An extension nobody here recognises: fall back to the content, and say
  // `unknown` when the content does not answer either.
  if (object !== null) return hasArbMetadata(object) ? 'arb' : 'json';
  if (looksLikeXliff(text)) return 'xliff';
  return looksLikeCsv(text) ? 'csv' : 'unknown';
}

/** A leaf value to text, recording anything that was not already a string. */
function leafText(key: string, value: unknown, notes: ParseNote[]): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') {
    notes.push({ key, kind: 'coerced-number' });
    return String(value);
  }
  if (typeof value === 'boolean') {
    notes.push({ key, kind: 'coerced-boolean' });
    return String(value);
  }
  if (value === null) {
    notes.push({ key, kind: 'dropped-null' });
    return null;
  }
  notes.push({ key, kind: 'dropped-unsupported' });
  return null;
}

/**
 * Objects become dotted key paths; everything else becomes one entry.
 *
 * Mixed depth is not a special case — an object and a string can sit side by
 * side at the same level, and each is handled where it is found, which is what
 * makes a half-nested file importable instead of rejected.
 */
function flatten(value: unknown, prefix: string, entries: ParsedEntry[], notes: ParseNote[]): void {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0) {
      notes.push({ key: prefix, kind: 'dropped-unsupported' });
      return;
    }
    for (const key of keys) {
      const child = (value as Record<string, unknown>)[key];
      flatten(child, prefix === '' ? key : `${prefix}.${key}`, entries, notes);
    }
    return;
  }
  const text = leafText(prefix, value, notes);
  if (text !== null) entries.push({ key: prefix, value: text });
}

/** Thrown when a file claims to be JSON and is not; the caller shows the message. */
function jsonObjectOrThrow(text: string, label: string): Record<string, unknown> {
  const object = asJsonObject(text);
  if (object === null) {
    throw new Error(`This file is not a valid ${label} object.`);
  }
  return object;
}

/**
 * Flat and nested JSON, flattened to the dotted key names the project stores.
 *
 * `{"app.home.title": "Today"}` and `{"app": {"home": {"title": "Today"}}}`
 * therefore produce the same entry, which is the point: two tools export the
 * same catalogue in those two shapes and an importer must not care.
 */
export function parseJson(text: string): ParsedFile {
  const object = jsonObjectOrThrow(text, 'JSON');
  const entries: ParsedEntry[] = [];
  const notes: ParseNote[] = [];
  flatten(object, '', entries, notes);
  return { entries, notes };
}

/**
 * An ARB: values, the `@@locale` header, and the `@key` blocks that are where
 * an ARB's descriptions come from.
 *
 * `@@`-prefixed keys are file metadata and `@`-prefixed keys are per-key
 * metadata; neither is a translation. ARB is a flat format by specification, so
 * a nested object under a translation key is not flattened here — it is
 * recorded as unsupported, because a nested ARB is a malformed ARB and quietly
 * inventing dotted keys for it would import nonsense.
 */
export function parseArb(text: string): ParsedFile {
  const object = jsonObjectOrThrow(text, 'ARB');
  const entries: ParsedEntry[] = [];
  const notes: ParseNote[] = [];
  const descriptions = new Map<string, string>();
  let arbLocale: string | undefined;

  for (const [key, value] of Object.entries(object)) {
    if (key.startsWith('@@')) {
      if (key === '@@locale' && typeof value === 'string') arbLocale = value;
      continue;
    }
    if (key.startsWith('@')) {
      const name = key.slice(1);
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        const description = (value as Record<string, unknown>).description;
        if (typeof description === 'string' && description !== '') {
          descriptions.set(name, description);
        }
      }
      continue;
    }
    const leaf = leafText(key, value, notes);
    if (leaf !== null) entries.push({ key, value: leaf });
  }

  // Second pass: `@key` may appear before or after the key it describes.
  for (const entry of entries) {
    const description = descriptions.get(entry.key);
    if (description !== undefined) entry.description = description;
  }

  return arbLocale === undefined ? { entries, notes } : { entries, notes, arbLocale };
}

/**
 * RFC 4180 by hand: quoted fields, `""` escapes, embedded commas and newlines,
 * CRLF or LF line endings, and a leading BOM stripped.
 *
 * Two deliberate departures from the letter of the RFC, both to match what the
 * rest of the importer already does:
 *
 * - a row with fewer cells than the header stays short. The diff reads a
 *   missing cell as "no value", which is the same thing an empty cell means, so
 *   padding here would only hide a ragged file;
 * - every cell is trimmed, exactly as `readSpreadsheet` trims, and a quoted
 *   cell is trimmed too. The same catalogue must import identically whether it
 *   arrives as CSV or XLSX, and a translation that depends on leading
 *   whitespace does not survive a spreadsheet round trip anyway. It is the
 *   cell's EDGES that go: an embedded newline and the indentation after it are
 *   part of the value and are untouched, so `"  Line one\n  Line two  "`
 *   imports as `Line one\n  Line two`.
 */
export function parseCsv(text: string): SheetGrid {
  const input = stripBom(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let index = 0;

  const endField = (): void => {
    row.push(field.trim());
    field = '';
  };
  const endRow = (): void => {
    endField();
    rows.push(row);
    row = [];
  };

  while (index < input.length) {
    const char = input[index] ?? '';

    if (quoted) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        quoted = false;
        index += 1;
        continue;
      }
      field += char;
      index += 1;
      continue;
    }

    // A quote opens a quoted field only at the start of that field; anywhere
    // else it is a literal character, e.g. `12" pizza`.
    if (char === '"' && field.trim() === '') {
      quoted = true;
      field = '';
      index += 1;
      continue;
    }
    if (char === ',') {
      endField();
      index += 1;
      continue;
    }
    if (char === '\r') {
      endRow();
      index += input[index + 1] === '\n' ? 2 : 1;
      continue;
    }
    if (char === '\n') {
      endRow();
      index += 1;
      continue;
    }
    field += char;
    index += 1;
  }

  // A file that ends with a newline has already pushed its last row; one that
  // ends mid-record still owes it.
  if (field !== '' || row.length > 0) endRow();

  return { rows };
}

/** XLSX goes through the seam, never through a library imported here. */
export async function parseXlsx(file: Blob): Promise<SheetGrid> {
  return readSpreadsheet(file);
}

/**
 * A single-locale JSON or ARB file, presented as the grid the mapper and the
 * diff already understand.
 *
 * This is why there is one diff instead of two: a JSON file is a grid with a
 * key column, an optional description column and exactly one locale column.
 */
export function gridFromEntries(entries: readonly ParsedEntry[], locale: string): SheetGrid {
  const hasDescriptions = entries.some(
    (entry) => entry.description !== undefined && entry.description !== '',
  );
  const header = hasDescriptions ? ['Key', 'Description', locale] : ['Key', locale];
  const rows: string[][] = [header];
  for (const entry of entries) {
    rows.push(
      hasDescriptions
        ? [entry.key, entry.description ?? '', entry.value]
        : [entry.key, entry.value],
    );
  }
  return { rows };
}
