/**
 * Placeholder protection for the CHARACTER engines — substitute before sending,
 * restore after, and fail loudly when the restoration cannot be exact.
 *
 * WHY THIS EXISTS, MEASURED RATHER THAN ARGUED. Against the live Cloud
 * Translation v3 API on 2026-09-11 (`docs/mt-providers.md` carries the table),
 * `Good morning, {name}` came back from Turkish as `Günaydın, {isim}`: the
 * placeholder NAME was translated. The SDK substitutes by name, so that cell
 * renders a literal `{isim}` to a user forever, and nothing about it is visible
 * in the translated sentence, which reads perfectly. Russian was worse — it
 * translated BOTH names of a two-placeholder string — while the SAME Turkish
 * sentence, one clause longer, kept `{name}` intact. Raw is not merely risky, it
 * is inconsistent inside one locale, so a test written against one Turkish
 * string would have concluded that raw is fine.
 *
 * WHY SENTINELS AND NOT THE VENDORS' OWN NO-TRANSLATE MARKUP. Three approaches
 * went through the live API in three locales on the same day:
 *
 * | approach                                    | tr       | ar       | ru           |
 * | ------------------------------------------- | -------- | -------- | ------------ |
 * | raw — send the ICU string as it is          | kept 2/2 | kept 2/2 | KEPT 0/2     |
 * | sentinel — `{name}` -> `__TMS_0__`          | kept 2/2 | kept 2/2 | kept 2/2     |
 * | html — `text/html` + `<span translate=no>`  | kept 2/2 | kept 2/2 | kept 2/2     |
 *
 * The HTML approach WORKS and is still not used, because it leaves an artefact:
 * every locale came back with a space inserted before the following punctuation
 * — `<span translate="no">{name}</span> .` — so stripping the markup yields
 * `{name} .` rather than `{name}.` That is a second bug to fix on top of the one
 * being solved, in every string that ends on a placeholder. DeepL's equivalent
 * (`tag_handling: 'xml'` plus `ignore_tags`) is unused for the same reason plus
 * one more: it is unmeasured here, it makes the two character adapters differ in
 * the one place they currently agree, and DeepL's own guide warns that a tag
 * carries no meaning for the engine and can cost quality. Both are named in the
 * adapters' headers as REJECTED, not as unexplored.
 *
 * THE TOKEN IS THE MEASUREMENT. `__TMS_0__` is the literal string that survived
 * eighteen edge cases — six shapes across tr, ar and ru — byte-identical: at the
 * start of a string, beside punctuation, as the whole string, two adjacent with
 * no separator, the same one repeated, and two different ones mid-sentence.
 * Turkish and Arabic both reordered the sentence around them. Change the token
 * and none of that has been measured about the new one.
 *
 * THIS FILE IS PURE. No network, no clock, no Firestore — everything here is a
 * string in and a string out, which is what lets the whole protection contract be
 * tested without spending a cent. `validateTranslation` in `./request.ts` is
 * still the final gate and this is NOT a substitute for it: protection stops the
 * damage, validation proves it was stopped, and a string that survives one must
 * still pass the other.
 */

import type { MtProvider, TranslationRequest, TranslationResult } from '@locapush/shared';

/**
 * What a protected unit is: ONE BALANCED BRACE GROUP WHOSE ENTIRE CONTENT IS AN
 * IDENTIFIER — `{name}`, `{ count }` — and nothing else.
 *
 * The unit is the WHOLE GROUP, braces included, not just the name inside. The
 * measurement is why: Google translated the name, and it also dismantled every
 * other part of an ICU argument it was shown (`{count, plural, one{# item}}`
 * came back as `{sayılabilir, çoğul, bir{# öğe}}` — argument name, `plural`
 * keyword and CLDR categories all translated). Protecting the name while leaving
 * its braces exposed would leave the engine free to drop, duplicate or move a
 * brace, and a `{` that moved is a string the SDK cannot interpolate at all.
 *
 * A GROUP THAT IS NOT A SIMPLE PLACEHOLDER MAKES THE WHOLE STRING UNPROTECTABLE,
 * and the cell is refused before the call rather than half protected. That
 * covers an ICU plural or `select` — whether it is the whole string or embedded
 * in a text key, which `hasUneditableIcuSyntax` in `@locapush/shared` says is a shape
 * that reaches production. Two alternatives were considered and both are worse:
 *
 * - protect only the inner `{name}`s and send the skeleton: provably broken, by
 *   the measurement in the header. The skeleton comes back translated.
 * - protect the whole group, so the skeleton survives untranslated: the answer
 *   would be structurally valid and would PASS `validateTranslation` while
 *   carrying its category messages in the source language. A cell that fails
 *   today would start succeeding with half-English content — a product
 *   behaviour change, and a silent one.
 *
 * Refusing costs nothing that is not already lost: such a cell fails post-hoc
 * validation today. It now fails without an API call, before any money is spent,
 * with a message that names the construct.
 */
const SIMPLE_PLACEHOLDER = /^\s*[A-Za-z_][A-Za-z0-9_]*\s*$/;

/**
 * Whether a brace group is an ICU ARGUMENT rather than ordinary copy that
 * happens to contain braces.
 *
 * A comma or a nested brace is what separates `{count, plural, one{…}}` and
 * `{count, number}` from `{}` or `{hello world}`, and the line matters because
 * the two get opposite treatment: an ICU argument makes the whole string
 * unprotectable, while a brace group nobody reads is literal text.
 *
 * THE SPLIT IS EXHAUSTIVE OVER WHAT THE REST OF THE SYSTEM READS, and both
 * halves of the test are needed to keep it that way. `extractPlaceholders`
 * matches `{identifier` followed by `,` or `}`, so a group it reads is either a
 * simple placeholder, which is protected, or it carries a comma, which is
 * refused — EXCEPT for a nested group like `{key{code}}`, out of which it reads
 * the inner `code`. That one has no comma, so without the brace clause it would
 * fall through to the literal branch, go out raw, come back with `code`
 * translated and fail the post-hoc gate after the call was paid for.
 */
function isIcuArgument(inner: string): boolean {
  return inner.includes(',') || inner.includes('{');
}

/**
 * The sentinel, spelled exactly as it was measured.
 *
 * ONE SENTINEL PER OCCURRENCE, NOT PER NAME, and that is deliberate: a string
 * carrying `{name}` twice gets `__TMS_0__` and `__TMS_1__`. Reusing one index
 * for both would let the engine drop one occurrence and still restore a string
 * whose placeholder SET is unchanged — which is precisely what
 * `placeholdersMatch` compares, so the post-hoc gate would pass it. Per
 * occurrence, a dropped one is a missing sentinel and fails here.
 */
function sentinelFor(index: number): string {
  return `__TMS_${String(index)}__`;
}

/**
 * A literal sentinel already standing in a SOURCE string.
 *
 * Deliberately strict — `__TMS_` followed by a digit — because it is asked about
 * app copy, where `{tms_id}` and the bare word "Locapush" are ordinary and must not
 * be refused.
 */
const SOURCE_SENTINEL = /__[Tt][Mm][Ss]_\d/;

/**
 * Anything sentinel-SHAPED in an answer: `Locapush` followed by a digit, across any
 * spacing or underscores the engine chose to put between them.
 *
 * This is the anti-leak guard, and its job is narrow. The exact-count check in
 * {@link restoreString} already catches a sentinel that was dropped, duplicated
 * or mangled past recognition; what this catches is the RESIDUE — a lowercased
 * `__tms_0__`, a split `__TMS_ 0__`, an index nobody sent — that would otherwise
 * be restored around and shipped. A `__TMS_0__` reaching a user is worse than a
 * failed cell.
 *
 * It is only ever run over what is LEFT after the exact sentinels have been
 * masked out, and only when sentinels were actually issued, so a well-behaved
 * answer and an unprotected string both never see it.
 */
const SENTINEL_RESIDUE = /[Tt][Mm][Ss][\s_]*\d/;

/** A source string, rewritten for the wire, plus what it takes to undo that. */
export interface ProtectedString {
  /** What actually goes to the engine. */
  readonly sent: string;
  /**
   * The original substring each sentinel stands for, indexed by the sentinel's
   * own number. `units[0]` is what `__TMS_0__` must become again — the exact
   * bytes, `{ name }` spacing included, so restoration reproduces the source
   * rather than a normalised version of it.
   */
  readonly units: readonly string[];
}

/** A string that can be protected, or the reason it cannot be sent at all. */
export type ProtectOutcome =
  | { readonly ok: true; readonly protectedText: ProtectedString; readonly reason?: undefined }
  | { readonly ok: false; readonly protectedText?: undefined; readonly reason: string };

/** A translation with its placeholders back, or the reason it cannot be trusted. */
export type RestoreOutcome =
  | { readonly ok: true; readonly text: string; readonly reason?: undefined }
  | { readonly ok: false; readonly text?: undefined; readonly reason: string };

/** The index just past the `}` that closes the `{` at `open`, or -1 when it never closes. */
function findClosingBrace(text: string, open: number): number {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/**
 * Rewrite a source string so an engine cannot damage what it interpolates.
 *
 * An UNCLOSED `{` is left as literal text rather than refused: `extractPlaceholders`
 * does not read it as a placeholder either, so nothing downstream expects it back,
 * and refusing it would fail a cell over a stray brace in ordinary copy.
 */
export function protectString(sourceText: string): ProtectOutcome {
  const units: string[] = [];
  let sent = '';
  let cursor = 0;

  while (cursor < sourceText.length) {
    const open = sourceText.indexOf('{', cursor);
    if (open === -1) {
      sent += sourceText.slice(cursor);
      break;
    }
    const close = findClosingBrace(sourceText, open);
    if (close === -1) {
      sent += sourceText.slice(cursor);
      break;
    }

    const group = sourceText.slice(open, close + 1);
    const inner = sourceText.slice(open + 1, close);
    if (!SIMPLE_PLACEHOLDER.test(inner) && !isIcuArgument(inner)) {
      // Braces that are neither a placeholder nor an ICU argument — `{}`,
      // `{123}`, `{hello world}`. `extractPlaceholders` does not read any of
      // them, so nothing downstream expects them back, and refusing the cell
      // would invent a failure for a string that translates fine today. They go
      // out as the literal text they are.
      sent += sourceText.slice(cursor, close + 1);
      cursor = close + 1;
      continue;
    }
    if (!SIMPLE_PLACEHOLDER.test(inner)) {
      return {
        ok: false,
        reason: `the source string carries ICU structure this layer will not send: ${group}. An argument like this comes back with its braces, its CLDR keywords and its "#" translated — measured against Google on 2026-09-11 — and protecting it whole would ship its messages untranslated instead. Translate this key with an engine that writes the language.`,
      };
    }

    sent += sourceText.slice(cursor, open) + sentinelFor(units.length);
    units.push(group);
    cursor = close + 1;
  }

  // Asked LAST, and only of a string that is actually going to carry sentinels.
  // A source that already spells one out would come back with more occurrences
  // of that index than were sent, and the honest report for that is "this string
  // cannot be protected" rather than a restore failure blamed on the engine. A
  // string with nothing to protect is sent verbatim and never meets a sentinel,
  // so refusing it would be a failure invented out of nothing.
  if (units.length > 0 && SOURCE_SENTINEL.test(sourceText)) {
    return {
      ok: false,
      reason: `the source string already contains a sentinel-shaped token, and ${sentinelFor(0)} and its siblings are reserved: a protected copy of it could not be told apart from the engine's answer`,
    };
  }

  return { ok: true, protectedText: { sent, units } };
}

/**
 * Put the placeholders back, or say why the answer cannot be trusted.
 *
 * EVERY SENTINEL EXACTLY ONCE, counted on the raw answer BEFORE any substitution
 * happens. Counting first matters twice over: a unit is put back verbatim, and a
 * placeholder may legally be NAMED `__TMS_1__` (the identifier pattern allows
 * it), so a restored unit could otherwise be counted as a sentinel of its own.
 *
 * ZERO occurrences means the engine dropped it; more than one means it copied
 * it. Both are failures rather than best-effort repairs: guessing where a
 * dropped placeholder belonged puts `{count}` in the wrong clause, and a
 * duplicated one interpolates a value twice. Neither is visible in review —
 * nobody reads 55 locales — and the post-hoc gate would pass the duplicate,
 * because `placeholdersMatch` compares sets.
 */
export function restoreString(protectedText: ProtectedString, translated: string): RestoreOutcome {
  for (const [index, unit] of protectedText.units.entries()) {
    const sentinel = sentinelFor(index);
    const occurrences = translated.split(sentinel).length - 1;
    if (occurrences !== 1) {
      return {
        ok: false,
        reason: `the engine returned ${String(occurrences)} copies of ${sentinel} (${unit}) instead of exactly one, so the translation cannot be restored without guessing`,
      };
    }
  }

  let restored = translated;
  // Masked in the same pass that substitutes, so the residue scan below sees
  // only what was NOT a sentinel we issued.
  let residue = translated;
  for (const [index, unit] of protectedText.units.entries()) {
    const sentinel = sentinelFor(index);
    restored = restored.split(sentinel).join(unit);
    residue = residue.split(sentinel).join('');
  }

  // Only when sentinels were issued. A string with nothing to protect went out
  // verbatim, so nothing of ours can be left in the answer, and scanning it
  // would fail a perfectly good translation over the letters Locapush in its own copy.
  if (protectedText.units.length > 0 && SENTINEL_RESIDUE.test(residue)) {
    return {
      ok: false,
      reason: `the engine returned an altered sentinel that could not be restored, and a literal ${sentinelFor(0)}-shaped token must never reach a user: ${translated}`,
    };
  }

  return { ok: true, text: restored };
}

/* -------------------------------------------------------------------------- */
/* The two halves an adapter wires in                                          */
/* -------------------------------------------------------------------------- */

/**
 * One request together with the string that will actually go on the wire.
 *
 * The pair travels together from the moment a group is prepared, because the
 * sentinel map is the only thing that can turn the answer back into a
 * translation of the source.
 */
export interface PreparedRequest {
  readonly request: TranslationRequest;
  readonly protectedText: ProtectedString;
}

/** A group split into what can be sent and what is refused before any call. */
export interface PreparedGroup {
  readonly sendable: readonly PreparedRequest[];
  /** One terminal failure per request that could not be protected at all. */
  readonly refused: readonly TranslationResult[];
}

/**
 * Protect a whole group, splitting off the strings that cannot be protected.
 *
 * ONE IMPLEMENTATION FOR BOTH CHARACTER ENGINES, for the same reason
 * `engineKeyTypeCapability` is one switch: Google and DeepL damage strings the
 * same way and must protect them the same way, and two copies of this would be
 * two things to keep in step. The engine's name is a parameter only so the
 * failure message says which adapter reports it.
 *
 * A REFUSAL COSTS NO API CALL AND IS TERMINAL. `retryable: false` because
 * protecting is a property of the source string and not of the call — the same
 * string refuses identically every time — and because that is exactly how
 * `validateTranslation` treats the same damage when it catches it after the
 * fact. The cell fails with a reason, which reaches a human on `KeyDoc.mtError`.
 */
export function prepareRequests(
  engine: MtProvider,
  group: readonly TranslationRequest[],
): PreparedGroup {
  const sendable: PreparedRequest[] = [];
  const refused: TranslationResult[] = [];
  for (const request of group) {
    const outcome = protectString(request.sourceText);
    if (outcome.ok) {
      sendable.push({ request, protectedText: outcome.protectedText });
      continue;
    }
    refused.push({
      keyName: request.keyName,
      targetLocale: request.targetLocale,
      error: { message: `${engine}: ${outcome.reason}`, retryable: false },
    });
  }
  return { sendable, refused };
}

/**
 * The other end: one engine answer turned back into a result.
 *
 * A RESTORATION THAT CANNOT BE EXACT IS A TERMINAL FAILURE, never a best-effort
 * string. A sentinel that came back dropped, duplicated or altered cannot be put
 * back without guessing, and guessing ships either a placeholder in the wrong
 * clause or a literal `__TMS_0__` to a user — which is worse than a failed cell,
 * because a failed cell is visible on `KeyDoc.mtError` and a shipped sentinel is
 * visible to nobody until a user photographs it.
 *
 * Not retryable: a character engine's answer to the identical protected string
 * is the identical answer, so a second attempt would spend an `attempts` slot to
 * learn nothing. That is the same reasoning `validateTranslation` uses for the
 * damage it catches after the fact, and this layer does not replace that gate —
 * a restored string still has to pass it.
 */
export function restoreResult(
  engine: MtProvider,
  prepared: PreparedRequest,
  translated: string,
): TranslationResult {
  const ref = { keyName: prepared.request.keyName, targetLocale: prepared.request.targetLocale };
  const restored = restoreString(prepared.protectedText, translated);
  if (!restored.ok) {
    return { ...ref, error: { message: `${engine}: ${restored.reason}`, retryable: false } };
  }
  return { ...ref, text: restored.text };
}
