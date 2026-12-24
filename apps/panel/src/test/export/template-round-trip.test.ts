/**
 * The template, generated and then fed back through the import parser.
 *
 * WHY THIS IS THE INSTRUMENT THAT MATTERS. The template writer and the import reader are two code
 * paths with no compiler between them: `lib/export/template.ts` decides the header spellings and
 * the cell conventions, `lib/import/{parse,mapping,diff}.ts` decides what it will accept, and
 * everything they agree about is agreed by hand. The header is the obvious half — a locale column
 * headed `Turkish` instead of `tr` maps to nothing and the round trip silently drops the column —
 * but the cells are the half that bites: a placeholder, a plural or an apostrophe the template
 * teaches wrongly imports with a warning, and the person who finds out is the translator.
 *
 * WHAT WAS THERE BEFORE, measured 2026-09-14: the round trip did work — format `csv`, every column
 * mapped automatically, zero mapping problems, zero warnings — and it proved nothing, because the
 * template was a header row with no cells under it. `buildImportPlan` returned
 * `{added: 0, changed: 0, warnings: 0}`: a plan about nothing, passing for the right reason by
 * accident. The examples are what give this file something to measure.
 *
 * THE ZERO-WARNING ASSERTION IS THE POINT OF THE EXAMPLES. Every convention the template
 * demonstrates is one the importer has a warning for, so a template that taught any of them wrongly
 * fails here rather than in somebody's inbox: `{name}` translated away is a placeholder warning, a
 * plural missing a category its language needs is a number warning, and a lone `'` before a brace
 * is a quoting warning. Zero means the file teaches what the importer accepts.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { toCsv } from '@/lib/export/csv';
import { translationTemplate, TEMPLATE_EXAMPLES, templateRows } from '@/lib/export/template';
import { buildImportPlan } from '@/lib/import/diff';
import { proposeMappingForGrid, validateMapping } from '@/lib/import/mapping';
import { detectFormat, parseCsv } from '@/lib/import/parse';
import { blobText } from './read-back';

const SOURCE_LOCALE = 'en';
const TEMPLATE_INPUT = {
  sourceLocale: SOURCE_LOCALE,
  locales: ['en', 'tr', 'ar'],
  includeDescription: true,
};
/** `locales` excludes the source, as a real `ProjectDoc` does. */
const PROJECT = { sourceLocale: SOURCE_LOCALE, locales: ['tr', 'ar'] };

/** The template as a translator receives it: bytes, not the row model. */
async function templateCsv(): Promise<string> {
  return await blobText(await translationTemplate('csv', TEMPLATE_INPUT));
}

/** Everything the Import screen does to a file, in the order it does it. */
function importAsScreenWould(csv: string, existingKeys: readonly never[] = []) {
  const format = detectFormat('translation-template.csv', csv);
  const grid = parseCsv(csv);
  const mapping = proposeMappingForGrid(grid);
  const problems = validateMapping(mapping, PROJECT);
  const plan = buildImportPlan({
    rows: grid.rows,
    mapping,
    project: PROJECT,
    existingKeys,
    conflictRule: 'file_wins',
    importedStatus: 'reviewed',
  });
  return { format, grid, mapping, problems, plan };
}

describe('the template the panel emits is a file the importer accepts', () => {
  it('is recognised, mapped automatically, and has nothing to complain about', async () => {
    const { format, mapping, problems } = importAsScreenWould(await templateCsv());

    expect(format).toBe('csv');
    // Every column mapped, and the two structural ones recognised without being told. A header the
    // importer did not recognise would show up here as an `ignored` badge and a dropped column.
    expect(mapping.map((entry) => entry.target)).toEqual([
      { kind: 'key' },
      { kind: 'description' },
      { kind: 'locale', locale: 'en' },
      { kind: 'locale', locale: 'tr' },
      { kind: 'locale', locale: 'ar' },
    ]);
    expect(problems).toEqual([]);
  });

  it('carries the example rows through the parser with no warning of any kind', async () => {
    const { plan } = importAsScreenWould(await templateCsv());

    /*
     * THE TOTALS ARE CELLS, NOT ROWS — measured, after this assertion was first written the other
     * way round and failed. The invariant the diff maintains is
     * `added + changed + skipped === mappedCellCount`, so a five-row template with three locale
     * columns produces fifteen cells: five source cells added, and ten blank target cells skipped.
     */
    expect(plan.totals.added).toBe(TEMPLATE_EXAMPLES.length);
    expect(plan.totals.changed).toBe(0);
    expect(plan.totals.skipped).toBe(TEMPLATE_EXAMPLES.length * 2);

    // And the skip is the BLANK-CELL skip, which is the empty-cell convention the template teaches:
    // an empty cell offers no translation and keeps whatever is already there. A blank arriving as
    // an added empty string would overwrite a real translation with nothing.
    const skipped = plan.rows.filter((row) => row.type === 'skipped');
    expect(skipped).toHaveLength(TEMPLATE_EXAMPLES.length * 2);
    expect([...new Set(skipped.map((row) => row.skipReason))]).toEqual(['blank_cell']);

    // ZERO, of each kind separately: a total alone would let one warning cancel a fix elsewhere.
    expect(plan.totals.placeholderWarnings).toBe(0);
    expect(plan.totals.numberWarnings).toBe(0);
    expect(plan.totals.icuQuotingWarnings).toBe(0);
    expect(plan.totals.warnings).toBe(0);
  });

  it('round-trips a filled-in file: exactly those changes, and still no warnings', () => {
    /*
     * The case the template exists for. A translator opens it, types into the target cells, and
     * sends it back — so the test types into the target cells and sends it back.
     *
     * The Turkish cells are written the way the template TEACHES: `{name}` kept verbatim, both
     * placeholders present, the plural carrying the category Turkish needs rather than English's
     * pair, and the apostrophe doubled. If any of those rules were wrong in the template, this is
     * where it shows: the plan would carry a warning.
     */
    const rows = templateRows(TEMPLATE_INPUT).map((row) => [...row]);
    const turkish = 3; // Key, Description, en, tr

    const filled: Record<string, string> = {
      'example.plain_string': 'Değişiklikleri kaydet',
      'example.one_placeholder': 'Merhaba, {name}.',
      'example.two_placeholders': '{total} içinden {done} tamamlandı',
      'example.plural': '{count, plural, other {# öğe}}',
      'example.plural_with_apostrophe': "{count, plural, other {''{folder}'' içinde # dosya}}",
    };
    for (const row of rows.slice(1)) {
      const value = filled[row[0] ?? ''];
      expect(value, `no fixture for ${row[0] ?? '(no key)'}`).toBeDefined();
      row[turkish] = value ?? '';
    }

    const { plan } = importAsScreenWould(toCsv(rows));

    // Five source cells plus five Turkish ones; Arabic was left blank and is skipped. EXACTLY
    // those changes — a larger number would mean the parser invented a cell somewhere.
    expect(plan.totals.added).toBe(TEMPLATE_EXAMPLES.length * 2);
    expect(plan.totals.changed).toBe(0);
    expect(plan.totals.skipped).toBe(TEMPLATE_EXAMPLES.length);
    expect(plan.totals.warnings).toBe(0);

    for (const [key, text] of Object.entries(filled)) {
      const turkishCell = plan.rows.find((row) => row.keyName === key && row.locale === 'tr');
      expect(turkishCell, `${key} has no Turkish cell in the plan`).toBeDefined();
      expect(turkishCell?.type).toBe('added');
      // The value survived the CSV round trip byte for byte — including the doubled apostrophes and
      // the Turkish characters, which is what the BOM is there for.
      expect(turkishCell?.value).toBe(text);

      // Arabic was blank, so it is KEPT rather than emptied. A plan that turned a blank into an
      // added empty string would overwrite a real translation with nothing on the next import.
      const arabicCell = plan.rows.find((row) => row.keyName === key && row.locale === 'ar');
      expect(arabicCell?.type).toBe('skipped');
      expect(arabicCell?.skipReason).toBe('blank_cell');
    }
  });

  it('would notice if the template taught the apostrophe rule wrongly', () => {
    /*
     * THE CONTROL, and without it the zero above is just a number. Break the one convention that
     * makes a string fail to render AT ALL on the device, in exactly the way a translator writing
     * French would, and the plan must go from zero warnings to one.
     */
    const rows = templateRows(TEMPLATE_INPUT).map((row) => [...row]);
    const quoted = rows.find((row) => row[0] === 'example.plural_with_apostrophe');
    expect(quoted).toBeDefined();
    /*
     * A lone apostrophe before a brace, INSIDE a plural — French elision written wrongly, which is
     * what machine translation into French and Italian produces readily.
     *
     * It has to be inside a plural, and that is the correction this control forced: the first
     * version of the template's example was a plain string, and breaking it produced NO warning,
     * because `brokenIcuQuoting` asks `rendersAsIcu` first. The importer was right; the template
     * was teaching a rule in a place the rule does not apply, and doubling an apostrophe there
     * would have printed two of them on the device.
     */
    if (quoted !== undefined) quoted[3] = "{count, plural, other {l'{folder} içinde # dosya}}";

    const { plan } = importAsScreenWould(toCsv(rows));

    expect(plan.totals.icuQuotingWarnings).toBe(1);
    expect(plan.totals.warnings).toBeGreaterThan(0);
  });
});

describe('the committed sample', () => {
  /**
   * `docs/translation-template.csv` is what the button emits for a three-locale project, committed
   * so it can be opened and read without running the panel — and pinned here, because a committed
   * sample nobody regenerates is exactly the stale record this repo keeps finding.
   *
   * It is asserted as BYTES. The BOM is three bytes that no character-level comparison can see, and
   * it is the whole reason Excel on Windows reads `Bugün` instead of `BugÃ¼n`.
   */
  const SAMPLE_PATH = resolve(process.cwd(), '../../docs/translation-template.csv');

  it('is byte-identical to what the generator produces today', async () => {
    const committed = readFileSync(SAMPLE_PATH);
    const generated = Buffer.from(
      await (await translationTemplate('csv', TEMPLATE_INPUT)).arrayBuffer(),
    );

    // Control: the file was really read, and is really the template.
    expect(committed.length).toBeGreaterThan(200);
    expect(committed.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));

    expect(
      committed.equals(generated),
      `docs/translation-template.csv is ${String(committed.length)} bytes and the generator now ` +
        `produces ${String(generated.length)}. Regenerate it, or the sample describes a file the ` +
        'button no longer emits.',
    ).toBe(true);
  });
});
