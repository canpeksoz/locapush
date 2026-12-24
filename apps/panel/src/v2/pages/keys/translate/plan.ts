/**
 * The bulk-translate flow's arithmetic and wording, with no React in it.
 *
 * THE COUNTS ARE THE SERVER'S RULE, CALLED, NOT RESTATED. "Shown now" is counted in the browser from
 * the rows already loaded (brief 3.3), through `planTranslationCells` from `@locapush/shared` — the same
 * function `estimateTranslation` and `runBulkTranslation` plan with — so the radio counts cannot
 * disagree with the run about which cells a mode touches. The one input the browser has to supply
 * is which engines are configured; it reads that the way Settings does (`mtCredentialState`), and
 * treats `unknown-here` as configured, which is what the server finds when Google's credentials are
 * in place.
 */

import {
  charactersSentInMonth,
  engineKeyTypeCapability,
  mtCredentialState,
  MT_PROVIDER_BILLING,
  planTranslationCells,
  resolveLocale,
  cellInRunScope,
  type MtCredentialState,
  type MtProvider,
  type MtUsageByBucket,
  type TranslationRunMode,
  type TranslationStatus,
} from '@locapush/shared';
import { withoutDeprecated, type KeyRecord } from '@/lib/keys';

/* -------------------------------------------------------------------------- */
/* Names                                                                      */
/* -------------------------------------------------------------------------- */

export const ENGINE_NAMES: Readonly<Record<MtProvider, string>> = {
  google: 'Google',
  deepl: 'DeepL',
  claude: 'Claude',
};

/** "DeepL, then Google": the chain as the design's engine button reads. */
export function chainLabel(chain: readonly MtProvider[]): string {
  return chain.map((engine) => ENGINE_NAMES[engine]).join(', then ');
}

/** "Turkish" for `tr`; the code itself when the registry does not know it. */
export function localeName(code: string): string {
  return resolveLocale(code)?.englishName ?? code;
}

function n(count: number): string {
  return count.toLocaleString('en-US');
}

export function plural(count: number, one: string, many: string): string {
  return `${n(count)} ${count === 1 ? one : many}`;
}

/** 342 -> "342", 4_120 -> "4.1k", 88_000 -> "88k", 1_250_000 -> "1.3M". */
export function compactCount(value: number): string {
  if (value < 1000) return n(value);
  if (value < 1_000_000) {
    const k = Math.round(value / 100) / 10;
    return `${Number.isInteger(k) ? k.toFixed(0) : k.toFixed(1)}k`;
  }
  const m = Math.round(value / 100_000) / 10;
  return `${Number.isInteger(m) ? m.toFixed(0) : m.toFixed(1)}M`;
}

/* -------------------------------------------------------------------------- */
/* Engines                                                                    */
/* -------------------------------------------------------------------------- */

export type CredentialLookup = (engine: MtProvider) => MtCredentialState;

/** The engines of a chain the server can call: everything not known to lack its credential. */
export function configuredEngines(
  chain: readonly MtProvider[],
  stateOf: CredentialLookup = mtCredentialState,
): MtProvider[] {
  return chain.filter((engine) => stateOf(engine) !== 'missing-secret');
}

/** The server's `pluralCapability`, from the same shared rule. */
export function pluralCapableFor(
  chain: readonly MtProvider[],
  sourceLocale: string,
  stateOf: CredentialLookup = mtCredentialState,
): (locale: string) => boolean {
  const configured = configuredEngines(chain, stateOf);
  return (locale) =>
    configured.some(
      (engine) =>
        engineKeyTypeCapability(engine, { sourceLocale, targetLocale: locale, type: 'plural' }).can,
    );
}

/**
 * Characters left of this month's free allowance on the first character-billed engine of the
 * chain, or `undefined` when no such engine is in it or the project has no usage record for it.
 */
export function allowanceLeft(
  chain: readonly MtProvider[],
  usage: MtUsageByBucket | undefined,
  now: Date,
): number | undefined {
  for (const engine of chain) {
    const billing = MT_PROVIDER_BILLING[engine];
    if (billing.kind !== 'characters') continue;
    const used = charactersSentInMonth(usage, now, engine);
    if (used === undefined) return undefined;
    return Math.max(0, billing.freeCharactersPerMonth - used);
  }
  return undefined;
}

/* -------------------------------------------------------------------------- */
/* Counts                                                                     */
/* -------------------------------------------------------------------------- */

/** One mode's numbers, as the radios and the summary line need them. */
export interface ModeCount {
  /** Cells that would be sent. */
  cells: number;
  /** Source characters of those cells. */
  characters: number;
  /** Plural cells in scope that will be skipped: no configured engine can write them. */
  skippedPlural: number;
}

export interface FlowCounts {
  missing: ModeCount;
  missingAndAuto: ModeCount;
  /** With the checkbox ticked. */
  everything: ModeCount;
  /** Reviewed cells `everything` replaces: the number the checkbox states. */
  everythingReviewed: number;
}

export interface ClientCountInput {
  keys: readonly KeyRecord[];
  sourceLocale: string;
  locales: readonly string[];
  pluralCapable: (locale: string) => boolean;
}

function countMode(
  input: ClientCountInput,
  mode: TranslationRunMode,
  overwriteReviewed: boolean,
): ModeCount & { reviewedCells: number } {
  const plan = planTranslationCells({
    // Item 3: the server never plans a deprecated key (`resolveScope`), so neither does the count.
    keys: withoutDeprecated(input.keys),
    sourceLocale: input.sourceLocale,
    locales: input.locales,
    mode,
    overwriteReviewed,
    pluralCapable: input.pluralCapable,
  });
  return {
    cells: plan.cells.length,
    characters: plan.characters,
    skippedPlural: plan.skippedPlural.length,
    reviewedCells: plan.reviewedCells,
  };
}

/** Every mode's count from the loaded rows: what "Shown now" shows. */
export function clientCounts(input: ClientCountInput): FlowCounts {
  const everything = countMode(input, 'everything', true);
  const strip = ({ cells, characters, skippedPlural }: ModeCount): ModeCount => ({
    cells,
    characters,
    skippedPlural,
  });
  return {
    missing: strip(countMode(input, 'missing', false)),
    missingAndAuto: strip(countMode(input, 'missingAndAuto', false)),
    everything: strip(everything),
    everythingReviewed: everything.reviewedCells,
  };
}

/* -------------------------------------------------------------------------- */
/* What the run touched                                                       */
/* -------------------------------------------------------------------------- */

/** The identity of one cell in the `justTranslated` set. */
export function cellId(keyId: string, locale: string): string {
  return `${keyId}\u0000${locale}`;
}

export function splitCellId(id: string): { keyId: string; locale: string } {
  const at = id.lastIndexOf('\u0000');
  return { keyId: id.slice(0, at), locale: id.slice(at + 1) };
}

/** One in-scope cell as it was at the press. */
export interface CellBefore {
  keyId: string;
  locale: string;
  text: string;
  status: TranslationStatus | undefined;
  plural: boolean;
}

/**
 * The cells a run of this mode may write, as they are at the press.
 *
 * Kept so the browser can tell, afterwards, which cells the run filled (the green dot) and which it
 * left alone with a mark (the "needs attention" list) — the run document only carries counters, and
 * its `previousValues` are server-only.
 */
export function captureBefore(input: {
  keys: readonly KeyRecord[];
  sourceLocale: string;
  locales: readonly string[];
  mode: TranslationRunMode;
  overwriteReviewed: boolean;
}): CellBefore[] {
  const out: CellBefore[] = [];
  for (const key of input.keys) {
    if ((key.translations[input.sourceLocale] ?? '').trim() === '') continue;
    for (const locale of input.locales) {
      if (locale === input.sourceLocale) continue;
      const status = key.status[locale];
      if (!cellInRunScope(status, input.mode, input.overwriteReviewed)) continue;
      out.push({
        keyId: key.id,
        locale,
        text: key.translations[locale] ?? '',
        status,
        plural: key.type === 'plural',
      });
    }
  }
  return out;
}

/**
 * Cells the run wrote and nobody has reviewed since: auto translated now, and different from
 * what the cell held (or it was not auto translated before). An undone cell drops out by itself.
 */
export function justTranslatedCells(
  before: readonly CellBefore[],
  keysById: ReadonlyMap<string, KeyRecord>,
): Set<string> {
  const out = new Set<string>();
  for (const cell of before) {
    const key = keysById.get(cell.keyId);
    if (key === undefined) continue;
    if (key.status[cell.locale] !== 'machine') continue;
    const text = key.translations[cell.locale] ?? '';
    if (text === '' || (text === cell.text && cell.status === 'machine')) continue;
    out.add(cellId(cell.keyId, cell.locale));
  }
  return out;
}

/** One cell the run could not fill, with a reason a person can act on. */
export interface AttentionCell {
  locale: string;
  reason: string;
}

export interface AttentionKey {
  keyId: string;
  name: string;
  cells: AttentionCell[];
}

/**
 * The stored failure sentence, in human words. The worker's own text is written for developers
 * (and may name the machinery), so it is matched, never printed.
 */
export function humanReason(kind: 'failed' | 'no-engine' | 'plural', stored = ''): string {
  if (kind === 'plural') return 'Plural forms needed';
  if (kind === 'no-engine') {
    return /plural/i.test(stored)
      ? 'Plural forms needed'
      : 'No connected engine handles this language';
  }
  if (/placeholder|brace|\{/i.test(stored)) return 'Placeholders did not come back intact';
  if (/plural/i.test(stored)) return 'Plural forms needed';
  return 'The engine could not translate this';
}

/**
 * The run's cells that are still not translated and carry a reason: refused by the engine
 * (`mtFailed`), refused by every engine (`mtUnroutable`), or a plural no configured engine can
 * write. Per key, problems in locale order.
 */
export function attentionKeys(
  before: readonly CellBefore[],
  keysById: ReadonlyMap<string, KeyRecord>,
  pluralCapable: (locale: string) => boolean,
): AttentionKey[] {
  const byKey = new Map<string, AttentionKey>();
  for (const cell of before) {
    const key = keysById.get(cell.keyId);
    if (key === undefined) continue;
    const status = key.status[cell.locale];
    const unchanged = (key.translations[cell.locale] ?? '') === cell.text && status === cell.status;
    if (!unchanged) continue;
    const failed = key.mtFailed?.[cell.locale];
    const unroutable = key.mtUnroutable?.[cell.locale];
    let reason: string | undefined;
    if (failed !== undefined) reason = humanReason('failed', failed);
    else if (unroutable !== undefined) reason = humanReason('no-engine', unroutable);
    else if (cell.plural && !pluralCapable(cell.locale)) reason = humanReason('plural');
    if (reason === undefined) continue;
    const entry = byKey.get(key.id) ?? { keyId: key.id, name: key.name, cells: [] };
    entry.cells.push({ locale: cell.locale, reason });
    byKey.set(key.id, entry);
  }
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/* -------------------------------------------------------------------------- */
/* Copy                                                                       */
/* -------------------------------------------------------------------------- */

/** The result bar's sentence: "7 cells translated · 2 skipped". */
export function resultLine(run: { done: number; skipped: number; failed: number }): string {
  const parts = [`${plural(run.done, 'cell', 'cells')} translated`];
  if (run.skipped > 0) parts.push(`${n(run.skipped)} skipped`);
  if (run.failed > 0) parts.push(`${n(run.failed)} need attention`);
  return parts.join(' · ');
}

/** "about 20 seconds left" / "about 3 minutes left", or `undefined` while there is no rate yet. */
export function timeLeft(
  elapsedMs: number,
  processed: number,
  remaining: number,
): string | undefined {
  if (processed <= 0 || remaining <= 0 || elapsedMs <= 0) return undefined;
  const ms = (elapsedMs / processed) * remaining;
  const seconds = Math.max(5, Math.round(ms / 5000) * 5);
  if (seconds < 90) return `about ${String(seconds)} seconds left`;
  const minutes = Math.round(seconds / 60);
  return `about ${plural(minutes, 'minute', 'minutes')} left`;
}

/** Undo refusals, by `details.reason`, in the product's words. */
export const UNDO_REFUSAL_COPY: Readonly<Record<string, string>> = {
  'undo-window-expired': 'Undo is only available for 10 minutes after a translation.',
  'published-since': 'These translations were published since, so they can’t be undone here.',
  'already-undone': 'This translation was already undone.',
  'run-in-progress': 'The translation is still running. Stop it first, then undo.',
  'no-engine': 'No translation engine is connected for this project.',
  'run-not-found': 'This translation could not be found. Reload the page and try again.',
};

export function undoRefusalMessage(reason: string | undefined): string {
  return (
    (reason === undefined ? undefined : UNDO_REFUSAL_COPY[reason]) ??
    'Undo didn’t go through. Try again in a moment.'
  );
}

/** Refusals of the run itself. */
export function runRefusalMessage(code: string | undefined, reason: string | undefined): string {
  if (reason === 'no-engine') {
    return 'No translation engine is connected for this project, so nothing can be translated yet.';
  }
  if (code === 'permission-denied' || code === 'unauthenticated') {
    return 'You don’t have permission to translate in this project.';
  }
  if (reason === 'too-many-keys') return 'That’s too many keys for one run. Select fewer keys.';
  return 'The translation couldn’t start. Try again in a moment.';
}
