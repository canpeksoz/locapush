/**
 * A pasted list of locale codes, resolved against the registry before anything is written.
 *
 * WHY A PASTE FIELD EXISTS AT ALL. The search picker beside it adds one locale per query, and the
 * first real project needs 55. Fifty-five searches is work we would be choosing to do, in an editor
 * we are writing anyway. This takes the list an app already has — from its `l10n` directory, a
 * spreadsheet column, a previous project — and turns it into one action.
 *
 * NOTHING HERE WRITES, AND THAT IS THE POINT. It returns four disjoint answers and the screen shows
 * all of them BEFORE the button is pressed: what was recognised, what was not, what is already
 * targeted, and whether the source locale was in the list. A paste of 55 codes with two typos must
 * not become 53 silent additions — the two typos are the interesting part, and they are shown
 * verbatim, exactly as they were typed, so the typo is visible rather than described.
 *
 * WHAT IS RETURNED IS THE CANONICAL SPELLING, never the user's. `PT-br` resolves to `pt-BR`, and
 * underscores are folded to hyphens first because a list exported from an app is as likely to read
 * `pt_BR` as `pt-BR` (the SDK's own `normalizeLocaleCode` splits on both). What lands in
 * `ProjectDoc.locales` is therefore always a code the bundle builder and the SDK will agree about,
 * whatever was pasted.
 *
 * IT RESOLVES THROUGH `resolveLocale`, NOT `findLocale`, since 2026-09-14. `findLocale` is registry
 * membership alone, and the registry carries exactly one country-level region (`pt-BR`) for reasons
 * that turned out not to exist — so pasting a real agency's list of `es-MX pt-PT fr-CA` put all
 * three in `unrecognised` and wrote none of them. `resolveLocale` accepts a well-formed
 * language-region tag whose base language is registered; a genuinely unknown code (`klingon`,
 * `xx-MX`) still lands in `unrecognised`, which is what keeps this column meaningful.
 */

import { resolveLocale, type LocaleInfo } from '@locapush/shared';

/** Commas, semicolons and any whitespace all separate; a trailing separator is not an empty code. */
const SEPARATORS = /[\s,;]+/;

export interface LocalePasteResult {
  /** Locales to add, in the order they were pasted, each once. */
  recognised: LocaleInfo[];
  /** Tokens that resolved to no locale, verbatim and deduplicated, in paste order. */
  unrecognised: string[];
  /** Codes already targeted by this project, so the paste asks for nothing new. */
  alreadyTargeted: string[];
  /** Set when the paste named the project's own source locale, which is never a target. */
  sourceLocale: string | null;
  /** Codes the paste named more than once. Reported, not an error. */
  repeated: string[];
}

export interface LocalePasteInput {
  /** The project's source locale; a project cannot translate into the locale it authors in. */
  sourceLocale: string;
  /** The project's current target locales. */
  existing: readonly string[];
}

/** True when a paste asks for nothing at all, so the button can say so rather than write nothing. */
export function addsNothing(result: LocalePasteResult): boolean {
  return result.recognised.length === 0;
}

export function parseLocalePaste(text: string, input: LocalePasteInput): LocalePasteResult {
  const recognised: LocaleInfo[] = [];
  const unrecognised: string[] = [];
  const alreadyTargeted: string[] = [];
  const repeated: string[] = [];
  let sourceLocale: string | null = null;

  // Canonical spellings, so a project holding `pt-BR` is not asked to add `PT_br` beside it.
  const already = new Set(
    input.existing.map((code) => resolveLocale(code)?.code ?? code.replaceAll('_', '-')),
  );
  const source = resolveLocale(input.sourceLocale)?.code ?? input.sourceLocale;
  const seen = new Set<string>();

  for (const token of text.split(SEPARATORS)) {
    if (token === '') continue;

    const info = resolveLocale(token.replaceAll('_', '-'));
    if (info === undefined) {
      if (!unrecognised.includes(token)) unrecognised.push(token);
      continue;
    }

    if (seen.has(info.code)) {
      if (!repeated.includes(info.code)) repeated.push(info.code);
      continue;
    }
    seen.add(info.code);

    if (info.code === source) {
      sourceLocale = info.code;
      continue;
    }
    if (already.has(info.code)) {
      alreadyTargeted.push(info.code);
      continue;
    }
    recognised.push(info);
  }

  return { recognised, unrecognised, alreadyTargeted, sourceLocale, repeated };
}
