import { describe, expect, it } from 'vitest';

import {
  buildIcuPlural,
  categoriesMissingNumber,
  categoriesShowingNumber,
  extractPlaceholders,
  hasUneditableIcuSyntax,
  inferKeyType,
  messageShowsNumber,
  parseIcuPlural,
  placeholdersMatch,
  pluralCategories,
  validatePluralCategories,
} from '../src/plural';

describe('pluralCategories', () => {
  it('returns the CLDR categories in canonical order', () => {
    expect(pluralCategories('en')).toEqual(['one', 'other']);
    expect(pluralCategories('tr')).toEqual(['one', 'other']);
    expect(pluralCategories('ru')).toEqual(['one', 'few', 'many', 'other']);
    expect(pluralCategories('ar')).toEqual(['zero', 'one', 'two', 'few', 'many', 'other']);
  });

  it('always includes other, even for a single-form locale', () => {
    expect(pluralCategories('ja')).toEqual(['other']);
  });

  it('falls back to the two-form default for a locale the runtime does not know', () => {
    expect(pluralCategories('zz')).toEqual(['one', 'other']);
    expect(pluralCategories('not a locale')).toEqual(['one', 'other']);
  });
});

describe('parseIcuPlural', () => {
  it('parses the supported one-level subset', () => {
    const parsed = parseIcuPlural('{count, plural, one{1 item} other{# items}}');
    expect(parsed).toEqual({
      argumentName: 'count',
      categories: { one: '1 item', other: '# items' },
    });
  });

  it('accepts simple placeholders inside a category message', () => {
    const parsed = parseIcuPlural('{count, plural, one{{count} item} other{{count} items}}');
    expect(parsed?.categories.one).toBe('{count} item');
  });

  it('tolerates surrounding and inter-category whitespace', () => {
    const parsed = parseIcuPlural('  { n , plural ,  one{a}   other{b} }  ');
    expect(parsed).toEqual({ argumentName: 'n', categories: { one: 'a', other: 'b' } });
  });

  it('round-trips through buildIcuPlural', () => {
    const icu = '{count, plural, one{1 item} other{# items}}';
    const parsed = parseIcuPlural(icu);
    expect(parsed).toBeDefined();
    expect(buildIcuPlural(parsed?.argumentName ?? '', parsed?.categories ?? {})).toBe(icu);
  });

  it('emits categories in canonical order regardless of input order', () => {
    const parsed = parseIcuPlural('{count, plural, other{many} one{single}}');
    expect(buildIcuPlural('count', parsed?.categories ?? {})).toBe(
      '{count, plural, one{single} other{many}}',
    );
  });

  it('returns undefined for anything outside the subset', () => {
    const rejected = [
      '',
      'plain text',
      'Hello {name}',
      '{count}',
      '{count, plural}',
      '{count, select, male{he} female{she}}',
      '{count, plural, offset:1 one{a} other{b}}',
      '{count, plural, =0{none} other{b}}',
      '{count, plural, banana{a} other{b}}',
      '{count, plural, one{a} one{b}}',
      // A nested plural is not one level.
      '{count, plural, one{{n, plural, one{x} other{y}}} other{b}}',
      // Unbalanced braces.
      '{count, plural, one{a other{b}}',
      '{count, plural, one{a} other{b}} trailing',
      'leading {count, plural, one{a} other{b}}',
    ];
    for (const icu of rejected) {
      expect(parseIcuPlural(icu), icu).toBeUndefined();
    }
  });
});

describe('inferKeyType', () => {
  it('types the supported one-argument plural as a plural', () => {
    expect(inferKeyType('{count, plural, one{1 item} other{# items}}')).toBe('plural');
    expect(inferKeyType('{n, plural, one{{n} gün} other{{n} gün}}')).toBe('plural');
    expect(inferKeyType('  {count, plural, one{a} other{b}}  ')).toBe('plural');
  });

  it('types an ordinary string as text, placeholders and all', () => {
    expect(inferKeyType('')).toBe('text');
    expect(inferKeyType('Continue')).toBe('text');
    expect(inferKeyType('{name}')).toBe('text');
    expect(inferKeyType('Hi {name}, you have {count} items')).toBe('text');
  });

  it('types anything the plural editor cannot render as text, plural-looking or not', () => {
    // Each of these is rejected by `parseIcuPlural`, so the editor would show it raw and refuse to
    // touch it. `text` at least puts it somewhere it can be edited.
    const notPlurals = [
      'You have {count, plural, one{1 item} other{# items}} in your cart',
      '{count, plural, one{a} other{b}} left',
      '{count, select, male{he} female{she}}',
      '{count, plural, offset:1 one{a} other{b}}',
      '{count, plural, =0{none} other{b}}',
      '{count, plural, one{{n, plural, one{x} other{y}}} other{b}}',
      '{count, plural, one{a other{b}}',
    ];
    for (const source of notPlurals) {
      expect(inferKeyType(source), source).toBe('text');
    }
  });

  it('agrees with parseIcuPlural on every string, which is the whole rule', () => {
    // The type is not a second opinion about ICU: it is `parseIcuPlural`'s verdict, named.
    const strings = [
      '',
      'Continue',
      '{name}',
      '{count, plural, one{1 item} other{# items}}',
      '{count, plural, other{# items}}',
      'You have {count, plural, one{1} other{#}} left',
      '{count, select, male{he} female{she}}',
    ];
    for (const source of strings) {
      const expected = parseIcuPlural(source) === undefined ? 'text' : 'plural';
      expect(inferKeyType(source), source).toBe(expected);
    }
  });
});

describe('validatePluralCategories', () => {
  it('accepts a plural that declares exactly the locale categories', () => {
    expect(validatePluralCategories('en', '{count, plural, one{a} other{b}}')).toEqual({
      ok: true,
    });
    expect(
      validatePluralCategories('ru', '{count, plural, one{a} few{b} many{c} other{d}}'),
    ).toEqual({ ok: true });
  });

  it('reports missing categories for a locale that needs more forms', () => {
    expect(validatePluralCategories('ru', '{count, plural, one{a} other{b}}')).toEqual({
      ok: false,
      missing: ['few', 'many'],
      unexpected: [],
    });
  });

  it('reports categories the locale does not use', () => {
    expect(validatePluralCategories('en', '{count, plural, one{a} two{b} other{c}}')).toEqual({
      ok: false,
      missing: [],
      unexpected: ['two'],
    });
  });

  it('reports an unparsable string as missing every required category', () => {
    expect(validatePluralCategories('en', 'just a string')).toEqual({
      ok: false,
      missing: ['one', 'other'],
      unexpected: [],
    });
  });
});

describe('extractPlaceholders', () => {
  it('lists placeholders once, in first-appearance order', () => {
    expect(extractPlaceholders('Hi {name}, you have {count} items')).toEqual(['name', 'count']);
    expect(extractPlaceholders('{a} {b} {a}')).toEqual(['a', 'b']);
  });

  it('keeps a plural argument and drops its CLDR keywords', () => {
    expect(extractPlaceholders('{count, plural, one{1 item} other{{count} items}}')).toEqual([
      'count',
    ]);
  });

  it('finds nothing in a string with no placeholders', () => {
    expect(extractPlaceholders('nothing here')).toEqual([]);
  });
});

describe('placeholdersMatch', () => {
  it('ignores order', () => {
    expect(placeholdersMatch('{a} then {b}', '{b} sonra {a}')).toBe(true);
  });

  it('rejects a missing or extra placeholder', () => {
    expect(placeholdersMatch('{a} then {b}', 'only {a}')).toBe(false);
    expect(placeholdersMatch('only {a}', '{a} and {b}')).toBe(false);
  });

  it('ignores repetition, comparing sets rather than counts', () => {
    expect(placeholdersMatch('{a}', '{a} {a}')).toBe(true);
  });
});

describe('hasUneditableIcuSyntax', () => {
  // The point of this function is to make `inferKeyType`'s narrowness visible, so what it must
  // separate is "outside the subset but obviously ICU" from both "inside the subset" and "not ICU
  // at all". Every case below is one of those three.

  it('is true for a plural the editor refuses but a human would call a plural', () => {
    // The A4 case exactly: a plural with text around it. `inferKeyType` types this `text`.
    expect(hasUneditableIcuSyntax('You have {count, plural, one{a} other{b}} left')).toBe(true);
    expect(inferKeyType('You have {count, plural, one{a} other{b}} left')).toBe('text');
  });

  it('is true for the other shapes outside the subset', () => {
    expect(hasUneditableIcuSyntax('{count, plural, offset:1 =0{none} one{#} other{#}}')).toBe(true);
    expect(hasUneditableIcuSyntax('{gender, select, male{he} female{she} other{they}}')).toBe(true);
    expect(hasUneditableIcuSyntax('{n, selectordinal, one{#st} other{#th}}')).toBe(true);
  });

  it('is FALSE for a plural the editor can edit, which is the whole point', () => {
    // A string inside the subset needs no note: the editor opens on it and edits it.
    const supported = '{count, plural, one{1 item} other{# items}}';
    expect(hasUneditableIcuSyntax(supported)).toBe(false);
    expect(inferKeyType(supported)).toBe('plural');
  });

  it('is false for strings carrying no formatted argument at all', () => {
    expect(hasUneditableIcuSyntax('Good morning, {name}')).toBe(false);
    expect(hasUneditableIcuSyntax('Start free trial')).toBe(false);
    expect(hasUneditableIcuSyntax('')).toBe(false);
    // A brace that opens nothing ICU recognises is not a reason to warn about ICU.
    expect(hasUneditableIcuSyntax('{ not, an, argument')).toBe(false);
    // `plural` as ordinary prose must not trip it.
    expect(hasUneditableIcuSyntax('The plural of mouse is mice.')).toBe(false);
  });

  it('never disagrees with parseIcuPlural about what is editable', () => {
    // The invariant that keeps the note honest: a string this flags is one the editor really does
    // decline, and a string it does not flag is either editable or not ICU at all. Asserted over
    // every case above at once so a future widening of one function without the other fails here.
    const strings = [
      'You have {count, plural, one{a} other{b}} left',
      '{count, plural, offset:1 =0{none} one{#} other{#}}',
      '{gender, select, male{he} female{she} other{they}}',
      '{count, plural, one{1 item} other{# items}}',
      'Good morning, {name}',
      '',
    ];
    for (const text of strings) {
      if (hasUneditableIcuSyntax(text)) {
        expect(parseIcuPlural(text)).toBeUndefined();
        expect(inferKeyType(text)).toBe('text');
      }
    }
    // Liveness: the loop above is vacuous unless some string actually flags.
    expect(strings.filter((text) => hasUneditableIcuSyntax(text))).toHaveLength(3);
  });
});

describe('messageShowsNumber', () => {
  it('finds the number in an ordinary category message', () => {
    expect(messageShowsNumber('# items')).toBe(true);
    expect(messageShowsNumber('Sende # tane var')).toBe(true);
  });

  it('is false for a message that shows no number at all', () => {
    expect(messageShowsNumber('one item')).toBe(false);
    expect(messageShowsNumber('{count} items')).toBe(false);
    expect(messageShowsNumber('')).toBe(false);
  });

  it('reads an ICU-quoted hash as a literal, not as the number', () => {
    // `'#'` renders a literal hash and shows no count, so a source that only "has a #" in this
    // form is not demanding one of its translations. Counting it would make a translation that
    // genuinely lost the number pass.
    expect(messageShowsNumber("issue '#'42")).toBe(false);
    expect(messageShowsNumber("'{' # '}'")).toBe(true);
  });

  it('follows ICU 4.8 apostrophe rules rather than treating every quote as an escape', () => {
    // A lone apostrophe only starts a quoted span before {, } , # or |. Treating EVERY
    // apostrophe as an escape opener would swallow the rest of this message and lose its `#`,
    // which is the mutation this case exists to catch.
    expect(messageShowsNumber("it's # items")).toBe(true);
    // `''` is a literal apostrophe wherever it appears, inside a quoted span included.
    expect(messageShowsNumber("o''clock #")).toBe(true);
    expect(messageShowsNumber("'#''#'")).toBe(false);
    // An unterminated span runs to the end of the message, as ICU does.
    expect(messageShowsNumber("'# items")).toBe(false);
  });

  it('is the one place quoting is understood — parseIcuPlural does not know about it', () => {
    // Measured rather than assumed, because the `#` rule's comment claims it: `parseIcuPlural`
    // only counts braces, so a quoted hash reaches this function untouched and undeclared. If a
    // future parser starts stripping quotes, this fails and the claim gets rewritten.
    const parsed = parseIcuPlural("{count, plural, one{issue '#'42} other{# items}}");
    expect(parsed?.categories.one).toBe("issue '#'42");
    expect(parsed?.categories.other).toBe('# items');
  });
});

describe('categoriesShowingNumber', () => {
  it('lists the categories whose message shows the number, in canonical order', () => {
    expect(categoriesShowingNumber('{count, plural, other{# items} one{1 item}}')).toEqual([
      'other',
    ]);
    expect(categoriesShowingNumber('{count, plural, one{# item} other{# items}}')).toEqual([
      'one',
      'other',
    ]);
  });

  it('finds nothing in a string that is not a plural this module understands', () => {
    expect(categoriesShowingNumber('# items')).toEqual([]);
    expect(categoriesShowingNumber('')).toEqual([]);
  });
});

describe('categoriesMissingNumber', () => {
  const SOURCE = '{count, plural, one{1 item} other{# items}}';

  it('names the category that dropped the number, and only that one', () => {
    // `one` carries no `#` in the source, so a `one` form without one is legal; `other` does,
    // so this is the whole finding. A per-STRING comparison would report both or neither.
    expect(categoriesMissingNumber('tr', SOURCE, '{count, plural, one{1 öğe} other{öğe}}')).toEqual(
      ['other'],
    );
    expect(
      categoriesMissingNumber('tr', SOURCE, '{count, plural, one{1 öğe} other{# öğe}}'),
    ).toEqual([]);
  });

  it('applies the source counterpart verbatim, whatever the locale arithmetic says', () => {
    // Turkish `one` is exactly 1, so "bir öğe" is complete prose — and it is STILL a finding,
    // because the source's own `one` shows the number. The exemption below is only for forms
    // the source never expressed an opinion about; it never overrides one it did.
    expect(
      categoriesMissingNumber(
        'tr',
        '{count, plural, one{# item} other{# items}}',
        '{count, plural, one{bir öğe} other{# öğe}}',
      ),
    ).toEqual(['one']);
  });

  it('holds an extra form to the source other form only when it covers more than one count', () => {
    // Arabic needs six where English carries two. `zero`, `one` and `two` match exactly 0, 1
    // and 2 — naming the number in words is complete there — while `few` (3-10), `many` (11-99)
    // and `other` (100+) are ranges and are held to the source's `other`.
    const arabic =
      '{count, plural, zero{لا عناصر} one{عنصر} two{عنصران} few{# عناصر} many{عنصرًا} other{# عنصر}}';
    expect(categoriesMissingNumber('ar', SOURCE, arabic)).toEqual(['many']);

    // The counter-case that stops "zero/one/two are always exact" from being hardcoded:
    // Latvian's `zero` covers 0, 10-20, 30… and Russian's `one` covers 1, 21, 31… so both are
    // held. Same source, same shape of translation, opposite answer — which is the whole reason
    // this is arithmetic per locale.
    expect(
      categoriesMissingNumber(
        'lv',
        SOURCE,
        '{count, plural, zero{nav vienumu} one{1 vienums} other{# vienumi}}',
      ),
    ).toEqual(['zero']);
    // Russian's `one` is compared against a single-form source's `other`, so the counterpart
    // rule cannot answer it and the arithmetic has to: 1, 21, 31… is a range, so it is held.
    expect(
      categoriesMissingNumber(
        'ru',
        '{count, plural, other{# items}}',
        '{count, plural, one{элемент} few{# элемента} many{# элементов} other{# элемента}}',
      ),
    ).toEqual(['one']);

    // ... and `other` is the yardstick for the forms with NO counterpart: with a source whose
    // `other` shows no number, none of Arabic's extra forms is required to show one.
    const numberlessOther = '{count, plural, one{# item} other{several items}}';
    expect(categoriesMissingNumber('ar', numberlessOther, arabic)).toEqual(['one']);
  });

  it('allows a translation that ADDS the number where the source has none', () => {
    // `#` always has a value to render, so an invented one prints a number rather than a hole —
    // unlike an invented `{name}`, which is why placeholders are compared both ways and this is
    // compared in one.
    expect(
      categoriesMissingNumber('tr', SOURCE, '{count, plural, one{# öğe} other{# öğe}}'),
    ).toEqual([]);
  });

  it('says nothing when either side is not a plural it understands', () => {
    // "Not a plural we understand" is already `validatePluralCategories`' verdict; repeating it
    // in a second vocabulary tells a reader nothing new.
    expect(categoriesMissingNumber('tr', SOURCE, 'öğeler')).toEqual([]);
    expect(categoriesMissingNumber('tr', '{count} items', '{count, plural, other{öğe}}')).toEqual(
      [],
    );
    expect(categoriesMissingNumber('tr', SOURCE, '{count, plural, offset:1 other{öğe}}')).toEqual(
      [],
    );
  });

  it('says nothing about a category the target does not declare at all', () => {
    // A missing FORM is `validatePluralCategories`' finding and carries its own sentence; this
    // rule speaks only about forms that exist and print no number.
    expect(categoriesMissingNumber('tr', SOURCE, '{count, plural, one{1 öğe}}')).toEqual([]);
  });

  it('reads a quoted hash on either side as a literal', () => {
    // Source-side: `'#'` is a literal, so nothing is demanded. Target-side: a `'#'` does NOT
    // satisfy a source `#`, because it prints no count.
    expect(
      categoriesMissingNumber(
        'tr',
        "{count, plural, other{issue '#'42}}",
        '{count, plural, other{sorun 42}}',
      ),
    ).toEqual([]);
    expect(
      categoriesMissingNumber(
        'tr',
        '{count, plural, other{# items}}',
        "{count, plural, other{'#' öğe}}",
      ),
    ).toEqual(['other']);
  });

  it('keeps the rule on for a locale the runtime has no plural data for', () => {
    // `pluralCategories` falls back to one/other for an unknown locale rather than borrowing
    // the host's; this falls back to "every category is a range" for the same reason — an
    // unknown locale must not silently switch a published-correctness rule off.
    expect(
      categoriesMissingNumber('zz', SOURCE, '{count, plural, one{1 x} two{2 x} other{x}}'),
    ).toEqual(['two', 'other']);
  });
});
