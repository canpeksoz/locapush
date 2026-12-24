/// Render the ICU messages Locapush ships, and never let one reach the screen
/// as an error.
///
/// WHAT IS WRAPPED AND WHY IT IS A WRAPPER. `package:intl`'s `MessageFormat`
/// owns the CLDR plural rules; this file owns the decision of WHEN to call it
/// and WHAT TO DO when it cannot answer. That split is the same one
/// `docs/mt-providers.md` makes for validation: the thing that knows the rules
/// is not the thing that decides the product's behaviour.
///
/// Re-implementing plural selection here was considered and refused, and the
/// reason is measured rather than assumed: on 2026-09-11 `MessageFormat`'s
/// category choice was compared against `Intl.PluralRules` (a separate ICU
/// implementation, in Node) for en, tr, ar, ru and pl across thirteen numbers
/// each -- 65 comparisons, zero disagreements, including Arabic's six
/// categories and Russian's four. A second copy would have to earn that, and it
/// could not.
///
/// WHAT IS DELIBERATELY NOT HERE: any repair of a broken message. A string that
/// does not render falls back; it is not patched. Patching would hide the bug
/// from the panel, which is the only place it can actually be fixed.
library;

import 'package:intl/message_format.dart';

/// The ICU constructs this system recognises, longest first so the alternation
/// cannot match `select` inside `selectordinal`.
///
/// THE SAME LIST LIVES IN `packages/shared/src/plural.ts` as
/// `ICU_CONSTRUCT_KEYWORDS`, and `packages/shared/test/icu-quoting.test.ts`
/// reads THIS file off disk to hold the two together. The panel and the device
/// must agree on what counts as ICU: if the panel warns about a string the
/// device renders as plain text, or validates one the device routes to
/// `MessageFormat`, the bug shows up as a wrong sentence on a phone and nowhere
/// else.
const List<String> icuConstructKeywords = <String>['selectordinal', 'plural', 'select'];

/// A message that opens with an ICU construct -- `{count, plural,` -- and
/// therefore has to go through [renderIcu] rather than simple placeholder
/// substitution.
///
/// A COMMA IS NOT ENOUGH, AND THE FIRST VERSION OF THIS THOUGHT IT WAS.
/// `{name}` is a placeholder and has no comma, which made a comma look like the
/// whole test. But `{first, last}` -- an ordinary label that happens to be a
/// brace and a comma -- has one too, and `MessageFormat` renders it as
/// `Undefined parameter - first, last`. [renderIcu] catches that and falls back,
/// the chain runs out, and the user sees the KEY NAME instead of the label.
/// Measured 2026-09-12. Requiring the construct keyword removes the whole class,
/// and it also makes this agree with the panel, whose own "this string is ICU"
/// test has always demanded one.
///
/// `MessageFormat` throws on a bare `#` outside a plural -- measured:
/// `MessageFormat('Issue #42').format({})` throws "Not all # were replaced" --
/// so this predicate is not a convenience. It is what stops each renderer being
/// handed the input the other one exists for.
///
/// Leading whitespace is tolerated because a translator's editor may add it and
/// Locapush does not trim. A string that only LOOKS like ICU further in --
/// `Format: {first, last}` -- is not ICU, because ICU syntax is positional, and
/// this being anchored is what makes that safe.
bool looksLikeIcuMessage(String message) => _icuOpening.hasMatch(message);

final RegExp _icuOpening = RegExp(
  r'^\s*\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*,\s*(?:'
  '${icuConstructKeywords.join('|')}'
  r')\s*,',
);

/// The message's OWN argument -- the `count` in `{count, plural, ...}`.
///
/// Only this one, and the restraint is the result of getting it wrong: the
/// first version scanned for every `{identifier}` group and called the result a
/// conservative over-estimate. It is not conservative, it is incorrect. A
/// category's message braces are indistinguishable from a placeholder by
/// regex -- `one{ONE}` and `{name}` are the same three tokens -- so that scan
/// demanded an argument called `ONE` and failed every plural whose category
/// message was a single word. Over-reporting was assumed to cost "one locale
/// off"; it actually costs the string.
///
/// So the pre-check covers exactly the case a regex CAN settle, which is also
/// the case that actually happens: `tr(Keys.cartItems)` written without its
/// count. Every other missing argument is caught after the fact by
/// [undefinedParameterMarker], which is what `MessageFormat` really does rather
/// than what a pattern here guesses it does.
String? icuArgumentName(String message) {
  final Match? match = _icuOpening.firstMatch(message);
  return match?.group(1);
}

/// The literal `MessageFormat` emits INTO its output for an argument it was not
/// given. It does not throw for this case; it renders the words.
///
/// Sniffing another package's error text is normally how a guard rots silently,
/// so two things make it acceptable here: it is the SECOND check, behind
/// [icuArgumentName], and it is the FIRST and only one for a nested
/// placeholder, which no regex here can see; and
/// `test/icu_test.dart` asserts `package:intl` still produces exactly this
/// string. If intl rewords it, that test fails -- rather than a user meeting
/// the new wording on a screen.
const String undefinedParameterMarker = 'Undefined parameter - ';

/// Why a message could not be rendered. `null` from [renderIcu] always comes
/// with one of these, so the caller can say something specific in a log.
enum LocapushIcuFailure {
  /// An argument the message refers to was not supplied.
  missingArgument,

  /// `MessageFormat` threw. Overwhelmingly this is broken apostrophe quoting:
  /// a lone `'` before `{` opens an ICU literal and swallows the rest, so
  /// `{count, plural, one{l'{name}} other{l'{name}}}` reports "Missing other
  /// key in plural statement". The fix is `l''{name}`, in Locapush.
  malformed,

  /// The format succeeded and then said it had not. See
  /// [undefinedParameterMarker].
  undefinedParameterInOutput,
}

/// The result of one render attempt: a string, or a reason there is none.
class LocapushIcuResult {
  const LocapushIcuResult.rendered(this.text) : failure = null;
  const LocapushIcuResult.failed(this.failure) : text = null;

  final String? text;
  final LocapushIcuFailure? failure;

  bool get ok => text != null;
}

/// Render [message] for [locale], or explain why not.
///
/// NEVER THROWS AND NEVER RETURNS ICU. Both are the same rule from the user's
/// side: whatever the bundle contains, the person holding the phone sees either
/// a sentence or the next locale's sentence, never `{count, plural, one{...`
/// and never `Undefined parameter - count`. A translation is content, and
/// content arrives over the air from people who are not this app's developers;
/// treating it as trusted input is how a publish becomes a crash.
LocapushIcuResult renderIcu(String message, Map<String, Object?> args, {required String locale}) {
  final String? argument = icuArgumentName(message);
  if (argument != null && args[argument] == null) {
    return const LocapushIcuResult.failed(LocapushIcuFailure.missingArgument);
  }

  final Map<String, Object> supplied = <String, Object>{
    for (final MapEntry<String, Object?> entry in args.entries)
      if (entry.value != null) entry.key: entry.value!,
  };

  final String rendered;
  try {
    rendered = MessageFormat(message, locale: locale).format(supplied);
  } catch (_) {
    // Deliberately `catch (_)`: MessageFormat signals malformed input with
    // assertion failures and range errors, not one exception type, and a
    // narrower catch would let a shape nobody anticipated reach the screen.
    return const LocapushIcuResult.failed(LocapushIcuFailure.malformed);
  }

  if (rendered.contains(undefinedParameterMarker)) {
    return const LocapushIcuResult.failed(LocapushIcuFailure.undefinedParameterInOutput);
  }
  return LocapushIcuResult.rendered(rendered);
}
