/**
 * XLIFF 1.2 and 2.0, read into the same grid a multi-language CSV becomes.
 *
 * WHY A GRID. An XLIFF file carries a source and a target language at once — and an Xcode export
 * holds several `<file>` elements, one per source file of the app. That is the multi-column case
 * the CSV path already handles: a `Key` column, an optional `Description` column, one column per
 * language, headed by its code. So the mapping table, the diff and the commit need no change; the
 * header row is what `proposeMapping` reads, and a language the project does not have is reported
 * by `validateMapping` exactly as it is for a CSV column or an ARB's `@@locale`.
 *
 * THE KEY is the unit's `resname` (1.2) or `name` (2.0) when it has one, otherwise its `id`. Xcode
 * writes the key into `id` and no `resname`; some converters number `id` (`1`, `2`, …) and keep the
 * key in `resname`, and reading `id` from those would import keys called `1` and `2`. This panel's
 * own export writes `id` only.
 *
 * THE LANGUAGES come from `source-language` / `target-language` (1.2, on each `<file>`) or
 * `srcLang` / `trgLang` (2.0, on `<xliff>`), canonicalised through `resolveLocale` so `pt-br`
 * heads a `pt-BR` column. A code the registry cannot resolve heads its column as written, which
 * leaves it on _Ignore column_ for a person to map. A file with no `target-language` falls back to
 * the file name (`tr.xliff`), the rule JSON uses; failing that, the column is headed the caller's
 * "undetected" text and the person picks the language.
 *
 * SEVERAL `<file>` ELEMENTS are merged by key. A key that appears twice with the same text is one
 * row. A key that appears twice with DIFFERENT text for the same language keeps the first and is
 * counted as a `duplicate-key` note: picking one silently would be a guess about which file wins.
 *
 * INLINE MARKUP. The text of `<g>`, `<pc>` and `<mrk>` (and the empty 2.0 markers `<sm>`/`<em>`)
 * is kept and the tags dropped: they wrap text, they do not stand for any. `<cp hex="…"/>` (2.0's
 * way of carrying a character XML cannot) becomes that character. Every element that STANDS FOR
 * a piece of native code — `<x/>`, `<ph>`, `<bx/>`, `<ex/>`, `<bpt>`, `<ept>`, `<it>`, `<sub>`,
 * `<sc/>`, `<ec/>`, and anything this file does not know — refuses the whole unit with a
 * `refused-inline-code` note. Rebuilding the placeholder from it is a guess (2.0's `<ph>` is empty;
 * 1.2's may or may not hold the native text), and dropping it would import a string that has lost
 * its placeholder. An ICU placeholder like `{name}` is plain text in XLIFF, never one of these
 * elements, so it arrives byte for byte.
 *
 * STATE (ruling 2026-11-19). A target's `state` — 1.2's `<target state>`, 2.0's
 * `<segment state>` — travels with the cell as `grid.statuses`, because the panel's own export
 * writes it (`final` for reviewed, `needs-review-translation` for machine) and ignoring it made a
 * round trip promote every machine string. See {@link statusFromXliffState} for the mapping;
 * a state that says nothing about review leaves the person's "Mark imported text as" in charge.
 *
 * WHITESPACE is kept exactly as the file has it. The panel's export writes `xml:space="preserve"`,
 * and trimming would make the round trip lossy.
 */

import { resolveLocale, type ImportedStatus } from '@locapush/shared';
import { detectLocale } from '@/lib/import/detect-locale';
import type { SheetGrid } from '@/lib/spreadsheet';
import type { ParseNote } from './parse';

/** The sentence a malformed file is refused with; the screen shows it. */
export const XLIFF_MALFORMED =
  'This XLIFF file is damaged, so nothing was read. Export it again from your tool.';

export const XLIFF_NOT_XLIFF =
  'This file is not XLIFF, so nothing was read. Use JSON, ARB, CSV, XLSX or XLIFF.';

/** The two sentences above, which the import page shows as they are. */
export const XLIFF_READ_ERRORS: readonly string[] = [XLIFF_MALFORMED, XLIFF_NOT_XLIFF];

/** Xcode's note for a string its developer left uncommented: not a description. */
export const XCODE_NO_COMMENT = 'No comment provided by engineer.';

/** What heads a source column whose language the file does not declare. */
export const XLIFF_SOURCE_HEADER = 'Source';

/** The elements whose text is kept and whose tags are dropped. */
const TRANSPARENT = new Set(['g', 'pc', 'mrk', 'sm', 'em']);

export interface ParsedXliff {
  version: '1.2' | '2.0';
  grid: SheetGrid;
  notes: ParseNote[];
  /** Units read (refused ones not counted). */
  unitCount: number;
}

export interface XliffReadOptions {
  /** For a file with no `target-language`: `tr.xliff` says Turkish. */
  fileName?: string;
  /** The header of a target column whose language could not be told. */
  undetectedHeader: string;
}

function elementChildren(parent: Element, localName: string): Element[] {
  return Array.from(parent.children).filter((child) => child.localName === localName);
}

function descendants(parent: Element, localName: string): Element[] {
  return Array.from(parent.getElementsByTagName('*')).filter(
    (element) => element.localName === localName,
  );
}

class RefusedUnit extends Error {}

/** The text of a `<source>`/`<target>`, under the inline-markup rules above. */
function inlineText(element: Element): string {
  let out = '';
  for (const node of Array.from(element.childNodes)) {
    if (node.nodeType === 3 || node.nodeType === 4) {
      out += node.nodeValue ?? '';
      continue;
    }
    if (node.nodeType !== 1) continue; // comments, processing instructions
    const child = node as Element;
    if (TRANSPARENT.has(child.localName)) {
      out += inlineText(child);
      continue;
    }
    if (child.localName === 'cp') {
      const code = Number.parseInt(child.getAttribute('hex') ?? '', 16);
      if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) throw new RefusedUnit();
      out += String.fromCodePoint(code);
      continue;
    }
    throw new RefusedUnit();
  }
  return out;
}

function attribute(element: Element, name: string): string | null {
  const value = element.getAttribute(name);
  return value === null || value.trim() === '' ? null : value.trim();
}

/** A declared language as a column header: canonical when the registry knows it. */
function headerFor(declared: string): string {
  return resolveLocale(declared)?.code ?? declared;
}

interface Unit {
  key: string;
  description: string | null;
  source: string | null;
  target: string | null;
  /** What the target's `state` says about review, when it says anything. */
  status?: ImportedStatus;
}

/**
 * The import status a target's `state` attribute states, or `undefined` when it states none.
 *
 * - Approved by a person: 1.2 `final`, `signed-off`; 2.0 `reviewed`, `final` → `reviewed`.
 * - Waiting for a person: 1.2 `new`, `needs-translation`, every `needs-*-review*`,
 *   `needs-adaptation`, `needs-l10n`; 2.0 `initial` → `machine` (Auto translated).
 * - `translated` (both versions), a missing or unknown state → `undefined`: a translator wrote it
 *   and nobody has said whether anyone reviewed it, which is the question the person's own choice
 *   answers.
 */
export function statusFromXliffState(state: string | null): ImportedStatus | undefined {
  switch (state) {
    case 'final':
    case 'signed-off':
    case 'reviewed':
      return 'reviewed';
    case 'new':
    case 'initial':
    case 'needs-translation':
    case 'needs-review-translation':
    case 'needs-review-adaptation':
    case 'needs-review-l10n':
    case 'needs-adaptation':
    case 'needs-l10n':
      return 'machine';
    default:
      return undefined;
  }
}

interface FileBlock {
  sourceHeader: string;
  targetHeader: string | null;
  units: Unit[];
}

function unitKey(unit: Element, nameAttribute: 'resname' | 'name'): string | null {
  return attribute(unit, nameAttribute) ?? attribute(unit, 'id');
}

function noteText(notes: readonly Element[]): string | null {
  for (const note of notes) {
    const text = (note.textContent ?? '').trim();
    if (text !== '' && text !== XCODE_NO_COMMENT) return text;
  }
  return null;
}

function targetHeaderFor(declared: string | null, options: XliffReadOptions): string {
  if (declared !== null) return headerFor(declared);
  const detected = detectLocale(
    options.fileName === undefined ? {} : { fileName: options.fileName },
  );
  return detected.locale ?? options.undetectedHeader;
}

function readV12(root: Element, options: XliffReadOptions, notes: ParseNote[]): FileBlock[] {
  return descendants(root, 'file').map((file) => {
    const sourceDeclared = attribute(file, 'source-language');
    const targetDeclared = attribute(file, 'target-language');
    const units: Unit[] = [];
    for (const unit of descendants(file, 'trans-unit')) {
      const key = unitKey(unit, 'resname');
      if (key === null) continue;
      try {
        const source = elementChildren(unit, 'source')[0];
        const target = elementChildren(unit, 'target')[0];
        const status =
          target === undefined ? undefined : statusFromXliffState(attribute(target, 'state'));
        units.push({
          key,
          description: noteText(elementChildren(unit, 'note')),
          source: source === undefined ? null : inlineText(source),
          target: target === undefined ? null : inlineText(target),
          ...(status === undefined ? {} : { status }),
        });
      } catch (error) {
        if (!(error instanceof RefusedUnit)) throw error;
        notes.push({ key, kind: 'refused-inline-code' });
      }
    }
    return {
      sourceHeader: sourceDeclared === null ? XLIFF_SOURCE_HEADER : headerFor(sourceDeclared),
      targetHeader: units.some((unit) => unit.target !== null)
        ? targetHeaderFor(targetDeclared, options)
        : targetDeclared === null
          ? null
          : headerFor(targetDeclared),
      units,
    };
  });
}

/**
 * A 2.0 unit's text: its segments and ignorables in order. A segment with no target leaves the
 * whole unit untranslated; an ignorable with no target contributes its source (it is the
 * whitespace between segments, which is not translated).
 */
function readV20Unit(unit: Element): {
  source: string | null;
  target: string | null;
  status?: ImportedStatus;
} {
  // A unit of several segments is only as reviewed as its least reviewed segment.
  const states: (ImportedStatus | undefined)[] = [];
  let source = '';
  let target = '';
  let hasSource = false;
  let complete = true;
  let anyTarget = false;
  for (const part of Array.from(unit.children)) {
    if (part.localName !== 'segment' && part.localName !== 'ignorable') continue;
    const partSource = elementChildren(part, 'source')[0];
    const partTarget = elementChildren(part, 'target')[0];
    const sourceText = partSource === undefined ? '' : inlineText(partSource);
    if (partSource !== undefined) hasSource = true;
    source += sourceText;
    if (partTarget !== undefined) {
      target += inlineText(partTarget);
      if (part.localName === 'segment') {
        anyTarget = true;
        states.push(statusFromXliffState(attribute(part, 'state')));
      }
    } else if (part.localName === 'segment') {
      complete = false;
    } else {
      target += sourceText;
    }
  }
  const translated = complete && anyTarget ? target : null;
  const status =
    translated === null || states.includes(undefined)
      ? undefined
      : states.includes('machine')
        ? 'machine'
        : 'reviewed';
  return {
    source: hasSource ? source : null,
    target: translated,
    ...(status === undefined ? {} : { status }),
  };
}

function readV20(root: Element, options: XliffReadOptions, notes: ParseNote[]): FileBlock[] {
  const sourceDeclared = attribute(root, 'srcLang');
  const targetDeclared = attribute(root, 'trgLang');
  return descendants(root, 'file').map((file) => {
    const units: Unit[] = [];
    for (const unit of descendants(file, 'unit')) {
      const key = unitKey(unit, 'name');
      if (key === null) continue;
      try {
        const text = readV20Unit(unit);
        const notesElement = elementChildren(unit, 'notes')[0];
        units.push({
          key,
          description:
            notesElement === undefined ? null : noteText(elementChildren(notesElement, 'note')),
          ...text,
        });
      } catch (error) {
        if (!(error instanceof RefusedUnit)) throw error;
        notes.push({ key, kind: 'refused-inline-code' });
      }
    }
    return {
      sourceHeader: sourceDeclared === null ? XLIFF_SOURCE_HEADER : headerFor(sourceDeclared),
      targetHeader: units.some((unit) => unit.target !== null)
        ? targetHeaderFor(targetDeclared, options)
        : targetDeclared === null
          ? null
          : headerFor(targetDeclared),
      units,
    };
  });
}

/** Whether a text looks like an XLIFF document, for a file whose extension does not say. */
export function looksLikeXliff(text: string): boolean {
  const head = text.slice(0, 2048).trimStart();
  return head.startsWith('<') && /<(?:[A-Za-z_][\w.-]*:)?xliff[\s>]/.test(head);
}

/**
 * Parse an XLIFF document into the import grid.
 *
 * Throws {@link XLIFF_MALFORMED} for a document the XML parser rejects, and
 * {@link XLIFF_NOT_XLIFF} for well-formed XML whose root is not `<xliff>`.
 */
export function parseXliff(text: string, options: XliffReadOptions): ParsedXliff {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) throw new Error(XLIFF_MALFORMED);
  const root = doc.documentElement;
  if (root.localName !== 'xliff') throw new Error(XLIFF_NOT_XLIFF);

  const version = (root.getAttribute('version') ?? '').trim().startsWith('2') ? '2.0' : '1.2';
  const notes: ParseNote[] = [];
  const blocks = version === '2.0' ? readV20(root, options, notes) : readV12(root, options, notes);

  // Columns in order of first appearance, each file's source before its target.
  const languages: string[] = [];
  const addLanguage = (header: string | null): void => {
    if (header !== null && !languages.includes(header)) languages.push(header);
  };
  for (const block of blocks) {
    addLanguage(block.sourceHeader);
    addLanguage(block.targetHeader);
  }

  interface Row {
    description: string | null;
    values: Map<string, string>;
    statuses: Map<string, ImportedStatus>;
  }
  const rows = new Map<string, Row>();
  const conflicted = new Set<string>();
  const put = (row: Row, key: string, header: string | null, value: string | null): void => {
    if (header === null || value === null || value === '') return;
    const existing = row.values.get(header);
    if (existing === undefined) row.values.set(header, value);
    else if (existing !== value && !conflicted.has(key)) {
      conflicted.add(key);
      notes.push({ key, kind: 'duplicate-key' });
    }
  };

  let unitCount = 0;
  for (const block of blocks) {
    for (const unit of block.units) {
      unitCount += 1;
      let row = rows.get(unit.key);
      if (row === undefined) {
        row = { description: null, values: new Map(), statuses: new Map() };
        rows.set(unit.key, row);
      }
      row.description ??= unit.description;
      put(row, unit.key, block.sourceHeader, unit.source);
      put(row, unit.key, block.targetHeader, unit.target);
      if (
        unit.status !== undefined &&
        block.targetHeader !== null &&
        unit.target !== null &&
        row.values.get(block.targetHeader) === unit.target &&
        !row.statuses.has(block.targetHeader)
      ) {
        row.statuses.set(block.targetHeader, unit.status);
      }
    }
  }

  const hasDescriptions = [...rows.values()].some((row) => row.description !== null);
  const header = ['Key', ...(hasDescriptions ? ['Description'] : []), ...languages];
  const gridRows: string[][] = [header];
  const statusRows: (ImportedStatus | undefined)[][] = [header.map(() => undefined)];
  let anyStatus = false;
  for (const [key, row] of rows) {
    gridRows.push([
      key,
      ...(hasDescriptions ? [row.description ?? ''] : []),
      ...languages.map((language) => row.values.get(language) ?? ''),
    ]);
    statusRows.push([
      undefined,
      ...(hasDescriptions ? [undefined] : []),
      ...languages.map((language) => row.statuses.get(language)),
    ]);
    if (row.statuses.size > 0) anyStatus = true;
  }

  const grid: SheetGrid = anyStatus ? { rows: gridRows, statuses: statusRows } : { rows: gridRows };
  return { version, grid, notes, unitCount };
}
