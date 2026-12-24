/**
 * The import preview — and the only place the four decided import rules are
 * applied.
 *
 * Nothing here writes to Firestore. `buildImportPlan` turns a mapped grid into
 * data: the chips and tables artboard `2e` renders, and the writes the next
 * lane commits. That separation is the point — a preview that is computed by
 * one code path and committed by another is a preview that can lie.
 *
 * The rules themselves live in `@locapush/shared`'s status module and are called,
 * never restated:
 *
 * 1. the conflict rule applies to the source locale exactly like a target,
 *    where "empty" for the source means its stored text is blank;
 * 2. a blank cell in the file means "no value", never "delete", and that
 *    outranks the conflict rule;
 * 3. a changed source string goes through the source-edit path, so its targets
 *    become `outdated`; an identical one outdates nothing;
 * 4. a new key whose source cell is blank is skipped with a row warning.
 *
 * `applyImport` decides all four, cell by cell, and this module's job is to
 * thread the state through the file in order, count what happened and phrase it
 * in the artboard's words. An import never reports "removed" and never deletes.
 */

import {
  applyImport,
  canImportNewKey,
  categoriesMissingNumber,
  createKeyState,
  extractPlaceholders,
  resolveLocale,
  isValidKeyName,
  namespaceOf,
  brokenIcuQuoting,
  placeholdersMatch,
  type ImportConflictRule,
  type ImportedStatus,
  categoriesShowingNumber,
  type ImportSkipReason,
  type KeyState,
  type PluralCategory,
} from '@locapush/shared';
import type { KeyRecord } from '@/lib/keys';
import type { ImportProject, MappingEntry } from '@/lib/import/mapping';

/** The part of a stored key the diff compares against. */
export type ExistingKey = Pick<
  KeyRecord,
  'id' | 'name' | 'description' | 'translations' | 'status'
>;

/** Artboard `2e` has exactly three row types; there is no "removed". */
export type ImportRowType = 'added' | 'changed' | 'skipped';

/**
 * Why one cell wrote nothing.
 *
 * The shared reasons plus three this lane owns: a key name that fails the
 * project's grammar, a new key with no source string to create it from, and a
 * cell whose text the project already stores under the same status — allowed by
 * every rule, and still not a change.
 */
export type ImportRowSkipReason =
  ImportSkipReason | 'invalid_key_name' | 'new_key_blank_source' | 'unchanged';

/** One mapped cell of the file, in file order. */
export interface ImportRowResult {
  /** 1-based row number in the file, counting the header row as row 1. */
  rowNumber: number;
  type: ImportRowType;
  keyName: string;
  locale: string;
  value: string;
  skipReason?: ImportRowSkipReason;
  /** The artboard's inline explanation, e.g. `tr — kept, existing translation is reviewed`. */
  skipMessage?: string;
  /**
   * A row-level warning. A placeholder mismatch warns AND still imports, and so does a plural
   * that drops the `#`; a cell that manages both carries both sentences, in that order.
   */
  warning?: string;
  /** True only for a placeholder mismatch, which is what the ⚠ chip counts. */
  placeholderMismatch?: boolean;
  /**
   * True when a plural category in this cell drops the `#` its source counterpart carries —
   * the product owner's rule of 2026-09-11, which is explicitly not only for machine output.
   *
   * A SECOND FLAG RATHER THAN A SECOND MEANING FOR `placeholderMismatch`: the two are counted
   * into separate chips because the fix is different (a name to copy back versus a number to
   * put back), and a cell can carry both. What they share — a ⚠ row that still imports, and
   * the sentence ending `Row will import with a warning.` — is the vocabulary this lane
   * already uses for "structurally suspicious, and yours to decide".
   */
  numberMismatch?: boolean;
  /**
   * True when this cell's apostrophes stop it rendering as ICU at all (2026-09-12).
   *
   * A THIRD FLAG, for the same reason there is a second: the fix is its own — double the
   * apostrophe — and the damage is its own. A placeholder mismatch shows the sentence with a hole;
   * this shows the FALLBACK locale's sentence, because `MessageFormat` throws and the SDK walks the
   * chain. Counted separately so the preview can say how many rows carry it rather than folding
   * them into a warning total that names nothing.
   */
  icuQuotingBroken?: boolean;
  /**
   * True when this cell overwrote a translation that was `reviewed` until the
   * SAME row's source edit outdated it.
   *
   * The product owner decided on 2026-09-10 to keep that behaviour and surface
   * it here instead (docs/backlog.md, "`Keep reviewed` stops protecting a
   * target the same row invalidates"): the surprise belongs in the preview, not
   * in the write. Nothing about the rules changes — `applyImport` still
   * resolves the cell exactly as it did — this flag only lets the preview name
   * the one case where a rule called `Keep reviewed` did not keep one.
   *
   * Knowable only because a row's source cell is applied FIRST, whatever column
   * it sits in: the status is read from a snapshot taken before this row wrote
   * anything, so it is the status the person who picked the rule was looking
   * at, not the `outdated` the source edit left behind.
   */
  overwrittenBySameRowSource?: boolean;
}

/** One line of the artboard's `Locale · Added · Changed` table. */
export interface ImportLocaleSummary {
  locale: string;
  localeName: string;
  isSource: boolean;
  added: number;
  changed: number;
  skipped: number;
  /** The artboard's skip note, e.g. `2 kept (reviewed)`; empty when none were kept. */
  skipNote: string;
}

/** The preview chips. */
export interface ImportTotals {
  added: number;
  changed: number;
  skipped: number;
  placeholderWarnings: number;
  /** Cells whose plural drops a `#` the source shows. Counted beside, never inside, the above. */
  numberWarnings: number;
  /** Cells whose apostrophes stop them rendering as ICU. See `icuQuotingBroken`. */
  icuQuotingWarnings: number;
  /** Every warned row, including the skipped ones that explain themselves. */
  warnings: number;
  /**
   * Cells counted by {@link ImportRowResult.overwrittenBySameRowSource}.
   *
   * A SUBSET of `changed`, never a fourth bucket: the invariant
   * `added + changed + skipped === mappedCellCount` still holds, and this
   * number says how many of those `changed` cells are the case the preview has
   * to name.
   */
  overwrittenBySameRowSource: number;
}

/** The consequence the artboard states under the Import button. */
export interface ImportSourceChange {
  /** Existing keys whose source string this file changes. */
  changedKeys: number;
  /** Target locales those edits actually invalidated. */
  outdatedLocales: string[];
  /**
   * Translation CELLS those edits leave outdated — one per key per locale, so a
   * project with two targets and three changed sources counts six.
   *
   * `outdatedLocales` answers "which locales", which is the wrong number for a
   * sentence about what this import does to a project: the screen's line
   * "N translations will be marked outdated" is counting cells.
   */
  outdatedCells: number;
  /**
   * The number the artboard's sentence prints.
   *
   * A changed source string re-runs machine translation across the project's
   * whole target set, so this is every target locale once any source string
   * changed, and zero when none did.
   *
   * It is the number for the re-run sentence only, which the screen prints only
   * when `autoRetranslateOutdated` is on: the import obeys that setting
   * (decided 2026-09-10), and with it off nothing re-runs. What is outdated
   * either way is {@link ImportSourceChange.outdatedCells}.
   */
  retranslateLocaleCount: number;
}

/** One key's worth of writes, as data for the lane that commits them. */
export interface ImportKeyWrite {
  keyName: string;
  /** The existing document id; absent when the key is new. */
  keyId?: string;
  isNew: boolean;
  namespace: string;
  /** Produced by running `applyImport` cell by cell — never assembled by hand. */
  state: KeyState;
  /** Present only when the file supplies a new description; blank never clears one. */
  description?: string;
  /** Target locales this key's source edit invalidated. */
  outdatedLocales: string[];
  /** True when an existing key's source string changed. */
  sourceChanged: boolean;
}

export interface ImportPlan {
  totals: ImportTotals;
  locales: ImportLocaleSummary[];
  rows: ImportRowResult[];
  writes: ImportKeyWrite[];
  sourceChange: ImportSourceChange;
  /**
   * Mapped translation cells in the file.
   *
   * `added + changed + skipped` equals this, always. See
   * {@link countMappedCells} for what counts.
   */
  mappedCellCount: number;
  newKeyCount: number;
}

export interface BuildImportPlanInput {
  /** The whole grid, header row included, exactly as `SheetGrid` carries it. */
  rows: readonly (readonly string[])[];
  mapping: readonly MappingEntry[];
  project: ImportProject;
  existingKeys: readonly ExistingKey[];
  conflictRule: ImportConflictRule;
  importedStatus: ImportedStatus;
  /**
   * The status the file states per cell, aligned with `rows` (`SheetGrid.statuses`): XLIFF's
   * `state`. Where present it outranks `importedStatus` — see `applyImport`'s `fileStatus`.
   */
  statuses?: readonly (readonly (ImportedStatus | undefined)[])[];
}

type LocaleColumn = MappingEntry & { target: { kind: 'locale'; locale: string } };

function localeColumnsOf(mapping: readonly MappingEntry[]): LocaleColumn[] {
  return mapping.filter((entry): entry is LocaleColumn => entry.target.kind === 'locale');
}

function cellAt(row: readonly string[], index: number | undefined): string {
  if (index === undefined) return '';
  return row[index] ?? '';
}

function isBlank(text: string): boolean {
  return text.trim() === '';
}

/**
 * A row that carries neither a key nor any content is a spacer, not a record.
 *
 * Spreadsheets are full of them — `readSpreadsheet` deliberately keeps a blank
 * row blank rather than shifting everything below it — and counting a
 * translator's visual gap as two skipped cells would put noise in the chips.
 * {@link countMappedCells} calls this same function, so the plan's arithmetic
 * and its denominator cannot drift apart.
 */
function isSpacerRow(
  row: readonly string[],
  keyIndex: number | undefined,
  descriptionIndex: number | undefined,
  localeColumns: readonly LocaleColumn[],
): boolean {
  if (!isBlank(cellAt(row, keyIndex))) return false;
  if (!isBlank(cellAt(row, descriptionIndex))) return false;
  return localeColumns.every((column) => isBlank(cellAt(row, column.index)));
}

/**
 * The denominator of the plan's invariant: how many translation cells this
 * mapping reads out of this file.
 *
 * Key and description columns are not translation cells, and spacer rows are
 * not rows.
 */
export function countMappedCells(
  rows: readonly (readonly string[])[],
  mapping: readonly MappingEntry[],
): number {
  const localeColumns = localeColumnsOf(mapping);
  if (localeColumns.length === 0) return 0;
  const keyIndex = mapping.find((entry) => entry.target.kind === 'key')?.index;
  const descriptionIndex = mapping.find((entry) => entry.target.kind === 'description')?.index;

  let count = 0;
  for (let index = 1; index < rows.length; index += 1) {
    const row = rows[index] ?? [];
    if (isSpacerRow(row, keyIndex, descriptionIndex, localeColumns)) continue;
    count += localeColumns.length;
  }
  return count;
}

/** `{count}, {name}` — or `none`, so the sentence still reads. */
function placeholderList(text: string): string {
  const names = extractPlaceholders(text);
  if (names.length === 0) return 'none';
  return names.map((name) => `{${name}}`).join(', ');
}

/** Artboard `2e`, verbatim. */
function placeholderWarning(sourceText: string, fileText: string): string {
  return (
    `Placeholder mismatch: source has ${placeholderList(sourceText)}, ` +
    `file has ${placeholderList(fileText)}. Row will import with a warning.`
  );
}

/**
 * The `#` rule's sentence, built to read like {@link placeholderWarning} rather than as a
 * second vocabulary for the same class of problem: what the source has, what the file has, and
 * the same closing promise that the row imports anyway.
 *
 * The categories are named on both sides because "the number is missing" is not actionable in a
 * six-form locale — which form to fix is the whole question.
 */
function numberWarning(sourceIcu: string, missing: readonly PluralCategory[]): string {
  const shown = categoriesShowingNumber(sourceIcu);
  return (
    `Plural number mismatch: source shows # in ${shown.join(', ')}, ` +
    `file does not in ${missing.join(', ')}. Row will import with a warning.`
  );
}

/**
 * The apostrophe warning (2026-09-12).
 *
 * A lone `'` before a brace opens an ICU literal that swallows the plural's closing brace, so the
 * string does not render on the device AT ALL — it throws, and the SDK falls back to the source
 * locale. That is a harder failure than a placeholder mismatch, which at least shows the sentence
 * with a hole in it, so the sentence names the fix rather than only the problem.
 *
 * A WARNING AND NOT A BLOCK, deliberately, and the reason is this lane's own precedent: a
 * placeholder mismatch also ships a string the app renders wrongly, and it imports with a warning.
 * A file of two hundred rows does not get refused because three of them carry a French apostrophe;
 * the person is told which ones, with the repair, and decides. The machine lane is where this is
 * repaired automatically instead, because there nobody can have meant it.
 */
function quotingWarning(): string {
  return (
    "ICU quoting: a ' immediately before { or } opens a quote in ICU and stops the string " +
    "rendering. Double it — l''{name}, not l'{name}. Row will import with a warning."
  );
}

/**
 * The artboard's inline explanations for a skipped cell.
 *
 * `kept_reviewed` is quoted from the mock — `tr — kept, existing translation is
 * reviewed` — and the rest follow its shape so a preview reads consistently.
 */
function skipMessageFor(
  reason: ImportRowSkipReason,
  locale: string,
  keyName: string,
  sourceLocale: string,
): string {
  switch (reason) {
    case 'kept_reviewed':
      return `${locale} — kept, existing translation is reviewed`;
    case 'blank_cell':
      return `${locale} — kept, the file's cell is empty`;
    case 'not_empty':
      return `${locale} — kept, existing translation is not empty`;
    case 'unknown_locale':
      return `${locale} — skipped, this project does not have that locale`;
    case 'unchanged':
      return `${locale} — unchanged, the file matches what is stored`;
    case 'invalid_key_name':
      return `Skipped, "${keyName}" is not a valid key name: lowercase letters, digits, dots and underscores, with no leading, trailing or doubled separator`;
    case 'new_key_blank_source':
      return `Skipped, a new key needs a ${sourceLocale} source string`;
  }
}

/** The state accumulated for one key as the file's rows are read in order. */
interface KeyDraft {
  keyName: string;
  keyId?: string;
  isNew: boolean;
  state: KeyState;
  storedDescription: string;
  description?: string;
  outdatedLocales: Set<string>;
  sourceChanged: boolean;
  touched: boolean;
}

/**
 * The whole preview, in one pass over the file.
 *
 * The mapping is assumed to have passed {@link validateMapping}: with no key
 * column there is nothing to import against, and this returns an empty plan
 * rather than inventing key names.
 *
 * Two ordering decisions worth stating. A row's SOURCE cell is applied first,
 * whatever column the file puts it in, and the source text a placeholder check
 * compares against is likewise resolved before any cell — the file's source
 * cell if it has one, otherwise what the project stores. A source edit
 * invalidates the targets it renders (rule 3), so a row that carries both must
 * settle its source before its targets; applying them in column order instead
 * would let the file's own source outdate the translations the same row
 * supplies, and which of the two won would depend on nothing but the order the
 * translator happened to save the columns in. And a key that appears on several
 * rows keeps one accumulating state, so the second row sees the first row's
 * writes.
 */
export function buildImportPlan(input: BuildImportPlanInput): ImportPlan {
  const { rows, mapping, project, existingKeys, conflictRule, importedStatus, statuses } = input;
  const sourceLocale = project.sourceLocale;

  const keyIndex = mapping.find((entry) => entry.target.kind === 'key')?.index;
  const descriptionIndex = mapping.find((entry) => entry.target.kind === 'description')?.index;
  const localeColumns = localeColumnsOf(mapping);
  const sourceColumn = localeColumns.find((column) => column.target.locale === sourceLocale);
  const orderedColumns =
    sourceColumn === undefined
      ? localeColumns
      : [sourceColumn, ...localeColumns.filter((column) => column !== sourceColumn)];

  const results: ImportRowResult[] = [];
  const drafts = new Map<string, KeyDraft>();

  const emptyPlan = (): ImportPlan =>
    finishPlan(results, drafts, localeColumns, project, sourceLocale, 0);

  if (keyIndex === undefined || localeColumns.length === 0) return emptyPlan();

  const existingByName = new Map(existingKeys.map((key) => [key.name, key] as const));

  let mappedCellCount = 0;

  for (let index = 1; index < rows.length; index += 1) {
    const row = rows[index] ?? [];
    if (isSpacerRow(row, keyIndex, descriptionIndex, localeColumns)) continue;

    const rowNumber = index + 1;
    mappedCellCount += localeColumns.length;

    const keyName = cellAt(row, keyIndex).trim();

    const skipWholeRow = (reason: ImportRowSkipReason): void => {
      const message = skipMessageFor(reason, '', keyName, sourceLocale);
      for (const column of orderedColumns) {
        results.push({
          rowNumber,
          type: 'skipped',
          keyName,
          locale: column.target.locale,
          value: cellAt(row, column.index),
          skipReason: reason,
          skipMessage: message,
          warning: message,
        });
      }
    };

    // A key name the project's grammar rejects cannot be created or matched.
    if (!isValidKeyName(keyName)) {
      skipWholeRow('invalid_key_name');
      continue;
    }

    let draft = drafts.get(keyName);
    if (draft === undefined) {
      const existing = existingByName.get(keyName);
      if (existing === undefined) {
        // Rule 4: a new key needs a source string, and only the file can supply it.
        if (!canImportNewKey(cellAt(row, sourceColumn?.index))) {
          skipWholeRow('new_key_blank_source');
          continue;
        }
        draft = {
          keyName,
          isNew: true,
          // Created empty on purpose: the source cell is then applied through
          // `applyImport` like every other cell, so one code path decides it.
          state: createKeyState({ sourceLocale, locales: project.locales, sourceText: '' }),
          storedDescription: '',
          outdatedLocales: new Set<string>(),
          sourceChanged: false,
          touched: false,
        };
      } else {
        draft = {
          keyName,
          keyId: existing.id,
          isNew: false,
          state: { translations: { ...existing.translations }, status: { ...existing.status } },
          storedDescription: existing.description,
          outdatedLocales: new Set<string>(),
          sourceChanged: false,
          touched: false,
        };
      }
      drafts.set(keyName, draft);
    }

    if (descriptionIndex !== undefined) {
      const description = cellAt(row, descriptionIndex).trim();
      // Rule 2 again: a blank description cell is "no value", not "delete".
      if (description !== '' && description !== draft.storedDescription) {
        draft.description = description;
      }
    }

    const fileSource = cellAt(row, sourceColumn?.index);
    const effectiveSource = isBlank(fileSource)
      ? (draft.state.translations[sourceLocale] ?? '')
      : fileSource;

    // Taken before this row writes anything, because the source cell is applied
    // first and rewrites the very statuses the question is about. A key spread
    // over several rows gets one snapshot per row, so only the row that made
    // the source edit can attribute an overwrite to it.
    const statusBeforeRow = { ...draft.state.status };
    let rowChangedSource = false;

    for (const column of orderedColumns) {
      const locale = column.target.locale;
      const value = cellAt(row, column.index);
      const before = draft.state.translations[locale] ?? '';
      const fileStatus = statuses?.[index]?.[column.index];

      const outcome = applyImport(draft.state, {
        locale,
        text: value,
        importedStatus,
        conflictRule,
        sourceLocale,
        ...(fileStatus === undefined ? {} : { fileStatus }),
      });

      if (!outcome.written) {
        const reason: ImportRowSkipReason = outcome.skipReason ?? 'unchanged';
        results.push({
          rowNumber,
          type: 'skipped',
          keyName,
          locale,
          value,
          skipReason: reason,
          skipMessage: skipMessageFor(reason, locale, keyName, sourceLocale),
        });
        continue;
      }

      draft.state = outcome.state;
      draft.touched = true;
      for (const outdated of outcome.outdatedLocales) draft.outdatedLocales.add(outdated);
      // A target this file goes on to supply is not left stale by the source
      // edit that preceded it, so it is neither reported as outdated nor
      // queued for re-translation. The source cell is applied first, so by the
      // time a target writes, whatever invalidated it is already recorded.
      if (locale !== sourceLocale) draft.outdatedLocales.delete(locale);
      // Rule 3: only an EXISTING key's source string can be a "changed source".
      // A new key's source is an addition, and its targets are empty holes
      // machine translation fills anyway.
      if (locale === sourceLocale && !draft.isNew) {
        draft.sourceChanged = true;
        rowChangedSource = true;
      }

      const result: ImportRowResult = {
        rowNumber,
        type: isBlank(before) ? 'added' : 'changed',
        keyName,
        locale,
        value,
      };

      // The A2 case, named: this row's source edit outdated a reviewed
      // translation and this row then wrote over it. `Keep reviewed` protects
      // `reviewed`, and by the time the cell was read it no longer was one.
      if (locale !== sourceLocale && rowChangedSource && statusBeforeRow[locale] === 'reviewed') {
        result.overwrittenBySameRowSource = true;
      }

      // Both checks are warnings that still import, and a cell can fail both, so the sentences
      // are collected rather than assigned — the placeholder one first, because it is the one
      // the artboard shows and the one a reader of this lane already knows.
      const warnings: string[] = [];
      if (locale !== sourceLocale && !placeholdersMatch(effectiveSource, value)) {
        warnings.push(placeholderWarning(effectiveSource, value));
        result.placeholderMismatch = true;
      }
      // The `#` rule (2026-09-11), through the SAME function the machine-translation gate
      // rejects on and the drawer warns on: `categoriesMissingNumber` in `@locapush/shared`. An
      // import is a human lane and this is a warning here, exactly like a placeholder mismatch;
      // what must not differ between the lanes is which strings are FOUND, and one
      // implementation is what guarantees that.
      //
      // The source-locale guard is parity with the placeholder check above, and it is DEAD
      // EITHER WAY: the source cell is its own yardstick — `effectiveSource` is that cell's own
      // text whenever the file supplies one, and a blank source cell is skipped before this
      // point — so neither check can fire on it. Measured, not assumed: removing this guard
      // changes no test in any suite, which is why there is no test here claiming it does.
      const missingNumber =
        locale === sourceLocale ? [] : categoriesMissingNumber(locale, effectiveSource, value);
      if (missingNumber.length > 0) {
        warnings.push(numberWarning(effectiveSource, missingNumber));
        result.numberMismatch = true;
      }
      // Apostrophe quoting, through the SAME `brokenIcuQuoting` the machine gate and the plural
      // editor use. Not guarded by `locale !== sourceLocale`: an English source string can carry
      // a broken apostrophe just as easily, and it would throw in EVERY locale that falls back
      // to it, which is the worst version of this bug rather than an exempt one.
      if (brokenIcuQuoting(value)) {
        warnings.push(quotingWarning());
        result.icuQuotingBroken = true;
      }
      if (warnings.length > 0) result.warning = warnings.join(' ');

      results.push(result);
    }
  }

  return finishPlan(results, drafts, localeColumns, project, sourceLocale, mappedCellCount);
}

function finishPlan(
  results: ImportRowResult[],
  drafts: Map<string, KeyDraft>,
  localeColumns: readonly LocaleColumn[],
  project: ImportProject,
  sourceLocale: string,
  mappedCellCount: number,
): ImportPlan {
  const totals: ImportTotals = {
    added: 0,
    changed: 0,
    skipped: 0,
    placeholderWarnings: 0,
    numberWarnings: 0,
    icuQuotingWarnings: 0,
    warnings: 0,
    overwrittenBySameRowSource: 0,
  };

  // Locale order: the source first, then the other mapped locales as the file
  // presents them — which is the artboard's `en · tr · ar`.
  const localeOrder: string[] = [];
  for (const column of localeColumns) {
    const locale = column.target.locale;
    if (!localeOrder.includes(locale)) localeOrder.push(locale);
  }
  localeOrder.sort((a, b) => Number(b === sourceLocale) - Number(a === sourceLocale));

  const perLocale = new Map<
    string,
    { added: number; changed: number; skipped: number; kept: number }
  >();
  for (const locale of localeOrder) {
    perLocale.set(locale, { added: 0, changed: 0, skipped: 0, kept: 0 });
  }

  for (const result of results) {
    totals[result.type] += 1;
    if (result.warning !== undefined) totals.warnings += 1;
    if (result.placeholderMismatch === true) totals.placeholderWarnings += 1;
    if (result.numberMismatch === true) totals.numberWarnings += 1;
    if (result.icuQuotingBroken === true) totals.icuQuotingWarnings += 1;
    if (result.overwrittenBySameRowSource === true) totals.overwrittenBySameRowSource += 1;

    let bucket = perLocale.get(result.locale);
    if (bucket === undefined) {
      bucket = { added: 0, changed: 0, skipped: 0, kept: 0 };
      perLocale.set(result.locale, bucket);
      localeOrder.push(result.locale);
    }
    bucket[result.type] += 1;
    if (result.skipReason === 'kept_reviewed') bucket.kept += 1;
  }

  const locales: ImportLocaleSummary[] = localeOrder.map((locale) => {
    const bucket = perLocale.get(locale) ?? { added: 0, changed: 0, skipped: 0, kept: 0 };
    const info = resolveLocale(locale);
    return {
      locale,
      localeName: info === undefined ? locale : info.englishName,
      isSource: locale === sourceLocale,
      added: bucket.added,
      changed: bucket.changed,
      skipped: bucket.skipped,
      skipNote: bucket.kept === 0 ? '' : `${bucket.kept} kept (reviewed)`,
    };
  });

  const writes: ImportKeyWrite[] = [];
  const outdatedAcross = new Set<string>();
  let changedSourceKeys = 0;
  let outdatedCells = 0;

  for (const draft of drafts.values()) {
    for (const locale of draft.outdatedLocales) outdatedAcross.add(locale);
    outdatedCells += draft.outdatedLocales.size;
    if (draft.sourceChanged) changedSourceKeys += 1;
    // A key every rule refused wrote nothing, so it is not a write.
    if (!draft.touched && draft.description === undefined) continue;
    const write: ImportKeyWrite = {
      keyName: draft.keyName,
      isNew: draft.isNew,
      namespace: namespaceOf(draft.keyName),
      state: draft.state,
      outdatedLocales: [...draft.outdatedLocales],
      sourceChanged: draft.sourceChanged,
    };
    if (draft.keyId !== undefined) write.keyId = draft.keyId;
    if (draft.description !== undefined) write.description = draft.description;
    writes.push(write);
  }

  return {
    totals,
    locales,
    rows: results,
    writes,
    sourceChange: {
      changedKeys: changedSourceKeys,
      outdatedLocales: [...outdatedAcross],
      outdatedCells,
      retranslateLocaleCount: changedSourceKeys === 0 ? 0 : project.locales.length,
    },
    mappedCellCount,
    newKeyCount: writes.filter((write) => write.isNew).length,
  };
}
