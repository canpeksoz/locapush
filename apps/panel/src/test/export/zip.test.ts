import { describe, expect, it } from 'vitest';
import { arbForLocale, jsonForLocale, toArbZip, toJsonZip } from '@/lib/export/zip';
import { ZIP_MIME } from '@/lib/export/formats';
import { KEYS, LOCALES, keyRecord } from './fixtures';
import { parseObject, zipEntries } from './read-back';

describe('jsonForLocale', () => {
  it('is a flat map of key name to translation', () => {
    expect(jsonForLocale([KEYS[0]!, KEYS[1]!], 'tr', 'en')).toEqual({
      'app.home.title': 'Bugün',
      'app.home.greeting': 'Günaydın, {name}',
    });
  });

  it('omits a cell whose status is empty', () => {
    // A published bundle with a missing key falls back to the source string; a
    // present-but-blank one paints nothing.
    const json = jsonForLocale(KEYS, 'ar', 'en');
    expect(Object.keys(json)).not.toContain('app.stats.rate');
    expect(json['app.home.title']).toBe('اليوم');
  });

  it('omits a translated cell whose status entry is missing', () => {
    // `app.paywall.cta` has Turkish text but no `tr` status, which reads as
    // `empty` -- so it does not ship.
    expect(Object.keys(jsonForLocale(KEYS, 'tr', 'en'))).not.toContain('app.paywall.cta');
  });

  it('ships a source cell whose status entry is missing', () => {
    // The source-locale exemption; without it the source file would lose the
    // string every other locale is translated from.
    expect(jsonForLocale(KEYS, 'en', 'en')['app.paywall.cta']).toBe('Start free trial');
  });

  it('is an empty object for a locale nothing is translated into', () => {
    expect(jsonForLocale(KEYS, 'de', 'en')).toEqual({});
  });
});

describe('arbForLocale', () => {
  it('puts @@locale first, before the first string', () => {
    // Every ARB tool and example writes it there, and a translator opening the
    // file should see which locale it is before anything else.
    const arb = arbForLocale(KEYS, 'tr', 'en', false);
    expect(Object.keys(arb)[0]).toBe('@@locale');
    expect(arb['@@locale']).toBe('tr');
  });

  it('carries the same strings as the JSON writer, and the same omissions', () => {
    const arb = arbForLocale(KEYS, 'ar', 'en', false);
    const { '@@locale': _locale, ...strings } = arb;
    expect(strings).toEqual(jsonForLocale(KEYS, 'ar', 'en'));
  });

  it('writes no @key blocks when descriptions were not asked for', () => {
    const arb = arbForLocale(KEYS, 'en', 'en', false);
    expect(Object.keys(arb).filter((name) => name.startsWith('@@') === false)).not.toContain(
      '@app.home.title',
    );
  });

  it('writes a @key block directly after its key when descriptions were asked for', () => {
    // `flutter gen-l10n` reads the metadata object by name; putting it beside
    // the key is also what makes the file readable by hand.
    const arb = arbForLocale([KEYS[0]!], 'en', 'en', true);
    expect(Object.keys(arb)).toEqual(['@@locale', 'app.home.title', '@app.home.title']);
    expect(arb['@app.home.title']).toEqual({ description: 'Home screen large title' });
  });

  it('writes no @key block for a key whose description is blank', () => {
    // An `@key` carrying `{ description: "" }` is noise `gen-l10n` would still
    // read and a translator would still have to scroll past.
    const arb = arbForLocale([KEYS[2]!], 'en', 'en', true);
    expect(KEYS[2]!.description).toBe('');
    expect(Object.keys(arb)).toEqual(['@@locale', 'app.stats.rate']);
  });

  it('writes no @key block for a key whose cell was omitted', () => {
    const arb = arbForLocale([KEYS[3]!], 'tr', 'en', true);
    expect(Object.keys(arb)).toEqual(['@@locale']);
  });

  it('is @@locale alone when there are no keys', () => {
    expect(arbForLocale([], 'tr', 'en', true)).toEqual({ '@@locale': 'tr' });
  });
});

describe('toJsonZip', () => {
  it('names one entry per locale and parses back to the same objects', async () => {
    const blob = await toJsonZip({ keys: KEYS, sourceLocale: 'en', locales: LOCALES });
    expect(blob.type).toBe(ZIP_MIME);

    const entries = await zipEntries(blob);
    expect(Object.keys(entries).sort()).toEqual(['ar.json', 'en.json', 'tr.json']);
    expect(parseObject(entries['tr.json']!)).toEqual(jsonForLocale(KEYS, 'tr', 'en'));
    expect(parseObject(entries['ar.json']!)).toEqual(jsonForLocale(KEYS, 'ar', 'en'));
  });

  it('ends each file with a newline', async () => {
    // These files get opened in an editor and committed; a file ending mid-line
    // is what makes `git diff` report a change that is not there.
    const entries = await zipEntries(
      await toJsonZip({ keys: KEYS, sourceLocale: 'en', locales: ['en'] }),
    );
    expect(entries['en.json']!.endsWith('}\n')).toBe(true);
  });

  it('writes a source file even when the caller asked only for targets', async () => {
    const entries = await zipEntries(
      await toJsonZip({ keys: KEYS, sourceLocale: 'en', locales: ['tr'] }),
    );
    expect(Object.keys(entries).sort()).toEqual(['en.json', 'tr.json']);
  });

  it('keeps a non-ASCII translation intact through the zip', async () => {
    // The zip stores bytes; a locale round trip that mangled `Bugün` here would
    // ship mojibake into an app.
    const entries = await zipEntries(
      await toJsonZip({ keys: KEYS, sourceLocale: 'en', locales: ['tr', 'ar'] }),
    );
    expect(parseObject(entries['tr.json']!)['app.home.title']).toBe('Bugün');
    expect(parseObject(entries['ar.json']!)['app.home.title']).toBe('اليوم');
  });
});

describe('toArbZip', () => {
  it('names entries app_<code>.arb and parses back to the same objects', async () => {
    const blob = await toArbZip({ keys: KEYS, sourceLocale: 'en', locales: LOCALES });
    const entries = await zipEntries(blob);
    expect(Object.keys(entries).sort()).toEqual(['app_ar.arb', 'app_en.arb', 'app_tr.arb']);
    expect(parseObject(entries['app_tr.arb']!)).toEqual(arbForLocale(KEYS, 'tr', 'en', false));
  });

  it('leaves descriptions out unless asked', async () => {
    // The flag defaults to false, so a caller that forgets it gets the smaller
    // file rather than a surprise.
    const entries = await zipEntries(
      await toArbZip({ keys: KEYS, sourceLocale: 'en', locales: ['en'] }),
    );
    expect(entries['app_en.arb']).not.toContain('"description"');
  });

  it('carries descriptions when asked', async () => {
    const entries = await zipEntries(
      await toArbZip({
        keys: KEYS,
        sourceLocale: 'en',
        locales: ['en'],
        includeDescription: true,
      }),
    );
    expect(parseObject(entries['app_en.arb']!)['@app.home.title']).toEqual({
      description: 'Home screen large title',
    });
  });

  it('writes a locale with a hyphen into its file name unchanged', async () => {
    // `pt-BR` is the code the project document and the bundle both use; an
    // `app_pt_BR.arb` would be a file the caller's tooling does not expect.
    const key = keyRecord(
      'app.a',
      { en: 'A', 'pt-BR': 'A' },
      { en: 'source', 'pt-BR': 'reviewed' },
    );
    const entries = await zipEntries(
      await toArbZip({ keys: [key], sourceLocale: 'en', locales: ['pt-BR'] }),
    );
    expect(Object.keys(entries).sort()).toEqual(['app_en.arb', 'app_pt-BR.arb']);
  });
});
