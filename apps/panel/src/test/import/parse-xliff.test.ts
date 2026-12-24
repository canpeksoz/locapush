import { describe, expect, it } from 'vitest';
import { detectFormat } from '@/lib/import/parse';
import { proposeMappingForGrid, validateMapping } from '@/lib/import/mapping';
import { XLIFF_MALFORMED, XLIFF_NOT_XLIFF, looksLikeXliff, parseXliff } from '@/lib/import/xliff';
import { readImportFile, UNDETECTED_LOCALE_HEADER } from '@/routes/import/read-file';
import { PROJECT } from './fixtures';

const OPTIONS = { undetectedHeader: UNDETECTED_LOCALE_HEADER };

const V12 = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">
  <file source-language="en" target-language="tr" datatype="plaintext" original="Loop">
    <body>
      <trans-unit id="app.home.title" xml:space="preserve">
        <source>Today</source>
        <target state="final">Bugün</target>
        <note>Home screen large title</note>
      </trans-unit>
      <trans-unit id="app.home.greeting" xml:space="preserve">
        <source>Good morning, {name}</source>
        <target state="translated">Günaydın, {name}</target>
      </trans-unit>
      <trans-unit id="app.stats.rate" xml:space="preserve">
        <source>Completion rate</source>
      </trans-unit>
    </body>
  </file>
</xliff>
`;

const V20 = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="2.0" xmlns="urn:oasis:names:tc:xliff:document:2.0" srcLang="en" trgLang="tr">
  <file id="f1">
    <unit id="app.home.title">
      <notes><note>Home screen large title</note></notes>
      <segment><source>Today</source><target>Bugün</target></segment>
    </unit>
    <unit id="u2" name="app.home.greeting">
      <segment><source>Good morning,</source><target>Günaydın,</target></segment>
      <ignorable><source> </source></ignorable>
      <segment><source>{name}</source><target>{name}</target></segment>
    </unit>
    <unit id="app.stats.rate">
      <segment><source>Completion rate</source></segment>
    </unit>
  </file>
</xliff>
`;

/** Xcode's shape: one `<file>` per source file of the app, `id` only, its "no comment" note. */
const XCODE = `<?xml version="1.0" encoding="UTF-8"?>
<xliff xmlns="urn:oasis:names:tc:xliff:document:1.2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="1.2" xsi:schemaLocation="urn:oasis:names:tc:xliff:document:1.2 http://docs.oasis-open.org/xliff/v1.2/os/xliff-core-1.2-strict.xsd">
  <file original="Loop/Info.plist" source-language="en" target-language="tr" datatype="plaintext">
    <header><tool tool-id="com.apple.dt.xcode" tool-name="Xcode" tool-version="16.0" build-num="16A242d"/></header>
    <body>
      <trans-unit id="CFBundleDisplayName" xml:space="preserve">
        <source>Loop</source>
        <target>Loop</target>
        <note>Bundle display name</note>
      </trans-unit>
    </body>
  </file>
  <file original="Loop/Localizable.strings" source-language="en" target-language="tr" datatype="plaintext">
    <body>
      <trans-unit id="settings.title" xml:space="preserve">
        <source>Settings</source>
        <target>Ayarlar</target>
        <note>No comment provided by engineer.</note>
      </trans-unit>
      <trans-unit id="settings.done" xml:space="preserve">
        <source>Done</source>
        <note>No comment provided by engineer.</note>
      </trans-unit>
    </body>
  </file>
</xliff>
`;

function rowOf(rows: readonly string[][], key: string): string[] {
  const row = rows.find((candidate) => candidate[0] === key);
  expect(row).toBeDefined();
  return row!;
}

describe('parseXliff, 1.2', () => {
  it('reads keys, the source and target columns, and the note as the description', () => {
    const { version, grid, notes, unitCount } = parseXliff(V12, OPTIONS);
    expect(version).toBe('1.2');
    expect(notes).toEqual([]);
    expect(unitCount).toBe(3);
    expect(grid.rows).toEqual([
      ['Key', 'Description', 'en', 'tr'],
      ['app.home.title', 'Home screen large title', 'Today', 'Bugün'],
      ['app.home.greeting', '', 'Good morning, {name}', 'Günaydın, {name}'],
      // No <target>: a blank cell, which the diff reads as "no value", never "delete".
      ['app.stats.rate', '', 'Completion rate', ''],
    ]);
  });

  it('maps every column automatically for a project that has both languages', () => {
    const { grid } = parseXliff(V12, OPTIONS);
    const mapping = proposeMappingForGrid(grid);
    expect(mapping.map((entry) => entry.target)).toEqual([
      { kind: 'key' },
      { kind: 'description' },
      { kind: 'locale', locale: 'en' },
      { kind: 'locale', locale: 'tr' },
    ]);
    expect(validateMapping(mapping, PROJECT, 'v2')).toEqual([]);
  });

  it('prefers resname over id when a converter numbered the ids', () => {
    const numbered = V12.replace('id="app.home.title"', 'id="1" resname="app.home.title"');
    const { grid } = parseXliff(numbered, OPTIONS);
    expect(grid.rows.map((row) => row[0])).toContain('app.home.title');
    expect(grid.rows.map((row) => row[0])).not.toContain('1');
  });
});

describe('parseXliff, 2.0', () => {
  it('reads srcLang/trgLang, unit names, notes, and joins segments with their ignorables', () => {
    const { version, grid, notes } = parseXliff(V20, OPTIONS);
    expect(version).toBe('2.0');
    expect(notes).toEqual([]);
    expect(grid.rows).toEqual([
      ['Key', 'Description', 'en', 'tr'],
      ['app.home.title', 'Home screen large title', 'Today', 'Bugün'],
      // `name` wins over `id`, and the untranslated ignorable contributes its source space.
      ['app.home.greeting', '', 'Good morning, {name}', 'Günaydın, {name}'],
      ['app.stats.rate', '', 'Completion rate', ''],
    ]);
  });

  it('leaves a unit untranslated when one of its segments has no target', () => {
    const partial = V20.replace('<target>{name}</target>', '');
    const { grid } = parseXliff(partial, OPTIONS);
    expect(rowOf(grid.rows, 'app.home.greeting')[3]).toBe('');
    // Control: the fully translated unit beside it still has its target.
    expect(rowOf(grid.rows, 'app.home.title')[3]).toBe('Bugün');
  });
});

describe('an Xcode export with several <file> elements', () => {
  it('merges the keys of every file into one grid', () => {
    const { grid, notes } = parseXliff(XCODE, OPTIONS);
    expect(notes).toEqual([]);
    expect(grid.rows.map((row) => row[0])).toEqual([
      'Key',
      'CFBundleDisplayName',
      'settings.title',
      'settings.done',
    ]);
    expect(grid.rows[0]).toEqual(['Key', 'Description', 'en', 'tr']);
    expect(rowOf(grid.rows, 'settings.title')).toEqual([
      'settings.title',
      '',
      'Settings',
      'Ayarlar',
    ]);
  });

  it('does not turn Xcode\'s "No comment provided by engineer." into a description', () => {
    const { grid } = parseXliff(XCODE, OPTIONS);
    expect(rowOf(grid.rows, 'settings.title')[1]).toBe('');
    // Control: a real note in the same file is read.
    expect(rowOf(grid.rows, 'CFBundleDisplayName')[1]).toBe('Bundle display name');
  });

  it('keeps the first text of a key repeated with different text, and counts it', () => {
    const clash = XCODE.replace(
      '<trans-unit id="settings.done" xml:space="preserve">\n        <source>Done</source>',
      '<trans-unit id="settings.title" xml:space="preserve">\n        <source>Settings</source><target>Seçenekler</target></trans-unit>\n      <trans-unit id="settings.done" xml:space="preserve">\n        <source>Done</source>',
    );
    const { grid, notes } = parseXliff(clash, OPTIONS);
    expect(rowOf(grid.rows, 'settings.title')[3]).toBe('Ayarlar');
    expect(notes).toEqual([{ key: 'settings.title', kind: 'duplicate-key' }]);
    expect(grid.rows.filter((row) => row[0] === 'settings.title')).toHaveLength(1);
  });
});

describe('inline markup', () => {
  function withTarget(target: string): string {
    return V12.replace(
      '<target state="final">Bugün</target>',
      `<target state="final">${target}</target>`,
    );
  }

  it('keeps the text of <g> and <mrk>, and drops their tags', () => {
    const { grid, notes } = parseXliff(
      withTarget('<g id="1">Bu</g><mrk mtype="x">gün</mrk>'),
      OPTIONS,
    );
    expect(notes).toEqual([]);
    expect(rowOf(grid.rows, 'app.home.title')[3]).toBe('Bugün');
  });

  it('refuses a unit holding <x/> or <ph>, counts it, and reads the rest of the file', () => {
    const { grid, notes } = parseXliff(withTarget('Bugün <x id="1"/>'), OPTIONS);
    expect(notes).toEqual([{ key: 'app.home.title', kind: 'refused-inline-code' }]);
    expect(grid.rows.map((row) => row[0])).not.toContain('app.home.title');
    // Control: the other units of the same file are all there.
    expect(grid.rows.map((row) => row[0])).toEqual(['Key', 'app.home.greeting', 'app.stats.rate']);

    const ph = parseXliff(withTarget('Bugün <ph id="1">%@</ph>'), OPTIONS);
    expect(ph.notes).toEqual([{ key: 'app.home.title', kind: 'refused-inline-code' }]);
  });

  it('reads a 2.0 <cp/> as the character it names', () => {
    const { grid } = parseXliff(
      V20.replace('<target>Bugün</target>', '<target>Bu<cp hex="0009"/>gün</target>'),
      OPTIONS,
    );
    expect(rowOf(grid.rows, 'app.home.title')[3]).toBe('Bu\tgün');
  });

  it('keeps ICU placeholders and plurals byte for byte (they are text, not markup)', () => {
    const plural = '{count, plural, one {# file in &apos;{folder}&apos;} other {# files}}';
    const { grid, notes } = parseXliff(withTarget(plural), OPTIONS);
    expect(notes).toEqual([]);
    expect(rowOf(grid.rows, 'app.home.title')[3]).toBe(
      "{count, plural, one {# file in '{folder}'} other {# files}}",
    );
  });
});

describe('a malformed or foreign file', () => {
  it('is refused with a sentence when the XML does not parse', () => {
    expect(() => parseXliff(V12.replace('</body>', ''), OPTIONS)).toThrow(XLIFF_MALFORMED);
    // Control: the same document, intact, parses.
    expect(() => parseXliff(V12, OPTIONS)).not.toThrow();
  });

  it('is refused when the XML is not XLIFF', () => {
    expect(() => parseXliff('<resources><string name="a">b</string></resources>', OPTIONS)).toThrow(
      XLIFF_NOT_XLIFF,
    );
  });

  it('reaches the screen as the parser said it, through readImportFile', async () => {
    const broken = new File([V12.replace('</body>', '')], 'tr.xliff', { type: 'application/xml' });
    await expect(readImportFile(broken)).rejects.toThrow(XLIFF_MALFORMED);
    const good = await readImportFile(new File([V12], 'tr.xliff', { type: 'application/xml' }));
    expect(good.format).toBe('xliff');
    expect(good.grid.rows).toHaveLength(4);
  });
});

describe('a target language that is not one of the project languages', () => {
  it('is reported by the mapping, exactly as an ARB declaring that language is', async () => {
    const german = V12.replace('target-language="tr"', 'target-language="de"');
    const xliff = await readImportFile(new File([german], 'strings.xliff'));
    const xliffProblems = validateMapping(proposeMappingForGrid(xliff.grid), PROJECT, 'v2');

    const arb = await readImportFile(
      new File([JSON.stringify({ '@@locale': 'de', 'app.home.title': 'Heute' })], 'strings.arb'),
    );
    const arbProblems = validateMapping(proposeMappingForGrid(arb.grid), PROJECT, 'v2');

    expect(xliffProblems.map((problem) => [problem.code, problem.locale, problem.message])).toEqual(
      arbProblems.map((problem) => [problem.code, problem.locale, problem.message]),
    );
    expect(xliffProblems.map((problem) => problem.code)).toEqual(['locale_not_in_project']);
    // Control: the Turkish file raises nothing.
    const turkish = await readImportFile(new File([V12], 'strings.xliff'));
    expect(validateMapping(proposeMappingForGrid(turkish.grid), PROJECT, 'v2')).toEqual([]);
  });

  it('leaves a language the registry cannot name for a person to map, as JSON does', () => {
    const klingon = V12.replace('target-language="tr"', 'target-language="klingon"');
    const mapping = proposeMappingForGrid(parseXliff(klingon, OPTIONS).grid);
    expect(mapping[3]).toMatchObject({ header: 'klingon', target: { kind: 'ignore' } });
    expect(validateMapping(mapping, PROJECT, 'v2')).toEqual([]);
  });

  it('falls back to the file name when the file declares no target language', () => {
    const undeclared = V12.replace(' target-language="tr"', '');
    expect(parseXliff(undeclared, { ...OPTIONS, fileName: 'tr.xliff' }).grid.rows[0]).toEqual([
      'Key',
      'Description',
      'en',
      'tr',
    ]);
    expect(parseXliff(undeclared, { ...OPTIONS, fileName: 'strings.xliff' }).grid.rows[0]).toEqual([
      'Key',
      'Description',
      'en',
      UNDETECTED_LOCALE_HEADER,
    ]);
  });
});

describe('detecting an XLIFF file', () => {
  it('believes .xliff and .xlf, and sniffs one with no extension', () => {
    expect(detectFormat('tr.xliff', V12)).toBe('xliff');
    expect(detectFormat('tr.xlf', V20)).toBe('xliff');
    expect(detectFormat('download', V12)).toBe('xliff');
    expect(detectFormat('export.xml', V20)).toBe('xliff');
    expect(looksLikeXliff('<resources/>')).toBe(false);
    // Control: a CSV with no extension is still a CSV.
    expect(detectFormat('download', 'Key,en\na,b\n')).toBe('csv');
  });
});
