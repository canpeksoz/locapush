/**
 * The locale registry.
 *
 * Codes, names and direction are CLDR-derived: BCP 47 codes as a mobile app would ship them,
 * English names for the panel's search, native names for the locale picker, and `rtl` set only for
 * languages written in a right-to-left script.
 *
 * WHAT THIS LIST IS, SINCE 2026-09-14 — because it is no longer the whole answer to "what can this
 * product target". {@link resolveLocale} accepts a regional variant of any language in here, so the
 * list is now:
 *
 *   1. **The languages this product does.** A decision, and the reason `resolveLocale` still
 *      requires the base language to be a member: `xx-MX` is well formed and `Intl` is happy with
 *      it, and it is still not something this product claims to translate into.
 *   2. **The script variants**, `zh-Hans` and `zh-Hant`, which `resolveLocale` deliberately will
 *      not synthesise — a script is another writing system rather than the same language for
 *      another country. Measured: a four-letter subtag is not a region, and
 *      `Intl.DisplayNames(type: 'region').of('Hans')` throws.
 *   3. **Two regional entries that pre-date the function**, `pt-BR` and `es-419`. Both would now be
 *      produced by `resolveLocale` on their own (measured: `BR` resolves to Brazil, `419` to Latin
 *      America), so they are kept rather than needed — a registry hit wins, which keeps their
 *      hand-written native names and keeps every existing project document reading identically.
 *
 * The absences used to be the interesting part of this file: `pt-BR` was in and `pt-PT`, `es-MX`
 * and `fr-CA` were out, and no comment, commit, test or document anywhere stated a criterion that
 * would explain it. They had not been decided; they had never been considered. That is what
 * {@link resolveLocale} closes.
 */

/** One shippable locale. */
export interface LocaleInfo {
  /** BCP 47 code as written in project documents and bundle file names, e.g. `pt-BR`. */
  code: string;
  englishName: string;
  nativeName: string;
  rtl: boolean;
}

/** The languages whose scripts run right to left; membership here is what sets `rtl`. */
const RTL_LANGUAGES: readonly string[] = ['ar', 'he', 'fa', 'ur', 'ps', 'sd', 'ckb', 'yi'];

/** The languages this product targets, ordered by English name with the usual source locale first. */
export const LOCALES: readonly LocaleInfo[] = [
  { code: 'en', englishName: 'English', nativeName: 'English', rtl: false },
  { code: 'af', englishName: 'Afrikaans', nativeName: 'Afrikaans', rtl: false },
  { code: 'sq', englishName: 'Albanian', nativeName: 'Shqip', rtl: false },
  { code: 'am', englishName: 'Amharic', nativeName: 'አማርኛ', rtl: false },
  { code: 'ar', englishName: 'Arabic', nativeName: 'العربية', rtl: true },
  { code: 'hy', englishName: 'Armenian', nativeName: 'Հայերեն', rtl: false },
  { code: 'az', englishName: 'Azerbaijani', nativeName: 'Azərbaycan dili', rtl: false },
  { code: 'eu', englishName: 'Basque', nativeName: 'Euskara', rtl: false },
  { code: 'be', englishName: 'Belarusian', nativeName: 'Беларуская', rtl: false },
  { code: 'bn', englishName: 'Bengali', nativeName: 'বাংলা', rtl: false },
  { code: 'bg', englishName: 'Bulgarian', nativeName: 'Български', rtl: false },
  { code: 'my', englishName: 'Burmese', nativeName: 'မြန်မာ', rtl: false },
  { code: 'ca', englishName: 'Catalan', nativeName: 'Català', rtl: false },
  { code: 'zh-Hans', englishName: 'Chinese (Simplified)', nativeName: '简体中文', rtl: false },
  { code: 'zh-Hant', englishName: 'Chinese (Traditional)', nativeName: '繁體中文', rtl: false },
  { code: 'hr', englishName: 'Croatian', nativeName: 'Hrvatski', rtl: false },
  { code: 'cs', englishName: 'Czech', nativeName: 'Čeština', rtl: false },
  { code: 'da', englishName: 'Danish', nativeName: 'Dansk', rtl: false },
  { code: 'nl', englishName: 'Dutch', nativeName: 'Nederlands', rtl: false },
  { code: 'et', englishName: 'Estonian', nativeName: 'Eesti', rtl: false },
  { code: 'fil', englishName: 'Filipino', nativeName: 'Filipino', rtl: false },
  { code: 'fi', englishName: 'Finnish', nativeName: 'Suomi', rtl: false },
  { code: 'fr', englishName: 'French', nativeName: 'Français', rtl: false },
  { code: 'gl', englishName: 'Galician', nativeName: 'Galego', rtl: false },
  { code: 'ka', englishName: 'Georgian', nativeName: 'ქართული', rtl: false },
  { code: 'de', englishName: 'German', nativeName: 'Deutsch', rtl: false },
  { code: 'el', englishName: 'Greek', nativeName: 'Ελληνικά', rtl: false },
  { code: 'gu', englishName: 'Gujarati', nativeName: 'ગુજરાતી', rtl: false },
  { code: 'he', englishName: 'Hebrew', nativeName: 'עברית', rtl: true },
  { code: 'hi', englishName: 'Hindi', nativeName: 'हिन्दी', rtl: false },
  { code: 'hu', englishName: 'Hungarian', nativeName: 'Magyar', rtl: false },
  { code: 'is', englishName: 'Icelandic', nativeName: 'Íslenska', rtl: false },
  { code: 'id', englishName: 'Indonesian', nativeName: 'Bahasa Indonesia', rtl: false },
  { code: 'it', englishName: 'Italian', nativeName: 'Italiano', rtl: false },
  { code: 'ja', englishName: 'Japanese', nativeName: '日本語', rtl: false },
  { code: 'kn', englishName: 'Kannada', nativeName: 'ಕನ್ನಡ', rtl: false },
  { code: 'kk', englishName: 'Kazakh', nativeName: 'Қазақ тілі', rtl: false },
  { code: 'km', englishName: 'Khmer', nativeName: 'ខ្មែរ', rtl: false },
  { code: 'ko', englishName: 'Korean', nativeName: '한국어', rtl: false },
  { code: 'lv', englishName: 'Latvian', nativeName: 'Latviešu', rtl: false },
  { code: 'lt', englishName: 'Lithuanian', nativeName: 'Lietuvių', rtl: false },
  { code: 'mk', englishName: 'Macedonian', nativeName: 'Македонски', rtl: false },
  { code: 'ms', englishName: 'Malay', nativeName: 'Bahasa Melayu', rtl: false },
  { code: 'ml', englishName: 'Malayalam', nativeName: 'മലയാളം', rtl: false },
  { code: 'mr', englishName: 'Marathi', nativeName: 'मराठी', rtl: false },
  { code: 'ne', englishName: 'Nepali', nativeName: 'नेपाली', rtl: false },
  { code: 'nb', englishName: 'Norwegian Bokmal', nativeName: 'Norsk bokmål', rtl: false },
  { code: 'fa', englishName: 'Persian', nativeName: 'فارسی', rtl: true },
  { code: 'pl', englishName: 'Polish', nativeName: 'Polski', rtl: false },
  { code: 'pt', englishName: 'Portuguese', nativeName: 'Português', rtl: false },
  {
    code: 'pt-BR',
    englishName: 'Portuguese (Brazil)',
    nativeName: 'Português (Brasil)',
    rtl: false,
  },
  { code: 'pa', englishName: 'Punjabi', nativeName: 'ਪੰਜਾਬੀ', rtl: false },
  { code: 'ro', englishName: 'Romanian', nativeName: 'Română', rtl: false },
  { code: 'ru', englishName: 'Russian', nativeName: 'Русский', rtl: false },
  { code: 'sr', englishName: 'Serbian', nativeName: 'Српски', rtl: false },
  { code: 'si', englishName: 'Sinhala', nativeName: 'සිංහල', rtl: false },
  { code: 'sk', englishName: 'Slovak', nativeName: 'Slovenčina', rtl: false },
  { code: 'sl', englishName: 'Slovenian', nativeName: 'Slovenščina', rtl: false },
  { code: 'es', englishName: 'Spanish', nativeName: 'Español', rtl: false },
  {
    code: 'es-419',
    englishName: 'Spanish (Latin America)',
    nativeName: 'Español (Latinoamérica)',
    rtl: false,
  },
  { code: 'sw', englishName: 'Swahili', nativeName: 'Kiswahili', rtl: false },
  { code: 'sv', englishName: 'Swedish', nativeName: 'Svenska', rtl: false },
  { code: 'ta', englishName: 'Tamil', nativeName: 'தமிழ்', rtl: false },
  { code: 'te', englishName: 'Telugu', nativeName: 'తెలుగు', rtl: false },
  { code: 'th', englishName: 'Thai', nativeName: 'ไทย', rtl: false },
  { code: 'tr', englishName: 'Turkish', nativeName: 'Türkçe', rtl: false },
  { code: 'uk', englishName: 'Ukrainian', nativeName: 'Українська', rtl: false },
  { code: 'ur', englishName: 'Urdu', nativeName: 'اردو', rtl: true },
  { code: 'uz', englishName: 'Uzbek', nativeName: 'Oʻzbekcha', rtl: false },
  { code: 'vi', englishName: 'Vietnamese', nativeName: 'Tiếng Việt', rtl: false },
];

const BY_EXACT_CODE = new Map<string, LocaleInfo>(LOCALES.map((info) => [info.code, info]));
const BY_LOWER_CODE = new Map<string, LocaleInfo>(
  LOCALES.map((info) => [info.code.toLowerCase(), info]),
);

/** The base language subtag, which is what a regional locale falls back to. */
function baseLanguage(code: string): string {
  const dash = code.indexOf('-');
  return dash === -1 ? code : code.slice(0, dash);
}

/** A code matches its registry entry exactly, or case-insensitively — `PT-br` is still `pt-BR`. */
export function findLocale(code: string): LocaleInfo | undefined {
  return BY_EXACT_CODE.get(code) ?? BY_LOWER_CODE.get(code.toLowerCase());
}

/**
 * The picker searches all three names at once: an editor may know a locale by its code, its
 * English name or only its own name for it. An empty query matches everything.
 */
export function searchLocales(query: string): LocaleInfo[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [...LOCALES];
  return LOCALES.filter(
    (info) =>
      info.code.toLowerCase().includes(needle) ||
      info.englishName.toLowerCase().includes(needle) ||
      info.nativeName.toLowerCase().includes(needle),
  );
}

/**
 * Direction follows the language, not the region, so an unregistered regional code inherits the
 * direction of its base language.
 */
export function isRtlLocale(code: string): boolean {
  const info = findLocale(code);
  if (info !== undefined) return info.rtl;
  return RTL_LANGUAGES.includes(baseLanguage(code).toLowerCase());
}

/**
 * A region subtag: two letters (`MX`) or three digits (`419`), after canonicalisation.
 *
 * A four-letter subtag is a SCRIPT (`sr-Latn`, `zh-Hans`) and is deliberately not accepted here.
 * Script variants are a different question — they are not "the same language for another country",
 * they are another writing system — and the two that this product ships, `zh-Hans` and `zh-Hant`,
 * are already registry entries with hand-written native names. Widening to scripts would admit
 * `sr-Latn` and `sr-Cyrl` with no thought given to whether the product wants them.
 */
const REGION_SUBTAG = /^([A-Z]{2}|\d{3})$/;

/**
 * A locale this product can target, whether or not it is in {@link LOCALES}.
 *
 * WHY THIS EXISTS. The registry rejected `es-MX`, `pt-PT` and `fr-CA` while accepting `pt-BR`, and
 * that asymmetry turned out not to be a rule. Measured 2026-09-14: of 70 entries exactly four carry
 * a second subtag — `zh-Hans` and `zh-Hant` (scripts), `es-419` (a macro-region), and `pt-BR`, the
 * only country-level region in the list. No comment, commit message, test or document anywhere
 * states a criterion that would admit `pt-BR` and exclude `pt-PT`. The list is hand curation, and
 * the absences were never decided — they were never considered.
 *
 * The product cost was real rather than tidiness: without `es-MX` a Latin American device resolves
 * `es` and reads Spain Spanish, which is different vocabulary and not an accent.
 *
 * WHAT IT TAKES TO ACCEPT ONE, and each clause is measured rather than assumed:
 *
 *   1. **Well formed.** `Intl.getCanonicalLocales` THROWS on `es_MX`, `abc-DEF`, `es-MXX` and
 *      `e-MX`, so it is the biform gate and the normaliser at once — `ES-mx` comes back `es-MX`.
 *   2. **Exactly language + region.** Three subtags (`zh-Hans-CN`) and script subtags are refused;
 *      see {@link REGION_SUBTAG}.
 *   3. **The base language is registered.** `Intl` will NOT do this: `es-ZZ` and `es-XX` both pass
 *      `supportedLocalesOf` with correct plural categories. This clause is what keeps the product's
 *      answer to "which languages do we do" a decision rather than a side effect.
 *   4. **The region is real.** `Intl.DisplayNames(type: 'region').of('XX')` returns `'XX'` — an
 *      unknown region is echoed back — while `'MX'` returns `'Mexico'`. A typo becomes a refusal
 *      instead of a locale nobody ever translates.
 *
 * NOTHING ELSE NEEDED CHANGING, which is why this is a function and not a bigger list. Plural
 * categories come from `Intl.PluralRules` and are correct for all three (measured: `es-MX`,
 * `pt-PT`, `fr-CA` all resolve `one, many, other`); direction comes from {@link isRtlLocale}, which
 * has always fallen back to the base language; and the fallback chain — here and in the Dart SDK —
 * is pure string work that never consults a registry at all.
 *
 * THE NAMES COME FROM THE RUNTIME, and that is a trade made with open eyes. `Intl.DisplayNames`
 * gives `Mexican Spanish` / `español de México` for free, at the cost that a browser and a Cloud
 * Function on different ICU versions could word them differently. Only the CODE is ever stored or
 * compared; a name is never a key, an identifier, or a thing this system round-trips.
 */
export function resolveLocale(code: string): LocaleInfo | undefined {
  const registered = findLocale(code);
  if (registered !== undefined) return registered;

  let canonical: string;
  try {
    const [first] = Intl.getCanonicalLocales(code.trim());
    if (first === undefined) return undefined;
    canonical = first;
  } catch {
    // Malformed, which is the common case for a typo in a pasted list.
    return undefined;
  }

  const parts = canonical.split('-');
  if (parts.length !== 2) return undefined;
  const [language, region] = parts;
  if (language === undefined || region === undefined) return undefined;
  if (!REGION_SUBTAG.test(region)) return undefined;

  // Clause 3: the product's language list is still the product's decision.
  const base = findLocale(language);
  if (base === undefined) return undefined;

  // Clause 4: an unknown region is echoed back rather than named.
  let regionName: string | undefined;
  try {
    regionName = new Intl.DisplayNames(['en'], { type: 'region' }).of(region);
  } catch {
    return undefined;
  }
  if (regionName === undefined || regionName === region) return undefined;

  return {
    code: canonical,
    englishName: displayName(['en'], canonical) ?? `${base.englishName} (${regionName})`,
    // Asked for in the locale's OWN language, which is what a native name is.
    nativeName: displayName([canonical, base.code], canonical) ?? base.nativeName,
    // Direction follows the language, never the region.
    rtl: base.rtl,
  };
}

/** `Intl.DisplayNames`, with every way it can decline folded into `undefined`. */
function displayName(locales: readonly string[], code: string): string | undefined {
  try {
    const name = new Intl.DisplayNames(locales, { type: 'language' }).of(code);
    // An unknown tag is echoed back; that is not a name.
    return name === undefined || name === code ? undefined : name;
  } catch {
    return undefined;
  }
}

/**
 * A locale resolves through its less specific forms before it gives up and takes the source
 * string: `pt-BR` then `pt` then the source locale, each appearing once and the source locale last.
 */
export function localeFallbackChain(code: string, sourceLocale: string): string[] {
  const chain: string[] = [];
  const push = (candidate: string): void => {
    if (candidate !== '' && !chain.includes(candidate)) chain.push(candidate);
  };

  let current = code;
  push(current);
  while (current.includes('-')) {
    current = current.slice(0, current.lastIndexOf('-'));
    push(current);
  }
  push(sourceLocale);
  return chain;
}
