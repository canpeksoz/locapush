/**
 * The column-mapping proposal and its validation.
 *
 * The header row used throughout is the one from artboard `2e`'s file — `Key`,
 * `Notes`, `English`, `Turkish`, `Arabic`, `Context` — because every rule worth
 * pinning is visible in it at once: a structural column recognised by name, a
 * description column that is not called "Description", three locale columns
 * written as English names, and a column that must stay ignored.
 *
 * `proposeMapping` takes no project on purpose, so these tests deliberately
 * propose a locale the fixture project does not have and check it still
 * resolves. Reporting that is `validateMapping`'s job, and the last block is
 * where it happens.
 */

import { describe, expect, it } from 'vitest';
import {
  localeForHeader,
  mappingLabel,
  mappingOptions,
  proposeMapping,
  proposeMappingForGrid,
  validateMapping,
  type MappingEntry,
} from '@/lib/import/mapping';
import { PROJECT } from './fixtures';

const ARTBOARD_HEADERS = ['Key', 'Notes', 'English', 'Turkish', 'Arabic', 'Context'];

describe('proposeMapping', () => {
  it('maps the artboard file column by column, with the artboard badges', () => {
    // `auto` is for the structural columns recognised by name, `mapped` for a
    // locale, `ignored` for everything the panel will not read. The badge is
    // not a synonym for "guessed".
    const entries = proposeMapping(ARTBOARD_HEADERS);
    expect(entries.map((entry) => [entry.target, entry.badge])).toEqual([
      [{ kind: 'key' }, 'auto'],
      [{ kind: 'description' }, 'auto'],
      [{ kind: 'locale', locale: 'en' }, 'mapped'],
      [{ kind: 'locale', locale: 'tr' }, 'mapped'],
      [{ kind: 'locale', locale: 'ar' }, 'mapped'],
      [{ kind: 'ignore' }, 'ignored'],
    ]);
  });

  it('carries the column index and header text with every entry', () => {
    // The table shows the header, but the diff reads cells by position, and
    // two columns may share a header — so the index travels with the entry.
    const entries = proposeMapping(['Key', 'Key']);
    expect(entries.map((entry) => entry.index)).toEqual([0, 1]);
    expect(entries.map((entry) => entry.header)).toEqual(['Key', 'Key']);
  });

  it('claims only the first Key column and only the first Description column', () => {
    // A file with two `Key` columns is a file whose second one means something
    // else, and a human is better placed to say what.
    const entries = proposeMapping(['Key', 'Key', 'Description', 'Notes', 'tr']);
    expect(entries.map((entry) => entry.target)).toEqual([
      { kind: 'key' },
      { kind: 'ignore' },
      { kind: 'description' },
      { kind: 'ignore' },
      { kind: 'locale', locale: 'tr' },
    ]);
  });

  it('maps Notes to Description but leaves Context ignored', () => {
    // Deliberate, not an oversight: in the file the artboard came from,
    // `Context` held a screenshot file name rather than a description.
    //
    // `Context` comes FIRST here on purpose. Behind `Notes` it would be
    // ignored anyway — only the first description column is claimed — so a
    // Notes-then-Context ordering would pass whether or not `context` counted
    // as a description header, and prove nothing.
    const entries = proposeMapping(['Context', 'Notes']);
    expect(entries[0]?.target).toEqual({ kind: 'ignore' });
    expect(entries[1]?.target).toEqual({ kind: 'description' });
  });

  it('recognises a header regardless of case and padding', () => {
    const entries = proposeMapping([' KEY ', 'comments']);
    expect(entries.map((entry) => entry.target)).toEqual([
      { kind: 'key' },
      { kind: 'description' },
    ]);
  });

  it('resolves a locale column from a code and from an English name', () => {
    const entries = proposeMapping(['tr', 'Turkish', 'pt-BR', 'Portuguese (Brazil)']);
    expect(entries.map((entry) => entry.target)).toEqual([
      { kind: 'locale', locale: 'tr' },
      { kind: 'locale', locale: 'tr' },
      { kind: 'locale', locale: 'pt-BR' },
      { kind: 'locale', locale: 'pt-BR' },
    ]);
  });

  it('resolves a locale the project does not have, instead of ignoring it', () => {
    // The fixture project is en/tr/ar. Silently ignoring a `de` column would
    // import nothing and explain nothing; validateMapping reports it instead.
    const entries = proposeMapping(['Key', 'de']);
    expect(entries[1]?.target).toEqual({ kind: 'locale', locale: 'de' });
    expect(entries[1]?.badge).toBe('mapped');
  });

  it('ignores a header it does not recognise rather than mapping it on a hunch', () => {
    const entries = proposeMapping(['Screenshot', 'Status', '']);
    expect(entries.every((entry) => entry.target.kind === 'ignore')).toBe(true);
  });

  it('shows the sample it was given, and an empty one when it was given none', () => {
    const entries = proposeMapping(['Key', 'en', 'tr'], ['app.home.title', 'Today']);
    expect(entries.map((entry) => entry.sampleValue)).toEqual(['app.home.title', 'Today', '']);
  });
});

describe('localeForHeader', () => {
  it('answers undefined for a blank or unknown header', () => {
    // The gate that keeps `Context` and `Screenshot` out of the locale branch.
    expect(localeForHeader('')).toBeUndefined();
    expect(localeForHeader('   ')).toBeUndefined();
    expect(localeForHeader('Context')).toBeUndefined();
  });

  it('canonicalises the code it returns', () => {
    expect(localeForHeader('PT-br')).toBe('pt-BR');
    expect(localeForHeader('turkish')).toBe('tr');
  });
});

describe('proposeMappingForGrid', () => {
  it('takes the first NON-EMPTY cell under each column as the sample', () => {
    // A translator's file often starts with a partly filled row. Showing the
    // first row's blank would make the preview look like an empty column.
    const grid = {
      rows: [
        ['Key', 'en', 'tr'],
        ['app.home.title', '', ''],
        ['app.home.greeting', 'Good morning', ''],
      ],
    };
    expect(proposeMappingForGrid(grid).map((entry) => entry.sampleValue)).toEqual([
      'app.home.title',
      'Good morning',
      '',
    ]);
  });

  it('trims the sample and skips a whitespace-only cell', () => {
    const grid = {
      rows: [
        ['Key', 'tr'],
        ['app.a', '   '],
        ['app.b', '  Bugün  '],
      ],
    };
    expect(proposeMappingForGrid(grid)[1]?.sampleValue).toBe('Bugün');
  });

  it('proposes nothing for a grid with no header row', () => {
    expect(proposeMappingForGrid({ rows: [] })).toEqual([]);
  });
});

describe('mappingLabel', () => {
  it('marks the project source locale as the source', () => {
    expect(mappingLabel({ kind: 'locale', locale: 'en' }, PROJECT)).toBe('en — source');
  });

  it('names a target locale in English', () => {
    expect(mappingLabel({ kind: 'locale', locale: 'tr' }, PROJECT)).toBe('tr — Turkish');
    expect(mappingLabel({ kind: 'locale', locale: 'ar' }, PROJECT)).toBe('ar — Arabic');
  });

  it('falls back to the bare code for a locale the registry does not know', () => {
    expect(mappingLabel({ kind: 'locale', locale: 'zz' }, PROJECT)).toBe('zz');
  });

  it('spells the structural targets the way the dropdown does', () => {
    expect(mappingLabel({ kind: 'key' }, PROJECT)).toBe('Key');
    expect(mappingLabel({ kind: 'description' }, PROJECT)).toBe('Description');
    expect(mappingLabel({ kind: 'ignore' }, PROJECT)).toBe('Ignore column');
  });
});

describe('mappingOptions', () => {
  it('offers every choice in the artboard order, source locale first', () => {
    expect(mappingOptions(PROJECT).map((option) => option.label)).toEqual([
      'Key',
      'Description',
      'en — source',
      'tr — Turkish',
      'ar — Arabic',
      'Ignore column',
    ]);
  });

  it('lists the source locale once even when it is also in project.locales', () => {
    // Projects are stored both ways, and a dropdown with `en — source` twice
    // is a dropdown a human cannot use.
    const labels = mappingOptions({ sourceLocale: 'en', locales: ['en', 'tr'] }).map(
      (option) => option.label,
    );
    expect(labels).toEqual(['Key', 'Description', 'en — source', 'tr — Turkish', 'Ignore column']);
  });

  it('pairs each label with the target the dropdown will apply', () => {
    expect(mappingOptions(PROJECT).map((option) => option.target)).toEqual([
      { kind: 'key' },
      { kind: 'description' },
      { kind: 'locale', locale: 'en' },
      { kind: 'locale', locale: 'tr' },
      { kind: 'locale', locale: 'ar' },
      { kind: 'ignore' },
    ]);
  });
});

describe('validateMapping', () => {
  const codesOf = (entries: readonly MappingEntry[]): string[] =>
    validateMapping(entries, PROJECT).map((problem) => problem.code);

  it('finds nothing wrong with the artboard mapping', () => {
    // The control: if this ever reports a problem, every case below is
    // reporting one for the wrong reason.
    expect(validateMapping(proposeMapping(ARTBOARD_HEADERS), PROJECT)).toEqual([]);
  });

  it('reports no_key_column when nothing is mapped to Key', () => {
    // No column indices: the problem is the absence of a column, so there is
    // no table row to highlight.
    const problems = validateMapping(proposeMapping(['Context', 'en']), PROJECT);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.code).toBe('no_key_column');
    expect(problems[0]?.columns).toEqual([]);
    expect(problems[0]?.message).toMatch(/Key/);
  });

  it('reports no_locale_column, because importing it would be a no-op', () => {
    const problems = validateMapping(proposeMapping(['Key', 'Notes']), PROJECT);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.code).toBe('no_locale_column');
    expect(problems[0]?.columns).toEqual([]);
  });

  it('reports both when a mapping has neither a key nor a locale column', () => {
    expect(codesOf(proposeMapping(['Notes', 'Context']))).toEqual([
      'no_key_column',
      'no_locale_column',
    ]);
  });

  it('reports duplicate_locale with both offending column indices', () => {
    // `Turkish` and `tr` are the same locale written two ways, which is how a
    // merged export usually arrives. One of them has to be ignored by hand.
    const problems = validateMapping(proposeMapping(['Key', 'Turkish', 'tr']), PROJECT);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.code).toBe('duplicate_locale');
    expect(problems[0]?.locale).toBe('tr');
    expect(problems[0]?.columns).toEqual([1, 2]);
    expect(problems[0]?.message).toContain('"Turkish"');
  });

  it('reports locale_not_in_project, naming the column and the locale', () => {
    const problems = validateMapping(proposeMapping(['Key', 'en', 'de']), PROJECT);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.code).toBe('locale_not_in_project');
    expect(problems[0]?.locale).toBe('de');
    expect(problems[0]?.columns).toEqual([2]);
  });

  it('accepts the source locale as one of the project locales', () => {
    // `sourceLocale` is not in `PROJECT.locales`, so an `en` column is only
    // valid if validation counts it — otherwise every import of a source file
    // would be blocked.
    expect(validateMapping(proposeMapping(['Key', 'English']), PROJECT)).toEqual([]);
  });

  it('reports both problems for a column that is duplicated AND not in the project', () => {
    expect(codesOf(proposeMapping(['Key', 'German', 'de', 'tr']))).toEqual([
      'duplicate_locale',
      'locale_not_in_project',
    ]);
  });
});

describe('locale columns headed by a regional code', () => {
  // Until 2026-09-14 `localeForHeader` asked `findLocale`, which is registry
  // membership, and the registry holds one country-level region (`pt-BR`). An
  // `es-MX` column therefore fell through to `ignore` — the one outcome
  // `validateMapping` cannot report, because an ignored column carries no
  // locale to complain about. The column vanished without a word, in a project
  // that had deliberately added `es-MX` in Settings.

  it('maps a column headed with a regional code', () => {
    const entries = proposeMapping(['Key', 'es-MX', 'pt-PT', 'fr-CA']);
    expect(entries.map((entry) => entry.target)).toEqual([
      { kind: 'key' },
      { kind: 'locale', locale: 'es-MX' },
      { kind: 'locale', locale: 'pt-PT' },
      { kind: 'locale', locale: 'fr-CA' },
    ]);
    expect(entries[1]?.badge).toBe('mapped');
  });

  it('canonicalises a regional code the way it canonicalises a registry one', () => {
    expect(localeForHeader('ES-mx')).toBe('es-MX');
    expect(localeForHeader('  pt-pt  ')).toBe('pt-PT');
  });

  it('does NOT map a header that merely looks like a locale code', () => {
    // The negative control, and the reason this is not "accept anything with a
    // hyphen in it". `MX` is a real region and `xx-MX` is well formed; `xx` is
    // not a language this product has ever decided to ship.
    expect(localeForHeader('xx-MX')).toBeUndefined();
    expect(localeForHeader('klingon')).toBeUndefined();
    // A real language with an invented region: the region gate, on its own.
    expect(localeForHeader('es-QQ')).toBeUndefined();
    // Three subtags: a script variant is a different question from "the same
    // language for another country" and is not decided here.
    expect(localeForHeader('zh-Hans-CN')).toBeUndefined();
    // And the underscore spelling an app's `l10n` directory often uses, which
    // `Intl.getCanonicalLocales` throws on rather than folding.
    expect(localeForHeader('es_MX')).toBeUndefined();
  });

  it('leaves the English-name lookup registry-only', () => {
    // `Mexican Spanish` is what the runtime's ICU calls `es-MX`, not a name
    // this codebase holds, so matching a header against it would make the
    // mapping depend on a browser's ICU version. The code spelling is the
    // supported way to head a regional column.
    expect(localeForHeader('Mexican Spanish')).toBeUndefined();
    expect(localeForHeader('Portuguese (Brazil)')).toBe('pt-BR');
  });

  it('names a regional locale in the dropdown instead of showing a bare code', () => {
    // Not an exact string: the name comes from `Intl.DisplayNames`, so two ICU
    // versions may word it differently. What is pinned is that the label is no
    // longer the bare code sitting among spelled-out ones.
    const label = mappingLabel({ kind: 'locale', locale: 'es-MX' }, PROJECT);
    expect(label.startsWith('es-MX — ')).toBe(true);
    expect(label).not.toBe('es-MX');
  });

  it('reports the regional column rather than swallowing it, when the project lacks it', () => {
    // The promise this change had to keep: resolving is not approving. The
    // fixture project is en/tr/ar, so the column is mapped and then reported.
    const problems = validateMapping(proposeMapping(['Key', 'en', 'es-MX']), PROJECT);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.code).toBe('locale_not_in_project');
    expect(problems[0]?.locale).toBe('es-MX');
    expect(problems[0]?.columns).toEqual([2]);
  });

  it('accepts the regional column in a project that targets it', () => {
    const project = { sourceLocale: 'en', locales: ['tr', 'es-MX'] };
    expect(validateMapping(proposeMapping(['Key', 'en', 'es-MX']), project)).toEqual([]);
  });

  it('keeps a regional locale distinct from its base language', () => {
    // `es` and `es-MX` are different vocabulary, not an accent, so two columns
    // headed that way are two locales — not a duplicate to be reported.
    const project = { sourceLocale: 'en', locales: ['es', 'es-MX'] };
    expect(validateMapping(proposeMapping(['Key', 'es', 'es-MX']), project)).toEqual([]);
  });
});
