/**
 * CLDR plural categories and the one-level ICU subset the product supports.
 *
 * The supported subset is `{count, plural, one{...} other{...}}`: one plural argument, CLDR
 * keywords only, and simple `{name}` placeholders inside each message. Anything richer — nesting,
 * `select`, `offset:`, explicit `=0` cases — is rejected rather than half-understood.
 */

import type { KeyType } from './firestore';

/** A CLDR plural keyword. */
export type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';

/** The canonical CLDR order; every list this module returns is sorted into it. */
export const PLURAL_CATEGORY_ORDER: readonly PluralCategory[] = [
  'zero',
  'one',
  'two',
  'few',
  'many',
  'other',
];

/** The categories assumed when the runtime has no plural data for a locale. */
const FALLBACK_CATEGORIES: readonly PluralCategory[] = ['one', 'other'];

/** A parsed plural: the argument it switches on and the message per category. */
export interface ParsedIcuPlural {
  categories: Partial<Record<PluralCategory, string>>;
  argumentName: string;
}

/** The verdict on whether a plural string covers exactly the categories its locale needs. */
export type PluralValidation =
  { ok: true } | { ok: false; missing: PluralCategory[]; unexpected: PluralCategory[] };

const CATEGORY_SET = new Set<string>(PLURAL_CATEGORY_ORDER);

const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

function isPluralCategory(value: string): value is PluralCategory {
  return CATEGORY_SET.has(value);
}

/** Sorting by the canonical order keeps two equal category sets textually identical. */
function sortCanonically(categories: Iterable<PluralCategory>): PluralCategory[] {
  const present = new Set(categories);
  return PLURAL_CATEGORY_ORDER.filter((category) => present.has(category));
}

/**
 * A locale's categories come from the runtime's own CLDR data, with `other` always present; a
 * locale the runtime does not know falls back to the two-form default instead of silently
 * borrowing the host's default locale.
 */
export function pluralCategories(locale: string): PluralCategory[] {
  let resolved: readonly string[];
  try {
    if (Intl.PluralRules.supportedLocalesOf([locale]).length === 0) {
      return [...FALLBACK_CATEGORIES];
    }
    resolved = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
  } catch {
    return [...FALLBACK_CATEGORIES];
  }

  const known = resolved.filter(isPluralCategory);
  if (known.length === 0) return [...FALLBACK_CATEGORIES];
  return sortCanonically([...known, 'other']);
}

/** The index just past the `}` that closes the `{` at `open`, or -1 when it never closes. */
function findClosingBrace(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    const char = text[i];
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * A category message may interpolate simple placeholders and `#`, but a brace group holding
 * anything else is a construct outside the subset.
 */
function isSupportedMessage(message: string): boolean {
  for (let i = 0; i < message.length; i += 1) {
    if (message[i] !== '{') continue;
    const close = findClosingBrace(message, i);
    if (close === -1) return false;
    const inner = message.slice(i + 1, close);
    if (!IDENTIFIER_PATTERN.test(inner.trim())) return false;
    i = close;
  }
  return true;
}

/**
 * Parses the supported subset and returns `undefined` — never throws — for any string outside it,
 * so a caller can treat "not a plural we understand" as ordinary data.
 *
 * THIS FUNCTION DEFINES WHAT A `plural` KEY IS. {@link inferKeyType} returns `'plural'` for exactly
 * the strings this accepts and `'text'` for every other, so a key's type and the plural editor's
 * capability cannot drift apart: widening this widens the type, and narrowing it narrows the type,
 * in one edit. Anything that decides "is this a plural" by looking at the string itself, rather
 * than by asking this, reintroduces the drift.
 */
export function parseIcuPlural(icu: string): ParsedIcuPlural | undefined {
  const text = icu.trim();
  if (!text.startsWith('{') || findClosingBrace(text, 0) !== text.length - 1) return undefined;

  const body = text.slice(1, -1);
  const firstComma = body.indexOf(',');
  if (firstComma === -1) return undefined;
  const argumentName = body.slice(0, firstComma).trim();
  if (!IDENTIFIER_PATTERN.test(argumentName)) return undefined;

  const afterArgument = body.slice(firstComma + 1);
  const secondComma = afterArgument.indexOf(',');
  if (secondComma === -1) return undefined;
  if (afterArgument.slice(0, secondComma).trim() !== 'plural') return undefined;

  let rest = afterArgument.slice(secondComma + 1);
  const categories: Partial<Record<PluralCategory, string>> = {};
  let seen = 0;

  while (rest.trim() !== '') {
    const keywordMatch = /^\s*([A-Za-z=]+)\s*\{/.exec(rest);
    if (keywordMatch === null) return undefined;
    const keyword = keywordMatch[1];
    if (keyword === undefined || !isPluralCategory(keyword)) return undefined;
    if (keyword in categories) return undefined;

    const open = keywordMatch[0].length - 1;
    const close = findClosingBrace(rest, open);
    if (close === -1) return undefined;
    const message = rest.slice(open + 1, close);
    if (!isSupportedMessage(message)) return undefined;

    categories[keyword] = message;
    seen += 1;
    rest = rest.slice(close + 1);
  }

  if (seen === 0) return undefined;
  return { categories, argumentName };
}

/**
 * The type a key gets from the string it is created with.
 *
 * One function, called by every path that creates a key -- `writeCreateKey` for the new-key row and
 * `commitImportPlan` for an import -- because detecting a plural in one lane and not the other is
 * the state that produces confusing bug reports (backlog, A4).
 *
 * WHAT COUNTS IS WHAT THE PLURAL EDITOR CAN RENDER, and that is exactly {@link parseIcuPlural} --
 * this returns `'plural'` for the strings it accepts and `'text'` for every other one, with no
 * second opinion of its own, so type inference and editor capability can never drift apart:
 * the editor reads a stored string with `parseIcuPlural` and writes it back with
 * `buildIcuPlural`, and it says so of anything else -- "not the one-argument ICU plural this
 * editor understands, so it is shown as stored and left alone". So:
 *
 * - `{count, plural, one{1 item} other{# items}}` is a plural, category messages and all;
 * - `{name}`, plain text and an empty string are not;
 * - a plural with text AROUND it -- `You have {count, plural, ...} left` -- is NOT, even though it
 *   contains one. `parseIcuPlural` refuses it (pinned in `plural.test.ts` as
 *   `leading {count, plural, one{a} other{b}}`), so typing it `plural` would open the editor on a
 *   string the editor then declines to edit, leaving the only way to change it the grid -- which
 *   is where `text` puts it anyway, without the dead end. The same goes for `select`, `offset:`
 *   and explicit `=0` cases: outside the subset, so outside the type.
 *
 * A key whose source string later grows a plural is NOT re-typed by this: the type is inferred at
 * creation, and after that it is the drawer's field to change.
 */
export function inferKeyType(sourceText: string): KeyType {
  return parseIcuPlural(sourceText) === undefined ? 'text' : 'plural';
}

/**
 * The ICU constructs this system recognises, longest-first so the alternation cannot match
 * `select` inside `selectordinal`.
 *
 * ONE LIST, TWO REGEXES, TWO LANGUAGES. {@link hasUneditableIcuSyntax} looks for one ANYWHERE in a
 * string, because its job is to warn that a string a human reads as ICU is typed `text`.
 * {@link rendersAsIcu} looks for one only at the START, because the device's routing is positional.
 * The anchors differ on purpose; the KEYWORDS must not, and `packages/locapush_flutter/lib/src/icu.dart`
 * declares the same list in Dart with `plural.test.ts` reading it off disk to hold the two together.
 */
export const ICU_CONSTRUCT_KEYWORDS = ['selectordinal', 'plural', 'select'] as const;

/**
 * `{count, plural,` / `{gender, select,` and friends — the shapes that ANNOUNCE an ICU argument
 * whose body this module does not parse.
 *
 * Deliberately looser than {@link parseIcuPlural}: it recognises the opening of a formatted
 * argument without caring whether the rest of it is well-formed, because its whole job is to spot
 * a string that a human will read as "a plural" while the editor reads it as text.
 */
const ICU_ARGUMENT_OPENING = new RegExp(
  String.raw`\{\s*[A-Za-z_][A-Za-z0-9_]*\s*,\s*(?:${ICU_CONSTRUCT_KEYWORDS.join('|')})\s*,`,
);

/**
 * True for a string that carries ICU syntax the plural editor cannot edit — it announces a plural
 * or a select, and {@link parseIcuPlural} still refuses it.
 *
 * This exists because {@link inferKeyType} is deliberately narrow, and a narrow rule applied
 * silently is indistinguishable from a bug. `You have {count, plural, one{a} other{b}} left` is
 * typed `text`, correctly — the editor cannot edit it — and without this the drawer would show an
 * ordinary text field over a string visibly full of ICU syntax and explain nothing. With it, the
 * drawer says so in one line.
 *
 * A string this returns true for is not broken and not rejected: it is stored, published and
 * shipped like any other string. Only the editor declines it.
 */
export function hasUneditableIcuSyntax(text: string): boolean {
  if (!ICU_ARGUMENT_OPENING.test(text)) return false;
  return parseIcuPlural(text) === undefined;
}

/**
 * True for a string the Flutter SDK will hand to `package:intl`'s `MessageFormat` instead of to
 * simple `{name}` substitution.
 *
 * A COMMA IS NOT ENOUGH, and the first version of this got that wrong. `{name}` is a placeholder and
 * has no comma, so a comma looked like the whole test — but `{first, last}`, an ordinary label that
 * happens to be a brace and a comma, has one too, and routing it to `MessageFormat` produced
 * `Undefined parameter - first, last`, which fails soft and ends up showing the KEY NAME on every
 * device. Measured 2026-09-12. So the construct keyword is required, which also makes this agree
 * with {@link hasUneditableIcuSyntax} — the panel's own definition of "this string is ICU" has
 * always demanded one. It is not the same question as {@link inferKeyType}: a key
 * typed `text` because {@link parseIcuPlural} refuses it — a `select`, an `offset:`, an explicit
 * `=0` — still OPENS with ICU argument syntax and is still rendered as ICU on the device. The
 * validation rules below therefore key off this and not off the key's type, because the device does.
 *
 * PINNED AGAINST THE SDK. `packages/locapush_flutter/lib/src/icu.dart` declares the same pattern for the
 * same decision, in another language, and `plural.test.ts` reads that file off disk and asserts the
 * two agree — the technique `allowed-domain.test.ts` already uses for `firestore.rules`. If they
 * drifted, the panel would validate strings the device routes somewhere else, which is the exact
 * shape of bug this repository keeps finding.
 */
export function rendersAsIcu(text: string): boolean {
  return ICU_OPENING.test(text);
}

const ICU_OPENING = new RegExp(
  String.raw`^\s*\{\s*[A-Za-z_][A-Za-z0-9_]*\s*,\s*(?:${ICU_CONSTRUCT_KEYWORDS.join('|')})\s*,`,
);

/**
 * True for an ICU-rendered string whose apostrophes will stop it rendering at all.
 *
 * MEASURED, 2026-09-11 and 2026-09-12, against `package:intl` 0.20.2 and against this file's own
 * parser. `{count, plural, one{l'{name}} other{l'{name}}}` — French or Italian elision before a
 * placeholder, which machine translation into those locales produces readily — PARSES here,
 * VALIDATES here, and THROWS on the device: the lone apostrophe opens an ICU literal that swallows
 * the plural's closing brace, and `MessageFormat` reports "Missing other key in plural statement".
 * The correct authoring is `l''{name}`, which both sides render as `l'X`.
 *
 * ONLY `{` AND `}` COUNT HERE, NOT `#`, and that asymmetry is measured rather than tidy. A literal
 * BRACE is unreachable inside the subset {@link parseIcuPlural} accepts — `'{'` has no closing brace
 * so the scan refuses it, and `'{'x'}'` gives an inner that is not an identifier — so a lone `'`
 * before a brace is ALWAYS a mistake and can always be doubled. A literal HASH is reachable:
 * `{count, plural, other{Issue '#'42}}` parses, validates, and {@link messageShowsNumber} correctly
 * reports that it shows no number. Doubling that apostrophe would turn a deliberate literal `#` into
 * the count. So the rule stops at braces, where intent is impossible.
 */
export function brokenIcuQuoting(text: string): boolean {
  if (!rendersAsIcu(text)) return false;
  let broken = false;
  scanIcuQuoting(text, (event) => {
    if (event.kind === 'quoteOpener' && (event.quotes === '{' || event.quotes === '}')) {
      broken = true;
    }
  });
  return broken;
}

/**
 * Double every apostrophe that opens a span before a brace, leaving everything else alone.
 *
 * FOR MACHINE OUTPUT, AND NOT FOR PEOPLE. The product owner's ruling, 2026-09-12: rejecting machine
 * output leaves the cell empty and the locale falls back to English, while the repair is mechanical
 * and intent-free — {@link brokenIcuQuoting} explains why a brace can never have been quoted on
 * purpose inside the supported subset. A human edit and an import get the rejection instead, with
 * the `''` suggestion, because there intent is possible and a silent rewrite of what someone typed
 * is worse than a message asking them to type it differently.
 *
 * NOTE THAT IT HAS NO LIVE INPUT TODAY, and that is worth saying rather than discovering: with the
 * chain at google, deepl, claude and no Anthropic credential, {@link plainTextCapability} refuses
 * EVERY plural unconditionally, so no machine output is ever an ICU message. This runs the day an
 * Anthropic credential is configured, and `mt/request.test.ts` is what proves it runs at all.
 */
export function normalizeIcuQuoting(text: string): string {
  let current = text;
  // ONE PASS IS NOT ENOUGH, and the reason is the common case rather than an edge one. A quote
  // opener hides everything up to the NEXT apostrophe, so in
  // `{count, plural, one{l'{name}} other{l'{name}}}` the `'` in `one` opens a span that swallows
  // the `'` in `other` as its terminator: the scan reports one opener, not two. Doubling the first
  // closes that span and only then does the second become visible. Every pass fixes at least one
  // and doubling creates none, so this terminates; the bound is belt for a scanner change that
  // broke that property, because a validator that hangs is worse than one that is wrong.
  for (let pass = 0; pass <= current.length; pass += 1) {
    const openers: number[] = [];
    scanIcuQuoting(current, (event) => {
      if (event.kind === 'quoteOpener' && (event.quotes === '{' || event.quotes === '}')) {
        openers.push(event.index);
      }
    });
    if (openers.length === 0) return current;

    let out = '';
    let cursor = 0;
    for (const index of openers) {
      out += current.slice(cursor, index) + "''";
      cursor = index + 1;
    }
    current = out + current.slice(cursor);
  }
  return current;
}

/** Serializes categories in canonical order, so building a parsed plural reproduces it verbatim. */
export function buildIcuPlural(
  argumentName: string,
  categories: Partial<Record<PluralCategory, string>>,
): string {
  const parts = PLURAL_CATEGORY_ORDER.filter((category) => categories[category] !== undefined).map(
    (category) => `${category}{${categories[category] ?? ''}}`,
  );
  return `{${argumentName}, plural, ${parts.join(' ')}}`;
}

/**
 * A plural string is valid for a locale when it declares exactly that locale's categories; an
 * unparsable string is reported as missing all of them rather than as valid.
 */
export function validatePluralCategories(locale: string, icu: string): PluralValidation {
  const required = pluralCategories(locale);
  const parsed = parseIcuPlural(icu);
  if (parsed === undefined) return { ok: false, missing: required, unexpected: [] };

  const provided = PLURAL_CATEGORY_ORDER.filter(
    (category) => parsed.categories[category] !== undefined,
  );
  const missing = required.filter((category) => !provided.includes(category));
  const unexpected = provided.filter((category) => !required.includes(category));
  if (missing.length === 0 && unexpected.length === 0) return { ok: true };
  return { ok: false, missing, unexpected };
}

/**
 * Placeholders are the `{name}` groups a string interpolates; a plural's own argument counts, its
 * CLDR keywords do not, and each name is reported once at the position it first appears.
 */
export function extractPlaceholders(text: string): string[] {
  const names: string[] = [];
  const pattern = /\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?=[,}])/g;
  let match = pattern.exec(text);
  while (match !== null) {
    const name = match[1];
    if (name !== undefined && !names.includes(name)) names.push(name);
    match = pattern.exec(text);
  }
  return names;
}

/**
 * A translation must interpolate the same values as its source; the order they appear in is the
 * translator's business, so only the set is compared.
 */
export function placeholdersMatch(source: string, target: string): boolean {
  const sourceNames = new Set(extractPlaceholders(source));
  const targetNames = new Set(extractPlaceholders(target));
  if (sourceNames.size !== targetNames.size) return false;
  for (const name of sourceNames) {
    if (!targetNames.has(name)) return false;
  }
  return true;
}

/* -------------------------------------------------------------------------- */
/* The number itself                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Whether a category message shows THE NUMBER — the `#` that ICU replaces with the
 * formatted count.
 *
 * THE ONE COPY OF THE `#` RULE. `validateTranslation` (machine output), the panel's plural
 * editor (human edits) and the import preview all call this through
 * {@link categoriesMissingNumber}; none of them looks for a `#` itself. A second
 * implementation is exactly how "the panel warns and the worker ships it" happens, which is
 * the drift `engineKeyTypeCapability` was collapsed into one switch to prevent.
 *
 * IT UNDERSTANDS ICU QUOTING AND {@link parseIcuPlural} DOES NOT, deliberately, and the
 * difference is not an inconsistency: `parseIcuPlural`'s subject is STRUCTURE, and quoting
 * cannot change the structure it reads, because it only counts braces — measured, not
 * assumed: `parseIcuPlural("{count, plural, other{it's #}}")` parses and returns the message
 * with the apostrophe untouched, and `isSupportedMessage` never inspects one. This
 * function's subject is what the RUNTIME RENDERS, and there `'#'` is a literal hash that
 * shows no number at all. So counting a quoted `#` as the number would mean a translation
 * that genuinely lost the count passes because the source's escaped hash matched.
 *
 * The rule implemented is ICU 4.8+ apostrophe handling: `''` is always a literal
 * apostrophe; a lone `'` starts a quoted span ONLY before `{`, `}`, `#` or `|`, and is
 * otherwise an ordinary apostrophe (which is what makes `it's #` show the number); an
 * unterminated span runs to the end of the message.
 */
export function messageShowsNumber(message: string): boolean {
  let shows = false;
  scanIcuQuoting(message, (event) => {
    if (event.kind === 'unquoted' && event.char === '#') shows = true;
  });
  return shows;
}

/** One character of a message, and whether ICU quoting is hiding it. */
interface IcuScanEvent {
  readonly char: string;
  readonly index: number;
  /** `unquoted` characters are live syntax; a `quoteOpener` is the `'` that hid the rest. */
  readonly kind: 'unquoted' | 'quoteOpener';
  /** For a `quoteOpener`, the character it quoted: `{`, `}`, `#` or `|`. */
  readonly quotes?: string;
}

/**
 * ICU 4.8+ apostrophe handling, once, for the two questions that need it.
 *
 * `''` is always a literal apostrophe; a lone `'` starts a quoted span ONLY before `{`, `}`, `#` or
 * `|`, and is otherwise an ordinary apostrophe — which is what makes `it's #` show the number; an
 * unterminated span runs to the end of the message.
 *
 * THE TWO CALLERS ASK DIFFERENT QUESTIONS OF THE SAME WALK, which is why the walk is here and not
 * in either of them. {@link messageShowsNumber} asks whether a live `#` survives; it is about what
 * the RUNTIME RENDERS. {@link brokenIcuQuoting} asks whether a span was opened before a brace at
 * all; it is about whether the runtime can render the message. Two copies of this loop would be two
 * chances to disagree about the same apostrophe, and they would disagree quietly, in a warning that
 * fires on one path and not the other — the drift `engineKeyTypeCapability` was collapsed into one
 * switch to prevent.
 */
function scanIcuQuoting(message: string, visit: (event: IcuScanEvent) => void): void {
  for (let i = 0; i < message.length; i += 1) {
    const char = message[i];
    if (char !== "'") {
      if (char !== undefined) visit({ char, index: i, kind: 'unquoted' });
      continue;
    }

    const next = message[i + 1];
    if (next === "'") {
      // A literal apostrophe. It is ordinary text, and it hides nothing.
      visit({ char: "'", index: i, kind: 'unquoted' });
      i += 1;
      continue;
    }
    if (next !== '{' && next !== '}' && next !== '#' && next !== '|') {
      visit({ char: "'", index: i, kind: 'unquoted' });
      continue;
    }

    visit({ char: "'", index: i, kind: 'quoteOpener', quotes: next });

    let end = i + 2;
    while (end < message.length) {
      if (message[end] === "'") {
        if (message[end + 1] === "'") {
          end += 2;
          continue;
        }
        break;
      }
      end += 1;
    }
    i = end;
  }
}

/**
 * The categories of one plural whose message shows the number.
 *
 * Exists so the panel's editor and its import preview can NAME the source's number-bearing
 * forms in a warning ("source shows # in one, other") without either of them writing its own
 * loop over `messageShowsNumber` — the same reason {@link categoriesMissingNumber} exists for
 * the comparison itself. An unparsable string has no categories, so it shows the number
 * nowhere.
 */
export function categoriesShowingNumber(icu: string): PluralCategory[] {
  const parsed = parseIcuPlural(icu);
  if (parsed === undefined) return [];
  return PLURAL_CATEGORY_ORDER.filter((category) => {
    const message = parsed.categories[category];
    return message !== undefined && messageShowsNumber(message);
  });
}

/**
 * How far the category probe counts.
 *
 * Chosen against the data, not picked: Arabic's `other` first appears at 100 and its `many`
 * runs 11-99, so a limit below ~110 would call `other` a single-count category and exempt the
 * form 100 items uses. 200 clears every CLDR rule's period (the largest in use is 100) with
 * room to spare, and the whole walk is ~200 `select` calls done once per locale.
 */
const CATEGORY_PROBE_LIMIT = 200;

/**
 * Cached per locale because the import preview asks this per cell: a 5,000-row file would
 * otherwise walk 200 integers per plural cell to re-derive an answer that depends on nothing
 * but the locale.
 */
const MULTI_COUNT_CACHE = new Map<string, ReadonlySet<PluralCategory>>();

/**
 * The categories of a locale that match MORE THAN ONE count.
 *
 * The distinction exists because of what CLDR actually contains, measured with
 * `Intl.PluralRules` rather than recalled: Arabic's `zero`, `one` and `two` each match exactly
 * one number (0, 1, 2), while its `few` covers 3-10, its `many` 11-99 and its `other` 100+.
 * Latvian's `zero` is the counter-case that stops this from being "zero/one/two are always
 * exact" — it covers 0, 10-20, 30, 40… — and Russian's `one` covers 1, 21, 31… So the question
 * is arithmetic per locale, and the hardcoded version of it would be wrong in both languages.
 *
 * Why it matters: a form that matches exactly one number can name that number in words —
 * Arabic `zero{لا عناصر}`, "no items" — and is still complete. A form covering a range cannot.
 *
 * A locale the runtime has no data for is treated as all-ranges, which is the same direction
 * `pluralCategories` falls back in: it keeps the rule ON rather than silently switching it off
 * for locales nobody checked.
 */
function multiCountCategories(locale: string): ReadonlySet<PluralCategory> {
  const cached = MULTI_COUNT_CACHE.get(locale);
  if (cached !== undefined) return cached;

  let rules: Intl.PluralRules;
  try {
    if (Intl.PluralRules.supportedLocalesOf([locale]).length === 0) {
      const all = new Set(PLURAL_CATEGORY_ORDER);
      MULTI_COUNT_CACHE.set(locale, all);
      return all;
    }
    rules = new Intl.PluralRules(locale);
  } catch {
    const all = new Set(PLURAL_CATEGORY_ORDER);
    MULTI_COUNT_CACHE.set(locale, all);
    return all;
  }

  const counts = new Map<string, number>();
  for (let n = 0; n <= CATEGORY_PROBE_LIMIT; n += 1) {
    const category = rules.select(n);
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  const multi = new Set(
    PLURAL_CATEGORY_ORDER.filter((category) => (counts.get(category) ?? 0) > 1),
  );
  MULTI_COUNT_CACHE.set(locale, multi);
  return multi;
}

/**
 * The target categories that must show the number and do not.
 *
 * A dropped `#` publishes a plural that never prints the count — "items left" where the app
 * meant "3 items left" — and nothing else in this module sees it: `placeholdersMatch`
 * compares `{name}` groups and `#` is not one, `validatePluralCategories` compares category
 * NAMES and never their contents. A translation can therefore carry the right argument, the
 * right categories and the right placeholders and still lose every number.
 *
 * The four decisions this function makes, and why:
 *
 * - **Per category, not per string.** A source whose `one{}` says "one item" and whose
 *   `other{}` says "# items" is ordinary English, so the comparison is category against
 *   category. Comparing whole strings would flag it and teach translators to ignore the rule.
 * - **A target category the source does not have is compared against the source's `other`, but
 *   only when it covers more than one count.** Arabic needs six forms where English carries
 *   two, and exempting all four extras would mean the rule protects en→de and abandons en→ar,
 *   which is backwards — `few` (3-10), `many` (11-99) and `other` (100+) are ranges and cannot
 *   be written without the number. `zero`, `one` and `two` in that language are exactly 0, 1
 *   and 2, so "no items" is a complete translation, and the first draft of this rule — every
 *   extra form held to `other` — terminally rejected the emulator suite's own correctly
 *   written Arabic fixture. See {@link multiCountCategories}; `other` is the yardstick because
 *   every locale has it (`pluralCategories` guarantees it) and it is the source's own
 *   catch-all, so the rule never demands a number the source did not itself show.
 * - **A target that ADDS a `#` the source lacks is fine.** It is not the reverse of a
 *   dropped one: `#` always has a value to render — the plural's own argument — so an added
 *   one prints a number, never a hole, and some languages need the numeral where English
 *   uses an article ("An item" → "# öğe"). That is why placeholders are compared as a SET in
 *   both directions and this is compared in one: an invented `{name}` has nothing behind it
 *   and renders as literal text, an invented `#` cannot.
 * - **An unparsable string on either side returns nothing.** "Not a plural we understand" is
 *   already `validatePluralCategories`'s verdict, which reports it as missing every required
 *   category; saying it twice in two vocabularies tells a user nothing new.
 *
 * Returns the categories in canonical order so a message built from it reads the way the
 * editor's slots are stacked.
 */
export function categoriesMissingNumber(
  locale: string,
  sourceIcu: string,
  targetIcu: string,
): PluralCategory[] {
  const source = parseIcuPlural(sourceIcu);
  const target = parseIcuPlural(targetIcu);
  if (source === undefined || target === undefined) return [];

  return PLURAL_CATEGORY_ORDER.filter((category) => {
    const targetMessage = target.categories[category];
    // A category the target does not declare at all is a missing FORM, not a missing number.
    if (targetMessage === undefined) return false;

    const counterpart = source.categories[category];
    const sourceMessage = counterpart ?? source.categories.other;
    if (sourceMessage === undefined) return false;
    if (!messageShowsNumber(sourceMessage)) return false;
    // A form the source never had is held to the source's `other` only when it can cover more
    // than one count. MEASURED, NOT ASSUMED: the first version of this rule held every extra
    // form to `other`, and the emulator suite's Arabic fixture --
    // `zero{0 adet} one{1 adet} two{2 adet} few{# adet} many{# adet} other{# adet}` -- was
    // terminally REJECTED by it, correctly written. Arabic `zero`, `one` and `two` are exactly
    // 0, 1 and 2, so naming the number in words is complete; `few`, `many` and `other` are
    // ranges and are still held. Nothing is exempted where the source stated the requirement
    // itself: a category WITH a counterpart is the product owner's rule verbatim, whatever the
    // locale's arithmetic says.
    if (counterpart === undefined && !multiCountCategories(locale).has(category)) return false;

    return !messageShowsNumber(targetMessage);
  });
}
