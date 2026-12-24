/**
 * Product ruling of 2026-11-19: importing a project's own export must not promote anything.
 *
 * Measured on production that day: an XLIFF exported from a project and imported straight back
 * under the default "Mark imported text as: Reviewed" turned every machine string reviewed and
 * counted each one as an updated string. Two things are now true, and each has a control:
 *
 * - the same text is unchanged under either choice (no row, no write);
 * - XLIFF's `state` decides the status where it says something about review, both for changed
 *   text and — promotion only — for unchanged text.
 */

import { describe, expect, it } from 'vitest';
import { buildImportPlan } from '@/lib/import/diff';
import { proposeMapping } from '@/lib/import/mapping';
import { parseXliff, statusFromXliffState } from '@/lib/import/xliff';
import { xliffForLocale } from '@/lib/export/xliff';
import type { KeyRecord } from '@/lib/keys';
import { UNDETECTED_LOCALE_HEADER } from '@/routes/import/read-file';
import { EXISTING_KEYS, PROJECT } from './fixtures';

const OPTIONS = { undetectedHeader: UNDETECTED_LOCALE_HEADER };

function planFromXliff(text: string, importedStatus: 'reviewed' | 'machine' = 'reviewed') {
  const { grid } = parseXliff(text, OPTIONS);
  return buildImportPlan({
    rows: grid.rows,
    ...(grid.statuses === undefined ? {} : { statuses: grid.statuses }),
    mapping: proposeMapping(grid.rows[0] ?? []),
    project: PROJECT,
    existingKeys: EXISTING_KEYS,
    conflictRule: 'file_wins',
    importedStatus,
  });
}

function xliff(units: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">
  <file source-language="en" target-language="ar" datatype="plaintext" original="t">
    <body>
${units}
    </body>
  </file>
</xliff>`;
}

describe('statusFromXliffState', () => {
  it('maps approval to reviewed, waiting states to machine, and the rest to nothing', () => {
    expect(statusFromXliffState('final')).toBe('reviewed');
    expect(statusFromXliffState('signed-off')).toBe('reviewed');
    expect(statusFromXliffState('reviewed')).toBe('reviewed');
    expect(statusFromXliffState('needs-review-translation')).toBe('machine');
    expect(statusFromXliffState('initial')).toBe('machine');
    expect(statusFromXliffState('translated')).toBeUndefined();
    expect(statusFromXliffState(null)).toBeUndefined();
  });
});

describe("a project's own XLIFF export imported back", () => {
  it('changes nothing, even with "Mark imported text as: Reviewed"', () => {
    const text = xliffForLocale({
      keys: EXISTING_KEYS as unknown as KeyRecord[],
      sourceLocale: 'en',
      targetLocale: 'ar',
      original: 't',
      includeDescription: false,
    });
    // Control: the export does carry machine Arabic, so "nothing changed" is a measurement.
    expect(text).toContain('state="needs-review-translation"');

    const plan = planFromXliff(text, 'reviewed');
    expect(plan.totals.changed).toBe(0);
    expect(plan.totals.added).toBe(0);
    expect(plan.writes).toEqual([]);
  });
});

describe('the file states the status', () => {
  it('promotes unchanged machine text only when the file says final', () => {
    const plan = planFromXliff(
      xliff(
        `      <trans-unit id="app.home.title"><source>Today</source><target state="final">اليوم</target></trans-unit>`,
      ),
      'machine',
    );
    const write = plan.writes.find((entry) => entry.keyName === 'app.home.title');
    expect(write?.state.status.ar).toBe('reviewed');
    expect(write?.state.translations.ar).toBe('اليوم');
  });

  it('writes changed text as Auto translated when the file says it needs review', () => {
    const plan = planFromXliff(
      xliff(
        `      <trans-unit id="app.home.greeting"><source>Good morning, {name}</source><target state="needs-review-translation">مرحبا، {name}</target></trans-unit>`,
      ),
      'reviewed',
    );
    const write = plan.writes.find((entry) => entry.keyName === 'app.home.greeting');
    expect(write?.state.translations.ar).toBe('مرحبا، {name}');
    expect(write?.state.status.ar).toBe('machine');
  });

  it("falls back to the person's choice when the state says nothing about review", () => {
    const plan = planFromXliff(
      xliff(
        `      <trans-unit id="app.home.greeting"><source>Good morning, {name}</source><target state="translated">مرحبا، {name}</target></trans-unit>`,
      ),
      'reviewed',
    );
    const write = plan.writes.find((entry) => entry.keyName === 'app.home.greeting');
    expect(write?.state.status.ar).toBe('reviewed');
  });

  it('reads 2.0 segment state', () => {
    const { grid } = parseXliff(
      `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="2.0" xmlns="urn:oasis:names:tc:xliff:document:2.0" srcLang="en" trgLang="ar">
  <file id="f"><unit id="u1" name="app.home.title"><segment state="initial"><source>Today</source><target>اليوم</target></segment></unit></file>
</xliff>`,
      OPTIONS,
    );
    expect(grid.statuses?.[1]?.[2]).toBe('machine');
  });
});
