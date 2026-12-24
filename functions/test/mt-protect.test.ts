/**
 * The protect/restore layer, as pure functions — no network, no fake client, no
 * money.
 *
 * WHAT IS BEING ARGUED HERE, in order of how much it matters:
 *
 * 1. THE THING THAT SHIPS WRONG IF THIS IS WRONG. A restored string must be the
 *    source's placeholders, byte for byte, wherever the target grammar put them.
 *    Every round-trip below therefore goes through a fake "engine" that REORDERS
 *    the sentence, because that is what Turkish and Arabic actually did in the
 *    2026-09-11 measurement, and a restore that only works in source order would
 *    pass a test that translated nothing.
 * 2. THE FAILURES, which are the point of the layer. A sentinel that came back
 *    dropped, duplicated or altered must FAIL, loudly, rather than restore the
 *    wrong thing or leave a `__TMS_0__` in shipped copy. Each of those is a
 *    separate case here because each has a different mechanism, and a single
 *    "bad answer fails" test would pass against an implementation that caught
 *    only one of them.
 * 3. THE CONTROLS. Almost every refusal below is paired with the nearest case
 *    that must NOT be refused — a plural refused / an unclosed brace accepted, a
 *    residue rejected / the same letters in ordinary copy accepted — because a
 *    protect layer that refused everything would satisfy every "not ok"
 *    assertion in this file.
 */

import { describe, expect, it } from 'vitest';
import type { TranslationRequest } from '@locapush/shared';
import {
  prepareRequests,
  protectString,
  restoreResult,
  restoreString,
  type ProtectedString,
} from '../src/mt/protect';

/** Protect, or fail the test with the reason — used where protection is not what is under test. */
function protectedOrThrow(sourceText: string): ProtectedString {
  const outcome = protectString(sourceText);
  if (!outcome.ok) throw new Error(`expected ${sourceText} to be protectable: ${outcome.reason}`);
  return outcome.protectedText;
}

function request(overrides: Partial<TranslationRequest> = {}): TranslationRequest {
  return {
    keyName: 'app.home.title',
    targetLocale: 'de',
    sourceText: 'Welcome back, {name}',
    type: 'text',
    placeholders: ['name'],
    pluralCategories: [],
    description: 'Headline on the home screen',
    ...overrides,
  };
}

/* -------------------------------------------------------------------------- */
/* What goes on the wire                                                       */
/* -------------------------------------------------------------------------- */

describe('protectString', () => {
  it('substitutes the whole brace group and leaves every other character alone', () => {
    const outcome = protectString('Good morning, {name}. You have {count} new messages.');
    expect(outcome.ok).toBe(true);
    expect(outcome.protectedText?.sent).toBe(
      'Good morning, __TMS_0__. You have __TMS_1__ new messages.',
    );
    expect(outcome.protectedText?.units).toEqual(['{name}', '{count}']);
  });

  it('sends a string with nothing to protect byte-identical', () => {
    // The control for every substitution above. A layer that rewrote strings it
    // had no reason to touch would change what an engine is asked to translate
    // for the whole project, and nothing else here would notice.
    const outcome = protectString('Good morning.');
    expect(outcome.protectedText?.sent).toBe('Good morning.');
    expect(outcome.protectedText?.units).toEqual([]);
  });

  it('keeps the placeholder’s own spacing in the unit, so restoring reproduces the source', () => {
    // `{ name }` is a placeholder `extractPlaceholders` reads, and the stored
    // string is what the panel shows. Normalising it here would silently rewrite
    // a human's source text through a machine translation.
    expect(protectString('Hi { name }').protectedText?.units).toEqual(['{ name }']);
  });

  it('gives ONE SENTINEL PER OCCURRENCE, not one per name', () => {
    // The distinction is load-bearing and it is why this asserts the sent string
    // rather than the unit list. With one sentinel per NAME the engine could drop
    // one of the two occurrences and restoration would still produce a string
    // whose placeholder SET is unchanged — which is exactly what
    // `placeholdersMatch` compares, so the post-hoc gate would pass it too.
    const repeated = protectString('{name} and {name}');
    expect(repeated.protectedText?.sent).toBe('__TMS_0__ and __TMS_1__');
    expect(repeated.protectedText?.units).toEqual(['{name}', '{name}']);

    // The control that makes the assertion above about OCCURRENCES rather than
    // about counting at all: two different names number the same way.
    expect(protectString('{a} and {b}').protectedText?.sent).toBe('__TMS_0__ and __TMS_1__');
  });

  it.each([
    ['at the start of a string', '{name}, good morning', '__TMS_0__, good morning'],
    ['as the entire string', '{name}', '__TMS_0__'],
    ['beside punctuation', 'Hi {name}.', 'Hi __TMS_0__.'],
    ['two adjacent with no separator', '{a}{b}', '__TMS_0____TMS_1__'],
  ])('handles a placeholder %s', (_shape, source, sent) => {
    // The same shapes the live probe measured on 2026-09-11. They are pinned here
    // because adjacency is where an index-by-index substitution is easiest to get
    // subtly wrong: `__TMS_0____TMS_1__` has to be two sentinels and not one.
    expect(protectString(source).protectedText?.sent).toBe(sent);
  });
});

describe('protectString, on a string it will not send', () => {
  it.each([
    ['a whole-string ICU plural', '{count, plural, one{# item} other{# items}}'],
    ['a plural embedded in text', 'You have {count, plural, one{a} other{b}} left'],
    ['an ICU select', '{gender, select, male{he} female{she} other{they}}'],
    ['a brace group with a nested one and no comma', 'Press {key{code}} now'],
  ])('refuses %s, naming the construct', (_shape, source) => {
    // Measured, not feared: `{count, plural, one{# item} other{# items}}` came
    // back from Google as `{sayılabilir, çoğul, bir{# öğe} diğer{# öğe}}` —
    // argument name, `plural` keyword and both CLDR categories translated. The
    // cell fails today anyway, in post-hoc validation, after an API call. It now
    // fails before one.
    //
    // The last row is why the rule asks about a NESTED BRACE as well as a comma,
    // and it is not decoration: `extractPlaceholders` reads `code` out of
    // `{key{code}}`, so letting it fall through to the literal branch would send
    // it raw, let the engine translate that name, and fail the cell in the
    // post-hoc gate AFTER paying for the call.
    const outcome = protectString(source);
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toContain('ICU structure');
  });

  it('refuses a formatted argument too, not only plural and select', () => {
    // `{count, number}` is not a plural, and it is still an ICU argument whose
    // `number` keyword an engine will translate — and `extractPlaceholders` DOES
    // read `count` out of it, so the answer would fail the post-hoc gate as well.
    // A refusal rule that only knew the word `plural` would pass every case
    // above and miss this one.
    expect(protectString('You owe {amount, number, currency}').ok).toBe(false);
  });

  it.each([
    ['an unclosed brace', 'Use { to open a block'],
    ['empty braces', 'Type {} to clear'],
    ['a brace group that is not an identifier', 'Press {Shift F1} to help'],
  ])('does NOT refuse %s, which is ordinary copy', (_shape, source) => {
    // The controls for every refusal above, and they are the reason the refusal
    // asks whether the group is an ICU ARGUMENT rather than merely "not a
    // placeholder". `extractPlaceholders` reads none of these, so nothing
    // downstream expects them back, they translate fine today, and failing a
    // cell over them would be a failure invented out of nothing. They go out as
    // the literal text they are.
    const outcome = protectString(source);
    expect(outcome.ok).toBe(true);
    expect(outcome.protectedText?.sent).toBe(source);
    expect(outcome.protectedText?.units).toEqual([]);
  });

  it('refuses a source that already spells out a sentinel — but only when one is needed', () => {
    const collides = protectString('Build __TMS_0__ for {name}');
    expect(collides.ok).toBe(false);
    expect(collides.reason).toContain('reserved');

    // THE CONTROL, and it is the reason the check is asked last. With nothing to
    // protect, no sentinel is ever issued, the string goes out verbatim and
    // comes back untouched — so refusing it would fail a cell over a token this
    // layer never used.
    const harmless = protectString('Build __TMS_0__ nightly');
    expect(harmless.ok).toBe(true);
    expect(harmless.protectedText?.sent).toBe('Build __TMS_0__ nightly');
  });
});

/* -------------------------------------------------------------------------- */
/* What comes back                                                             */
/* -------------------------------------------------------------------------- */

describe('restoreString', () => {
  it('restores placeholders the engine moved, in the order the target grammar chose', () => {
    // Turkish and Arabic both reordered the sentence around the sentinels in the
    // live probe. This is the case the whole layer exists to survive, so the fake
    // answer below reorders rather than echoing: an implementation that restored
    // by position rather than by token would pass an echo and fail this.
    const protectedText = protectedOrThrow('Good morning, {name}. You have {count} messages.');
    const restored = restoreString(protectedText, '__TMS_1__ mesajınız var. Günaydın, __TMS_0__.');
    expect(restored.text).toBe('{count} mesajınız var. Günaydın, {name}.');
  });

  it('restores each occurrence of a repeated placeholder', () => {
    const protectedText = protectedOrThrow('{name}, {name}!');
    expect(restoreString(protectedText, '__TMS_1__, __TMS_0__!').text).toBe('{name}, {name}!');
  });

  it('is the identity for a string that carried no placeholders', () => {
    const restored = restoreString(protectedOrThrow('Good morning.'), 'Günaydın.');
    expect(restored.text).toBe('Günaydın.');
  });

  it('fails when the engine DROPPED a sentinel rather than guessing where it went', () => {
    const protectedText = protectedOrThrow('Welcome back, {name}');
    const restored = restoreString(protectedText, 'Willkommen zurück');
    expect(restored.ok).toBe(false);
    expect(restored.reason).toContain('0 copies of __TMS_0__');
  });

  it('fails when the engine DUPLICATED a sentinel', () => {
    // A separate mechanism from the drop above and a separate outcome: the
    // post-hoc gate would PASS this one, because `placeholdersMatch` compares
    // sets and a value interpolated twice leaves the set unchanged.
    const protectedText = protectedOrThrow('Welcome back, {name}');
    const restored = restoreString(protectedText, '__TMS_0__, willkommen __TMS_0__');
    expect(restored.ok).toBe(false);
    expect(restored.reason).toContain('2 copies');
  });

  it.each([
    ['lower-cased it', 'Willkommen, __tms_0__'],
    ['split it', 'Willkommen, __TMS_ 0__'],
    ['stripped its underscores', 'Willkommen, TMS_0'],
  ])('fails when the engine %s', (_damage, answer) => {
    const restored = restoreString(protectedOrThrow('Welcome back, {name}'), answer);
    expect(restored.ok).toBe(false);
  });

  it('fails on a sentinel it never issued, even when every issued one is intact', () => {
    // THE CASE THE COUNT CHECK CANNOT SEE, and the only thing the residue scan is
    // for: `__TMS_0__` is present exactly once, so the counting half is happy,
    // and restoring around `__TMS_7__` would put a literal sentinel in front of a
    // user. That is worse than a failed cell, because a failed cell is visible on
    // `KeyDoc.mtError` and a shipped sentinel is visible to nobody.
    const restored = restoreString(
      protectedOrThrow('Welcome back, {name}'),
      '__TMS_0__, willkommen __TMS_7__',
    );
    expect(restored.ok).toBe(false);
    expect(restored.reason).toContain('altered sentinel');
  });

  it('does not trip over the letters Locapush in ordinary copy', () => {
    // The control for the scan above, in BOTH of its gates, and the second half
    // is the one that earns its place: `Locapush 3` matches the residue shape exactly
    // — letters, a space, a digit — and must still come back, because a string
    // with nothing to protect went out verbatim and nothing of ours can be left
    // in its answer. An earlier draft of this control used `Locapush-Version 3`, which
    // the residue pattern never matched, so it asserted nothing and a mutation
    // that scanned unprotected strings survived it.
    expect(
      restoreString(protectedOrThrow('Open {name} in Locapush'), 'Locapush: __TMS_0__').text,
    ).toBe('Locapush: {name}');
    expect(restoreString(protectedOrThrow('Locapush release 3'), 'Locapush 3 ist da').text).toBe(
      'Locapush 3 ist da',
    );
  });

  it('keeps ten and more sentinels apart, where the prefixes start to overlap', () => {
    // `__TMS_1__` is a PREFIX of `__TMS_11__` up to the trailing underscores, and
    // substitution runs in index order, so index 1 is put back while index 11 is
    // still on the string. This is where an implementation that matched on
    // `__TMS_1` rather than the whole token corrupts a long string — and long
    // strings with a dozen placeholders are the ones nobody proof-reads.
    const source = Array.from({ length: 13 }, (_unused, index) => `{p${String(index)}}`).join(' ');
    const protectedText = protectedOrThrow(source);
    expect(protectedText.units).toHaveLength(13);
    // Reversed, so the answer cannot be restored by position either.
    const answer = protectedText.sent.split(' ').reverse().join(' ');
    expect(restoreString(protectedText, answer).text).toBe(source.split(' ').reverse().join(' '));
  });

  it('round-trips an untouched answer to exactly the source', () => {
    // The end-to-end control for this whole describe: an engine that returned the
    // protected string unchanged must give the source back byte for byte, so
    // every failure above is a failure of the ANSWER and not of the layer.
    for (const source of ['{name}', 'Hi {name}.', '{a}{b}', '{ name } and {name}']) {
      const protectedText = protectedOrThrow(source);
      expect(restoreString(protectedText, protectedText.sent).text).toBe(source);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* The two halves an adapter wires in                                          */
/* -------------------------------------------------------------------------- */

describe('prepareRequests', () => {
  it('splits a group into what can be sent and what is refused, keeping both', () => {
    const group = prepareRequests('google', [
      request({ keyName: 'ok' }),
      request({ keyName: 'icu', sourceText: '{count, plural, one{# item} other{# items}}' }),
    ]);

    expect(group.sendable.map((item) => item.request.keyName)).toEqual(['ok']);
    expect(group.sendable[0]?.protectedText.sent).toBe('Welcome back, __TMS_0__');
    // One result per request that will never be sent — a dropped entry is
    // indistinguishable from a lost one, which the contract forbids.
    expect(group.refused).toHaveLength(1);
    expect(group.refused[0]?.keyName).toBe('icu');
  });

  it('makes a refusal TERMINAL and names the engine', () => {
    // `retryable: false` because protecting is a property of the source string
    // and not of the call: the same string refuses identically forever, so a
    // retry would spend the cell's budget learning nothing.
    const [refusal] = prepareRequests('deepl', [
      request({ sourceText: '{gender, select, male{he} other{they}}' }),
    ]).refused;
    expect(refusal?.error?.retryable).toBe(false);
    expect(refusal?.error?.message).toContain('deepl:');
  });
});

describe('restoreResult', () => {
  const prepared = { request: request(), protectedText: protectedOrThrow('Welcome back, {name}') };

  it('returns the restored translation when the sentinels came back intact', () => {
    expect(restoreResult('google', prepared, '__TMS_0__, willkommen zurück')).toEqual({
      keyName: 'app.home.title',
      targetLocale: 'de',
      text: '{name}, willkommen zurück',
    });
  });

  it('returns a TERMINAL failure rather than a string when they did not', () => {
    const result = restoreResult('google', prepared, 'Willkommen zurück');
    expect(result.text).toBeUndefined();
    expect(result.error?.retryable).toBe(false);
    expect(result.error?.message).toContain('google:');
  });
});
