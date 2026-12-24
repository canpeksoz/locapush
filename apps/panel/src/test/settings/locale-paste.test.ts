/**
 * `parseLocalePaste`, the pure half of the bulk locale field.
 *
 * It is tested directly rather than only through the card because what it returns is FIVE disjoint
 * answers, and the screen shows all of them at once: a test that only checked "the right locales
 * were added" would let the other four rot silently, and those four are the ones that make a paste
 * of 55 codes with two typos safe to press.
 */

import { describe, expect, it } from 'vitest';
import { addsNothing, parseLocalePaste } from '@/routes/settings/locale-paste';

const PROJECT = { sourceLocale: 'en', existing: ['tr', 'de'] };

describe('parseLocalePaste', () => {
  it('accepts commas, newlines, semicolons and runs of whitespace as one separator', () => {
    const result = parseLocalePaste('fr,es\n\nit ;  ja', PROJECT);
    expect(result.recognised.map((info) => info.code)).toEqual(['fr', 'es', 'it', 'ja']);
    expect(result.unrecognised).toEqual([]);
  });

  it('returns the registry spelling, whatever was pasted', () => {
    // `pt_BR` is how an app's l10n directory spells it; `PT-br` is how a spreadsheet does.
    const result = parseLocalePaste('pt_BR, ZH-hans', PROJECT);
    expect(result.recognised.map((info) => info.code)).toEqual(['pt-BR', 'zh-Hans']);
  });

  it('keeps an unrecognised token verbatim, so the typo is visible rather than described', () => {
    const result = parseLocalePaste('fr, frr-typo, klingon, fr', PROJECT);
    expect(result.recognised.map((info) => info.code)).toEqual(['fr']);
    expect(result.unrecognised).toEqual(['frr-typo', 'klingon']);
    // Repeated codes are counted once and named, not silently collapsed.
    expect(result.repeated).toEqual(['fr']);
  });

  it('separates the three reasons a recognised locale is not added', () => {
    const result = parseLocalePaste('ar, tr, en', PROJECT);
    expect(result.recognised.map((info) => info.code)).toEqual(['ar']);
    expect(result.alreadyTargeted).toEqual(['tr']);
    expect(result.sourceLocale).toBe('en');
  });

  it('recognises the source locale however it is spelled', () => {
    expect(parseLocalePaste('EN', PROJECT).sourceLocale).toBe('en');
  });

  it('matches an existing target against its registry spelling, not its characters', () => {
    // The project holds `pt-BR`; the paste says `pt_br`. Adding it again would put two spellings
    // of one locale in `ProjectDoc.locales`, and the bundle builder would emit two files.
    const result = parseLocalePaste('pt_br', { sourceLocale: 'en', existing: ['pt-BR'] });
    expect(result.recognised).toEqual([]);
    expect(result.alreadyTargeted).toEqual(['pt-BR']);
  });

  it('carries direction on the entry, so the screen never looks it up separately', () => {
    const result = parseLocalePaste('ar, he, fr', PROJECT);
    expect(result.recognised.filter((info) => info.rtl).map((info) => info.code)).toEqual([
      'ar',
      'he',
    ]);
  });

  it('finds nothing in an empty or separator-only paste, and says so', () => {
    for (const input of ['', '   ', ',,\n;', '\n\n']) {
      const result = parseLocalePaste(input, PROJECT);
      expect(result.recognised).toEqual([]);
      expect(result.unrecognised, `"${input}" produced a phantom token`).toEqual([]);
      expect(addsNothing(result)).toBe(true);
    }
  });

  it('handles the real shape: 52 codes pasted at once, and accounts for every one', () => {
    /*
     * The case the field exists for, at the size it exists for — and deliberately including three
     * codes this registry does not carry (`bs`, `lo`, `mn`). A list exported from a real app is
     * not a subset of our catalogue, and finding that out from a red line here beats finding it
     * out from a project silently missing three locales.
     */
    const codes = [
      'af sq am ar hy az eu be bn bs bg my ca zh-Hans zh-Hant hr cs da nl et fil fi fr gl ka',
      'de el gu he hi hu is id it ja kn kk km ko lo lv lt mk ms ml mr mn ne nb fa pl pt-BR',
    ].join('\n');
    const result = parseLocalePaste(codes, PROJECT);

    // Every token is accounted for, and the arithmetic is asserted rather than assumed:
    // 52 pasted = 48 added + 3 the registry does not carry + 1 already targeted.
    expect(result.unrecognised).toEqual(['bs', 'lo', 'mn']);
    expect(result.alreadyTargeted).toEqual(['de']);
    expect(result.recognised).toHaveLength(48);
    expect(
      result.recognised.length + result.unrecognised.length + result.alreadyTargeted.length,
    ).toBe(52);
    // Arabic, Hebrew and Persian are in that list and are the RTL ones in it.
    expect(result.recognised.filter((info) => info.rtl).map((info) => info.code)).toEqual([
      'ar',
      'he',
      'fa',
    ]);
  });

  it('accepts a regional variant whose base language the product carries', () => {
    /*
     * THE CASE THIS FIELD EXISTED FOR AND COULD NOT DO. Until 2026-09-14 the parser used
     * `findLocale`, i.e. registry membership, and the registry carried exactly one country-level
     * region — so a real agency list of `es-MX pt-PT fr-CA` put all three in `unrecognised` and
     * wrote none of them.
     */
    const result = parseLocalePaste('es-MX, pt-PT, fr-CA', PROJECT);

    expect(result.recognised.map((info) => info.code)).toEqual(['es-MX', 'pt-PT', 'fr-CA']);
    expect(result.unrecognised).toEqual([]);
    // The name comes with it, so the chip beside it reads as a locale rather than as a code.
    expect(result.recognised[0]?.englishName).toBe('Mexican Spanish');
  });

  it('still refuses a code that resolves to no locale, which is what the column is for', () => {
    // THE CONTROL. Accepting `es-MX` is worth nothing if the change was "accept everything": a
    // typo has to stay visible, or the paste field stops being a check.
    const result = parseLocalePaste('es-MX, xx-MX, klingon, es-XX', PROJECT);

    expect(result.recognised.map((info) => info.code)).toEqual(['es-MX']);
    // `xx-MX` is well formed and its language is unknown; `es-XX` is a real language with a region
    // that does not exist; `klingon` is not a tag at all. Three different refusals, one column.
    expect(result.unrecognised).toEqual(['xx-MX', 'klingon', 'es-XX']);
  });

  it('canonicalises a regional variant, so one locale cannot enter twice', () => {
    const result = parseLocalePaste('es_mx ES-MX', PROJECT);
    expect(result.recognised.map((info) => info.code)).toEqual(['es-MX']);
    expect(result.repeated).toEqual(['es-MX']);
  });
});
