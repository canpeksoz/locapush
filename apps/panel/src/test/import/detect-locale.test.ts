/**
 * Which locale a single-locale file is in — and, just as much, how that was
 * decided.
 *
 * Every precedence test below hands the module *conflicting* evidence, because
 * agreeing evidence proves nothing about order: an `app_en.arb` whose
 * `@@locale` says `tr` is the only file that can tell a header-wins rule from a
 * name-wins one. The rest pin the two things this module refuses to do: guess a
 * locale from a name that merely looks like one, and answer without saying why.
 */

import { describe, expect, it } from 'vitest';
import { detectLocale } from '@/lib/import/detect-locale';

describe('detectLocale precedence', () => {
  it('believes the ARB header over the file name', () => {
    // A name is what a download folder did to the file; `@@locale` is what the
    // tool that wrote it said. The file name here says English on purpose.
    expect(detectLocale({ fileName: 'app_en.arb', arbLocale: 'tr' })).toEqual({
      locale: 'tr',
      evidence: 'arb-header',
      matched: 'tr',
    });
  });

  it('believes the file name over the column header', () => {
    expect(detectLocale({ fileName: 'app_tr.csv', headers: ['Key', 'en'] })).toEqual({
      locale: 'tr',
      evidence: 'file-name',
      matched: 'tr',
    });
  });

  it('falls through to the file name when the ARB header is not a locale anyone ships', () => {
    // An unrecognised `@@locale` is not evidence at all, so the next source
    // gets its turn rather than the whole detection failing.
    expect(detectLocale({ arbLocale: 'zz', fileName: 'app_tr.arb' })).toEqual({
      locale: 'tr',
      evidence: 'file-name',
      matched: 'tr',
    });
  });

  it('falls through to the column header when the file name holds no locale', () => {
    expect(
      detectLocale({ fileName: 'export-final.csv', headers: ['Key', 'Description', 'tr'] }),
    ).toEqual({ locale: 'tr', evidence: 'column-header', matched: 'tr' });
  });
});

describe('detectLocale file names', () => {
  it('reads a whole regional code out of a dotted name', () => {
    // Splitting on the hyphen first would offer `pt` and `BR` and lose the
    // region; the dot/underscore pass runs first for exactly this file.
    expect(detectLocale({ fileName: 'messages.pt-BR.json' })).toEqual({
      locale: 'pt-BR',
      evidence: 'file-name',
      matched: 'pt-BR',
    });
  });

  it('still reads a plain code out of a hyphenated name', () => {
    // And this is why the hyphen pass exists at all. Both files have to work,
    // which is what makes the two passes necessary rather than tidy.
    expect(detectLocale({ fileName: 'app-tr.csv' })).toEqual({
      locale: 'tr',
      evidence: 'file-name',
      matched: 'tr',
    });
  });

  it('canonicalises the code the registry knows, keeping what actually matched', () => {
    // The result is what gets written to Firestore, so it must be `pt-BR`;
    // `matched` stays the raw text so the panel can show its reasoning.
    expect(detectLocale({ arbLocale: 'PT-br' })).toEqual({
      locale: 'pt-BR',
      evidence: 'arb-header',
      matched: 'PT-br',
    });
    expect(detectLocale({ fileName: 'messages.PT-br.json' })).toEqual({
      locale: 'pt-BR',
      evidence: 'file-name',
      matched: 'PT-br',
    });
  });

  it('does not import strings_v2.json as the language "v2"', () => {
    // The failure this module exists to prevent: a segment that looks like a
    // code but is not one in the registry is not evidence.
    expect(detectLocale({ fileName: 'strings_v2.json' })).toEqual({
      locale: null,
      evidence: 'none',
      matched: null,
    });
  });

  it('reads the base name out of a path, not the directories above it', () => {
    expect(detectLocale({ fileName: 'Downloads/tr/app_en.arb' }).locale).toBe('en');
  });
});

describe('detectLocale header rows', () => {
  it('returns the first recognised code only', () => {
    // A grid with several locale columns is not a single-locale file. Picking
    // one of them here would be a lie; `mapping.ts` maps the whole row.
    expect(detectLocale({ headers: ['Key', 'Description', 'tr', 'ar', 'en'] })).toEqual({
      locale: 'tr',
      evidence: 'column-header',
      matched: 'tr',
    });
  });

  it('reads a padded header cell, reporting the trimmed text as the match', () => {
    expect(detectLocale({ headers: ['Key', '  tr  '] })).toEqual({
      locale: 'tr',
      evidence: 'column-header',
      matched: 'tr',
    });
  });

  it('skips blank header cells rather than treating them as evidence', () => {
    expect(detectLocale({ headers: ['', '   ', 'ar'] }).locale).toBe('ar');
  });
});

describe('detectLocale with nothing to go on', () => {
  it('reports none rather than a plausible default', () => {
    // Defaulting to the source locale here would silently import a Turkish
    // file over the English column.
    expect(detectLocale({})).toEqual({ locale: null, evidence: 'none', matched: null });
    expect(detectLocale({ fileName: '', arbLocale: '', headers: [] })).toEqual({
      locale: null,
      evidence: 'none',
      matched: null,
    });
    expect(detectLocale({ fileName: 'translations.csv', headers: ['Key', 'Value'] })).toEqual({
      locale: null,
      evidence: 'none',
      matched: null,
    });
  });
});

describe('detectLocale regional codes', () => {
  // Until 2026-09-14 every case in this block detected `none`. The gates asked
  // `findLocale`, which is registry membership, and the registry holds one
  // country-level region (`pt-BR`) — so a translator sending Mexican Spanish
  // was told the panel could not tell what language their file was in.

  it('detects a regional code from a dotted file name', () => {
    expect(detectLocale({ fileName: 'messages.es-MX.json' })).toEqual({
      locale: 'es-MX',
      evidence: 'file-name',
      matched: 'es-MX',
    });
  });

  it('detects a regional code an ARB declares about itself', () => {
    expect(detectLocale({ fileName: 'app.arb', arbLocale: 'pt-PT' })).toEqual({
      locale: 'pt-PT',
      evidence: 'arb-header',
      matched: 'pt-PT',
    });
  });

  it('detects a regional code from a column header', () => {
    expect(detectLocale({ headers: ['Key', 'Description', 'fr-CA'] })).toEqual({
      locale: 'fr-CA',
      evidence: 'column-header',
      matched: 'fr-CA',
    });
  });

  it('canonicalises a regional code, keeping what actually matched', () => {
    // Same contract as the registry codes above: `locale` is what gets written
    // to Firestore, `matched` is the raw text the panel shows as its reasoning.
    expect(detectLocale({ fileName: 'messages.ES-mx.json' })).toEqual({
      locale: 'es-MX',
      evidence: 'file-name',
      matched: 'ES-mx',
    });
  });

  it('takes the whole regional code over its base language', () => {
    // The candidate order is load-bearing: `es-MX` is offered before `MX` and
    // `es`, so the region is not dropped by a base-language match arriving
    // first. Detecting `es` here would be a plausible-looking wrong answer.
    expect(detectLocale({ fileName: 'messages.es-MX.json' }).locale).not.toBe('es');
  });

  it('does NOT accept a well-formed code whose language nobody ships', () => {
    // The negative control, and the reason this is not "accept anything with a
    // hyphen in it". `MX` is a real region, `xx` is not a language this product
    // has ever decided to ship, and the file name is otherwise perfect.
    expect(detectLocale({ fileName: 'messages.xx-MX.json' })).toEqual({
      locale: null,
      evidence: 'none',
      matched: null,
    });
    expect(detectLocale({ arbLocale: 'xx-MX' })).toEqual({
      locale: null,
      evidence: 'none',
      matched: null,
    });
    expect(detectLocale({ headers: ['Key', 'xx-MX'] })).toEqual({
      locale: null,
      evidence: 'none',
      matched: null,
    });
  });

  it('does NOT accept a code that is not a language-region tag at all', () => {
    expect(detectLocale({ arbLocale: 'klingon' }).locale).toBeNull();
    expect(detectLocale({ headers: ['Key', 'klingon'] }).locale).toBeNull();
    // A real language with an invented region: the region gate, on its own.
    expect(detectLocale({ arbLocale: 'es-QQ' }).locale).toBeNull();
    // Three subtags are refused; a script variant is a different question from
    // "the same language for another country" and is not decided here.
    expect(detectLocale({ arbLocale: 'zh-Hans-CN' }).locale).toBeNull();
  });

  it('reads the region out of the shape Flutter gen_l10n actually writes', () => {
    /*
     * `app_es_MX.arb` is what `gen_l10n` emits, and it is the one case a separator split cannot
     * reach: the `_` between the language and the region is the same `_` that separates them from
     * `app`. It detected `es` until 2026-09-14 — a Mexican Spanish file imported as Spain Spanish,
     * silently — which is the whole failure this lane exists to prevent, arriving through the
     * filename instead of through the parser.
     */
    expect(detectLocale({ fileName: 'app_es_MX.arb' })).toEqual({
      locale: 'es-MX',
      evidence: 'file-name',
      matched: 'es-MX',
    });
    expect(detectLocale({ fileName: 'app_pt_PT.arb' }).locale).toBe('pt-PT');
    // The plain case still reads plainly: one language segment, no pair to join.
    expect(detectLocale({ fileName: 'app_en.arb' }).locale).toBe('en');
    // A pair that is not a locale costs nothing — it resolves to nothing and the walk continues.
    expect(detectLocale({ fileName: 'app_tr.csv' }).locale).toBe('tr');
    expect(detectLocale({ fileName: 'strings_final_v2_tr.json' }).locale).toBe('tr');
  });

  it('still refuses an underscored code in a header, where there is no pair to join', () => {
    // `@@locale` is ONE string, so there is nothing to reassemble: `Intl.getCanonicalLocales`
    // throws on `es_MX` and the header is refused rather than folded to a hyphen. A file that
    // declares its own locale is believed, so guessing at a malformed declaration would be
    // inventing a fact the file did not state.
    expect(detectLocale({ arbLocale: 'es_MX' }).locale).toBeNull();
  });
});
