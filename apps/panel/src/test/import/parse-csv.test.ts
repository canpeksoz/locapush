/**
 * The tests `parse.ts` names as its reason for not adding a CSV dependency.
 *
 * Every case here is a file a translator has actually sent: a sentence with a
 * comma in it, a quoted quote, a cell somebody pressed alt-enter inside, a
 * Windows export, a BOM from Excel, and a row that stops early. If this file
 * shrinks, the argument for hand-parsing RFC 4180 shrinks with it.
 */

import { describe, expect, it } from 'vitest';
import { parseCsv } from '@/lib/import/parse';

describe('parseCsv', () => {
  it('keeps a comma that is inside a quoted field', () => {
    // The single reason quoting exists: a comma in prose is not a delimiter.
    const grid = parseCsv('Key,en\napp.home.title,"Today, and tomorrow"\n');
    expect(grid.rows).toEqual([
      ['Key', 'en'],
      ['app.home.title', 'Today, and tomorrow'],
    ]);
  });

  it('reads "" inside a quoted field as one literal quote', () => {
    const grid = parseCsv('Key,en\napp.quote,"She said ""hello"""\n');
    expect(grid.rows[1]).toEqual(['app.quote', 'She said "hello"']);
  });

  it('reads a quote that is not at the start of a field as a literal character', () => {
    // `12" pizza` is a translation, not a malformed quoted field. Treating the
    // quote as an opener here would swallow the rest of the file.
    const grid = parseCsv('Key,en\napp.size,12" pizza\napp.next,Next\n');
    expect(grid.rows[1]).toEqual(['app.size', '12" pizza']);
    expect(grid.rows[2]).toEqual(['app.next', 'Next']);
  });

  it('keeps a newline that is inside a quoted field instead of ending the row', () => {
    const grid = parseCsv('Key,en\napp.address,"Line one\nLine two"\n');
    expect(grid.rows).toHaveLength(2);
    expect(grid.rows[1]?.[1]).toBe('Line one\nLine two');
  });

  it('keeps a CRLF that is inside a quoted field, and does not turn it into a row break', () => {
    // A Windows export puts CRLF inside the cell too, not only between rows.
    const grid = parseCsv('Key,en\r\napp.address,"Line one\r\nLine two"\r\n');
    expect(grid.rows).toHaveLength(2);
    expect(grid.rows[1]?.[1]).toBe('Line one\r\nLine two');
  });

  it('reads CRLF and LF line endings the same way', () => {
    const body = 'Key,en\napp.a,Today\napp.b,Tomorrow\n';
    expect(parseCsv(body.replace(/\n/g, '\r\n')).rows).toEqual(parseCsv(body).rows);
  });

  it('strips a leading BOM instead of hiding it in the first key', () => {
    // Excel's "CSV UTF-8" writes one. Left in place it makes the first header
    // cell unrecognisable and every mapping proposal wrong.
    const grid = parseCsv('\uFEFFKey,en\napp.a,Today\n');
    expect(grid.rows[0]).toEqual(['Key', 'en']);
    expect(grid.rows[0]?.[0]).not.toContain('\uFEFF');
  });

  it('leaves a short row short rather than padding it to the header width', () => {
    // The diff reads a missing cell exactly as it reads an empty one, so
    // padding here would only disguise a ragged file as a rectangular one.
    const grid = parseCsv('Key,en,tr\napp.a,Today\n');
    expect(grid.rows[1]).toEqual(['app.a', 'Today']);
    expect(grid.rows[1]).toHaveLength(2);
  });

  it('trims every cell, as readSpreadsheet does', () => {
    // The same catalogue has to import identically whether it arrived as CSV
    // or as XLSX, and readSpreadsheet trims.
    const grid = parseCsv(' Key , en \n app.a ,  Today  \n');
    expect(grid.rows).toEqual([
      ['Key', 'en'],
      ['app.a', 'Today'],
    ]);
  });

  it('trims the ends of a quoted cell but leaves its interior alone', () => {
    // The departure the docstring names: the cell is trimmed like a
    // spreadsheet cell, while whitespace *within* the value — the newline and
    // the indent on the second line — survives untouched.
    const grid = parseCsv('Key,en\napp.a,"  Line one\n  Line two  "\n');
    expect(grid.rows[1]?.[1]).toBe('Line one\n  Line two');
  });

  it('still yields the last row of a file that ends mid-record', () => {
    // No trailing newline is the normal shape of a hand-edited file.
    const grid = parseCsv('Key,en\napp.a,Today');
    expect(grid.rows).toEqual([
      ['Key', 'en'],
      ['app.a', 'Today'],
    ]);
    // A single-column file has no delimiter to flush the row on, so the last
    // value is owed by the pending field alone.
    expect(parseCsv('Key\napp.a').rows).toEqual([['Key'], ['app.a']]);
  });

  it('does not invent a phantom empty row for a file that ends in a newline', () => {
    // The mirror of the case above: the newline already closed the last row,
    // and an extra `['']` would import as a key with no name.
    const grid = parseCsv('Key,en\napp.a,Today\n');
    expect(grid.rows).toHaveLength(2);
    expect(parseCsv('Key,en\napp.a,Today\r\n').rows).toHaveLength(2);
  });

  it('reads an empty file as no rows at all', () => {
    expect(parseCsv('').rows).toEqual([]);
  });

  it('keeps an empty quoted field as an empty cell', () => {
    const grid = parseCsv('Key,en,tr\napp.a,"",Bugün\n');
    expect(grid.rows[1]).toEqual(['app.a', '', 'Bugün']);
  });
});
