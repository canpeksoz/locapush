/**
 * The single translation-status transition module.
 *
 * Both the panel and the Cloud Functions must route every status change through this file, so it
 * is deliberately pure: no clocks, no Firestore, no I/O, and no mutation of its inputs. Every
 * function is total — an unknown locale or an out-of-order call returns a state instead of
 * throwing.
 */

/** The lifecycle of one string in one locale. */
export type TranslationStatus = 'source' | 'empty' | 'machine' | 'reviewed' | 'outdated';

/** The only part of a key document these transitions read or write. */
export interface KeyState {
  translations: Record<string, string>;
  status: Record<string, TranslationStatus>;
}

/** How an import resolves a collision with what the project already holds. */
export type ImportConflictRule = 'file_wins' | 'keep_reviewed' | 'fill_empty_only';

/** The status an importer claims for the strings in its file. */
export type ImportedStatus = 'machine' | 'reviewed';

/** Why one imported cell wrote nothing. */
export type ImportSkipReason =
  | 'blank_cell' // the file's cell was empty; an import never clears a stored string
  | 'kept_reviewed' // conflict rule keep_reviewed, and the target is reviewed
  | 'not_empty' // conflict rule fill_empty_only, and the cell already holds something
  | 'unknown_locale'; // the key does not carry that locale

/** Every status value, in the order the panel shows its chips. */
export const TRANSLATION_STATUSES: readonly TranslationStatus[] = [
  'source',
  'empty',
  'machine',
  'reviewed',
  'outdated',
];

export interface CreateKeyStateInput {
  sourceLocale: string;
  /** The project's target locales; the source locale is ignored if it appears here. */
  locales: readonly string[];
  sourceText: string;
}

export interface EditSourceInput {
  sourceLocale: string;
  text: string;
}

export interface EditTargetInput {
  locale: string;
  text: string;
}

export interface FillMachineInput {
  locale: string;
  text: string;
  /** When true, a machine translation may also replace an outdated one. */
  allowOutdated?: boolean;
  /**
   * When true, a machine translation may also replace an earlier machine translation.
   *
   * M4: a bulk-translate run in "missing and auto translated" or "everything" mode redoes machine
   * text. Absent everywhere else, so every pre-M4 caller keeps exactly the old rule.
   */
  allowMachine?: boolean;
  /**
   * When true, a machine translation may also replace a REVIEWED one.
   *
   * M4: only a bulk-translate run in "everything" mode whose caller ticked "replace reviewed" sets
   * this. It is the one path by which machine output overwrites human work, and it is opt-in per
   * run.
   */
  allowReviewed?: boolean;
}

export interface MarkReviewedInput {
  locales: readonly string[];
}

export interface ApplyImportInput {
  locale: string;
  text: string;
  importedStatus: ImportedStatus;
  conflictRule: ImportConflictRule;
  sourceLocale: string;
  /**
   * The status the FILE states for this cell, when the format carries one (XLIFF's `state`).
   * It outranks `importedStatus`, which is the person's choice for cells the file says nothing
   * about. See {@link applyImport} for what it may do to an unchanged string.
   */
  fileStatus?: ImportedStatus;
}

export interface MachineTranslationNeedInput {
  sourceLocale: string;
  /** When true, outdated targets are queued for re-translation alongside empty ones. */
  includeOutdated?: boolean;
}

export interface StatusCountsInput {
  sourceLocale: string;
}

export interface LocaleSetInput {
  locales: readonly string[];
}

/** The result of a transition that can invalidate existing target translations. */
export interface OutdatingResult {
  state: KeyState;
  outdatedLocales: string[];
}

/**
 * The result of one imported cell: the new state, what it invalidated, and whether it wrote.
 *
 * `written` means the resulting state differs from the state that went in -- so re-importing the
 * text that is already stored, under a status that is already stored, reports `false`. `skipReason`
 * is present only when `written` is false, and only when a RULE refused the cell; a cell that was
 * allowed but had nothing to change reports `written: false` with no reason.
 */
export interface ApplyImportResult extends OutdatingResult {
  written: boolean;
  skipReason?: ImportSkipReason;
}

/** A string counts as absent when it holds nothing but whitespace. */
function isBlank(text: string): boolean {
  return text.trim() === '';
}

/** Copying before writing is what makes every transition safe to call on a frozen document. */
function cloneState(state: KeyState): KeyState {
  return {
    translations: { ...state.translations },
    status: { ...state.status },
  };
}

/** Storing the text that is already stored is not an edit -- see {@link editSource}. */
function isUnchangedSource(state: KeyState, sourceLocale: string, text: string): boolean {
  return state.status[sourceLocale] === 'source' && state.translations[sourceLocale] === text;
}

/**
 * A new key holds the source text under the source locale and an explicit empty hole for every
 * target locale, so a missing translation is always a recorded state rather than an absent field.
 */
export function createKeyState(input: CreateKeyStateInput): KeyState {
  const state: KeyState = { translations: {}, status: {} };
  state.translations[input.sourceLocale] = input.sourceText;
  state.status[input.sourceLocale] = 'source';
  for (const locale of input.locales) {
    if (locale === input.sourceLocale) continue;
    state.translations[locale] = '';
    state.status[locale] = 'empty';
  }
  return state;
}

/**
 * Changing the source text invalidates every translation that claimed to render it — the reviewed
 * and machine ones — while a hole stays a hole and an already-invalid translation is not
 * re-invalidated.
 *
 * Re-saving the text that is already stored changes nothing, so it invalidates nothing: the state
 * comes back untouched and `outdatedLocales` is empty. That matters twice over — a human pressing
 * save on an unedited field must not outdate 55 locales, and an import whose source column matches
 * the project must not either.
 */
export function editSource(state: KeyState, input: EditSourceInput): OutdatingResult {
  if (isUnchangedSource(state, input.sourceLocale, input.text)) {
    return { state, outdatedLocales: [] };
  }

  const next = cloneState(state);
  next.translations[input.sourceLocale] = input.text;
  next.status[input.sourceLocale] = 'source';

  const outdatedLocales: string[] = [];
  for (const locale of Object.keys(next.status)) {
    if (locale === input.sourceLocale) continue;
    const current = next.status[locale];
    if (current === 'reviewed' || current === 'machine') {
      next.status[locale] = 'outdated';
      outdatedLocales.push(locale);
    }
  }
  return { state: next, outdatedLocales };
}

/**
 * A human typing in a target cell is the only thing that produces a reviewed translation, and
 * clearing the cell takes that locale back to an untranslated hole; a locale the key does not
 * carry is left alone rather than invented.
 */
export function editTarget(state: KeyState, input: EditTargetInput): KeyState {
  const current = state.status[input.locale];
  if (current === undefined || current === 'source') return state;
  const next = cloneState(state);
  if (isBlank(input.text)) {
    next.translations[input.locale] = '';
    next.status[input.locale] = 'empty';
    return next;
  }
  next.translations[input.locale] = input.text;
  next.status[input.locale] = 'reviewed';
  return next;
}

/**
 * A machine translation may only fill a hole — or, when the caller asks for it, refresh an
 * outdated cell; it never overwrites human work and never touches the source locale. The two M4
 * permissions widen that only on explicit request: `allowMachine` redoes machine text, and
 * `allowReviewed` (a bulk run with "replace reviewed" ticked) is the single opt-in that lets it
 * replace a reviewed string.
 */
export function fillMachine(state: KeyState, input: FillMachineInput): KeyState {
  const current = state.status[input.locale];
  if (current === undefined || current === 'source') return state;
  if (isBlank(input.text)) return state;

  const fillable =
    current === 'empty' ||
    (current === 'outdated' && input.allowOutdated === true) ||
    (current === 'machine' && input.allowMachine === true) ||
    (current === 'reviewed' && input.allowReviewed === true);
  if (!fillable) return state;

  const next = cloneState(state);
  next.translations[input.locale] = input.text;
  next.status[input.locale] = 'machine';
  return next;
}

/**
 * Review is an assertion about text that exists, so an empty cell cannot be reviewed into
 * existence and the source locale is never re-labelled.
 */
export function markReviewed(state: KeyState, input: MarkReviewedInput): KeyState {
  const next = cloneState(state);
  for (const locale of input.locales) {
    const current = next.status[locale];
    if (current === undefined || current === 'source') continue;
    const text = next.translations[locale] ?? '';
    if (isBlank(text)) {
      next.translations[locale] = '';
      next.status[locale] = 'empty';
      continue;
    }
    next.status[locale] = 'reviewed';
  }
  return next;
}

/**
 * An import writes as much as its conflict rule permits — everything, everything except reviewed
 * work, or only holes — and it can only ever ADD text: an empty cell in the file means "no value",
 * never "delete", so a blank import leaves whatever is stored exactly as it was.
 *
 * The conflict rule applies to the source locale exactly like any target. The source's status is
 * always `source`, so "empty" for the source means its stored text is blank: `file_wins` writes,
 * `keep_reviewed` writes (a source is never `reviewed`), and `fill_empty_only` writes only over a
 * blank source. A source cell that does change goes through {@link editSource}, so its targets
 * become `outdated` — and one imported identical to what is stored invalidates nothing.
 */
export function applyImport(state: KeyState, input: ApplyImportInput): ApplyImportResult {
  if (input.locale === input.sourceLocale) {
    // Rule 2 outranks the conflict rule: a blank cell is "no value", so it can never clear the
    // source string, whatever the conflict rule would otherwise permit.
    if (isBlank(input.text)) {
      return { state, outdatedLocales: [], written: false, skipReason: 'blank_cell' };
    }
    // Before the conflict rule: the text the project already holds is not a change, so there is
    // nothing for a rule to refuse and nothing to report as a conflict.
    if (isUnchangedSource(state, input.sourceLocale, input.text)) {
      return { state, outdatedLocales: [], written: false };
    }
    const storedSource = state.translations[input.sourceLocale] ?? '';
    if (input.conflictRule === 'fill_empty_only' && !isBlank(storedSource)) {
      return { state, outdatedLocales: [], written: false, skipReason: 'not_empty' };
    }
    const edited = editSource(state, { sourceLocale: input.sourceLocale, text: input.text });
    return { state: edited.state, outdatedLocales: edited.outdatedLocales, written: true };
  }

  const current = state.status[input.locale];
  if (current === undefined) {
    return { state, outdatedLocales: [], written: false, skipReason: 'unknown_locale' };
  }
  if (isBlank(input.text)) {
    return { state, outdatedLocales: [], written: false, skipReason: 'blank_cell' };
  }
  // A cell the conflict rule protects is a CONFLICT only when the file disagrees with it. The same
  // text is not a change: it is reported as unchanged (no `skipReason`), never as kept.
  const storedText = state.translations[input.locale] ?? '';
  const sameText = storedText === input.text;
  if (input.conflictRule === 'keep_reviewed' && current === 'reviewed') {
    if (sameText) return { state, outdatedLocales: [], written: false };
    return { state, outdatedLocales: [], written: false, skipReason: 'kept_reviewed' };
  }
  if (input.conflictRule === 'fill_empty_only' && current !== 'empty') {
    if (sameText) return { state, outdatedLocales: [], written: false };
    return { state, outdatedLocales: [], written: false, skipReason: 'not_empty' };
  }

  // The same text is not a change, whatever the person picked under "Mark imported text as"
  // (ruling 2026-11-19). Until then it was a write under a different status, so a
  // project's own export imported straight back promoted every machine string to reviewed
  // without anyone reading one. The only thing that may change an unchanged string's status is
  // the file itself saying a person approved it (XLIFF `final`/`signed-off`/`reviewed`) — and
  // that can only promote: a file never demotes a reviewed string it did not change.
  if (sameText) {
    if (input.fileStatus === 'reviewed' && current !== 'reviewed') {
      const promoted = cloneState(state);
      promoted.status[input.locale] = 'reviewed';
      return { state: promoted, outdatedLocales: [], written: true };
    }
    return { state, outdatedLocales: [], written: false };
  }

  const next = cloneState(state);
  next.translations[input.locale] = input.text;
  next.status[input.locale] = input.fileStatus ?? input.importedStatus;
  return { state: next, outdatedLocales: [], written: true };
}

/**
 * A key the project does not have yet can only be created from a file that says what it means, so a
 * new key whose source cell is blank cannot be imported. M2's import preview turns a `false` here
 * into a skipped row plus a warning on that row, rather than a failed import.
 */
export function canImportNewKey(sourceText: string): boolean {
  return !isBlank(sourceText);
}

/**
 * Machine translation is owed to every target hole, and — only when the project asks for it — to
 * every target the last source edit invalidated.
 */
export function localesNeedingMachineTranslation(
  state: KeyState,
  input: MachineTranslationNeedInput,
): string[] {
  const needed: string[] = [];
  for (const locale of Object.keys(state.status)) {
    if (locale === input.sourceLocale) continue;
    const current = state.status[locale];
    if (current === 'empty' || (current === 'outdated' && input.includeOutdated === true)) {
      needed.push(locale);
    }
  }
  return needed;
}

/**
 * The panel's progress chips count target locales only — the source locale is the yardstick, not
 * one of the things being measured.
 */
export function statusCounts(
  state: KeyState,
  input: StatusCountsInput,
): Record<TranslationStatus, number> {
  const counts: Record<TranslationStatus, number> = {
    source: 0,
    empty: 0,
    machine: 0,
    reviewed: 0,
    outdated: 0,
  };
  for (const locale of Object.keys(state.status)) {
    if (locale === input.sourceLocale) continue;
    const current = state.status[locale];
    if (current === undefined) continue;
    counts[current] += 1;
  }
  return counts;
}

/**
 * A locale added to a project arrives as an untranslated hole on every existing key, and a locale
 * already on the key keeps whatever it holds.
 */
export function addLocales(state: KeyState, input: LocaleSetInput): KeyState {
  const next = cloneState(state);
  for (const locale of input.locales) {
    if (locale in next.status) continue;
    next.translations[locale] = '';
    next.status[locale] = 'empty';
  }
  return next;
}

/**
 * Removing a locale from a project drops both its text and its status, except for the source
 * locale, whose text is the key itself.
 */
export function removeLocales(state: KeyState, input: LocaleSetInput): KeyState {
  const next = cloneState(state);
  for (const locale of input.locales) {
    if (next.status[locale] === 'source') continue;
    delete next.translations[locale];
    delete next.status[locale];
  }
  return next;
}
