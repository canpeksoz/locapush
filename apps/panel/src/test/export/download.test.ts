import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  downloadBlob,
  exportFileName,
  isoDate,
  slugify,
  templateFileName,
} from '@/lib/export/download';
import { EXPORT_FORMATS } from '@/lib/export/formats';

describe('slugify', () => {
  it('turns a display name into a file-name segment', () => {
    // An em dash survives neither a Windows file name, a zip entry nor an email
    // attachment reliably.
    expect(slugify('Loop — Habit Tracker')).toBe('loop-habit-tracker');
  });

  it('collapses a run of punctuation into a single hyphen', () => {
    expect(slugify('Loop:  Habit / Tracker!!')).toBe('loop-habit-tracker');
  });

  it('trims the hyphens a leading or trailing symbol would leave', () => {
    expect(slugify('  ¡Loop!  ')).toBe('loop');
  });

  it('keeps digits', () => {
    expect(slugify('Loop 2 Habit')).toBe('loop-2-habit');
  });

  it('falls back to `project` for a name written entirely in another script', () => {
    // Everything non-ASCII slugs to nothing, and a file called `-2026-09-10.csv`
    // is a file nobody can tell apart from the next one.
    expect(slugify('Günlük Alışkanlık')).toBe('g-nl-k-al-kanl-k');
    expect(slugify('اليوم')).toBe('project');
    expect(slugify('日本語')).toBe('project');
    expect(slugify('...')).toBe('project');
    expect(slugify('')).toBe('project');
  });
});

describe('isoDate', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('prints the local calendar date, not the UTC one, west of Greenwich', () => {
    // The date in the file name is the date the person clicking Export sees on
    // their own calendar. This instant is already tomorrow in UTC and still
    // today in Los Angeles; the assertion on `toISOString` is the control that
    // proves the two really do differ here, so the test cannot pass by writing
    // the UTC date.
    vi.stubEnv('TZ', 'America/Los_Angeles');
    const evening = new Date(Date.UTC(2026, 8, 11, 5, 30));
    expect(evening.toISOString().slice(0, 10)).toBe('2026-09-11');
    expect(isoDate(evening)).toBe('2026-09-10');
  });

  it('prints the local calendar date east of Greenwich too', () => {
    vi.stubEnv('TZ', 'Pacific/Kiritimati');
    const morning = new Date(Date.UTC(2026, 8, 10, 20, 0));
    expect(morning.toISOString().slice(0, 10)).toBe('2026-09-10');
    expect(isoDate(morning)).toBe('2026-09-11');
  });

  it('pads a single-digit month and day', () => {
    // `2026-1-5` sorts wrong in a folder listing, which is the only reason the
    // file name carries a date at all.
    expect(isoDate(new Date(2026, 0, 5, 12, 0))).toBe('2026-01-05');
  });
});

describe('exportFileName', () => {
  const date = new Date(2026, 8, 10, 12, 0);

  it('carries the project, the word and the date', () => {
    expect(exportFileName('Loop — Habit Tracker', 'xlsx', date)).toBe(
      'loop-habit-tracker-translations-2026-09-10.xlsx',
    );
    expect(exportFileName('Loop — Habit Tracker', 'csv', date)).toBe(
      'loop-habit-tracker-translations-2026-09-10.csv',
    );
  });

  it('names the format for the two that both deliver a zip', () => {
    // Without it the JSON and the ARB download are indistinguishable in a
    // Downloads folder: both are `...-translations-2026-09-10.zip`.
    expect(exportFileName('Loop', 'json', date)).toBe('loop-json-translations-2026-09-10.zip');
    expect(exportFileName('Loop', 'arb', date)).toBe('loop-arb-translations-2026-09-10.zip');
  });

  it('does not name the format for the two that do not need it', () => {
    // The extension already says it, and `loop-xlsx-translations...xlsx` reads
    // like a mistake.
    expect(exportFileName('Loop', 'xlsx', date)).not.toContain('xlsx-translations');
    expect(exportFileName('Loop', 'csv', date)).not.toContain('csv-translations');
  });

  it('ends in the extension the format declares, for every format', () => {
    for (const { format, extension } of EXPORT_FORMATS) {
      expect(exportFileName('Loop', format, date).endsWith(`.${extension}`)).toBe(true);
    }
  });

  it('gives the four formats four distinct names', () => {
    // Two formats that produced the same name would overwrite each other in a
    // Downloads folder.
    const names = EXPORT_FORMATS.map(({ format }) => exportFileName('Loop', format, date));
    expect(new Set(names).size).toBe(EXPORT_FORMATS.length);
  });
});

describe('templateFileName', () => {
  const date = new Date(2026, 8, 10, 12, 0);

  it('says template rather than translations', () => {
    expect(templateFileName('Loop — Habit Tracker', 'csv', date)).toBe(
      'loop-habit-tracker-translation-template-2026-09-10.csv',
    );
  });

  it('names the format for the two zip formats', () => {
    expect(templateFileName('Loop', 'json', date)).toBe(
      'loop-json-translation-template-2026-09-10.zip',
    );
    expect(templateFileName('Loop', 'arb', date)).toBe(
      'loop-arb-translation-template-2026-09-10.zip',
    );
  });

  it('never collides with the export of the same format on the same day', () => {
    // The two links sit side by side in the dialog; downloading both must leave
    // two files.
    for (const { format } of EXPORT_FORMATS) {
      expect(templateFileName('Loop', format, date)).not.toBe(exportFileName('Loop', format, date));
    }
  });
});

/**
 * jsdom implements neither `createObjectURL` nor `revokeObjectURL`, so both are
 * stubbed. What is left to measure is still the whole of what this function is
 * for: the anchor carries the name, it is in the document when it is clicked
 * (a detached anchor's click does nothing in a real browser), it is taken back
 * out, and the URL is revoked on a later task rather than in the click's own
 * one -- Safari cancels the download otherwise.
 */
describe('downloadBlob', () => {
  const createObjectURL = vi.fn(() => 'blob:stub/1');
  const revokeObjectURL = vi.fn();
  /** What the DOM looked like at the moment of the click, not afterwards. */
  let clickedWith: { download: string; href: string; inDocument: boolean }[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    clickedWith = [];
    createObjectURL.mockClear();
    revokeObjectURL.mockClear();
    // Stubbed wholesale: jsdom implements neither, and nothing in this lane
    // constructs a `new URL`.
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clickedWith.push({
        download: this.download,
        href: this.href,
        inDocument: document.body.contains(this),
      });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('clicks an in-document anchor carrying the file name', () => {
    downloadBlob(new Blob(['x']), 'loop-translations-2026-09-10.csv');

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickedWith).toEqual([
      {
        download: 'loop-translations-2026-09-10.csv',
        href: 'blob:stub/1',
        inDocument: true,
      },
    ]);
  });

  it('leaves no anchor behind', () => {
    // The dialog stays open after an export, so an anchor per click would
    // accumulate in the body for as long as the tab lives.
    downloadBlob(new Blob(['x']), 'a.csv');
    downloadBlob(new Blob(['y']), 'b.csv');
    expect(document.querySelectorAll('a[download]')).toHaveLength(0);
  });

  it('revokes the URL on a later task, not in the same task as the click', () => {
    // Safari cancels a download whose object URL is revoked in the same task as
    // the click, so this is the one thing here that must NOT have happened yet.
    downloadBlob(new Blob(['x']), 'a.csv');
    expect(revokeObjectURL).not.toHaveBeenCalled();

    vi.runAllTimers();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:stub/1');
  });
});
