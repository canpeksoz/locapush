/**
 * JSON, ARB, and the bridge from entries back to a grid.
 *
 * The claim under test is that shape does not matter: two tools export the same
 * catalogue flat and nested, an ARB adds a locale header and description
 * blocks, and all three arrive at the diff as the same rows. The other half is
 * that nothing disappears quietly — a value this module cannot turn into text
 * leaves a note behind, because a translator whose `null` vanished has no way
 * to find out from the result.
 */

import { describe, expect, it } from 'vitest';
import { gridFromEntries, parseArb, parseJson } from '@/lib/import/parse';

describe('parseJson', () => {
  it('reads a flat catalogue and a nested one into the same entry', () => {
    // The point of the module. If these two ever diverge, the same catalogue
    // imports differently depending on which tool exported it.
    const flat = parseJson('{"app.home.title": "Today"}');
    const nested = parseJson('{"app": {"home": {"title": "Today"}}}');
    expect(flat.entries).toEqual([{ key: 'app.home.title', value: 'Today' }]);
    expect(nested.entries).toEqual(flat.entries);
  });

  it('reads mixed depth in one file, rather than rejecting it', () => {
    // A half-migrated file: one branch nested, one key already dotted, one
    // key at the root. Each is handled where it is found.
    const parsed = parseJson(
      JSON.stringify({
        app: { home: { title: 'Today' } },
        'app.home.greeting': 'Good morning',
        ok: 'OK',
      }),
    );
    expect(parsed.entries).toEqual([
      { key: 'app.home.title', value: 'Today' },
      { key: 'app.home.greeting', value: 'Good morning' },
      { key: 'ok', value: 'OK' },
    ]);
  });

  it('coerces a number to text and says so', () => {
    // A translation reading `2024` must import identically from JSON and from
    // a spreadsheet, where every cell is already text.
    const parsed = parseJson('{"app.year": 2024}');
    expect(parsed.entries).toEqual([{ key: 'app.year', value: '2024' }]);
    expect(parsed.notes).toEqual([{ key: 'app.year', kind: 'coerced-number' }]);
  });

  it('coerces a boolean to text and says so', () => {
    const parsed = parseJson('{"app.flags.beta": true}');
    expect(parsed.entries).toEqual([{ key: 'app.flags.beta', value: 'true' }]);
    expect(parsed.notes).toEqual([{ key: 'app.flags.beta', kind: 'coerced-boolean' }]);
  });

  it('drops null with a note instead of importing an empty translation', () => {
    // An empty string would overwrite a real translation with nothing; a
    // silent drop would leave the translator wondering. So: dropped, and said.
    const parsed = parseJson('{"app.a": "Today", "app.b": null}');
    expect(parsed.entries).toEqual([{ key: 'app.a', value: 'Today' }]);
    expect(parsed.notes).toEqual([{ key: 'app.b', kind: 'dropped-null' }]);
  });

  it('drops an array and an empty object with a note, naming the key', () => {
    const parsed = parseJson('{"app.list": ["a", "b"], "app.empty": {}}');
    expect(parsed.entries).toEqual([]);
    expect(parsed.notes).toEqual([
      { key: 'app.list', kind: 'dropped-unsupported' },
      { key: 'app.empty', kind: 'dropped-unsupported' },
    ]);
  });

  it('parses a file that starts with a BOM', () => {
    // An editor that saves UTF-8 with a signature would otherwise make
    // JSON.parse throw on character 0 of a perfectly good catalogue.
    expect(parseJson('\uFEFF{"app.a": "Today"}').entries).toEqual([
      { key: 'app.a', value: 'Today' },
    ]);
  });

  it('throws a readable message for something that is not a JSON object', () => {
    // The message is shown to the person who uploaded the file, so it has to
    // say which format was expected.
    expect(() => parseJson('[1, 2, 3]')).toThrow(/not a valid JSON object/);
    expect(() => parseJson('"just a string"')).toThrow(/not a valid JSON object/);
    expect(() => parseJson('{ "app.home.title": ')).toThrow(/not a valid JSON object/);
    expect(() => parseJson('')).toThrow(/not a valid JSON object/);
  });
});

describe('parseArb', () => {
  const ARB = JSON.stringify({
    '@@locale': 'tr',
    '@@last_modified': '2024-01-01T00:00:00Z',
    'app.home.title': 'Bugün',
    '@app.home.title': { description: 'Home screen large title' },
    '@app.home.greeting': { description: 'Shown under title' },
    'app.home.greeting': 'Günaydın',
  });

  it('returns @@locale as arbLocale and not as an entry', () => {
    const parsed = parseArb(ARB);
    expect(parsed.arbLocale).toBe('tr');
    expect(parsed.entries.map((entry) => entry.key)).not.toContain('@@locale');
  });

  it('takes descriptions from @key blocks whether they come before or after the key', () => {
    // The reason for the second pass: an ARB writer may emit the metadata
    // block either side of the string it describes, and both are valid ARB.
    const parsed = parseArb(ARB);
    // `@app.home.title` follows its key; `@app.home.greeting` precedes it.
    expect(parsed.entries).toEqual([
      { key: 'app.home.title', value: 'Bugün', description: 'Home screen large title' },
      { key: 'app.home.greeting', value: 'Günaydın', description: 'Shown under title' },
    ]);
  });

  it('ignores other @@ file metadata entirely', () => {
    // `@@last_modified` is neither a translation nor a problem worth a note.
    const parsed = parseArb(ARB);
    expect(parsed.entries.map((entry) => entry.key)).toEqual([
      'app.home.title',
      'app.home.greeting',
    ]);
    expect(parsed.notes).toEqual([]);
  });

  it('leaves a key without a @key block undescribed', () => {
    const parsed = parseArb('{"app.a": "Bugün"}');
    expect(parsed.entries[0]?.description).toBeUndefined();
  });

  it('ignores a @key block whose description is missing or empty', () => {
    const parsed = parseArb(
      JSON.stringify({ 'app.a': 'Bugün', '@app.a': { type: 'text', description: '' } }),
    );
    expect(parsed.entries[0]?.description).toBeUndefined();
  });

  it('omits arbLocale when the file has no @@locale', () => {
    // Absent, not guessed — `detectLocale` then falls through to the file name.
    expect(parseArb('{"app.a": "Bugün"}').arbLocale).toBeUndefined();
  });

  it('records a nested object as unsupported instead of flattening it', () => {
    // ARB is flat by specification, so nesting is corruption, not structure.
    // Inventing `app.home.title` out of it would import a key nobody wrote.
    const parsed = parseArb(JSON.stringify({ '@@locale': 'tr', app: { home: 'Bugün' } }));
    expect(parsed.entries).toEqual([]);
    expect(parsed.notes).toEqual([{ key: 'app', kind: 'dropped-unsupported' }]);
  });

  it('coerces and drops leaf values exactly as parseJson does', () => {
    const parsed = parseArb(JSON.stringify({ 'app.year': 2024, 'app.gone': null }));
    expect(parsed.entries).toEqual([{ key: 'app.year', value: '2024' }]);
    expect(parsed.notes).toEqual([
      { key: 'app.year', kind: 'coerced-number' },
      { key: 'app.gone', kind: 'dropped-null' },
    ]);
  });

  it('throws a readable message naming ARB when the file is not a JSON object', () => {
    expect(() => parseArb('not json at all')).toThrow(/not a valid ARB object/);
  });
});

describe('gridFromEntries', () => {
  it('produces a two-column grid when nothing has a description', () => {
    const grid = gridFromEntries(
      [
        { key: 'app.a', value: 'Today' },
        { key: 'app.b', value: 'Tomorrow' },
      ],
      'en',
    );
    expect(grid.rows).toEqual([
      ['Key', 'en'],
      ['app.a', 'Today'],
      ['app.b', 'Tomorrow'],
    ]);
  });

  it('adds the Description column when any entry has one, and lines the rows up', () => {
    // One described entry is enough to widen the grid, and the entries without
    // a description must still land under the locale column, not beside it.
    const grid = gridFromEntries(
      [
        { key: 'app.a', value: 'Bugün', description: 'Home screen large title' },
        { key: 'app.b', value: 'Günaydın' },
      ],
      'tr',
    );
    expect(grid.rows).toEqual([
      ['Key', 'Description', 'tr'],
      ['app.a', 'Home screen large title', 'Bugün'],
      ['app.b', '', 'Günaydın'],
    ]);
  });

  it('carries an ARB straight through to a grid the mapper can read', () => {
    // The bridge in one step: this is what makes one diff serve four formats.
    const parsed = parseArb(
      JSON.stringify({
        '@@locale': 'tr',
        'app.home.title': 'Bugün',
        '@app.home.title': { description: 'Home screen large title' },
      }),
    );
    expect(gridFromEntries(parsed.entries, parsed.arbLocale ?? '').rows).toEqual([
      ['Key', 'Description', 'tr'],
      ['app.home.title', 'Home screen large title', 'Bugün'],
    ]);
  });

  it('produces a header-only grid for no entries', () => {
    expect(gridFromEntries([], 'en').rows).toEqual([['Key', 'en']]);
  });
});
