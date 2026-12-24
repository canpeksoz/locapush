/**
 * What the preview counts, what it names, and what it hands the commit lane.
 *
 * The centrepiece is the invariant: every mapped cell of the file lands in
 * exactly one of added / changed / skipped, and the denominator two different
 * functions compute — `buildImportPlan`'s own `mappedCellCount` and
 * `countMappedCells` — is the same number. Two functions counting the same
 * thing separately is exactly the pair that drifts.
 */

import type { ImportConflictRule, ImportedStatus } from '@locapush/shared';
import { describe, expect, it } from 'vitest';
import {
  buildImportPlan,
  countMappedCells,
  type ExistingKey,
  type ImportKeyWrite,
  type ImportPlan,
} from '@/lib/import/diff';
import { proposeMapping, validateMapping, type ImportProject } from '@/lib/import/mapping';
import { EXISTING_KEYS, PROJECT } from './fixtures';

interface PlanOptions {
  conflictRule?: ImportConflictRule;
  importedStatus?: ImportedStatus;
  existingKeys?: readonly ExistingKey[];
  project?: ImportProject;
}

/** The artboard's decided defaults (report B3) unless a case says otherwise. */
function planFor(grid: readonly (readonly string[])[], options: PlanOptions = {}): ImportPlan {
  return buildImportPlan({
    rows: grid,
    mapping: proposeMapping(grid[0] ?? []),
    project: options.project ?? PROJECT,
    existingKeys: options.existingKeys ?? EXISTING_KEYS,
    conflictRule: options.conflictRule ?? 'keep_reviewed',
    importedStatus: options.importedStatus ?? 'reviewed',
  });
}

function writeOf(plan: ImportPlan, keyName: string): ImportKeyWrite {
  const found = plan.writes.find((write) => write.keyName === keyName);
  if (found === undefined) {
    throw new Error(`no write for ${keyName}`);
  }
  return found;
}

/**
 * Files that exercise different shapes of the same arithmetic.
 *
 * Each one is a whole file, headers included, so the invariant is measured on
 * the thing the importer is actually handed.
 */
const FILES: Record<string, string[][]> = {
  'a plain file, one row per key': [
    ['Key', 'Notes', 'English', 'Turkish', 'Arabic'],
    ['app.home.title', 'Home screen large title', 'Today, revised', 'Bugün v2', ''],
    ['app.paywall.cta', '', '', 'Hemen başla', 'ابدأ الآن'],
    ['app.home.subtitle', 'New line under the title', 'Keep it up', 'Devam et', ''],
  ],
  'a file with spacer rows between its sections': [
    ['Key', 'English', 'Turkish'],
    ['app.home.title', '', 'Bugün v2'],
    ['', '', ''],
    ['app.stats.completion_rate', '', '%{rate} tamamlandı'],
    ['', '', ''],
    ['', '', ''],
    ['app.paywall.cta', 'Start your free trial', ''],
  ],
  'a file with a key name the project rejects': [
    ['Key', 'English', 'Turkish', 'Arabic'],
    ['App.Home.Title', 'Today', 'Bugün', 'اليوم'],
    ['app.home.greeting', 'Hello, {user}', 'Merhaba, {name}', ''],
    ['app..broken', 'Today', 'Bugün', 'اليوم'],
  ],
  'a file of new keys, half of them missing their source': [
    ['Key', 'English', 'Turkish'],
    ['app.home.subtitle', '', 'Devam et'],
    ['app.home.footer', 'All done', 'Tamamlandı'],
    ['app.home.left', '{count} left', 'Kalan: {sayi}'],
  ],
  'a file every rule refuses': [
    ['Key', 'English', 'Turkish', 'Arabic'],
    ['app.paywall.cta', '', 'Hemen başla', 'ابدأ الآن'],
    ['app.home.title', '', '', ''],
  ],
  'the same key on several rows': [
    ['Key', 'English', 'Arabic'],
    ['app.stats.completion_rate', '', 'إكمال %{rate}'],
    ['app.stats.completion_rate', '', 'نسبة الإكمال {rate}%'],
    ['app.stats.completion_rate', '{rate}% done', ''],
  ],
};

describe('the plan accounts for every mapped cell', () => {
  for (const [name, grid] of Object.entries(FILES)) {
    it(`adds up over ${name}`, () => {
      const mapping = proposeMapping(grid[0] ?? []);
      // The invariant is only claimed for a mapping the panel would import.
      expect(validateMapping(mapping, PROJECT)).toEqual([]);

      for (const conflictRule of ['keep_reviewed', 'file_wins', 'fill_empty_only'] as const) {
        const plan = planFor(grid, { conflictRule });
        const { added, changed, skipped } = plan.totals;

        // Not vacuous: these files all have cells to account for.
        expect(plan.mappedCellCount).toBeGreaterThan(0);
        expect(added + changed + skipped).toBe(plan.mappedCellCount);
        expect(plan.rows).toHaveLength(plan.mappedCellCount);
        expect(countMappedCells(grid, mapping)).toBe(plan.mappedCellCount);
      }
    });
  }

  it('counts translation cells, not columns and not spacer rows', () => {
    const grid = [
      ['Key', 'Notes', 'English', 'Turkish', 'Context'],
      ['app.home.title', 'a note', 'Today', 'Bugün', 'shot.png'],
      ['', '', '', '', ''],
      ['app.paywall.cta', '', 'Start', 'Başla', ''],
    ];

    // Two rows of two locale columns. The key, description and ignored columns
    // are not translation cells, and the spacer row is not a row.
    expect(countMappedCells(grid, proposeMapping(grid[0] ?? []))).toBe(4);
  });

  it('splits the per-locale table on the same total', () => {
    const plan = planFor(FILES['a plain file, one row per key'] ?? []);
    const summed = plan.locales.reduce(
      (running, locale) => ({
        added: running.added + locale.added,
        changed: running.changed + locale.changed,
        skipped: running.skipped + locale.skipped,
      }),
      { added: 0, changed: 0, skipped: 0 },
    );

    expect(summed).toEqual({
      added: plan.totals.added,
      changed: plan.totals.changed,
      skipped: plan.totals.skipped,
    });
  });
});

describe('the locale table', () => {
  it('puts the source first however the file ordered its columns', () => {
    const plan = planFor([
      ['Key', 'Turkish', 'Arabic', 'English'],
      ['app.home.title', 'Bugün v2', 'اليوم ٢', 'Today, revised'],
    ]);

    expect(plan.locales.map((locale) => locale.locale)).toEqual(['en', 'tr', 'ar']);
    expect(plan.locales.map((locale) => locale.localeName)).toEqual([
      'English',
      'Turkish',
      'Arabic',
    ]);
    expect(plan.locales.map((locale) => locale.isSource)).toEqual([true, false, false]);
  });

  it('lists only the locales the file maps', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.home.title', '', 'Bugün v2'],
    ]);

    expect(plan.locales.map((locale) => locale.locale)).toEqual(['en', 'tr']);
  });
});

describe('the sentence under the Import button', () => {
  it('counts an existing key whose source the file changes', () => {
    const plan = planFor(
      [
        ['Key', 'English', 'Turkish', 'Arabic'],
        ['app.stats.completion_rate', 'Completion {rate}%', '', ''],
      ],
      { conflictRule: 'file_wins' },
    );

    expect(plan.sourceChange.changedKeys).toBe(1);
    // Turkish held a machine translation and goes stale; Arabic was a hole and
    // a hole cannot go stale.
    expect(plan.sourceChange.outdatedLocales).toEqual(['tr']);
  });

  it('does not count a new key, whose source is an addition', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.home.subtitle', 'Keep it up', 'Devam et'],
      ['app.home.footer', 'All done', ''],
    ]);

    expect(plan.newKeyCount).toBe(2);
    expect(plan.sourceChange).toEqual({
      changedKeys: 0,
      outdatedLocales: [],
      outdatedCells: 0,
      retranslateLocaleCount: 0,
    });
  });

  it("re-translates the project's whole target set, not the file's columns", () => {
    // The file carries English only; the project still has to re-translate
    // every target of the key whose source moved.
    const plan = planFor(
      [
        ['Key', 'English'],
        ['app.home.title', 'Today, revised'],
      ],
      { conflictRule: 'file_wins' },
    );

    expect(plan.locales).toHaveLength(1);
    expect(plan.sourceChange.retranslateLocaleCount).toBe(PROJECT.locales.length);
    expect(plan.sourceChange.retranslateLocaleCount).toBe(2);
  });

  it('is zero when no source string moved', () => {
    const plan = planFor(
      [
        ['Key', 'English', 'Turkish'],
        ['app.home.title', 'Today', 'Bugün v2'],
      ],
      { conflictRule: 'file_wins' },
    );

    // The English cell repeats what is stored, so nothing was re-translated —
    // even though the row did write.
    expect(plan.totals.changed).toBeGreaterThan(0);
    expect(plan.sourceChange.retranslateLocaleCount).toBe(0);
  });
});

describe('the writes the commit lane will make', () => {
  it('makes none for a key every rule refused', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish', 'Arabic'],
      ['app.paywall.cta', '', 'Hemen başla', 'ابدأ الآن'],
    ]);

    expect(plan.totals.skipped).toBe(3);
    expect(plan.writes).toEqual([]);
  });

  it('carries the stored document id for an existing key', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.home.greeting', '', 'Merhaba, {name}'],
    ]);

    const write = writeOf(plan, 'app.home.greeting');
    expect(write.isNew).toBe(false);
    expect(write.keyId).toBe('app_home_greeting');
    expect(write.namespace).toBe('app');
  });

  it('carries no document id for a new key, because there is none yet', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.home.subtitle', 'Keep it up', 'Devam et'],
    ]);

    const write = writeOf(plan, 'app.home.subtitle');
    expect(write.isNew).toBe(true);
    expect('keyId' in write).toBe(false);
    // Created through the shared rules: every project target gets an explicit
    // hole, so Arabic is a recorded state and not a missing field.
    expect(write.state.translations).toEqual({ en: 'Keep it up', tr: 'Devam et', ar: '' });
    expect(write.state.status).toEqual({ en: 'source', tr: 'reviewed', ar: 'empty' });
  });

  it('takes the namespace from the key name, including a key that has none', () => {
    const plan = planFor([
      ['Key', 'English'],
      ['app.paywall.cta', 'Start your free trial'],
      ['welcome', 'Welcome'],
    ]);

    expect(writeOf(plan, 'app.paywall.cta').namespace).toBe('app');
    expect(writeOf(plan, 'welcome').namespace).toBe('welcome');
  });

  it('records the imported status the importer claimed', () => {
    const plan = planFor(
      [
        ['Key', 'English', 'Turkish'],
        ['app.stats.completion_rate', '', 'Tamamlama %{rate}'],
      ],
      { importedStatus: 'machine' },
    );

    expect(writeOf(plan, 'app.stats.completion_rate').state.status.tr).toBe('machine');
  });

  describe('the description', () => {
    it('is present only when the file supplies a new one', () => {
      const plan = planFor([
        ['Key', 'Notes', 'English', 'Turkish'],
        ['app.home.title', 'Headline of the home screen', '', 'Bugün v2'],
        ['app.home.greeting', '', '', 'Merhaba, {name}'],
        ['app.stats.completion_rate', 'Stats card label', '', 'Tamamlama %{rate}'],
      ]);

      expect(writeOf(plan, 'app.home.title').description).toBe('Headline of the home screen');
      // A blank cell is "no value" here too: it must never clear a stored
      // description.
      expect('description' in writeOf(plan, 'app.home.greeting')).toBe(false);
      // Identical to what is stored, so there is nothing to write.
      expect('description' in writeOf(plan, 'app.stats.completion_rate')).toBe(false);
    });

    it('is written even when every translation on the row was refused', () => {
      // Keep reviewed refuses both targets, so nothing about the translations
      // changes — but the description the translator supplied is still new, and
      // the key is still written.
      const plan = planFor([
        ['Key', 'Notes', 'English', 'Turkish', 'Arabic'],
        ['app.paywall.cta', 'The only paid conversion point', '', 'Hemen başla', 'ابدأ الآن'],
      ]);

      expect(plan.totals).toMatchObject({ added: 0, changed: 0, skipped: 3 });
      const write = writeOf(plan, 'app.paywall.cta');
      expect(write.description).toBe('The only paid conversion point');
      expect(write.state.translations.tr).toBe('Ücretsiz denemeyi başlat');
    });
  });
});

describe('a mapping that cannot import', () => {
  it('invents no key names when no column is mapped to Key', () => {
    const grid = [
      ['Name', 'English', 'Turkish'],
      ['app.home.title', 'Today', 'Bugün'],
    ];
    const mapping = proposeMapping(grid[0] ?? []);
    // The panel blocks this before the preview; the plan refuses it too rather
    // than reading key names out of whichever column came first.
    expect(validateMapping(mapping, PROJECT).map((problem) => problem.code)).toEqual([
      'no_key_column',
    ]);

    const plan = planFor(grid);
    expect(plan.rows).toEqual([]);
    expect(plan.writes).toEqual([]);
    expect(plan.mappedCellCount).toBe(0);
    expect(plan.totals).toEqual({
      added: 0,
      changed: 0,
      skipped: 0,
      placeholderWarnings: 0,
      numberWarnings: 0,
      icuQuotingWarnings: 0,
      warnings: 0,
      overwrittenBySameRowSource: 0,
    });
  });

  it('reads nothing when no column is mapped to a locale', () => {
    const grid = [
      ['Key', 'Notes'],
      ['app.home.title', 'Home screen large title'],
    ];
    const mapping = proposeMapping(grid[0] ?? []);
    expect(validateMapping(mapping, PROJECT).map((problem) => problem.code)).toEqual([
      'no_locale_column',
    ]);

    const plan = planFor(grid);
    expect(plan.rows).toEqual([]);
    expect(plan.writes).toEqual([]);
    expect(plan.locales).toEqual([]);
    expect(plan.mappedCellCount).toBe(0);
    expect(countMappedCells(grid, mapping)).toBe(0);
  });

  it('reads a file with no data rows as an empty plan', () => {
    const plan = planFor([['Key', 'English', 'Turkish']]);

    expect(plan.rows).toEqual([]);
    expect(plan.mappedCellCount).toBe(0);
    expect(plan.sourceChange.retranslateLocaleCount).toBe(0);
  });
});
