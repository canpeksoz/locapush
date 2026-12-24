/**
 * XLIFF 1.2: one file per target language, zipped like JSON and ARB.
 *
 * WHY 1.2 AND NOT 2.0. 1.2 is what Xcode writes and reads (`Export Localizations`), and what every
 * CAT tool an agency is likely to use opens. 2.0 is read by the importer (see
 * `lib/import/xliff.ts`), but a file this panel hands to a translator should be the one their tool
 * is sure to accept.
 *
 * THE SHAPE, per target language:
 *
 *   <xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">
 *     <file source-language="en" target-language="tr" datatype="plaintext" original="Loop">
 *       <body>
 *         <trans-unit id="app.home.title" xml:space="preserve">
 *           <source>Today</source>
 *           <target state="final">Bugün</target>
 *           <note>Home screen large title</note>
 *         </trans-unit>
 *
 * - `id` is the key name, as Xcode does; there is no `resname`.
 * - `<target>` is omitted when the cell has nothing worth shipping (`shippableText`, the rule JSON
 *   and ARB follow): an empty `<target/>` is read by most tools as "translated to nothing".
 * - `state` comes from the cell's stored status. See {@link xliffState}.
 * - An ICU string (`{count, plural, ...}`) and a placeholder (`{name}`) are plain text in XLIFF.
 *   They are written as text and NOT turned into `<ph>`/`<x/>` elements, so they come back byte for
 *   byte — the round-trip test pins that.
 *
 * ESCAPING. `&`, `<` and `>` are escaped everywhere, `"` and `'` in attribute values. A carriage return is written as
 * `&#13;` because an XML parser turns a literal CR (and CRLF) into LF, so a `\r\n` in a string would
 * otherwise come back as `\n`. In attribute values a tab and a newline are written as character
 * references too, because attribute-value normalisation turns them into spaces.
 *
 * CHARACTERS XML 1.0 CANNOT CARRY (U+0000–U+0008, U+000B, U+000C, U+000E–U+001F, U+FFFE, U+FFFF
 * and a lone surrogate) cannot be written at all — not even as `&#1;`. They are DROPPED, not
 * refused: one stray control character pasted into one string should not block a whole export,
 * and such a character never renders on a device anyway. The drop is not silent in the end:
 * importing the file back shows that string as changed in the Review step.
 */

import type { TranslationStatus } from '@locapush/shared';
import type { KeyRecord } from '@/lib/keys';
import { exportColumnLocales, shippableText, cellStatus } from './rows';
import { zipOf } from './zip';

export const XLIFF_NAMESPACE = 'urn:oasis:names:tc:xliff:document:1.2';

/** What `original` says when the caller names no project; the attribute is required in 1.2. */
export const XLIFF_DEFAULT_ORIGINAL = 'translations';

/**
 * XLIFF 1.2's `state` for a stored status.
 *
 * - `reviewed` → `final`: a person approved it, nothing is left to do.
 * - `machine` → `needs-review-translation`, with `state-qualifier="mt-suggestion"` written beside
 *   it: the text is there, a person has not looked at it.
 * - `outdated` → `needs-review-translation`: the text was written for an earlier source string.
 * - anything else that has text (a status entry missing, `source`) → `translated`.
 */
export function xliffState(status: TranslationStatus): string {
  switch (status) {
    case 'reviewed':
      return 'final';
    case 'machine':
    case 'outdated':
      return 'needs-review-translation';
    case 'source':
    case 'empty':
      return 'translated';
  }
}

/**
 * XML 1.0's `Char` production: tab, LF, CR, U+0020–U+D7FF, U+E000–U+FFFD and U+10000 upward.
 * Tested by code point rather than by a regular expression, because a regex naming these
 * characters is exactly what the control-character lint exists to stop.
 */
function isXmlChar(code: number): boolean {
  return (
    code === 0x9 ||
    code === 0xa ||
    code === 0xd ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    code >= 0x10000
  );
}

/** Drops what XML cannot carry; see the module header for why it is dropped, not refused. */
export function xmlLegal(text: string): string {
  let out = '';
  // `for…of` walks code points, so a surrogate PAIR arrives as one code point >= 0x10000 and a
  // lone surrogate arrives as itself (0xD800–0xDFFF), which `isXmlChar` rejects.
  for (const char of text) {
    if (isXmlChar(char.codePointAt(0) ?? 0)) out += char;
  }
  return out;
}

/**
 * Element content. Quotes are left as they are: inside an element they need no escape, and a
 * translator reading the raw file should see `don't`, not `don&apos;t`.
 */
export function escapeXmlText(text: string): string {
  return xmlLegal(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r/g, '&#13;');
}

/** Attribute values: the text escapes, both quotes, and the whitespace normalisation flattens. */
export function escapeXmlAttribute(text: string): string {
  return escapeXmlText(text)
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/\n/g, '&#10;')
    .replace(/\t/g, '&#9;');
}

export interface XliffInput {
  keys: readonly KeyRecord[];
  sourceLocale: string;
  /** Null for the one case with no target: a project that has only its source language. */
  targetLocale: string | null;
  /** The `original` attribute: the project's name. */
  original: string;
  includeDescription: boolean;
}

/** One target language's XLIFF document, as text. */
export function xliffForLocale({
  keys,
  sourceLocale,
  targetLocale,
  original,
  includeDescription,
}: XliffInput): string {
  const fileAttributes = [
    `source-language="${escapeXmlAttribute(sourceLocale)}"`,
    targetLocale === null ? null : `target-language="${escapeXmlAttribute(targetLocale)}"`,
    'datatype="plaintext"',
    `original="${escapeXmlAttribute(original === '' ? XLIFF_DEFAULT_ORIGINAL : original)}"`,
  ].filter((attribute): attribute is string => attribute !== null);

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<xliff version="1.2" xmlns="${XLIFF_NAMESPACE}">`,
    `  <file ${fileAttributes.join(' ')}>`,
    '    <body>',
  ];

  for (const key of keys) {
    // The source is written even when blank: a unit without `<source>` is invalid XLIFF, and a
    // blank source cell comes back as "no value", which changes nothing.
    const source = key.translations[sourceLocale] ?? '';
    lines.push(`      <trans-unit id="${escapeXmlAttribute(key.name)}" xml:space="preserve">`);
    lines.push(`        <source>${escapeXmlText(source)}</source>`);
    if (targetLocale !== null) {
      const target = shippableText(key, targetLocale, sourceLocale);
      if (target !== null) {
        const status = cellStatus(key, targetLocale);
        const qualifier = status === 'machine' ? ' state-qualifier="mt-suggestion"' : '';
        lines.push(
          `        <target state="${xliffState(status)}"${qualifier}>${escapeXmlText(target)}</target>`,
        );
      }
    }
    if (includeDescription && key.description !== '') {
      lines.push(`        <note>${escapeXmlText(key.description)}</note>`);
    }
    lines.push('      </trans-unit>');
  }

  lines.push('    </body>', '  </file>', '</xliff>', '');
  return lines.join('\n');
}

export interface XliffZipInput {
  keys: readonly KeyRecord[];
  sourceLocale: string;
  locales: readonly string[];
  original: string;
  includeDescription: boolean;
}

/**
 * `tr.xliff`, `ar.xliff`, … — one per TARGET language, which is how Xcode names them.
 *
 * The source language gets no file of its own: every file already carries the source text in
 * `<source>`. A project with no target language at all still gets one file, `<source>.xliff`, with
 * no `target-language`, so the download is never an empty zip.
 */
export function toXliffZip({
  keys,
  sourceLocale,
  locales,
  original,
  includeDescription,
}: XliffZipInput): Promise<Blob> {
  const targets = exportColumnLocales(sourceLocale, locales).filter(
    (locale) => locale !== sourceLocale,
  );
  const files = targets.length === 0 ? [null] : targets;
  return zipOf(
    files.map((targetLocale) => ({
      name: `${targetLocale ?? sourceLocale}.xliff`,
      content: xliffForLocale({ keys, sourceLocale, targetLocale, original, includeDescription }),
    })),
  );
}
