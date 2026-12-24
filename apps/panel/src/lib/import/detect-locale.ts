/**
 * Which locale a single-locale file is in, and how that was decided.
 *
 * The "how" is half the value. A translator who uploads `app_en.arb` when they
 * meant to upload Turkish must be able to see the panel's reasoning, so this
 * reports the evidence rather than only the answer — and reports `none` instead
 * of a plausible-looking default when there is nothing to go on.
 *
 * Only a code the shared registry resolves is accepted. A file named
 * `strings_v2.json` must not import as the language "v2".
 *
 * THE THREE GATES RESOLVE THROUGH `resolveLocale`, NOT `findLocale`, since
 * 2026-09-14. `findLocale` is registry membership alone, and the registry
 * carries exactly one country-level region (`pt-BR`), so `messages.es-MX.json`
 * and an ARB declaring `"@@locale": "es-MX"` both detected as `none` — the
 * translator was told the panel could not tell what language their file was in.
 * The file-name pass made that worse than a miss: {@link fileNameCandidates}
 * splits dots before hyphens *specifically* to offer `es-MX` whole, and the
 * gate below then threw the whole code away. `resolveLocale` accepts a
 * well-formed language-region tag whose base language is registered and whose
 * region is real; `v2`, `klingon` and `xx-MX` still resolve to nothing, which
 * is what keeps `none` meaningful.
 */

import { resolveLocale } from '@locapush/shared';

/** What decided the locale, in the order this module trusts them. */
export type LocaleEvidence = 'arb-header' | 'file-name' | 'column-header' | 'none';

export interface DetectLocaleInput {
  fileName?: string;
  /** An ARB's `@@locale`, from {@link parseArb}. */
  arbLocale?: string;
  /** The header row of a CSV or XLSX grid. */
  headers?: readonly string[];
}

export interface DetectedLocale {
  /** The canonical code, e.g. `pt-BR` for a file named `PT-br`, `es-MX` for `ES-mx`. */
  locale: string | null;
  evidence: LocaleEvidence;
  /** The text that decided it — the header cell, or the file-name segment. */
  matched: string | null;
}

const NOT_DETECTED: DetectedLocale = { locale: null, evidence: 'none', matched: null };

function withoutExtension(fileName: string): string {
  const slash = Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\'));
  const base = slash === -1 ? fileName : fileName.slice(slash + 1);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? base : base.slice(0, dot);
}

/**
 * Candidate codes inside a file name, most specific last-segment first.
 *
 * Three passes, and the order matters.
 *
 * 1. **Adjacent pairs joined by a hyphen**, so `app_es_MX.arb` offers `es-MX`. This is the shape
 *    Flutter's own `gen_l10n` writes — `app_en.arb`, `app_es_MX.arb` — and it is the one case a
 *    separator split cannot reach, because the separator BETWEEN the language and the region is the
 *    same `_` that separates them from `app`. Measured 2026-09-14, when `resolveLocale` made
 *    regional codes acceptable everywhere else: this file still detected `es`, silently importing a
 *    Mexican Spanish file as Spain Spanish. It is first because it is the most specific reading.
 * 2. **Dots and underscores**, so `messages.pt-BR.json` offers `pt-BR` whole.
 * 3. **Hyphens as well**, so `app-tr.csv` still offers `tr`. Splitting on the hyphen first would
 *    turn every regional code into two unrecognisable halves, which is why it is last.
 *
 * A wrong pair costs nothing: `app-es` offers `app-es`, which resolves to no locale and is skipped.
 */
function fileNameCandidates(fileName: string): string[] {
  const stem = withoutExtension(fileName);
  const candidates: string[] = [];
  const push = (value: string): void => {
    const trimmed = value.trim();
    if (trimmed !== '' && !candidates.includes(trimmed)) candidates.push(trimmed);
  };

  const dotted = stem.split(/[._]/);
  // Pass 1: `app_es_MX` -> `es-MX`. Walked from the end, so the last pair wins the tie.
  for (let index = dotted.length - 1; index >= 1; index -= 1) {
    push(`${dotted[index - 1] ?? ''}-${dotted[index] ?? ''}`);
  }
  for (let index = dotted.length - 1; index >= 0; index -= 1) push(dotted[index] ?? '');
  const hyphenated = stem.split(/[-._]/);
  for (let index = hyphenated.length - 1; index >= 0; index -= 1) push(hyphenated[index] ?? '');
  push(stem);

  return candidates;
}

/**
 * The ARB header, then the file name, then the header row.
 *
 * A file that declares its own locale is believed over its name, because a name
 * is what a download folder did to it and `@@locale` is what the tool that
 * produced it said. Header-row detection returns the FIRST recognised code
 * only: a grid with several locale columns is not a single-locale file, and
 * mapping the rest is `mapping.ts`'s job.
 */
export function detectLocale(input: DetectLocaleInput): DetectedLocale {
  if (input.arbLocale !== undefined && input.arbLocale !== '') {
    const info = resolveLocale(input.arbLocale);
    if (info !== undefined) {
      return { locale: info.code, evidence: 'arb-header', matched: input.arbLocale };
    }
  }

  if (input.fileName !== undefined && input.fileName !== '') {
    for (const candidate of fileNameCandidates(input.fileName)) {
      // Candidate order still decides this, and it still puts the whole
      // regional code first: `messages.es-MX.json` offers `es-MX` before `MX`
      // and `es`, so the region survives rather than being rediscovered.
      const info = resolveLocale(candidate);
      if (info !== undefined) {
        return { locale: info.code, evidence: 'file-name', matched: candidate };
      }
    }
  }

  for (const header of input.headers ?? []) {
    const cell = header.trim();
    if (cell === '') continue;
    const info = resolveLocale(cell);
    if (info !== undefined) {
      return { locale: info.code, evidence: 'column-header', matched: cell };
    }
  }

  return NOT_DETECTED;
}
