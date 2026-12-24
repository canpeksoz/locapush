/**
 * The four decided import rules, cell by cell, plus the wording the preview
 * shows for each.
 *
 * Every input here is written as a translator's file — a header row that
 * `proposeMapping` reads, then data rows — rather than a hand-built mapping.
 * The rules are only interesting where a file and the project disagree, and a
 * mapping assembled by hand hides which column the disagreement was in.
 */

import type { ImportConflictRule, ImportedStatus } from '@locapush/shared';
import { describe, expect, it } from 'vitest';
import {
  buildImportPlan,
  type ExistingKey,
  type ImportKeyWrite,
  type ImportPlan,
  type ImportRowResult,
} from '@/lib/import/diff';
import { proposeMapping, type ImportProject } from '@/lib/import/mapping';
import { EXISTING_KEYS, PROJECT, existingKey } from './fixtures';

interface PlanOptions {
  conflictRule?: ImportConflictRule;
  importedStatus?: ImportedStatus;
  existingKeys?: readonly ExistingKey[];
  project?: ImportProject;
}

/**
 * A plan from a literal grid.
 *
 * The defaults are the artboard's decided defaults (report B3): conflict rule
 * `Keep reviewed`, imported status `Reviewed`. A test that cares about a
 * different rule says so, which is also how the file reads as a list of the
 * cases a reviewer has to check.
 */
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

/** Throws rather than returning undefined, so a missing cell fails as a missing cell. */
function cellOf(plan: ImportPlan, rowNumber: number, locale: string): ImportRowResult {
  const found = plan.rows.find((row) => row.rowNumber === rowNumber && row.locale === locale);
  if (found === undefined) {
    throw new Error(`no ${locale} cell on row ${rowNumber}`);
  }
  return found;
}

function writeOf(plan: ImportPlan, keyName: string): ImportKeyWrite {
  const found = plan.writes.find((write) => write.keyName === keyName);
  if (found === undefined) {
    throw new Error(`no write for ${keyName}`);
  }
  return found;
}

describe('rule 1 — the conflict rule applies to the source locale like a target', () => {
  it('refuses a source cell under fill_empty_only, because the stored source is not blank', () => {
    const plan = planFor(
      [
        ['Key', 'English', 'Turkish'],
        ['app.home.title', 'Today, revised', ''],
      ],
      { conflictRule: 'fill_empty_only' },
    );

    const source = cellOf(plan, 2, 'en');
    expect(source.type).toBe('skipped');
    expect(source.skipReason).toBe('not_empty');
    expect(source.skipMessage).toBe('en — kept, existing translation is not empty');
    expect(plan.writes).toEqual([]);
  });

  it('writes a new key\'s source under fill_empty_only, because "empty" is the stored text', () => {
    // The source locale has no `empty` status — its status is always `source` —
    // so the rule can only be read off the text, and a new key's is blank.
    const plan = planFor(
      [
        ['Key', 'English', 'Turkish'],
        ['app.home.subtitle', 'Keep it up', ''],
      ],
      { conflictRule: 'fill_empty_only' },
    );

    expect(cellOf(plan, 2, 'en').type).toBe('added');
    expect(writeOf(plan, 'app.home.subtitle').state.translations.en).toBe('Keep it up');
  });

  it('writes the source under keep_reviewed, because a source is never reviewed', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.paywall.cta', 'Start your free trial', ''],
      ['app.home.title', '', 'Bugün v2'],
    ]);

    expect(cellOf(plan, 2, 'en').type).toBe('changed');
    // The second row proves the rule really was keep_reviewed: its Turkish is
    // reviewed, its source is untouched, and it is kept.
    expect(cellOf(plan, 3, 'tr').skipReason).toBe('kept_reviewed');
  });

  it('stops keeping a reviewed target once the same row invalidates it', () => {
    // Not a hole in keep_reviewed but a consequence of rule 3 running first: a
    // reviewed translation of a source string that just changed is `outdated`
    // by the time its cell is read, and `outdated` is not reviewed work to
    // keep. The file's Turkish is the newer of the two, so it wins.
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.paywall.cta', 'Start your free trial', 'Ücretsiz denemeye başla'],
    ]);

    const turkish = cellOf(plan, 2, 'tr');
    expect(turkish.type).toBe('changed');
    expect(turkish.skipReason).toBeUndefined();
    const write = writeOf(plan, 'app.paywall.cta');
    expect(write.state.translations.tr).toBe('Ücretsiz denemeye başla');
    expect(write.state.status.tr).toBe('reviewed');
    // Arabic is reviewed too, and the file says nothing about it, so it is the
    // one left stale.
    expect(write.outdatedLocales).toEqual(['ar']);
    // One key, one target left stale — the number the screen's "N translations
    // will be marked outdated" prints.
    expect(plan.sourceChange.outdatedCells).toBe(1);
  });

  /**
   * The product owner kept that behaviour on 2026-09-10 and asked for the
   * surprise to happen in the PREVIEW instead of at commit time, so the plan
   * has to name the case rather than fold it into `changed`.
   *
   * These three tests exist to prove it is not `changed` under another name:
   * the first has both shapes in one file and the counts differ; the second is
   * the same key, the same write and the same conflict rule, split across two
   * rows, and must not be counted; the third removes one half of the condition
   * at a time, so neither half can be dropped and still pass.
   */
  it('counts a reviewed target the same row overwrote, apart from ordinary changes', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      // The case: this row changes the source AND supplies the Turkish, whose
      // stored status was `reviewed` until the source edit outdated it.
      ['app.paywall.cta', 'Start your free trial', 'Ücretsiz denemeye başla'],
      // The control: a different key whose source this file leaves alone. Its
      // Turkish is `machine`, so it is overwritten for the ordinary reason and
      // is an ordinary `changed`.
      ['app.home.greeting', '', 'Günaydın {name} v2'],
    ]);

    expect(cellOf(plan, 2, 'tr').overwrittenBySameRowSource).toBe(true);
    expect(cellOf(plan, 3, 'tr').overwrittenBySameRowSource).toBeUndefined();

    // The count is not `changed` renamed: three cells changed, one of them is
    // this. It is also not a fourth bucket — the invariant still holds.
    expect(plan.totals.changed).toBe(3);
    expect(plan.totals.overwrittenBySameRowSource).toBe(1);
    expect(plan.totals.added + plan.totals.changed + plan.totals.skipped).toBe(
      plan.mappedCellCount,
    );
  });

  it('does not count a target a LATER row supplies, though the write is identical', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.paywall.cta', 'Start your free trial', ''],
      ['app.paywall.cta', '', 'Ücretsiz denemeye başla'],
    ]);

    // The same key, the same conflict rule and the same value land as the test
    // above — `keep_reviewed` does not protect the Turkish here either, because
    // row 2 already outdated it.
    const turkish = cellOf(plan, 3, 'tr');
    expect(turkish.type).toBe('changed');
    expect(writeOf(plan, 'app.paywall.cta').state.translations.tr).toBe('Ücretsiz denemeye başla');

    // And it is still not the counted case: row 3 changed no source, so nothing
    // it did can be blamed on a source edit of its own.
    expect(turkish.overwrittenBySameRowSource).toBeUndefined();
    expect(plan.totals.overwrittenBySameRowSource).toBe(0);
  });

  it('needs BOTH halves — a source edit in the row, and a target that was reviewed', () => {
    // Half (a) missing: `file_wins` overwrites a reviewed Turkish with no source
    // edit anywhere in the row. Nothing was exposed; that rule always writes.
    const noSourceEdit = planFor(
      [
        ['Key', 'English', 'Turkish'],
        ['app.paywall.cta', '', 'Ücretsiz denemeye başla'],
      ],
      { conflictRule: 'file_wins' },
    );
    expect(cellOf(noSourceEdit, 2, 'tr').type).toBe('changed');
    expect(cellOf(noSourceEdit, 2, 'tr').overwrittenBySameRowSource).toBeUndefined();
    expect(noSourceEdit.totals.overwrittenBySameRowSource).toBe(0);

    // Half (b) missing: the row does change the source, but the Turkish it
    // overwrites was `machine`, which `Keep reviewed` never protected. Read from
    // the snapshot taken before the row ran, not from the status the import just
    // wrote — the cell is `reviewed` by the time it lands, and counting off that
    // would count every reviewed import.
    const notReviewed = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.home.greeting', 'Good morning again, {name}', 'Günaydın yine, {name}'],
    ]);
    expect(cellOf(notReviewed, 2, 'tr').type).toBe('changed');
    expect(cellOf(notReviewed, 2, 'tr').overwrittenBySameRowSource).toBeUndefined();
    expect(notReviewed.totals.overwrittenBySameRowSource).toBe(0);
    // Not vacuous: the source really did change on that row, and the cell really
    // was written as reviewed.
    expect(notReviewed.sourceChange.changedKeys).toBe(1);
    expect(writeOf(notReviewed, 'app.home.greeting').state.status.tr).toBe('reviewed');
  });
});

describe('rule 2 — a blank cell means "no value", never "delete"', () => {
  it('keeps a stored translation under file_wins, which would otherwise overwrite it', () => {
    const plan = planFor(
      [
        ['Key', 'English', 'Turkish', 'Arabic'],
        ['app.home.title', '', '', 'اليوم المعدل'],
      ],
      { conflictRule: 'file_wins' },
    );

    const turkish = cellOf(plan, 2, 'tr');
    expect(turkish.type).toBe('skipped');
    expect(turkish.skipReason).toBe('blank_cell');
    expect(turkish.skipMessage).toBe("tr — kept, the file's cell is empty");

    // The Arabic cell on the same row proves file_wins was really in force.
    expect(cellOf(plan, 2, 'ar').type).toBe('changed');
    const write = writeOf(plan, 'app.home.title');
    expect(write.state.translations.tr).toBe('Bugün');
    expect(write.state.status.tr).toBe('reviewed');
  });

  it('never clears the source string, and so outdates nothing', () => {
    const plan = planFor(
      [
        ['Key', 'English', 'Turkish'],
        ['app.home.title', '', 'Bugün v2'],
      ],
      { conflictRule: 'file_wins' },
    );

    const source = cellOf(plan, 2, 'en');
    expect(source.skipReason).toBe('blank_cell');
    expect(writeOf(plan, 'app.home.title').state.translations.en).toBe('Today');
    expect(plan.sourceChange).toEqual({
      changedKeys: 0,
      outdatedLocales: [],
      outdatedCells: 0,
      retranslateLocaleCount: 0,
    });
  });

  it('treats a whitespace-only cell as blank, not as a string of spaces', () => {
    const plan = planFor(
      [
        ['Key', 'English', 'Turkish'],
        ['app.home.title', 'Today', '   '],
      ],
      { conflictRule: 'file_wins' },
    );

    expect(cellOf(plan, 2, 'tr').skipReason).toBe('blank_cell');
  });
});

describe('rule 3 — a changed source outdates its targets, an identical one outdates nothing', () => {
  it('sends every translated target of a changed source to outdated', () => {
    const plan = planFor(
      [
        ['Key', 'English', 'Turkish', 'Arabic'],
        ['app.home.title', 'Today, revised', '', ''],
      ],
      { conflictRule: 'file_wins' },
    );

    const write = writeOf(plan, 'app.home.title');
    expect(write.sourceChanged).toBe(true);
    expect([...write.outdatedLocales].sort()).toEqual(['ar', 'tr']);
    expect(write.state.status).toEqual({ en: 'source', tr: 'outdated', ar: 'outdated' });
    expect(plan.sourceChange.changedKeys).toBe(1);
  });

  it('reports an identical source string as unchanged and leaves the targets alone', () => {
    const plan = planFor(
      [
        ['Key', 'English', 'Turkish', 'Arabic'],
        ['app.home.title', 'Today', '', ''],
      ],
      { conflictRule: 'file_wins' },
    );

    expect(cellOf(plan, 2, 'en').skipReason).toBe('unchanged');
    expect(plan.writes).toEqual([]);
    expect(plan.sourceChange.outdatedLocales).toEqual([]);
  });

  it('does not outdate a target the same row re-supplies', () => {
    // The row says what the new English is AND what the new Turkish for it is.
    // Reporting that Turkish as outdated would queue machine translation over a
    // string this very file just delivered — and would contradict the `changed`
    // row the preview shows for it.
    const plan = planFor(
      [
        ['Key', 'English', 'Turkish', 'Arabic'],
        ['app.home.title', 'Today, revised', 'Bugün, revize', ''],
      ],
      { conflictRule: 'file_wins' },
    );

    expect(cellOf(plan, 2, 'tr').type).toBe('changed');
    const write = writeOf(plan, 'app.home.title');
    expect(write.state.status.tr).toBe('reviewed');
    expect(write.outdatedLocales).toEqual(['ar']);
    expect(plan.sourceChange.outdatedLocales).toEqual(['ar']);
  });

  it('reads the same file the same way whatever order the columns are in', () => {
    // A source edit invalidates the targets, so a row that carries both must
    // apply its source first however the translator ordered the columns.
    // Otherwise the file's own English outdates the file's own Turkish, and
    // which of the two wins depends on nothing more than column order.
    const sourceFirst = planFor([
      ['Key', 'English', 'Turkish', 'Arabic'],
      ['app.home.title', 'Today, revised', 'Bugün, revize', 'اليوم المعدل'],
    ]);
    const sourceLast = planFor([
      ['Key', 'Turkish', 'Arabic', 'English'],
      ['app.home.title', 'Bugün, revize', 'اليوم المعدل', 'Today, revised'],
    ]);

    expect(sourceLast.writes).toEqual(sourceFirst.writes);
    expect(sourceLast.totals).toEqual(sourceFirst.totals);
    expect(sourceLast.sourceChange).toEqual(sourceFirst.sourceChange);
    for (const locale of ['en', 'tr', 'ar']) {
      expect(cellOf(sourceLast, 2, locale).type).toBe(cellOf(sourceFirst, 2, locale).type);
    }
    // And not vacuously: the row really did carry a source edit and two targets.
    expect(sourceFirst.writes).toHaveLength(1);
    expect(sourceFirst.sourceChange.changedKeys).toBe(1);
  });

  it('does not outdate a new key it is creating in the same row', () => {
    const plan = planFor([
      ['Key', 'Turkish', 'English'],
      ['app.home.subtitle', 'Devam et', 'Keep it up'],
    ]);

    const write = writeOf(plan, 'app.home.subtitle');
    expect(write.isNew).toBe(true);
    expect(write.outdatedLocales).toEqual([]);
    expect(write.state.status).toEqual({ en: 'source', tr: 'reviewed', ar: 'empty' });
    // A new key's source is an addition, not a change.
    expect(write.sourceChanged).toBe(false);
    expect(plan.sourceChange.changedKeys).toBe(0);
  });
});

describe('rule 4 — a new key needs a source string', () => {
  it('skips the whole row, warns on it, and writes nothing', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish', 'Arabic'],
      ['app.home.subtitle', '', 'Devam et', 'واصل'],
    ]);

    for (const locale of ['en', 'tr', 'ar']) {
      const cell = cellOf(plan, 2, locale);
      expect(cell.type).toBe('skipped');
      expect(cell.skipReason).toBe('new_key_blank_source');
      expect(cell.skipMessage).toBe('Skipped, a new key needs a en source string');
      // The row explains itself as a warning as well, so the preview's ⚠ count
      // includes it without the reader having to open the row.
      expect(cell.warning).toBe(cell.skipMessage);
    }

    // The translator's Turkish is still carried, so the preview can show what
    // was in the row it refused.
    expect(cellOf(plan, 2, 'tr').value).toBe('Devam et');
    expect(plan.writes).toEqual([]);
    expect(plan.newKeyCount).toBe(0);
    expect(plan.totals.warnings).toBe(3);
    expect(plan.totals.placeholderWarnings).toBe(0);
  });

  it('does not apply to an existing key, whose source the project already holds', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish', 'Arabic'],
      ['app.stats.completion_rate', '', '', '%{rate} إكمال'],
    ]);

    expect(cellOf(plan, 2, 'ar').type).toBe('added');
    expect(cellOf(plan, 2, 'en').skipReason).toBe('blank_cell');
  });
});

describe('Keep reviewed, and the two rules it is chosen over', () => {
  const GRID = [
    ['Key', 'English', 'Turkish', 'Arabic'],
    ['app.home.title', '', 'Bugün v2', 'اليوم ٢'],
    ['app.paywall.cta', '', 'Hemen başla', ''],
  ];

  it("keeps reviewed work, in the artboard's words", () => {
    const plan = planFor(GRID);

    const kept = cellOf(plan, 2, 'tr');
    expect(kept.type).toBe('skipped');
    expect(kept.skipReason).toBe('kept_reviewed');
    expect(kept.skipMessage).toBe('tr — kept, existing translation is reviewed');

    const turkish = plan.locales.find((locale) => locale.locale === 'tr');
    expect(turkish?.skipNote).toBe('2 kept (reviewed)');
    // The note is only about kept-reviewed skips; Arabic's blank cell is not one.
    expect(plan.locales.find((locale) => locale.locale === 'ar')?.skipNote).toBe('');
  });

  it('overwrites the same reviewed cells under file_wins', () => {
    const plan = planFor(GRID, { conflictRule: 'file_wins' });

    expect(cellOf(plan, 2, 'tr').type).toBe('changed');
    expect(plan.locales.find((locale) => locale.locale === 'tr')?.skipNote).toBe('');
  });

  it('fills only holes under fill_empty_only', () => {
    const plan = planFor(
      [
        ['Key', 'English', 'Turkish', 'Arabic'],
        ['app.stats.completion_rate', '', '%{rate} tamamlandı', '%{rate} إكمال'],
      ],
      { conflictRule: 'fill_empty_only' },
    );

    // Turkish holds a machine translation, Arabic holds nothing.
    expect(cellOf(plan, 2, 'tr').skipReason).toBe('not_empty');
    expect(cellOf(plan, 2, 'tr').skipMessage).toBe('tr — kept, existing translation is not empty');
    expect(cellOf(plan, 2, 'ar').type).toBe('added');
  });
});

describe("a key name the project's grammar rejects", () => {
  it('skips every locale of the row, not just the first', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish', 'Arabic'],
      ['App.Home.Title', 'Today', 'Bugün', 'اليوم'],
    ]);

    for (const locale of ['en', 'tr', 'ar']) {
      const cell = cellOf(plan, 2, locale);
      expect(cell.type).toBe('skipped');
      expect(cell.skipReason).toBe('invalid_key_name');
      expect(cell.skipMessage).toBe(
        'Skipped, "App.Home.Title" is not a valid key name: lowercase letters, digits, dots and underscores, with no leading, trailing or doubled separator',
      );
    }
    expect(plan.totals.skipped).toBe(3);
    expect(plan.writes).toEqual([]);
  });

  it('rejects doubled and trailing separators, and a row whose key cell is blank', () => {
    const plan = planFor([
      ['Key', 'Notes', 'English', 'Turkish'],
      ['app..home', '', 'Today', 'Bugün'],
      ['app.home.', '', 'Today', 'Bugün'],
      ['', 'A note with no key', 'Today', 'Bugün'],
    ]);

    for (const rowNumber of [2, 3, 4]) {
      expect(cellOf(plan, rowNumber, 'en').skipReason).toBe('invalid_key_name');
    }
    // A blank key is reported as the blank it is, not as an invented name.
    expect(cellOf(plan, 4, 'en').keyName).toBe('');
    expect(plan.writes).toEqual([]);
  });

  it('trims the key cell before judging it, so a stray space still matches a stored key', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['  app.home.title  ', '', 'Bugün v2'],
    ]);

    const cell = cellOf(plan, 2, 'tr');
    expect(cell.keyName).toBe('app.home.title');
    // Matched the stored key: its Turkish is reviewed, so keep_reviewed holds.
    expect(cell.skipReason).toBe('kept_reviewed');
    expect(plan.newKeyCount).toBe(0);
  });
});

describe('a cell the project already stores', () => {
  it('counts as unchanged, not as a change', () => {
    const plan = planFor(
      [
        ['Key', 'English', 'Turkish'],
        ['app.home.title', 'Today', 'Bugün'],
      ],
      { conflictRule: 'file_wins', importedStatus: 'reviewed' },
    );

    const turkish = cellOf(plan, 2, 'tr');
    expect(turkish.type).toBe('skipped');
    expect(turkish.skipReason).toBe('unchanged');
    expect(turkish.skipMessage).toBe('tr — unchanged, the file matches what is stored');
    expect(plan.totals.changed).toBe(0);
    expect(plan.writes).toEqual([]);
  });

  it('stays unchanged when the same text arrives under a different status', () => {
    // Product ruling, 2026-11-19: "Mark imported text as" applies to text the file CHANGES. The
    // same grid imported as machine work leaves the stored status alone; the test above with
    // the opposite status is what makes this a measurement rather than a tautology.
    const plan = planFor(
      [
        ['Key', 'English', 'Turkish'],
        ['app.home.title', 'Today', 'Bugün'],
      ],
      { conflictRule: 'file_wins', importedStatus: 'machine' },
    );

    expect(cellOf(plan, 2, 'tr').skipReason).toBe('unchanged');
    expect(plan.totals.changed).toBe(0);
    expect(plan.writes).toEqual([]);
  });
});

describe('a placeholder mismatch warns and still imports', () => {
  const MISMATCH_WARNING =
    'Placeholder mismatch: source has {user}, file has {name}. Row will import with a warning.';

  it("warns in the report's words and writes the cell anyway", () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.home.greeting', 'Hello, {user}', 'Merhaba, {name}'],
    ]);

    const turkish = cellOf(plan, 2, 'tr');
    expect(turkish.type).toBe('changed');
    expect(turkish.placeholderMismatch).toBe(true);
    expect(turkish.warning).toBe(MISMATCH_WARNING);
    expect(writeOf(plan, 'app.home.greeting').state.translations.tr).toBe('Merhaba, {name}');
    expect(plan.totals.placeholderWarnings).toBe(1);
  });

  it("compares against the file's source wherever the source column sits", () => {
    // The file redefines the source in the same row. Resolving the source
    // lazily, as the cells are applied, would make the answer depend on whether
    // the source column happens to be left or right of the target columns.
    const sourceFirst = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.home.greeting', 'Hello, {user}', 'Merhaba, {name}'],
    ]);
    const sourceLast = planFor([
      ['Key', 'Turkish', 'English'],
      ['app.home.greeting', 'Merhaba, {name}', 'Hello, {user}'],
    ]);

    expect(cellOf(sourceLast, 2, 'tr').warning).toBe(MISMATCH_WARNING);
    expect(cellOf(sourceFirst, 2, 'tr').warning).toBe(MISMATCH_WARNING);
  });

  it("does not warn when the file's own source agrees, in either column order", () => {
    // `Merhaba, {user}` disagrees with the STORED source `Good morning, {name}`
    // and agrees with the file's. Warning here would mean the check read the
    // project instead of the row.
    const sourceFirst = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.home.greeting', 'Hello, {user}', 'Merhaba, {user}'],
    ]);
    const sourceLast = planFor([
      ['Key', 'Turkish', 'English'],
      ['app.home.greeting', 'Merhaba, {user}', 'Hello, {user}'],
    ]);

    for (const plan of [sourceFirst, sourceLast]) {
      expect(cellOf(plan, 2, 'tr').warning).toBeUndefined();
      expect(cellOf(plan, 2, 'tr').placeholderMismatch).toBeUndefined();
      expect(plan.totals.placeholderWarnings).toBe(0);
    }
  });

  it('falls back to the stored source when the file has no source column', () => {
    const plan = planFor([
      ['Key', 'Turkish'],
      ['app.home.greeting', 'Günaydın, {isim}'],
    ]);

    expect(cellOf(plan, 2, 'tr').warning).toBe(
      'Placeholder mismatch: source has {name}, file has {isim}. Row will import with a warning.',
    );
    expect(cellOf(plan, 2, 'tr').type).toBe('changed');
  });

  it("warns on a new key's first translation too", () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.home.left', '{count} left', 'Kalan: {sayi}'],
    ]);

    const turkish = cellOf(plan, 2, 'tr');
    expect(turkish.type).toBe('added');
    expect(turkish.placeholderMismatch).toBe(true);
    expect(turkish.warning).toBe(
      'Placeholder mismatch: source has {count}, file has {sayi}. Row will import with a warning.',
    );
  });

  it('never warns about the source cell, which is the yardstick', () => {
    // What this really pins is where the yardstick comes from: the file's own
    // source cell, so it cannot mismatch itself. Resolve it from the project
    // instead and this row — whose English gains a placeholder — starts
    // warning about its own source.
    const plan = planFor(
      [
        ['Key', 'English', 'Turkish'],
        ['app.stats.completion_rate', '{ratio}% completion', ''],
      ],
      { conflictRule: 'file_wins' },
    );

    const source = cellOf(plan, 2, 'en');
    expect(source.type).toBe('changed');
    expect(source.warning).toBeUndefined();
    expect(source.placeholderMismatch).toBeUndefined();
  });

  it('says `none` rather than leaving the sentence half-written', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.home.note', 'A plain sentence', 'Düz bir cümle, {name}'],
    ]);

    expect(cellOf(plan, 2, 'tr').warning).toBe(
      'Placeholder mismatch: source has none, file has {name}. Row will import with a warning.',
    );
  });

  it("reads an ICU plural's own argument as a placeholder", () => {
    const plan = planFor(
      [
        ['Key', 'English', 'Turkish'],
        [
          'app.home.streak_count',
          '{count, plural, one{{count} day streak} other{{count} day streak}}',
          '{sayi, plural, other{{sayi} günlük seri}}',
        ],
      ],
      { conflictRule: 'file_wins' },
    );

    expect(cellOf(plan, 2, 'tr').placeholderMismatch).toBe(true);
    expect(cellOf(plan, 2, 'tr').type).toBe('changed');
  });

  it('counts placeholder warnings separately from row warnings', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.home.greeting', 'Hello, {user}', 'Merhaba, {name}'],
      ['App.Bad.Name', 'Today', 'Bugün'],
    ]);

    expect(plan.totals.placeholderWarnings).toBe(1);
    // One placeholder mismatch plus both cells of the rejected row.
    expect(plan.totals.warnings).toBe(3);
  });
});

describe('a key that appears on several rows', () => {
  const GRID = [
    ['Key', 'English', 'Arabic'],
    ['app.stats.completion_rate', '', 'إكمال %{rate}'],
    ['app.stats.completion_rate', '', 'نسبة الإكمال {rate}%'],
  ];

  it('lets the second row see what the first one wrote', () => {
    const plan = planFor(GRID, { conflictRule: 'fill_empty_only' });

    // Arabic starts as a hole, so the first row fills it; by the second row it
    // is no longer a hole, and fill_empty_only refuses it.
    expect(cellOf(plan, 2, 'ar').type).toBe('added');
    expect(cellOf(plan, 3, 'ar').skipReason).toBe('not_empty');

    expect(plan.writes).toHaveLength(1);
    expect(writeOf(plan, 'app.stats.completion_rate').state.translations.ar).toBe('إكمال %{rate}');
  });

  it('keeps one write, with the last row that wrote winning', () => {
    const plan = planFor(GRID, { conflictRule: 'file_wins' });

    expect(cellOf(plan, 3, 'ar').type).toBe('changed');
    expect(plan.writes).toHaveLength(1);
    expect(writeOf(plan, 'app.stats.completion_rate').state.translations.ar).toBe(
      'نسبة الإكمال {rate}%',
    );
  });

  it('creates a repeated new key once', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.home.subtitle', 'Keep it up', ''],
      ['app.home.subtitle', '', 'Devam et'],
    ]);

    expect(plan.writes).toHaveLength(1);
    expect(plan.newKeyCount).toBe(1);
    const write = writeOf(plan, 'app.home.subtitle');
    expect(write.state.translations).toEqual({ en: 'Keep it up', tr: 'Devam et', ar: '' });
  });
});

describe('spacer rows', () => {
  it('are skipped whole, and are not part of the file either', () => {
    const plan = planFor([
      ['Key', 'Notes', 'English', 'Turkish'],
      ['app.home.title', '', '', 'Bugün v2'],
      ['', '', '', ''],
      ['app.paywall.cta', '', '', 'Hemen başla'],
    ]);

    expect(plan.rows.map((row) => row.rowNumber)).toEqual([2, 2, 4, 4]);
    // Two real rows of two locale columns: the gap is not two skipped cells.
    expect(plan.mappedCellCount).toBe(4);
  });

  it('stay spacers when the only text on them is in an ignored column', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish', 'Context'],
      ['', '', '', 'screenshot_04.png'],
    ]);

    expect(plan.rows).toEqual([]);
    expect(plan.mappedCellCount).toBe(0);
  });

  it('are not spacers once any mapped cell carries text', () => {
    // The falsifier for the case above: a row with a description but no key is
    // a record the translator got wrong, not a gap, and it is reported.
    const plan = planFor([
      ['Key', 'Notes', 'English', 'Turkish'],
      ['', 'Home screen large title', '', ''],
    ]);

    expect(plan.mappedCellCount).toBe(2);
    expect(cellOf(plan, 2, 'tr').skipReason).toBe('invalid_key_name');
  });
});

describe('a project whose stored keys are not the fixtures', () => {
  it('reads the state it is given, not a remembered one', () => {
    // Guards against a plan that quietly leans on EXISTING_KEYS: here the same
    // key name holds different content, and the outcome must follow it.
    const plan = planFor(
      [
        ['Key', 'English', 'Turkish'],
        ['app.home.title', 'Today', 'Bugün'],
      ],
      {
        conflictRule: 'file_wins',
        existingKeys: [
          existingKey('app.home.title', { en: 'Today', tr: '' }, { en: 'source', tr: 'empty' }),
        ],
      },
    );

    expect(cellOf(plan, 2, 'tr').type).toBe('added');
    expect(cellOf(plan, 2, 'en').skipReason).toBe('unchanged');
  });
});

describe("a ' before a brace warns and still imports", () => {
  // The apostrophe rule of 2026-09-12, in the lane the product owner named: machine output is
  // REPAIRED, human lanes are TOLD. A file is a human lane, so this warns with the repair and
  // writes what the person actually typed -- silently rewriting an import would be the one thing
  // this lane has never done.
  const SOURCE = '{count, plural, one{{name} #} other{{name} #}}';

  it('names the fix and imports the row unchanged', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.cart.items', SOURCE, "{count, plural, one{l'{name} #} other{l'{name} #}}"],
    ]);

    const turkish = cellOf(plan, 2, 'tr');
    expect(turkish.type).toBe('added');
    expect(turkish.icuQuotingBroken).toBe(true);
    expect(turkish.warning).toContain("l''{name}");
    // Written as typed. The repair is offered, not applied.
    expect(writeOf(plan, 'app.cart.items').state.translations.tr).toBe(
      "{count, plural, one{l'{name} #} other{l'{name} #}}",
    );
    expect(plan.totals.icuQuotingWarnings).toBe(1);
    expect(plan.totals.placeholderWarnings).toBe(0);
    // The `#` rule fires TOO, and it is right to: the apostrophe opens a span that
    // runs to the next one, so the `#` in `one` is inside the quote and prints no
    // number even in the reading where the string parsed. The two rules agree
    // because they walk the SAME scanner -- `scanIcuQuoting` in @locapush/shared -- which
    // is the property that keeps the lanes from disagreeing about one apostrophe.
    expect(plan.totals.numberWarnings).toBe(1);
  });

  it('says nothing about an apostrophe in an ordinary text string', () => {
    // Rendered by simple substitution on the device, never by MessageFormat.
    const plan = planFor([
      ['Key', 'English', 'French'],
      ['app.welcome', 'Welcome to {app}', "Bienvenue dans l'{app}"],
    ]);
    expect(cellOf(plan, 2, 'fr').icuQuotingBroken).toBeUndefined();
    expect(plan.totals.icuQuotingWarnings).toBe(0);
  });

  it('does not exempt the SOURCE column, where the damage is worst', () => {
    // A broken English source throws in every locale that falls back to it.
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.cart.items', "{count, plural, one{l'{name} #} other{l'{name} #}}", ''],
    ]);
    expect(cellOf(plan, 2, 'en').icuQuotingBroken).toBe(true);
  });
});

describe('a plural that drops the # warns and still imports', () => {
  // The product owner's rule of 2026-09-11, in the lane he named explicitly alongside machine
  // output: "The rule applies to human edits and imports too." A file is a human edit.
  const SOURCE = '{count, plural, one{1 item} other{# items}}';

  it("warns in this lane's own vocabulary and writes the cell anyway", () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.cart.items', SOURCE, '{count, plural, one{1 öğe} other{öğe}}'],
    ]);

    const turkish = cellOf(plan, 2, 'tr');
    expect(turkish.type).toBe('added');
    expect(turkish.numberMismatch).toBe(true);
    // Same shape as the placeholder sentence, same closing promise — one vocabulary for one
    // kind of problem, which is what stops a reader having to learn two.
    expect(turkish.warning).toBe(
      'Plural number mismatch: source shows # in other, file does not in other. ' +
        'Row will import with a warning.',
    );
    expect(writeOf(plan, 'app.cart.items').state.translations.tr).toBe(
      '{count, plural, one{1 öğe} other{öğe}}',
    );
    expect(plan.totals.numberWarnings).toBe(1);
    // Counted beside the placeholder chip, never inside it.
    expect(plan.totals.placeholderWarnings).toBe(0);
    expect(plan.totals.warnings).toBe(1);
  });

  it('stays quiet when the number survives, which is the control', () => {
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.cart.items', SOURCE, '{count, plural, one{1 öğe} other{# öğe}}'],
    ]);

    expect(cellOf(plan, 2, 'tr').warning).toBeUndefined();
    expect(cellOf(plan, 2, 'tr').numberMismatch).toBeUndefined();
    expect(plan.totals.numberWarnings).toBe(0);
  });

  it('is the shared rule, not a copy: Arabic exact-count forms are not warned about', () => {
    // `zero`, `one` and `two` are exactly 0, 1 and 2 in Arabic, so naming the number in words
    // is complete; `many` covers 11-99 and is held to the source's `other`. A local
    // reimplementation of "does it contain #" in this file would flag all four.
    const plan = planFor([
      ['Key', 'English', 'Arabic'],
      [
        'app.cart.items',
        SOURCE,
        '{count, plural, zero{لا عناصر} one{عنصر} two{عنصران} few{# عناصر} many{عنصرًا} other{# عنصر}}',
      ],
    ]);

    expect(cellOf(plan, 2, 'ar').warning).toBe(
      'Plural number mismatch: source shows # in other, file does not in many. ' +
        'Row will import with a warning.',
    );
  });

  it('carries both sentences when one cell manages both problems', () => {
    // A single `warning` field and two findings: the placeholder sentence first, because it is
    // the one this lane already showed. Assigning instead of collecting would silently drop
    // whichever check ran second.
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      [
        'app.cart.items',
        '{count, plural, other{# items for {user}}}',
        '{count, plural, other{öğe: {kisi}}}',
      ],
    ]);

    const turkish = cellOf(plan, 2, 'tr');
    expect(turkish.placeholderMismatch).toBe(true);
    expect(turkish.numberMismatch).toBe(true);
    expect(turkish.warning).toBe(
      'Placeholder mismatch: source has {count}, {user}, file has {count}, {kisi}. ' +
        'Row will import with a warning. ' +
        'Plural number mismatch: source shows # in other, file does not in other. ' +
        'Row will import with a warning.',
    );
    // One cell, two chips: neither total absorbs the other.
    expect(plan.totals.placeholderWarnings).toBe(1);
    expect(plan.totals.numberWarnings).toBe(1);
    // ... and the row is still counted once as a warned row.
    expect(plan.totals.warnings).toBe(1);
  });

  it('says nothing when the file ADDS a number the source never showed', () => {
    // One-directional on purpose: `#` always has a value to render, so an invented one prints a
    // number rather than a hole. Making the rule symmetric would warn here.
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      [
        'app.cart.items',
        '{count, plural, one{an item} other{some items}}',
        '{count, plural, one{# öğe} other{# öğe}}',
      ],
    ]);

    expect(cellOf(plan, 2, 'tr').warning).toBeUndefined();
    expect(plan.totals.numberWarnings).toBe(0);
  });

  it('says nothing about an ordinary text cell that happens to contain a #', () => {
    // `#` means the number only inside a plural. `categoriesMissingNumber` refuses anything it
    // cannot parse as one, which is what keeps this lane from warning about prose.
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.cart.issue', 'Issue # 42', '42 numaralı sorun'],
    ]);

    expect(cellOf(plan, 2, 'tr').warning).toBeUndefined();
    expect(plan.totals.numberWarnings).toBe(0);
  });
});

describe('identical text is not a conflict (production, 2026-11-12)', () => {
  it('lists a cell equal to the reviewed cell as unchanged, and re-diffing a file finds nothing', () => {
    // `app.home.title` holds reviewed Turkish "Bugün"; the file says the same.
    const plan = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.home.title', 'Today', 'Bugün'],
    ]);
    const cell = cellOf(plan, 2, 'tr');
    expect(cell.type).toBe('skipped');
    expect(cell.skipReason).toBe('unchanged');
    expect(plan.rows.filter((row) => row.skipReason === 'kept_reviewed')).toEqual([]);
    expect(plan.writes).toEqual([]);

    // Control: a different Turkish text against the same cell is still kept, and still listed.
    const differing = planFor([
      ['Key', 'English', 'Turkish'],
      ['app.home.title', 'Today', 'Bugün v2'],
    ]);
    expect(cellOf(differing, 2, 'tr').skipReason).toBe('kept_reviewed');
  });
});
