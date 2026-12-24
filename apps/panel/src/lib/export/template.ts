/**
 * The translation template: the header row, and five example rows that teach the format.
 *
 * WHY IT IS NOT EMPTY ANY MORE. It was, until 2026-09-14: `Key,Description,en,tr,ar` and nothing
 * else, which is exactly what M2 asked for and exactly as much as a header can teach. The format
 * has four conventions a translator or an agency gets wrong — placeholders must survive verbatim,
 * two of them must both survive, a plural needs its own categories per language, and an apostrophe
 * before a brace inside a plural must be doubled — and a header row states none of them. A file that
 * demonstrates them costs five rows and removes the round of email that otherwise follows.
 *
 * THE EXAMPLES ARE THE DOCUMENTATION'S SOURCE TOO. `apps/panel/src/integration/content.ts` renders
 * {@link TEMPLATE_EXAMPLES} into the file-format section rather than restating it, so the page
 * describing the template cannot come to describe a different file than the one the button emits.
 * `src/test/export/template-round-trip.test.ts` is the other half: it runs the emitted template
 * back through the import parser and asserts the plan.
 *
 * THEY ARE MARKED, AND THE MARK IS IN TWO PLACES. Every example key begins with `example.` and
 * every description begins with {@link EXAMPLE_MARKER}. One marker is a convention somebody skims
 * past; the key prefix is the one that survives a spreadsheet with the description column hidden,
 * which is how these files usually arrive.
 *
 * TARGET CELLS ARE LEFT EMPTY ON PURPOSE. A filled target would have to be written in a language
 * this project may not have, and inventing a Turkish sentence for a project whose targets are
 * French and Japanese teaches nothing. Empty is also the state the importer treats as "no
 * translation offered, leave whatever is there alone", which is the other half of the format worth
 * demonstrating.
 *
 * There is no `includeStatus`. A template is a file a translator fills in and sends back, and
 * nobody types a status by hand — the import lane assigns one (`Reviewed` by default, per the
 * conflict report's B3). A status column here would be four hundred cells of busywork that the
 * importer then ignores.
 *
 * JSON and ARB have no header row and no column for a description, so their template stays the
 * empty container: one file per locale with no entries. That is still the useful thing to hand
 * someone, because it is the file layout and the file names their tooling expects — and an example
 * entry in an ARB file would arrive as a key the app then has to have.
 */

import { csvBlob, toCsv } from './csv';
import type { ExportFormat } from './formats';
import { buildRows, exportColumnLocales } from './rows';
import { toXliffZip } from './xliff';
import { toXlsx } from './xlsx';
import { toArbZip, toJsonZip } from './zip';

/** Every example description opens with this, so one glance down the column is enough. */
export const EXAMPLE_MARKER = 'EXAMPLE ROW — delete before sending this file back.';

/** Every example key opens with this, so the mark survives a hidden description column. */
export const EXAMPLE_KEY_PREFIX = 'example.';

export interface TemplateExample {
  key: string;
  /** The sentence after {@link EXAMPLE_MARKER}; it teaches one convention. */
  teaches: string;
  /** The source-locale cell. Target cells are left empty — see this module's header. */
  sourceText: string;
}

/**
 * The five cases a translator or an agency gets wrong, in the order they get harder.
 *
 * EACH ONE IS HERE BECAUSE IT HAS COST SOMETHING, not because it rounds out a list:
 *
 *   - a plain string, so there is a row with nothing special in it to compare the rest against;
 *   - one placeholder, because a translated `{name}` — `{isim}` — imports with a warning and then
 *     renders the brace text on the device;
 *   - two placeholders, because word order changes between languages and the pair has to survive
 *     the reordering, which is the case a single-placeholder example does not cover;
 *   - a plural, because plural categories are the TARGET language's and not English's: Arabic has
 *     six, Polish diverges from Russian at 21, and a translator who copies `one`/`other` across
 *     produces a string that renders wrongly for most counts;
 *   - a plural with an apostrophe in it, because a lone `'` immediately before `{` opens an ICU
 *     quote that swallows the plural's closing brace, so the string does not render AT ALL — the
 *     device falls back to the source locale and the translation silently never appears.
 *
 * THE QUOTED EXAMPLE IS A PLURAL, AND THAT IS NOT DECORATION — it is where the rule lives.
 * `brokenIcuQuoting` returns false for anything `rendersAsIcu` rejects, and `rendersAsIcu` is
 * anchored: a string is ICU only if it STARTS with a construct. So in a plain string an apostrophe
 * before a brace is harmless AND a doubled one is wrong — the plain path does no unescaping, so
 * `''` would print two apostrophes on the device.
 *
 * The first draft of this example was `Press ''{key}'' to continue`, a plain string, which taught
 * exactly that bug in the file whose purpose is to teach the format. The round-trip control caught
 * it: breaking the apostrophe produced no warning, because the importer was right not to look at a
 * string ICU never renders. The example is now a plural, where the hazard is real.
 *
 * IT IS WRITTEN CORRECTLY, doubled, rather than broken-with-a-warning. A template is copied from,
 * so the one thing it must never contain is the mistake it warns about.
 */
export const TEMPLATE_EXAMPLES: readonly TemplateExample[] = [
  {
    key: `${EXAMPLE_KEY_PREFIX}plain_string`,
    teaches: 'An ordinary string. Translate the source cell into each locale column.',
    sourceText: 'Save changes',
  },
  {
    key: `${EXAMPLE_KEY_PREFIX}one_placeholder`,
    teaches:
      'A placeholder is replaced at runtime. Keep {name} spelled exactly as it is — translating the word inside the braces makes the app print the braces instead of a name.',
    sourceText: 'Hello, {name}.',
  },
  {
    key: `${EXAMPLE_KEY_PREFIX}two_placeholders`,
    teaches:
      'Both placeholders must appear in every translation. Their ORDER may change to suit the language; their spelling may not.',
    sourceText: '{done} of {total} completed',
  },
  {
    key: `${EXAMPLE_KEY_PREFIX}plural`,
    teaches:
      'An ICU plural. Write the categories YOUR language needs, not the ones English has — Arabic needs six (zero, one, two, few, many, other), Turkish needs one. # prints the number.',
    sourceText: '{count, plural, one {# item} other {# items}}',
  },
  {
    key: `${EXAMPLE_KEY_PREFIX}plural_with_apostrophe`,
    teaches:
      "INSIDE a plural, a literal apostrophe immediately before { or } must be DOUBLED: '' not '. A single one opens an ICU quote, swallows the closing brace and the string stops rendering at all — the app falls back to the source language and your translation never appears. French and Italian elision is the usual case: write l''{name}, never l'{name}. In a PLAIN string (one that does not start with a plural) leave apostrophes alone — doubling there prints two of them.",
    sourceText: "{count, plural, one {# file in ''{folder}''} other {# files in ''{folder}''}}",
  },
];

export interface TemplateInput {
  sourceLocale: string;
  locales: readonly string[];
  includeDescription: boolean;
}

/**
 * The grid: the header row the real export builds, then the example rows under it.
 *
 * The header comes from `buildRows` with no keys, so the template's columns are the export's
 * columns by construction — the importer's automatic mapping recognises a locale column by its
 * CODE, and a template that spelled a header differently from the export would map to nothing.
 */
export function templateRows(input: TemplateInput): string[][] {
  const { sourceLocale, locales, includeDescription } = input;
  const rows = buildRows({
    keys: [],
    sourceLocale,
    locales,
    includeDescription,
    includeStatus: false,
  });

  const columns = exportColumnLocales(sourceLocale, locales);
  for (const example of TEMPLATE_EXAMPLES) {
    const row: string[] = [example.key];
    if (includeDescription) row.push(`${EXAMPLE_MARKER} ${example.teaches}`);
    for (const locale of columns) {
      // The source cell carries the demonstration; every target is the blank a translator fills.
      row.push(locale === sourceLocale ? example.sourceText : '');
    }
    rows.push(row);
  }
  return rows;
}

export function translationTemplate(format: ExportFormat, input: TemplateInput): Promise<Blob> {
  switch (format) {
    case 'xlsx':
      return toXlsx(templateRows(input));
    case 'csv':
      return Promise.resolve(csvBlob(toCsv(templateRows(input))));
    case 'json':
      return toJsonZip({ keys: [], sourceLocale: input.sourceLocale, locales: input.locales });
    case 'arb':
      return toArbZip({
        keys: [],
        sourceLocale: input.sourceLocale,
        locales: input.locales,
        includeDescription: input.includeDescription,
      });
    // Like JSON and ARB: the file layout and names, with no units. An example unit would arrive
    // back as a key the app then has to have.
    case 'xliff':
      return toXliffZip({
        keys: [],
        sourceLocale: input.sourceLocale,
        locales: input.locales,
        original: '',
        includeDescription: input.includeDescription,
      });
  }
}
