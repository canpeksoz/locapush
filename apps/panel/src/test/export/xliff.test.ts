import { describe, expect, it } from 'vitest';
import {
  XLIFF_NAMESPACE,
  escapeXmlAttribute,
  escapeXmlText,
  exportTranslations,
  translationTemplate,
  xliffForLocale,
  xliffState,
  xmlLegal,
} from '@/lib/export';
import { KEYS, LOCALES, keyRecord } from './fixtures';
import { zipEntries } from './read-back';

const INPUT = {
  keys: KEYS,
  sourceLocale: 'en',
  locales: LOCALES,
  includeDescription: true,
  includeStatus: false,
  projectName: 'Loop — "Habit" & <Tracker>',
};

function parse(text: string): Document {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  // Control for every query below: the document parsed at all.
  expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
  return doc;
}

function unit(doc: Document, id: string): Element {
  const found = Array.from(doc.getElementsByTagName('trans-unit')).find(
    (element) => element.getAttribute('id') === id,
  );
  expect(found).toBeDefined();
  return found!;
}

describe('the XLIFF export', () => {
  it('writes one 1.2 file per TARGET language, zipped, and none for the source', async () => {
    const entries = await zipEntries(await exportTranslations('xliff', INPUT));
    expect(Object.keys(entries).sort()).toEqual(['ar.xliff', 'tr.xliff']);

    const doc = parse(entries['tr.xliff']!);
    const root = doc.documentElement;
    expect(root.localName).toBe('xliff');
    expect(root.getAttribute('version')).toBe('1.2');
    expect(root.namespaceURI).toBe(XLIFF_NAMESPACE);
    const file = doc.getElementsByTagName('file')[0]!;
    expect(file.getAttribute('source-language')).toBe('en');
    expect(file.getAttribute('target-language')).toBe('tr');
    expect(file.getAttribute('datatype')).toBe('plaintext');
    // The project name survives the attribute escaping: quotes, ampersand and angle brackets.
    expect(file.getAttribute('original')).toBe('Loop — "Habit" & <Tracker>');
  });

  it('keys each unit by id, keeps whitespace, and carries source, target and note', () => {
    const doc = parse(
      xliffForLocale({
        keys: KEYS,
        sourceLocale: 'en',
        targetLocale: 'tr',
        original: 'Loop',
        includeDescription: true,
      }),
    );
    const title = unit(doc, 'app.home.title');
    expect(title.getAttribute('xml:space')).toBe('preserve');
    expect(title.getAttribute('resname')).toBeNull();
    expect(title.getElementsByTagName('source')[0]!.textContent).toBe('Today');
    expect(title.getElementsByTagName('target')[0]!.textContent).toBe('Bugün');
    expect(title.getElementsByTagName('note')[0]!.textContent).toBe('Home screen large title');
  });

  it('omits <target> for a cell with nothing worth shipping, and keeps it for its neighbour', () => {
    const doc = parse(
      xliffForLocale({
        keys: KEYS,
        sourceLocale: 'en',
        targetLocale: 'ar',
        original: 'Loop',
        includeDescription: false,
      }),
    );
    // Arabic `app.stats.rate` is blank and `empty`: no target element at all.
    expect(unit(doc, 'app.stats.rate').getElementsByTagName('target')).toHaveLength(0);
    // Control: the unit next to it has one.
    expect(unit(doc, 'app.home.title').getElementsByTagName('target')).toHaveLength(1);
    // And with descriptions off there is no note, while the description exists in the data.
    expect(KEYS[0]!.description).not.toBe('');
    expect(unit(doc, 'app.home.title').getElementsByTagName('note')).toHaveLength(0);
  });

  it('maps the stored status to a 1.2 state', () => {
    expect(xliffState('reviewed')).toBe('final');
    expect(xliffState('machine')).toBe('needs-review-translation');
    expect(xliffState('outdated')).toBe('needs-review-translation');
    expect(xliffState('source')).toBe('translated');

    const doc = parse(
      xliffForLocale({
        keys: KEYS,
        sourceLocale: 'en',
        targetLocale: 'ar',
        original: 'Loop',
        includeDescription: false,
      }),
    );
    const machine = unit(doc, 'app.home.title').getElementsByTagName('target')[0]!;
    expect(machine.getAttribute('state')).toBe('needs-review-translation');
    expect(machine.getAttribute('state-qualifier')).toBe('mt-suggestion');
    const reviewed = unit(doc, 'app.paywall.cta').getElementsByTagName('target')[0]!;
    expect(reviewed.getAttribute('state')).toBe('final');
    // Control for the qualifier's absence: it is present on the machine cell above.
    expect(reviewed.getAttribute('state-qualifier')).toBeNull();
  });

  it('escapes what XML needs escaped, and writes a carriage return as a reference', () => {
    expect(escapeXmlText('a & b < c > d "e" \'f\'')).toBe('a &amp; b &lt; c &gt; d "e" \'f\'');
    expect(escapeXmlText('line\r\nnext')).toBe('line&#13;\nnext');
    expect(escapeXmlAttribute('"x" & \'y\'\n\t')).toBe(
      '&quot;x&quot; &amp; &apos;y&apos;&#10;&#9;',
    );
  });

  it('drops the characters XML 1.0 cannot carry, and only those', () => {
    const nonCharacter = String.fromCharCode(0xfffe);
    expect(xmlLegal(`a\u0000b\u0008c\u000Bd\u001Fe${nonCharacter}f`)).toBe('abcdef');
    // Control: tab, newline, CR, emoji (a surrogate PAIR) and RTL text all stay.
    expect(xmlLegal('\t\n\r😀 مرحبا')).toBe('\t\n\r😀 مرحبا');
    // A lone surrogate goes; its paired form above stayed.
    expect(xmlLegal('x\uD83Dy')).toBe('xy');
    const doc = parse(
      xliffForLocale({
        keys: [keyRecord('k', { en: 'bell\u0007here', tr: 'zil' }, { tr: 'reviewed' })],
        sourceLocale: 'en',
        targetLocale: 'tr',
        original: 'Loop',
        includeDescription: false,
      }),
    );
    expect(unit(doc, 'k').getElementsByTagName('source')[0]!.textContent).toBe('bellhere');
  });

  it('writes the template as the file layout with no units', async () => {
    const entries = await zipEntries(
      await translationTemplate('xliff', {
        sourceLocale: 'en',
        locales: LOCALES,
        includeDescription: true,
      }),
    );
    expect(Object.keys(entries).sort()).toEqual(['ar.xliff', 'tr.xliff']);
    const doc = parse(entries['tr.xliff']!);
    expect(doc.getElementsByTagName('trans-unit')).toHaveLength(0);
    expect(doc.getElementsByTagName('body')).toHaveLength(1);
    expect(doc.getElementsByTagName('file')[0]!.getAttribute('original')).toBe('translations');
  });

  it('still writes one file for a project with only its source language', async () => {
    const entries = await zipEntries(
      await exportTranslations('xliff', { ...INPUT, locales: ['en'] }),
    );
    expect(Object.keys(entries)).toEqual(['en.xliff']);
    const doc = parse(entries['en.xliff']!);
    expect(doc.getElementsByTagName('file')[0]!.getAttribute('target-language')).toBeNull();
    expect(doc.getElementsByTagName('target')).toHaveLength(0);
    expect(doc.getElementsByTagName('source').length).toBeGreaterThan(0);
  });
});
