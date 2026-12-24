import { describe, expect, it } from 'vitest';
import { detectFormat } from '@/lib/import/parse';

const FLAT_JSON = JSON.stringify({ 'app.home.title': 'Today', 'app.home.greeting': 'Merhaba' });

const ARB = JSON.stringify({
  '@@locale': 'tr',
  'app.home.title': 'Bugün',
  '@app.home.title': { description: 'Home screen large title' },
});

const CSV = 'Key,en,tr\napp.home.title,Today,Bugün\n';

describe('detectFormat', () => {
  it('reads a flat JSON catalogue as json', () => {
    expect(detectFormat('en.json', FLAT_JSON)).toBe('json');
  });

  it('reads a nested JSON catalogue as json', () => {
    const nested = JSON.stringify({ app: { home: { title: 'Today' } } });
    expect(detectFormat('strings.json', nested)).toBe('json');
  });

  it('reads an ARB as arb, not as the JSON its extension would suggest', () => {
    // The whole trap: an ARB is JSON. Only `@@locale` and the `@key` blocks
    // tell the two apart, and the importer has to read the metadata.
    expect(detectFormat('app_tr.arb', ARB)).toBe('arb');
    expect(detectFormat('app_tr.json', ARB)).toBe('arb');
  });

  it('reads a CSV as csv', () => {
    expect(detectFormat('translations.csv', CSV)).toBe('csv');
  });

  it('reads an XLSX from its extension, with no usable text', () => {
    expect(detectFormat('translations_batch3.xlsx', '')).toBe('xlsx');
    expect(detectFormat('macro.xlsm', '')).toBe('xlsx');
  });

  it('returns unknown rather than guessing', () => {
    expect(detectFormat('notes.txt', 'Just a sentence about translations.')).toBe('unknown');
    expect(detectFormat('broken.json', '{ "app.home.title": ')).toBe('unknown');
    expect(detectFormat('empty.arb', '')).toBe('unknown');
    expect(detectFormat('', '')).toBe('unknown');
  });

  it('lets the content overrule a wrong extension', () => {
    // A translator saving JSON from the wrong menu: the body is what matters.
    expect(detectFormat('translations.csv', FLAT_JSON)).toBe('json');
    // No extension at all: the content still answers.
    expect(detectFormat('download', CSV)).toBe('csv');
    expect(detectFormat('download', ARB)).toBe('arb');
  });
});
