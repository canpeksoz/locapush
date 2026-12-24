import { describe, expect, it } from 'vitest';

import type { KeyState } from '../src/status';
import {
  addLocales,
  applyImport,
  canImportNewKey,
  createKeyState,
  editSource,
  editTarget,
  fillMachine,
  localesNeedingMachineTranslation,
  markReviewed,
  removeLocales,
  statusCounts,
} from '../src/status';

const SOURCE = 'en';
const TARGETS = ['tr', 'de', 'ar'];

function newState(): KeyState {
  return createKeyState({ sourceLocale: SOURCE, locales: TARGETS, sourceText: 'Home' });
}

/** Freezing an input proves a transition copies rather than writes through. */
function deepFreeze(state: KeyState): KeyState {
  Object.freeze(state.translations);
  Object.freeze(state.status);
  return Object.freeze(state);
}

describe('createKeyState', () => {
  it('gives the source locale the text and every target an explicit hole', () => {
    const state = newState();
    expect(state.translations).toEqual({ en: 'Home', tr: '', de: '', ar: '' });
    expect(state.status).toEqual({ en: 'source', tr: 'empty', de: 'empty', ar: 'empty' });
  });

  it('ignores the source locale when it also appears among the targets', () => {
    const state = createKeyState({
      sourceLocale: SOURCE,
      locales: ['en', 'tr'],
      sourceText: 'Home',
    });
    expect(state.status).toEqual({ en: 'source', tr: 'empty' });
  });
});

describe('editSource', () => {
  it('outdates reviewed and machine targets, leaving empty and already-outdated alone', () => {
    let state = newState();
    state = editTarget(state, { locale: 'tr', text: 'Ana sayfa' });
    state = fillMachine(state, { locale: 'de', text: 'Startseite' });
    state = editSource(state, { sourceLocale: SOURCE, text: 'Home v2' }).state;

    // 'ar' was never translated; 'tr' and 'de' were, so only they go stale.
    expect(state.status).toEqual({
      en: 'source',
      tr: 'outdated',
      de: 'outdated',
      ar: 'empty',
    });

    const second = editSource(state, { sourceLocale: SOURCE, text: 'Home v3' });
    expect(second.state.status.tr).toBe('outdated');
    expect(second.outdatedLocales).toEqual([]);
  });

  it('is a no-op when the incoming text is the text already stored', () => {
    let state = newState();
    state = editTarget(state, { locale: 'tr', text: 'Ana sayfa' });
    state = fillMachine(state, { locale: 'de', text: 'Startseite' });

    // Re-saving an unedited field must not outdate anything.
    const result = editSource(state, { sourceLocale: SOURCE, text: 'Home' });
    expect(result.outdatedLocales).toEqual([]);
    expect(result.state).toEqual(state);
    expect(result.state.status.tr).toBe('reviewed');
    expect(result.state.status.de).toBe('machine');
  });

  it('reports which locales it invalidated and keeps the new source text', () => {
    let state = newState();
    state = editTarget(state, { locale: 'tr', text: 'Ana sayfa' });
    const result = editSource(state, { sourceLocale: SOURCE, text: 'Home v2' });
    expect(result.outdatedLocales).toEqual(['tr']);
    expect(result.state.translations.en).toBe('Home v2');
    // The stale text stays visible next to the changed source.
    expect(result.state.translations.tr).toBe('Ana sayfa');
  });
});

describe('editTarget', () => {
  it('marks a human edit reviewed', () => {
    const state = editTarget(newState(), { locale: 'tr', text: 'Ana sayfa' });
    expect(state.status.tr).toBe('reviewed');
    expect(state.translations.tr).toBe('Ana sayfa');
  });

  it('clears a target back to empty when the text is blank', () => {
    let state = editTarget(newState(), { locale: 'tr', text: 'Ana sayfa' });
    state = editTarget(state, { locale: 'tr', text: '' });
    expect(state.status.tr).toBe('empty');
    expect(state.translations.tr).toBe('');
  });

  it('refuses to overwrite the source locale or invent an unknown locale', () => {
    const state = newState();
    expect(editTarget(state, { locale: SOURCE, text: 'hacked' })).toEqual(state);
    expect(editTarget(state, { locale: 'zz', text: 'nope' })).toEqual(state);
  });
});

describe('fillMachine', () => {
  it('fills an empty target', () => {
    const state = fillMachine(newState(), { locale: 'tr', text: 'Ana sayfa' });
    expect(state.status.tr).toBe('machine');
  });

  it('refuses to overwrite reviewed or machine text', () => {
    const reviewed = editTarget(newState(), { locale: 'tr', text: 'Ana sayfa' });
    expect(fillMachine(reviewed, { locale: 'tr', text: 'MT' })).toEqual(reviewed);

    const machine = fillMachine(newState(), { locale: 'tr', text: 'MT one' });
    expect(fillMachine(machine, { locale: 'tr', text: 'MT two' })).toEqual(machine);
  });

  it('refuses an outdated target unless allowOutdated is set', () => {
    let state = editTarget(newState(), { locale: 'tr', text: 'Ana sayfa' });
    state = editSource(state, { sourceLocale: SOURCE, text: 'Home v2' }).state;
    expect(state.status.tr).toBe('outdated');

    expect(fillMachine(state, { locale: 'tr', text: 'MT' })).toEqual(state);

    const refreshed = fillMachine(state, { locale: 'tr', text: 'MT', allowOutdated: true });
    expect(refreshed.status.tr).toBe('machine');
    expect(refreshed.translations.tr).toBe('MT');
  });

  it('never touches the source locale', () => {
    const state = newState();
    expect(fillMachine(state, { locale: SOURCE, text: 'MT', allowOutdated: true })).toEqual(state);
  });

  it('ignores a blank machine result and an unknown locale', () => {
    const state = newState();
    expect(fillMachine(state, { locale: 'tr', text: '   ' })).toEqual(state);
    expect(fillMachine(state, { locale: 'zz', text: 'MT' })).toEqual(state);
  });
});

describe('markReviewed', () => {
  it('reviews translated targets and skips empty ones', () => {
    let state = fillMachine(newState(), { locale: 'tr', text: 'Ana sayfa' });
    state = markReviewed(state, { locales: ['tr', 'de'] });
    expect(state.status.tr).toBe('reviewed');
    expect(state.status.de).toBe('empty');
  });

  it('reviews an outdated target that still holds text', () => {
    let state = editTarget(newState(), { locale: 'tr', text: 'Ana sayfa' });
    state = editSource(state, { sourceLocale: SOURCE, text: 'Home v2' }).state;
    state = markReviewed(state, { locales: ['tr'] });
    expect(state.status.tr).toBe('reviewed');
  });

  it('leaves the source locale and unknown locales alone', () => {
    const state = markReviewed(newState(), { locales: [SOURCE, 'zz'] });
    expect(state.status.en).toBe('source');
    expect(state.status.zz).toBeUndefined();
  });
});

describe('applyImport', () => {
  function stateWithMixedTargets(): KeyState {
    let state = newState();
    state = editTarget(state, { locale: 'tr', text: 'Ana sayfa' }); // reviewed
    state = fillMachine(state, { locale: 'de', text: 'Startseite' }); // machine
    return state; // 'ar' stays empty
  }

  it('file_wins overwrites reviewed work', () => {
    const result = applyImport(stateWithMixedTargets(), {
      locale: 'tr',
      text: 'Imported',
      importedStatus: 'reviewed',
      conflictRule: 'file_wins',
      sourceLocale: SOURCE,
    });
    expect(result.written).toBe(true);
    expect(result.state.translations.tr).toBe('Imported');
    expect(result.state.status.tr).toBe('reviewed');
  });

  it('keep_reviewed skips reviewed targets but writes machine and empty ones', () => {
    const base = stateWithMixedTargets();
    const skipped = applyImport(base, {
      locale: 'tr',
      text: 'Imported',
      importedStatus: 'machine',
      conflictRule: 'keep_reviewed',
      sourceLocale: SOURCE,
    });
    expect(skipped.written).toBe(false);
    expect(skipped.skipReason).toBe('kept_reviewed');
    expect(skipped.state.translations.tr).toBe('Ana sayfa');

    const written = applyImport(base, {
      locale: 'de',
      text: 'Imported',
      importedStatus: 'machine',
      conflictRule: 'keep_reviewed',
      sourceLocale: SOURCE,
    });
    expect(written.written).toBe(true);
    expect(written.state.status.de).toBe('machine');
  });

  it('fill_empty_only writes only into holes', () => {
    const base = stateWithMixedTargets();
    for (const locale of ['tr', 'de']) {
      const result = applyImport(base, {
        locale,
        text: 'Imported',
        importedStatus: 'reviewed',
        conflictRule: 'fill_empty_only',
        sourceLocale: SOURCE,
      });
      expect(result.written).toBe(false);
      expect(result.skipReason).toBe('not_empty');
    }

    const filled = applyImport(base, {
      locale: 'ar',
      text: 'Imported',
      importedStatus: 'reviewed',
      conflictRule: 'fill_empty_only',
      sourceLocale: SOURCE,
    });
    expect(filled.written).toBe(true);
    expect(filled.state.status.ar).toBe('reviewed');
  });

  it('takes the importer at its word about the status it claims', () => {
    const result = applyImport(newState(), {
      locale: 'tr',
      text: 'Imported',
      importedStatus: 'machine',
      conflictRule: 'file_wins',
      sourceLocale: SOURCE,
    });
    expect(result.state.status.tr).toBe('machine');
  });

  it('behaves like a source edit when the imported locale is the source locale', () => {
    const result = applyImport(stateWithMixedTargets(), {
      locale: SOURCE,
      text: 'Home v2',
      importedStatus: 'reviewed',
      conflictRule: 'keep_reviewed',
      sourceLocale: SOURCE,
    });
    expect(result.state.translations.en).toBe('Home v2');
    expect(result.outdatedLocales.sort()).toEqual(['de', 'tr']);
    expect(result.state.status.ar).toBe('empty');
  });

  it('leaves a reviewed target untouched when the imported cell is blank', () => {
    const base = stateWithMixedTargets();
    // An empty cell means "no value", never "delete": an import can never clear a stored string,
    // not even under file_wins.
    for (const text of ['', '   ']) {
      const result = applyImport(base, {
        locale: 'tr',
        text,
        importedStatus: 'reviewed',
        conflictRule: 'file_wins',
        sourceLocale: SOURCE,
      });
      expect(result.written).toBe(false);
      expect(result.skipReason).toBe('blank_cell');
      expect(result.state.translations.tr).toBe('Ana sayfa');
      expect(result.state.status.tr).toBe('reviewed');
    }
  });

  it('leaves the source string untouched when the imported source cell is blank', () => {
    const result = applyImport(stateWithMixedTargets(), {
      locale: SOURCE,
      text: '   ',
      importedStatus: 'reviewed',
      conflictRule: 'file_wins',
      sourceLocale: SOURCE,
    });
    expect(result.written).toBe(false);
    expect(result.skipReason).toBe('blank_cell');
    expect(result.state.translations.en).toBe('Home');
    expect(result.outdatedLocales).toEqual([]);
  });

  it('applies fill_empty_only to the source locale by looking at its stored text', () => {
    const populated = applyImport(newState(), {
      locale: SOURCE,
      text: 'Imported source',
      importedStatus: 'reviewed',
      conflictRule: 'fill_empty_only',
      sourceLocale: SOURCE,
    });
    expect(populated.written).toBe(false);
    expect(populated.skipReason).toBe('not_empty');
    expect(populated.state.translations.en).toBe('Home');

    const blankSource = createKeyState({
      sourceLocale: SOURCE,
      locales: TARGETS,
      sourceText: '',
    });
    const filled = applyImport(blankSource, {
      locale: SOURCE,
      text: 'Imported source',
      importedStatus: 'reviewed',
      conflictRule: 'fill_empty_only',
      sourceLocale: SOURCE,
    });
    expect(filled.written).toBe(true);
    expect(filled.state.translations.en).toBe('Imported source');
    expect(filled.state.status.en).toBe('source');
  });

  it('writes the source locale under keep_reviewed, because a source is never reviewed', () => {
    const result = applyImport(newState(), {
      locale: SOURCE,
      text: 'Home v2',
      importedStatus: 'reviewed',
      conflictRule: 'keep_reviewed',
      sourceLocale: SOURCE,
    });
    expect(result.written).toBe(true);
    expect(result.state.translations.en).toBe('Home v2');
  });

  it('outdates nothing when the source cell is identical to the stored source', () => {
    const base = stateWithMixedTargets();
    const result = applyImport(base, {
      locale: SOURCE,
      text: 'Home',
      importedStatus: 'reviewed',
      conflictRule: 'file_wins',
      sourceLocale: SOURCE,
    });
    expect(result.written).toBe(false);
    expect(result.skipReason).toBeUndefined();
    expect(result.outdatedLocales).toEqual([]);
    expect(result.state).toEqual(base);
  });

  it("never changes the status of an identical string on the person's choice alone", () => {
    // Product ruling, 2026-11-19: re-importing a project's own export promoted every machine
    // string to reviewed. The same text is unchanged under either "Mark imported text as".
    const base = fillMachine(newState(), { locale: 'de', text: 'Startseite' });
    for (const importedStatus of ['reviewed', 'machine'] as const) {
      const result = applyImport(base, {
        locale: 'de',
        text: 'Startseite',
        importedStatus,
        conflictRule: 'file_wins',
        sourceLocale: SOURCE,
      });
      expect(result.written).toBe(false);
      expect(result.skipReason).toBeUndefined();
      expect(result.state).toEqual(base);
    }
  });

  it('promotes an identical string only when the file itself says reviewed', () => {
    const base = fillMachine(newState(), { locale: 'de', text: 'Startseite' });
    const promoted = applyImport(base, {
      locale: 'de',
      text: 'Startseite',
      importedStatus: 'machine',
      fileStatus: 'reviewed',
      conflictRule: 'file_wins',
      sourceLocale: SOURCE,
    });
    expect(promoted.written).toBe(true);
    expect(promoted.state.status.de).toBe('reviewed');
    expect(promoted.state.translations.de).toBe('Startseite');

    // ...and never demotes: a reviewed string the file did not change stays reviewed.
    const demote = applyImport(promoted.state, {
      locale: 'de',
      text: 'Startseite',
      importedStatus: 'reviewed',
      fileStatus: 'machine',
      conflictRule: 'file_wins',
      sourceLocale: SOURCE,
    });
    expect(demote.written).toBe(false);
    expect(demote.state.status.de).toBe('reviewed');
  });

  it("writes changed text under the file's status when it states one", () => {
    const base = fillMachine(newState(), { locale: 'de', text: 'Startseite' });
    const result = applyImport(base, {
      locale: 'de',
      text: 'Start',
      importedStatus: 'reviewed',
      fileStatus: 'machine',
      conflictRule: 'file_wins',
      sourceLocale: SOURCE,
    });
    expect(result.written).toBe(true);
    expect(result.state.status.de).toBe('machine');
    const chosen = applyImport(base, {
      locale: 'de',
      text: 'Start',
      importedStatus: 'reviewed',
      conflictRule: 'file_wins',
      sourceLocale: SOURCE,
    });
    expect(chosen.state.status.de).toBe('reviewed');
  });

  it('does not write a locale the key does not carry', () => {
    const base = newState();
    const result = applyImport(base, {
      locale: 'zz',
      text: 'Imported',
      importedStatus: 'reviewed',
      conflictRule: 'file_wins',
      sourceLocale: SOURCE,
    });
    expect(result.written).toBe(false);
    expect(result.skipReason).toBe('unknown_locale');
    expect(result.state).toEqual(base);
  });
});

describe('canImportNewKey', () => {
  it('refuses a new key whose source cell is blank and accepts one that says something', () => {
    expect(canImportNewKey('')).toBe(false);
    expect(canImportNewKey('   ')).toBe(false);
    expect(canImportNewKey('Hello')).toBe(true);
  });
});

describe('localesNeedingMachineTranslation', () => {
  it('asks for empty targets, and for outdated ones only when told to', () => {
    let state = newState();
    state = editTarget(state, { locale: 'tr', text: 'Ana sayfa' });
    state = editSource(state, { sourceLocale: SOURCE, text: 'Home v2' }).state;

    expect(localesNeedingMachineTranslation(state, { sourceLocale: SOURCE })).toEqual(['de', 'ar']);
    expect(
      localesNeedingMachineTranslation(state, { sourceLocale: SOURCE, includeOutdated: true }),
    ).toEqual(['tr', 'de', 'ar']);
  });
});

describe('statusCounts', () => {
  it('counts target locales only and ignores the source locale', () => {
    let state = newState();
    state = editTarget(state, { locale: 'tr', text: 'Ana sayfa' });
    state = fillMachine(state, { locale: 'de', text: 'Startseite' });

    expect(statusCounts(state, { sourceLocale: SOURCE })).toEqual({
      source: 0,
      empty: 1,
      machine: 1,
      reviewed: 1,
      outdated: 0,
    });
  });
});

describe('addLocales and removeLocales', () => {
  it('adds a locale as an untranslated hole and keeps an existing one intact', () => {
    let state = editTarget(newState(), { locale: 'tr', text: 'Ana sayfa' });
    state = addLocales(state, { locales: ['fr', 'tr'] });
    expect(state.status.fr).toBe('empty');
    expect(state.translations.fr).toBe('');
    expect(state.status.tr).toBe('reviewed');
  });

  it('drops both entries of a removed locale but refuses to drop the source', () => {
    const state = removeLocales(newState(), { locales: ['tr', SOURCE] });
    expect('tr' in state.status).toBe(false);
    expect('tr' in state.translations).toBe(false);
    expect(state.status.en).toBe('source');
    expect(state.translations.en).toBe('Home');
  });
});

describe('purity', () => {
  it('never mutates its input, even a deep-frozen one', () => {
    const frozen = deepFreeze(newState());
    const snapshot = JSON.stringify(frozen);

    expect(() => {
      editSource(frozen, { sourceLocale: SOURCE, text: 'Home v2' });
      editTarget(frozen, { locale: 'tr', text: 'Ana sayfa' });
      fillMachine(frozen, { locale: 'tr', text: 'MT' });
      markReviewed(frozen, { locales: ['tr'] });
      applyImport(frozen, {
        locale: 'tr',
        text: 'Imported',
        importedStatus: 'reviewed',
        conflictRule: 'file_wins',
        sourceLocale: SOURCE,
      });
      addLocales(frozen, { locales: ['fr'] });
      removeLocales(frozen, { locales: ['tr'] });
      statusCounts(frozen, { sourceLocale: SOURCE });
      localesNeedingMachineTranslation(frozen, { sourceLocale: SOURCE });
    }).not.toThrow();

    expect(JSON.stringify(frozen)).toBe(snapshot);
  });
});

describe('applyImport: identical text is not a conflict (production, 2026-11-12)', () => {
  it('reports a reviewed cell holding the same text as unchanged, not as kept_reviewed', () => {
    const base = editTarget(newState(), { locale: 'tr', text: 'Selam {name}' });
    for (const importedStatus of ['reviewed', 'machine'] as const) {
      const same = applyImport(base, {
        locale: 'tr',
        text: 'Selam {name}',
        importedStatus,
        conflictRule: 'keep_reviewed',
        sourceLocale: SOURCE,
      });
      expect(same.written).toBe(false);
      expect(same.skipReason).toBeUndefined();
      expect(same.state).toBe(base);
    }
    // Control: a DIFFERENT text against the same reviewed cell is still the conflict.
    const different = applyImport(base, {
      locale: 'tr',
      text: 'Merhaba {name}',
      importedStatus: 'reviewed',
      conflictRule: 'keep_reviewed',
      sourceLocale: SOURCE,
    });
    expect(different.skipReason).toBe('kept_reviewed');
  });

  it('reports a non-empty cell holding the same text as unchanged under fill_empty_only', () => {
    const base = fillMachine(newState(), { locale: 'de', text: 'Startseite' });
    const sameTarget = applyImport(base, {
      locale: 'de',
      text: 'Startseite',
      importedStatus: 'reviewed',
      conflictRule: 'fill_empty_only',
      sourceLocale: SOURCE,
    });
    expect(sameTarget.written).toBe(false);
    expect(sameTarget.skipReason).toBeUndefined();

    const sameSource = applyImport(base, {
      locale: SOURCE,
      text: 'Home',
      importedStatus: 'reviewed',
      conflictRule: 'fill_empty_only',
      sourceLocale: SOURCE,
    });
    expect(sameSource.written).toBe(false);
    expect(sameSource.skipReason).toBeUndefined();

    // Controls: different text is still refused by the rule, for a target and for the source.
    expect(
      applyImport(base, {
        locale: 'de',
        text: 'Zuhause',
        importedStatus: 'reviewed',
        conflictRule: 'fill_empty_only',
        sourceLocale: SOURCE,
      }).skipReason,
    ).toBe('not_empty');
    expect(
      applyImport(base, {
        locale: SOURCE,
        text: 'Home, revised',
        importedStatus: 'reviewed',
        conflictRule: 'fill_empty_only',
        sourceLocale: SOURCE,
      }).skipReason,
    ).toBe('not_empty');
  });
});
