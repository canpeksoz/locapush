/**
 * Export a project to XLIFF, read every file back through the importer, and get the same strings.
 *
 * The writer (`lib/export/xliff.ts`) and the reader (`lib/import/xliff.ts`) agree about escaping,
 * whitespace and placeholders by hand, with no compiler between them; this is the instrument that
 * checks they agree. The strings are the ones that break naive XML: `&`, `<`, `>`, quotes, a CRLF,
 * an emoji, Arabic, ICU placeholders and plurals with doubled apostrophes, leading and trailing
 * spaces, and the `]]>` sequence.
 *
 * Negative controls, run 2026-11-17: with `escapeXmlText` changed to skip the `&` escape, all four
 * tests here went red (the XML no longer parsed); with the `\r` → `&#13;` escape removed instead, all
 * four went red again (the CRLF came back as LF). Both green once the escape was restored.
 */

import { describe, expect, it } from 'vitest';
import { exportTranslations } from '@/lib/export';
import { buildImportPlan } from '@/lib/import/diff';
import { proposeMappingForGrid, validateMapping } from '@/lib/import/mapping';
import { detectFormat } from '@/lib/import/parse';
import { parseXliff } from '@/lib/import/xliff';
import { UNDETECTED_LOCALE_HEADER } from '@/routes/import/read-file';
import { keyRecord } from './fixtures';
import { zipEntries } from './read-back';

const PROJECT = { sourceLocale: 'en', locales: ['tr', 'ar'] };

const KEYS = [
  keyRecord(
    'app.cart.count',
    {
      en: '{count, plural, one {# item} other {# items}}',
      tr: '{count, plural, other {# ürün}}',
      ar: '{count, plural, zero {لا عناصر} one {# عنصر} two {عنصران} few {# عناصر} many {# عنصرًا} other {# عنصر}}',
    },
    { en: 'source', tr: 'reviewed', ar: 'machine' },
    'Cart badge & <counter>',
  ),
  keyRecord(
    'app.files.where',
    {
      en: "{count, plural, one {# file in ''{folder}''} other {# files in ''{folder}''}}",
      tr: "{count, plural, other {''{folder}'' içinde # dosya}}",
      ar: "{count, plural, other {# ملفات في ''{folder}''}}",
    },
    { en: 'source', tr: 'machine', ar: 'reviewed' },
  ),
  keyRecord(
    'app.legal.terms',
    {
      en: 'Terms & Conditions <b>apply</b> — "quoted" and \'single\'',
      tr: 'Şartlar & Koşullar <b>geçerlidir</b> — "alıntı"',
      ar: 'تطبق الشروط والأحكام & <b>',
    },
    { en: 'source', tr: 'reviewed', ar: 'outdated' },
    'Footer line\nsecond line',
  ),
  keyRecord(
    'app.multi.line',
    {
      en: 'First line\nSecond line\r\nThird after CRLF',
      tr: '  İlk satır\n\tİkinci satır  ',
      ar: 'سطر أول\nسطر ثانٍ',
    },
    { en: 'source', tr: 'reviewed', ar: 'reviewed' },
  ),
  keyRecord(
    'app.greeting.emoji',
    {
      en: 'Hello, {name} 👋🏽 ]]> done',
      tr: 'Merhaba, {name} 👋🏽 ]]> tamam',
      ar: 'مرحبًا، {name} 👋🏽',
    },
    { en: 'source', tr: 'machine', ar: 'machine' },
  ),
  // Arabic is blank and `empty`: no <target>, and the import leaves the stored blank alone.
  keyRecord(
    'app.stats.rate',
    { en: 'Completion rate', tr: 'Tamamlanma oranı', ar: '' },
    { en: 'source', tr: 'reviewed', ar: 'empty' },
  ),
];

async function exportedFiles(): Promise<Record<string, string>> {
  return zipEntries(
    await exportTranslations('xliff', {
      keys: KEYS,
      sourceLocale: 'en',
      locales: ['en', 'tr', 'ar'],
      includeDescription: true,
      includeStatus: false,
      projectName: 'Loop',
    }),
  );
}

/** The changed rows whose text differs from what the project stores. */
function textChanges(
  rows: readonly { type: string; keyName: string; locale: string; value: string }[],
): { keyName: string; locale: string; value: string }[] {
  return rows
    .filter((row) => row.type !== 'skipped')
    .filter(
      (row) => KEYS.find((key) => key.name === row.keyName)?.translations[row.locale] !== row.value,
    )
    .map(({ keyName, locale, value }) => ({ keyName, locale, value }));
}

function column(rows: readonly string[][], header: string): Map<string, string> {
  const index = rows[0]!.indexOf(header);
  expect(index).toBeGreaterThan(0);
  return new Map(rows.slice(1).map((row) => [row[0]!, row[index] ?? '']));
}

describe('XLIFF export → import', () => {
  it('gives back every key, source, target and description byte for byte', async () => {
    const files = await exportedFiles();
    expect(Object.keys(files).sort()).toEqual(['ar.xliff', 'tr.xliff']);

    for (const locale of ['tr', 'ar']) {
      const name = `${locale}.xliff`;
      expect(detectFormat(name, files[name]!)).toBe('xliff');
      const { grid, notes } = parseXliff(files[name]!, {
        fileName: name,
        undetectedHeader: UNDETECTED_LOCALE_HEADER,
      });
      expect(notes).toEqual([]);
      expect(grid.rows[0]).toEqual(['Key', 'Description', 'en', locale]);
      expect(grid.rows.slice(1).map((row) => row[0])).toEqual(KEYS.map((key) => key.name));

      const source = column(grid.rows, 'en');
      const target = column(grid.rows, locale);
      const description = column(grid.rows, 'Description');
      for (const key of KEYS) {
        expect(source.get(key.name)).toBe(key.translations.en);
        expect(target.get(key.name)).toBe(key.translations[locale]);
        expect(description.get(key.name)).toBe(key.description);
      }
    }
  });

  it('carries the hard cases through, checked one by one', async () => {
    const files = await exportedFiles();
    const options = { undetectedHeader: UNDETECTED_LOCALE_HEADER };
    const tr = column(parseXliff(files['tr.xliff']!, options).grid.rows, 'tr');
    const en = column(parseXliff(files['tr.xliff']!, options).grid.rows, 'en');
    const ar = column(parseXliff(files['ar.xliff']!, options).grid.rows, 'ar');
    expect(en.get('app.multi.line')).toContain('\r\n');
    expect(tr.get('app.multi.line')).toBe('  İlk satır\n\tİkinci satır  ');
    expect(en.get('app.legal.terms')).toContain('& Conditions <b>apply</b>');
    expect(tr.get('app.files.where')).toContain("''{folder}''");
    expect(en.get('app.greeting.emoji')).toContain('👋🏽 ]]>');
    expect(ar.get('app.cart.count')).toContain('{count, plural, zero {');
    // The one blank cell stays blank (no <target>), while its Turkish neighbour is there.
    expect(ar.get('app.stats.rate')).toBe('');
    expect(tr.get('app.stats.rate')).toBe('Tamamlanma oranı');
  });

  /**
   * "No change" is about TEXT. The importer stamps what it imports with the chosen status
   * (`reviewed` here), so an identical string stored as `machine` is still a write — a status
   * change, the same for a CSV — and the importer does not read XLIFF's `state` back. What must
   * hold is that no write changes a string and nothing is added.
   */
  it('imports back into the same project with no text changed and no warning', async () => {
    const files = await exportedFiles();
    for (const name of ['tr.xliff', 'ar.xliff']) {
      const { grid } = parseXliff(files[name]!, { undetectedHeader: UNDETECTED_LOCALE_HEADER });
      const mapping = proposeMappingForGrid(grid);
      expect(validateMapping(mapping, PROJECT, 'v2')).toEqual([]);
      const plan = buildImportPlan({
        rows: grid.rows,
        mapping,
        project: PROJECT,
        existingKeys: KEYS,
        conflictRule: 'file_wins',
        importedStatus: 'reviewed',
      });
      expect(textChanges(plan.rows)).toEqual([]);
      expect(plan.totals.added).toBe(0);
      expect(plan.totals.warnings).toBe(0);
      // Control: the plan read the cells (it is not empty because nothing was mapped).
      expect(plan.totals.skipped).toBeGreaterThan(KEYS.length);
    }
  });

  it('imports an edited target as exactly that one change (control for the no-change case)', async () => {
    const files = await exportedFiles();
    const edited = files['tr.xliff']!.replace('Tamamlanma oranı', 'Tamamlanma yüzdesi');
    expect(edited).not.toBe(files['tr.xliff']);
    const { grid } = parseXliff(edited, { undetectedHeader: UNDETECTED_LOCALE_HEADER });
    const plan = buildImportPlan({
      rows: grid.rows,
      mapping: proposeMappingForGrid(grid),
      project: PROJECT,
      existingKeys: KEYS,
      conflictRule: 'file_wins',
      importedStatus: 'reviewed',
    });
    expect(textChanges(plan.rows)).toEqual([
      { keyName: 'app.stats.rate', locale: 'tr', value: 'Tamamlanma yüzdesi' },
    ]);
  });
});
