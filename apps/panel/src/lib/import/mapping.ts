/**
 * The column-mapping model behind artboard `2e`'s "1 · Map columns" table.
 *
 * A grid may hold many locales at once — the artboard's file has `Key`,
 * `Notes`, `English`, `Turkish`, `Arabic` and `Context` — so a mapping is one
 * entry per column, not one locale per file. The panel proposes a mapping, a
 * human overrides any row of it, and `validateMapping` says what still stands
 * in the way of importing.
 *
 * The badges are the artboard's, and they are not a synonym for "guessed":
 * `auto` marks the structural columns the panel recognised by name (Key,
 * Description), `mapped` marks a locale column, and `ignored` marks a column
 * that will not be read. Anything the panel does not recognise is `ignore`
 * until a human says otherwise — it is never mapped on a hunch.
 */

import { LOCALES, resolveLocale, type ProjectDoc } from '@locapush/shared';
import type { SheetGrid } from '@/lib/spreadsheet';

/** The only part of a project a mapping needs. */
// `mtProviderChain` rides along because committing an import PLANS machine
// translation (`planMachineTranslation`), and that plan has to know which
// engines the cells would be offered to in order to say which of them cannot be
// routed. It is optional on `ProjectDoc` and stays optional here.
export type ImportProject = Pick<ProjectDoc, 'sourceLocale' | 'locales' | 'mtProviderChain'>;

export type MappingTarget =
  | { kind: 'key' }
  | { kind: 'description' }
  | { kind: 'locale'; locale: string }
  | { kind: 'ignore' };

export type MappingBadge = 'auto' | 'mapped' | 'ignored';

export interface MappingEntry {
  /**
   * The column's position in the grid.
   *
   * The artboard's table shows only the header, but two columns may carry the
   * same header text and the diff has to read cells by position, so the index
   * travels with the entry rather than being recovered from the array later.
   */
  index: number;
  header: string;
  sampleValue: string;
  target: MappingTarget;
  badge: MappingBadge;
}

/** One entry of the "Maps to" dropdown. */
export interface MappingOption {
  target: MappingTarget;
  label: string;
}

/** Why a mapping cannot be imported yet. */
export type MappingProblemCode =
  'no_key_column' | 'no_locale_column' | 'duplicate_locale' | 'locale_not_in_project';

export interface MappingProblem {
  code: MappingProblemCode;
  message: string;
  /** Column indices the problem is about, for highlighting the table rows. */
  columns: number[];
  locale?: string;
}

/** Header texts that mean "this column holds the key name". */
const KEY_HEADERS: readonly string[] = [
  'key',
  'keys',
  'key name',
  'keyname',
  'key_name',
  'id',
  'identifier',
  'string key',
  'term',
];

/**
 * Header texts that mean "this column holds the description".
 *
 * `context` is deliberately absent: the artboard maps a `Context` column to
 * _Ignore column_, because in the file it came from that column held a
 * screenshot file name, not a description.
 */
const DESCRIPTION_HEADERS: readonly string[] = [
  'description',
  'descriptions',
  'desc',
  'notes',
  'note',
  'comment',
  'comments',
];

const BY_ENGLISH_NAME = new Map(
  LOCALES.map((info) => [info.englishName.toLowerCase(), info] as const),
);

function normalise(header: string): string {
  return header.trim().toLowerCase();
}

/**
 * A locale code, or a locale's English name as a spreadsheet column is usually
 * titled — the artboard's file says `English`, `Turkish`, `Arabic`.
 *
 * A locale that is not in the project still resolves here. Silently ignoring a
 * `de` column in a project without German would import nothing and explain
 * nothing; `validateMapping` reports it instead.
 *
 * THE CODE LOOKUP IS `resolveLocale`, NOT `findLocale`, since 2026-09-14.
 * `findLocale` is registry membership alone, and the registry holds exactly one
 * country-level region (`pt-BR`), so a column headed `es-MX` fell through to
 * `ignore` — and `ignore` is the one outcome `validateMapping` cannot report,
 * because by then the column carries no locale to complain about. A project
 * that had deliberately added `es-MX` in Settings still had its `es-MX` column
 * dropped without a word.
 *
 * NO PROJECT PARAMETER, considered and refused. The obvious fix was to also
 * match a header against the project's own locales, but it would buy nothing
 * measurable: every path that puts a code into `ProjectDoc.locales` — the
 * search picker, the typed-variant row in `LocaleSearch`, `parseLocalePaste` —
 * admits only what `resolveLocale` admits, so the two sets already coincide.
 * What it would cost is this function's promise above, and
 * {@link proposeMapping}'s matching one: a proposal reads headers against the
 * registry, never against the project, which is what lets `validateMapping`
 * report the mismatch instead of the mapping hiding it.
 *
 * The English-name lookup stays registry-only on purpose. `BY_ENGLISH_NAME` is
 * built from `LOCALES`, and a synthesised name like `Mexican Spanish` comes
 * from the runtime's ICU rather than from this codebase — matching a column
 * header against it would make the mapping depend on a browser's ICU version.
 * A header written as a regional variant's name is the case this does not
 * cover; the code spelling is.
 */
export function localeForHeader(header: string): string | undefined {
  const cell = header.trim();
  if (cell === '') return undefined;
  const byCode = resolveLocale(cell);
  if (byCode !== undefined) return byCode.code;
  return BY_ENGLISH_NAME.get(cell.toLowerCase())?.code;
}

/** The artboard's "Maps to" text: `Key`, `Description`, `en — source`, `tr — Turkish`. */
export function mappingLabel(target: MappingTarget, project: ImportProject): string {
  switch (target.kind) {
    case 'key':
      return 'Key';
    case 'description':
      return 'Description';
    case 'locale': {
      if (target.locale === project.sourceLocale) return `${target.locale} — source`;
      // `resolveLocale`, to match {@link localeForHeader}: a column the proposal
      // can now map to `es-MX` would otherwise be labelled with a bare `es-MX`
      // in the same dropdown that spells every other locale out.
      const info = resolveLocale(target.locale);
      return info === undefined ? target.locale : `${target.locale} — ${info.englishName}`;
    }
    case 'ignore':
      return 'Ignore column';
  }
}

/** Every choice the dropdown offers, in the artboard's order. */
export function mappingOptions(project: ImportProject): MappingOption[] {
  const targets: MappingTarget[] = [
    { kind: 'key' },
    { kind: 'description' },
    { kind: 'locale', locale: project.sourceLocale },
    ...project.locales
      .filter((locale) => locale !== project.sourceLocale)
      .map((locale): MappingTarget => ({ kind: 'locale', locale })),
    { kind: 'ignore' },
  ];
  return targets.map((target) => ({ target, label: mappingLabel(target, project) }));
}

/**
 * The badge a target earns, and the only place the rule is written.
 *
 * Exported because the screen recomputes it after a human re-points a column,
 * and a second copy of this switch is a second place to forget when a fourth
 * badge appears. It is a function of the TARGET alone -- nothing about the file
 * or the project -- which is what makes recomputing it safe.
 */
export function badgeFor(target: MappingTarget): MappingBadge {
  switch (target.kind) {
    case 'key':
    case 'description':
      return 'auto';
    case 'locale':
      return 'mapped';
    case 'ignore':
      return 'ignored';
  }
}

/**
 * One entry per column, in column order.
 *
 * Only the FIRST key column and the FIRST description column are claimed: a
 * file with two columns titled `Key` is a file whose second one means something
 * else, and a human is better placed to say what. `samples[i]` is the sample
 * value shown in the artboard's second column; callers with a whole grid should
 * use {@link proposeMappingForGrid}, which finds a non-empty sample per column.
 *
 * The project is deliberately NOT a parameter. A proposal reads headers against
 * the shared registry, not against the project's locale set, so a `de` column
 * in a project without German is proposed as `de` and then reported by
 * {@link validateMapping} — the alternative silently ignores the column and
 * explains nothing. Taking a project it would not consult would only suggest
 * otherwise.
 */
export function proposeMapping(
  headers: readonly string[],
  samples: readonly string[] = [],
): MappingEntry[] {
  let keyClaimed = false;
  let descriptionClaimed = false;

  return headers.map((header, index) => {
    const cell = normalise(header);
    let target: MappingTarget = { kind: 'ignore' };

    if (!keyClaimed && KEY_HEADERS.includes(cell)) {
      target = { kind: 'key' };
      keyClaimed = true;
    } else if (!descriptionClaimed && DESCRIPTION_HEADERS.includes(cell)) {
      target = { kind: 'description' };
      descriptionClaimed = true;
    } else {
      const locale = localeForHeader(header);
      if (locale !== undefined) target = { kind: 'locale', locale };
    }

    return {
      index,
      header,
      sampleValue: samples[index] ?? '',
      target,
      badge: badgeFor(target),
    };
  });
}

/** The first non-empty cell under each column, which is what a sample is for. */
export function proposeMappingForGrid(grid: SheetGrid): MappingEntry[] {
  const headers = grid.rows[0] ?? [];
  const samples = headers.map((_header, column) => {
    for (let row = 1; row < grid.rows.length; row += 1) {
      const cell = (grid.rows[row]?.[column] ?? '').trim();
      if (cell !== '') return cell;
    }
    return '';
  });
  return proposeMapping(headers, samples);
}

/**
 * The reasons an import cannot run yet.
 *
 * It takes the project as well as the entries, because one of the three
 * decided failures — a locale the project does not have — cannot be answered
 * from the entries alone; a mapping does not know which locales exist.
 *
 * "No locale column" is here alongside the three: a mapping with a key column
 * and no locale column reads no translations at all, so importing it would be a
 * no-op dressed up as a success.
 */
export function validateMapping(
  entries: readonly MappingEntry[],
  project: ImportProject,
  /**
   * The old UI says "locale"; v2 says "language" (guideline section 7, Item 4 follow-up). The
   * default keeps the old wording, so the old import screen and its tests are unchanged.
   */
  wording: 'v1' | 'v2' = 'v1',
): MappingProblem[] {
  const v2 = wording === 'v2';
  const problems: MappingProblem[] = [];

  const keyColumns = entries.filter((entry) => entry.target.kind === 'key');
  if (keyColumns.length === 0) {
    problems.push({
      code: 'no_key_column',
      message: 'No column is mapped to Key. Pick the column that holds the key names.',
      columns: [],
    });
  }

  const localeColumns = entries.filter(
    (entry): entry is MappingEntry & { target: { kind: 'locale'; locale: string } } =>
      entry.target.kind === 'locale',
  );
  if (localeColumns.length === 0) {
    problems.push({
      code: 'no_locale_column',
      message: v2
        ? 'No column is mapped to a language. Pick at least one language column to import.'
        : 'No column is mapped to a locale. Pick at least one locale column to import.',
      columns: [],
    });
  }

  const byLocale = new Map<string, MappingEntry[]>();
  for (const entry of localeColumns) {
    const existing = byLocale.get(entry.target.locale);
    if (existing === undefined) byLocale.set(entry.target.locale, [entry]);
    else existing.push(entry);
  }

  const projectLocales = new Set<string>([project.sourceLocale, ...project.locales]);

  for (const [locale, columns] of byLocale) {
    if (columns.length > 1) {
      const headers = columns.map((column) => `"${column.header}"`).join(', ');
      problems.push({
        code: 'duplicate_locale',
        message: `More than one column is mapped to ${locale}: ${headers}. Keep one and ignore the rest.`,
        columns: columns.map((column) => column.index),
        locale,
      });
    }
    if (!projectLocales.has(locale)) {
      problems.push({
        code: 'locale_not_in_project',
        message: v2
          ? `${locale} is not one of this project's languages. Add it in Settings, or ignore the column.`
          : `${locale} is not one of this project's locales. Add it in Settings, or ignore the column.`,
        columns: columns.map((column) => column.index),
        locale,
      });
    }
  }

  return problems;
}
